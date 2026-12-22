import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import * as rules from '../../app/lib/device-move.ts'
import { newBox, seal, open } from '../../app/lib/device-move-seal.ts'
import { ERASE_MARK, eraseIfMarked, markForErase } from '../../app/bg/lib/erase-on-start.ts'

const key = (c) => c.repeat(64)
const OLD = key('a'), NEW = key('b'), BOX = key('c')
const move = (o = {}) => rules.makeMove({ from: OLD, to: NEW, box: BOX, fromName: 'Old MacBook', toName: 'Studio', ...o })
const drive = (o = {}) => ({ key: key('d'), kind: 'drive', type: 'autobase', title: 'Recipes', space: null, needsWrite: true, loaded: true, writable: true, have: 10, length: 10, missing: 0, passed: true, ...o })

describe('moving to a new computer: the move record', () => {
  it('needs two different Device keys and a box key', () => {
    expect(() => rules.makeMove({ from: OLD, to: OLD, box: BOX })).toThrow(/itself/)
    expect(() => rules.makeMove({ from: 'x', to: NEW, box: BOX })).toThrow()
    expect(() => rules.makeMove({ from: OLD, to: NEW, box: 'nope' })).toThrow()
    const m = move()
    expect(m).toMatchObject({ type: rules.MOVE_TYPE, state: 'copying', received: null, skipItems: false })
    expect(rules.isMove(m)).toBe(true)
    expect(() => rules.makeMove({ state: 'gone' }, m)).toThrow()
    expect(rules.makeMove({ state: 'retiring' }, m)).toMatchObject({ from: OLD, to: NEW, state: 'retiring', startedAt: m.startedAt })
  })

  it('keeps the paths under the old computer’s key', () => {
    expect(rules.movePath(OLD)).toBe(`/.vault/device-moves/${OLD}/move.json`)
    expect(rules.itemsPath(OLD)).toBe(`/.vault/device-moves/${OLD}/items`)
  })

  it('tells each computer its part, and the new one lets go once the old one is retired', () => {
    const m = move()
    expect(rules.moveFor([m, { junk: 1 }], NEW)).toEqual({ move: m, role: 'to' })
    expect(rules.moveFor([m], OLD)).toEqual({ move: m, role: 'from' })
    expect(rules.moveFor([m], key('e'))).toBe(null)
    const done = rules.makeMove({ state: 'retired' }, m)
    expect(rules.moveFor([done], NEW)).toBe(null)
    // The old one still sees it, to show that it was retired.
    expect(rules.moveFor([done], OLD)?.role).toBe('from')
  })

  it('keeps both computers from being removed by hand while the move runs', () => {
    const m = move()
    expect(rules.moveBlockingRemoval([m], OLD)).toEqual(m)
    expect(rules.moveBlockingRemoval([m], NEW)).toEqual(m)
    expect(rules.moveBlockingRemoval([m], key('e'))).toBe(null)
    expect(rules.moveBlockingRemoval([rules.makeMove({ state: 'retiring' }, m)], OLD)).not.toBe(null)
    expect(rules.moveBlockingRemoval([rules.makeMove({ state: 'retired' }, m)], OLD)).toBe(null)
    expect(rules.moveBlockingRemoval([m], 'nope')).toBe(null)
  })
})

describe('the old computer’s list of drives', () => {
  it('lists each drive once, the Space root over its registry entry, and keeps Personal', () => {
    const root = key('1')
    const list = rules.makeDriveList(OLD, [
      { key: root, kind: 'drive', title: '', writerKey: key('9') },
      { key: root, kind: 'root', title: 'Personal', personal: true },
      { key: key('2'), kind: 'vault', title: 'Vault' },
      { key: 'bad', kind: 'drive' },
      { key: key('3'), kind: 'weird', type: 'hyperdrive', title: 'Old notes' },
    ])
    expect(list.drives.map((d) => d.kind)).toEqual(['vault', 'root', 'drive'])
    const r = list.drives.find((d) => d.key === root)
    expect(r).toMatchObject({ kind: 'root', title: 'Personal', personal: true, writerKey: key('9') })
    expect(list.drives[2]).toMatchObject({ type: 'hyperdrive', kind: 'drive' })
    expect(rules.isDriveList(list, OLD)).toBe(true)
    expect(rules.isDriveList(list, NEW)).toBe(false)
  })
})

describe('copy progress', () => {
  it('says where each drive is', () => {
    expect(rules.driveState(drive({ loaded: false }))).toBe('waiting')
    expect(rules.driveState(drive({ writable: false }))).toBe('asking')
    expect(rules.driveState(drive({ have: 5 }))).toBe('copying')
    expect(rules.driveState(drive({ missing: 1 }))).toBe('copying')
    expect(rules.driveState(drive({ passed: false }))).toBe('copying')
    expect(rules.driveState(drive())).toBe('copied')
    // Someone else's drive: read-only is all it ever was.
    expect(rules.driveState(drive({ needsWrite: false, writable: false }))).toBe('copied')
    // A single-writer drive the old computer edits can't take a second writer: read-only here.
    expect(rules.driveState(drive({ type: 'hyperdrive', writable: false }))).toBe('old-format')
    expect(rules.driveState(drive({ legacy: true, writable: false, have: 1 }))).toBe('copying')
  })

  it('sums it up and never shows 100% before every drive is done', () => {
    const s = rules.summarize([drive(), drive({ have: 9990, length: 10000, passed: false })])
    expect(s).toMatchObject({ drives: 2, done: 1 })
    expect(s.percent).toBe(99)
    expect(rules.summarize([drive(), drive()]).percent).toBe(100)
    expect(rules.summarize([]).percent).toBe(100)
  })
})

describe('what is handed over', () => {
  it('counts and describes it', () => {
    const items = {
      secrets: [{}, {}], passwords: { logins: [{}], never: [] }, passkeys: [], sitedata: [{}, {}, {}],
      settings: { global: { a: 1 }, spaces: { [key('1')]: { b: 1, c: 2 } } }, sendGrants: [],
    }
    const c = rules.countItems(items)
    expect(c).toEqual({ secrets: 2, passwords: 1, passkeys: 0, sitePermissions: 3, settings: 3, sendGrants: 0 })
    expect(rules.describeCounts(c)).toBe('1 password, 2 secrets, 3 site permissions and 3 settings')
    expect(rules.describeCounts(rules.NO_ITEMS)).toBe('nothing to bring')
  })

  it('keeps the settings that belong to this computer', () => {
    const moved = rules.settingsToMove({
      search_engines: [1], ai_runtimes: [], notify_jobs: 1, job_notify_since: 5,
      active_space_id: 3, pinned_tabs: [], vault_key: 'x', 'space_library_ns:abc': 'y', linux_machine: 1,
      remote_update_enabled: 1, device_move_root: 'z', launch_on_startup: 1,
    })
    expect(Object.keys(moved).sort()).toEqual(['ai_runtimes', 'job_notify_since', 'notify_jobs', 'search_engines'])
  })
})

describe('retiring the old computer', () => {
  it('waits for the list, edit rights, the copy, the handover and the old computer', () => {
    const m = move()
    const r = rules.canRetire({ move: m, drives: [drive({ writable: false }), drive({ have: 1 })], oldConnected: false, listed: false })
    expect(r.ok).toBe(false)
    expect(r.waiting.join(' ')).toMatch(/list its drives/)
    expect(r.waiting.join(' ')).toMatch(/edit 1 drive\./)
    expect(r.waiting.join(' ')).toMatch(/Copying 1 drive/)
    expect(r.waiting.join(' ')).toMatch(/hand over/)
    expect(r.waiting.join(' ')).toMatch(/isn’t connected/)
  })

  it('is ready once everything is here, and warns about what stays behind', () => {
    const ready = rules.canRetire({
      move: rules.makeMove({ skipItems: true }, move()),
      drives: [drive(), drive({ type: 'hyperdrive', writable: false })],
      oldConnected: true,
      listed: true,
    })
    expect(ready.ok).toBe(true)
    expect(ready.warnings.join(' ')).toMatch(/1 older drive .* read-only/)
    expect(ready.warnings.join(' ')).toMatch(/stay on it/)
  })

  it('takes off only the old computer’s key, on drives this one edits', () => {
    const list = [
      { key: key('1'), kind: 'vault', type: 'autobase', writerKey: key('7') },
      { key: key('2'), kind: 'root', type: 'autobase', writerKey: key('7') },
      { key: key('3'), kind: 'drive', type: 'autobase', writerKey: key('7') },
      { key: key('4'), kind: 'drive', type: 'hyperdrive', writerKey: key('4') },
      { key: key('5'), kind: 'drive', type: 'autobase', writerKey: null },
      { key: key('6'), kind: 'drive', type: 'autobase', writerKey: NEW },
    ]
    const out = rules.removalsToMake(list, { writable: (k) => k !== key('3'), self: NEW })
    expect(out).toEqual([{ drive: key('2'), writerKey: key('7') }])
  })

  it('moves the old computer’s Jobs and finds its Personal Space', () => {
    expect(rules.jobsToMove([{ id: 'a', device: OLD }, { id: 'b', device: NEW }, { id: 'c' }], OLD)).toEqual(['a'])
    const p = { rootDriveKey: key('1'), originId: 1 }
    expect(rules.personalOf([{ rootDriveKey: key('2') }, p])).toBe(p)
    expect(rules.personalOf([{ ...p, deleted: true }])).toBe(null)
  })
})

describe('sealing the handover', () => {
  it('opens only with the box it was sealed to', () => {
    const box = newBox()
    const msg = Buffer.from(JSON.stringify({ secret: 'hunter2' }))
    const sealed = seal(msg, box.publicKey)
    expect(sealed.includes(Buffer.from('hunter2'))).toBe(false)
    expect(open(sealed, box).toString()).toBe(msg.toString())
    expect(() => open(sealed, newBox())).toThrow()
    const tampered = Buffer.from(sealed)
    tampered[tampered.length - 1] ^= 1
    expect(() => open(tampered, box)).toThrow()
    // Two seals of the same thing differ (a fresh key each time).
    expect(seal(msg, box.publicKey).equals(sealed)).toBe(false)
  })
})

describe('erasing a retired computer’s data on the next start', () => {
  const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'nomad-erase-'))

  it('does nothing without the mark, or with a mark that has the wrong word', () => {
    const dir = tmp()
    fs.writeFileSync(path.join(dir, 'passwords.json'), '{}')
    expect(eraseIfMarked(dir)).toBe(0)
    fs.writeFileSync(path.join(dir, ERASE_MARK), 'please')
    expect(eraseIfMarked(dir)).toBe(0)
    expect(fs.existsSync(path.join(dir, 'passwords.json'))).toBe(true)
  })

  it('deletes everything in the folder, links but never what they point to', () => {
    const dir = tmp()
    const outside = tmp()
    fs.writeFileSync(path.join(outside, 'keep.txt'), 'mine')
    fs.mkdirSync(path.join(dir, 'hyper/cores'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'hyper/cores/x'), crypto.randomBytes(16))
    fs.writeFileSync(path.join(dir, 'settings.db'), 'x')
    fs.symlinkSync(outside, path.join(dir, 'link'))
    markForErase(dir)
    expect(eraseIfMarked(dir)).toBe(3)
    expect(fs.readdirSync(dir)).toEqual([])
    expect(fs.readFileSync(path.join(outside, 'keep.txt'), 'utf8')).toBe('mine')
  })
})
