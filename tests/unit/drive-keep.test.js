import { describe, expect, it } from 'vitest'
import { drivesToOpen, driveKeysIn, isHosted, mayClose, noteOf, openSpaceDrives, IDLE_MS } from '../../app/lib/drive-keep.ts'

const now = Date.parse('2026-12-29T12:00:00Z')
const k = (c) => c.repeat(64)
const plain = noteOf({ title: 'x' }, { writable: true })

describe('which drives stay open', () => {
  it('notes a listing, writer requests and the last invite link', () => {
    const n = noteOf(
      { indexable: 1, title: 'Blog', topics: ['a', 3], keywords: null, collaborative: true },
      { writable: true, invites: [{ expiresAt: '2026-12-30T00:00:00Z' }, { expiresAt: '2027-01-02T00:00:00Z' }, {}] }
    )
    expect(n.listing).toEqual({ title: 'Blog', description: undefined, type: undefined, topics: ['a'], keywords: [] })
    expect(n.collaborative).toBe(true)
    expect(n.invitesUntil).toBe(Date.parse('2027-01-02T00:00:00Z'))
    expect(noteOf(null, { writable: false })).toEqual({ writable: false, listing: null, collaborative: false, invitesUntil: 0, app: null })
    expect(noteOf({ app: { kind: 'game', players: 2 } }, { writable: true }).app).toEqual({ kind: 'game', players: 2, input: 'remote' })
    expect(noteOf({ type: 'nomad.dev/chess', app: { kind: 'game', cover: '/cover.svg' } }, { writable: true })).toMatchObject({ type: 'nomad.dev/chess', app: { cover: '/cover.svg' } })
    for (const cover of ['cover.svg', '/../x.svg', '/a.html', '/a.svg?x']) expect(noteOf({ app: { kind: 'game', cover } }, { writable: true }).app.cover).toBe(undefined)
  })

  it('counts as hosted what others come here for, and only when this computer can edit it', () => {
    expect(isHosted(plain, now)).toBe(false)
    expect(isHosted(noteOf({ indexable: true }, { writable: true }), now)).toBe(true)
    expect(isHosted(noteOf({ collaborative: true }, { writable: true }), now)).toBe(true)
    expect(isHosted(noteOf({ collaborative: true, indexable: true }, { writable: false }), now)).toBe(false)
    expect(isHosted({ ...plain, invitesUntil: now + 1 }, now)).toBe(true)
    expect(isHosted({ ...plain, invitesUntil: now - 1 }, now)).toBe(false)
    expect(isHosted(undefined, now)).toBe(false)
  })

  it('opens the open Space first, then hosted drives, then unknown ones, and leaves the rest', () => {
    const notes = { [k('a')]: plain, [k('b')]: { ...plain, collaborative: true }, [k('c')]: plain }
    expect(drivesToOpen([k('a'), k('d'), k('b'), k('c'), k('c')], { openSpace: new Set([k('c')]), notes, now }))
      .toEqual([k('c'), k('b'), k('d')])
  })

  it('counts a drive another Space lists as that Space’s, not Personal’s', () => {
    const by = new Map([[1, [k('a'), k('b'), k('c')]], [2, [k('b')]], [3, [k('c')]]])
    expect([...openSpaceDrives(by, [1])]).toEqual([k('a')])
    expect([...openSpaceDrives(by, [2])]).toEqual([k('b')])
    expect([...openSpaceDrives(by, [1, 3])]).toEqual([k('a'), k('c')])
    expect([...openSpaceDrives(by, [9])]).toEqual([])
  })

  it('closes only an idle drive nothing needs', () => {
    const idle = { idleMs: IDLE_MS, kept: false, watched: false, shown: false, inOpenSpace: false, hosted: false }
    expect(mayClose(idle)).toBe(true)
    expect(mayClose({ ...idle, idleMs: IDLE_MS - 1 })).toBe(false)
    for (const why of ['kept', 'watched', 'shown', 'inOpenSpace', 'hosted']) expect(mayClose({ ...idle, [why]: true }), why).toBe(false)
  })

  it('reads the drives in page addresses', () => {
    expect([...driveKeysIn([`hyper://${k('a')}/x/`, `hyper://${k('B')}+12/`, `hyper://${k('c')}`, 'hyper://private/', `https://e.com/${k('d')}`, ''])])
      .toEqual([k('a'), k('b'), k('c')])
  })
})
