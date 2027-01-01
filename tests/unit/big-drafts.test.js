// A big file in a Draft (ADR-0012, ADR-0018) on the phone's real DriveManager: a file of its own in the Vault,
// streamed into the drive when the Draft is published. Desktop (app/bg/hyper/drafts.js) writes the
// same records.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createRequire } from 'module'
import fs from 'fs'
import os from 'os'
import path from 'path'
import DriveManager from '../../mobile/backend/lib/drive-manager.mjs'
import * as drafts from '../../mobile/backend/lib/drafts.mjs'
import { MAX_INLINE_STAGED_BYTES } from '../../shared/draft-rules.mjs'

const rq = createRequire(path.join(process.cwd(), 'mobile', 'package.json'))
const Corestore = rq('corestore')
const b4a = rq('b4a')
const TYPE = 'autobase'
const offline = () => ({ connections: new Set(), on () {}, join: () => ({ flushed: async () => {}, destroy () {} }), flush: async () => {}, destroy: async () => {} })

describe('a big file in a Draft', () => {
  let dir, store, manager, vault, key, hex, ns, drive, preview
  const big = Buffer.alloc(MAX_INLINE_STAGED_BYTES + 100_000, 7)
  big.write('start')

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'big-drafts-'))
    store = new Corestore(dir)
    preview = true
    manager = new DriveManager(store, { read: async (k, p) => (preview ? drafts.stagedContent(vault, k, p) : { override: false }) }, { swarm: offline() })
    const v = await manager.createDrive(TYPE, { title: 'Vault' })
    vault = (await manager.open(TYPE, b4a.from(v.key, 'hex'), () => {}, v.ns)).drive
    const d = await manager.createDrive(TYPE, { title: 'Films' })
    hex = d.key
    ns = d.ns
    key = b4a.from(hex, 'hex')
    drive = (await manager.open(TYPE, key, () => {}, ns)).drive
  })
  afterEach(async () => {
    await manager.close().catch(() => {})
    await store.close().catch(() => {})
    fs.rmSync(dir, { recursive: true, force: true })
  })

  const blobsInVault = async () => {
    const out = []
    for await (const n of vault.view.createReadStream({ gte: `/.drafts/${hex}/blobs/`, lt: `/.drafts/${hex}/blobs0` })) out.push(n.value.blob)
    return out
  }
  const held = async (p) => {
    const core = store.get({ key: b4a.from(p.core, 'hex') })
    await core.ready()
    const has = await core.has(p.blockOffset)
    await core.close()
    return has
  }
  async function * pieces () { for (let i = 0; i < big.length; i += 1_000_000) yield big.subarray(i, i + 1_000_000) }

  it('previews as a stream, publishes the same bytes, and frees the staged copy', async () => {
    await drafts.stagePutFrom(vault, manager, hex, '/film.mp4', pieces(), big.length)
    const [pointer] = await blobsInVault()
    expect(await held(pointer)).toBe(true)
    expect(b4a.equals(await drafts.readMergedBytes(vault, manager, hex, '/film.mp4'), big)).toBe(true)

    const file = await manager.openFile(TYPE, key, '/film.mp4', ns)
    expect(file).toMatchObject({ size: big.length, mime: 'video/mp4' })
    const part = []
    for await (const c of await file.stream(0, 4)) part.push(c)
    expect(Buffer.concat(part).toString()).toBe('start')
    preview = false
    expect(await manager.openFile(TYPE, key, '/film.mp4', ns)).toBe(null) // not live

    expect(await drafts.publish(vault, manager, { [hex]: ns }, hex)).toMatchObject({ published: ['/film.mp4'] })
    expect(b4a.equals(await manager.readFileOf(drive, '/film.mp4'), big)).toBe(true)
    expect(await drafts.listDraft(vault, hex)).toEqual([])
    expect(await blobsInVault()).toEqual([])
    expect(await held(pointer)).toBe(false)
  }, 30000)

  it('keeps one copy when it is staged again, and none once discarded, deleted or made small', async () => {
    const stage = () => drafts.stagePut(vault, manager, hex, '/film.mp4', big)
    await stage()
    await stage()
    expect(await blobsInVault()).toHaveLength(1)
    await drafts.stagePut(vault, manager, hex, '/film.mp4', b4a.from('small'))
    expect(await blobsInVault()).toEqual([])
    expect(await drafts.readMerged(vault, manager, hex, '/film.mp4')).toBe('small')
    await stage()
    await drafts.stageDel(vault, manager, hex, '/film.mp4')
    expect(await blobsInVault()).toEqual([])
    await stage()
    await drafts.discard(vault, manager, hex)
    expect(await blobsInVault()).toEqual([])
  }, 30000)

  it('publishes nothing while a big file hasn’t arrived', async () => {
    await drafts.stagePut(vault, manager, hex, '/a.txt', b4a.from('a'))
    await drafts.stagePut(vault, manager, hex, '/film.mp4', big)
    for await (const n of vault.view.createReadStream({ gte: `/.drafts/${hex}/blobs/`, lt: `/.drafts/${hex}/blobs0` })) await vault.append({ op: 'del', path: n.key })
    await expect(drafts.publish(vault, manager, { [hex]: ns }, hex)).rejects.toThrow(/film.mp4 hasn’t arrived/)
    expect(await manager.readFileOf(drive, '/a.txt')).toBe(null)
    expect(await drafts.listDraft(vault, hex)).toHaveLength(2)
  }, 30000)
})
