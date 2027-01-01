// Streaming a file out of a drive (ADR-0018), over real Corestores: streamBlobBlocks in
// shared/fs-core.mjs (the same bytes as a buffered read, a bounded window of blocks asked of the
// swarm, and a stop that stops the download), and the phone's drive gateway answering a <video>'s
// Range requests with it (mobile/backend/lib/http-gateway.mjs).
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createRequire } from 'module'
import nodeHttp from 'node:http'
import path from 'path'
import os from 'os'
import fs from 'fs'
import { createBlobStore, createContentReader, streamBlobBlocks, READAHEAD_BLOCKS } from '../../shared/fs-core.mjs'
import { rangeResponse } from '../../shared/byte-range.mjs'
import DriveManager from '../../mobile/backend/lib/drive-manager.mjs'
import { HttpGateway } from '../../mobile/backend/lib/http-gateway.mjs'
import { DRIVE_AUTOBASE, DRIVE_HYPERDRIVE } from '../../mobile/rpc-commands.mjs'

// The phone's http is bare-http1, which only loads in Bare; node:http has the same shape.
vi.mock('../../mobile/node_modules/bare-http1/index.js', async () => ({ default: (await import('node:http')).default }))

const rq = createRequire(path.join(process.cwd(), 'mobile', 'package.json'))
const Corestore = rq('corestore')
const Hyperblobs = rq('hyperblobs')
const Hyperdrive = rq('hyperdrive')
const b4a = rq('b4a')

const dirs = []
const makeStore = async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nomad-stream-'))
  dirs.push(dir)
  const store = new Corestore(dir)
  await store.ready()
  return store
}
afterAll(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }) })

// A swarm that never connects: the gateway's drives are local.
const offline = () => ({ connections: new Set(), on () {}, join: () => ({ flushed: async () => {}, destroy () {} }), flush: async () => {}, destroy: async () => {} })

const BLOCK = 64 * 1024
const bytesOf = (n) => { const b = Buffer.alloc(n); for (let i = 0; i < n; i++) b[i] = (i * 31 + (i >> 8)) & 255; return b }
const collect = async (chunks) => { const out = []; for await (const c of chunks) out.push(c); return Buffer.concat(out) }
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

describe('streamBlobBlocks', () => {
  const blobStore = createBlobStore({ Hyperblobs, b4a })
  const reader = createContentReader({ Hyperblobs, b4a })
  const film = bytesOf(BLOCK * 300 + 777) // about 19 MB: more than two windows
  let a, b, pointer, unlink

  beforeAll(async () => {
    a = await makeStore()
    b = await makeStore()
    const core = a.get({ name: 'blobs' })
    await core.ready()
    await blobStore.putBlob(core, bytesOf(1000)) // the film doesn't start at the core's first byte
    pointer = await blobStore.putBlob(core, film)
    const s1 = a.replicate(true)
    const s2 = b.replicate(false)
    s1.pipe(s2).pipe(s1)
    for (const s of [s1, s2]) s.on('error', () => {})
    unlink = () => { s1.destroy(); s2.destroy() }
  }, 60000)
  afterAll(async () => { unlink(); await a.close(); await b.close() })

  it('gives the bytes a buffered read gives, for any range', async () => {
    const record = { blob: pointer, value: null, metadata: {} }
    for (const [start, end] of [[0, 0], [0, 99], [BLOCK - 5, BLOCK + 5], [BLOCK, 2 * BLOCK - 1], [film.length - 10, film.length - 1]]) {
      const got = await collect(await reader.openContentStream(record, { store: a, start, end }))
      expect(got.equals(film.subarray(start, end + 1))).toBe(true)
      expect(got.equals(await reader.readContent(record, { store: a, range: { start, length: end - start + 1 } }))).toBe(true)
    }
    expect((await collect(await reader.openContentStream(record, { store: a }))).equals(film)).toBe(true)
  })

  it('asks the swarm for a window ahead of the reader, not the whole film', async () => {
    const core = b.get({ key: b4a.from(pointer.core, 'hex') })
    await core.ready()
    await core.update({ wait: true })
    const have = async () => { let n = 0; for (let i = pointer.blockOffset; i < pointer.blockOffset + pointer.blockLength; i++) if (await core.has(i)) n++; return n }

    const stream = await reader.openContentStream({ blob: pointer, value: null }, { store: b })
    const it = stream[Symbol.asyncIterator]()
    expect((await it.next()).value.length).toBe(BLOCK)
    await wait(1500) // a paused player: the window fills, and no more comes
    const paused = await have()
    expect(paused).toBeGreaterThan(READAHEAD_BLOCKS / 2)
    expect(paused).toBeLessThanOrEqual(READAHEAD_BLOCKS + 2)

    stream.destroy()
    expect((await it.next()).done).toBe(true)
    await wait(300)
    expect(await have()).toBe(paused)

    // Reading on to the end still gets it all.
    expect((await collect(await reader.openContentStream({ blob: pointer, value: null }, { store: b }))).equals(film)).toBe(true)
    await core.close()
  }, 60000)

  it('closes its core session however it ends', async () => {
    const core = a.get({ key: b4a.from(pointer.core, 'hex') })
    await core.ready()
    const session = () => core.session()
    const read = session()
    await collect(streamBlobBlocks(read, pointer, { start: 0, end: 10 }))
    expect(read.closed || read.closing).toBeTruthy()
    const left = session()
    for await (const _ of streamBlobBlocks(left, pointer)) break
    expect(left.closed || left.closing).toBeTruthy()
    const never = session()
    await streamBlobBlocks(never, pointer)[Symbol.asyncIterator]().return()
    expect(never.closed || never.closing).toBeTruthy()
    await core.close()
  })

  it('gives up on a block nobody has', async () => {
    const c = await makeStore()
    const stream = await reader.openContentStream({ blob: pointer, value: null }, { store: c, timeout: 200 })
    await expect(collect(stream)).rejects.toThrow()
    await c.close()
  })

  it('streams an inline record and an empty file', async () => {
    const record = { blob: null, value: Buffer.from('hello there').toString('base64') }
    expect((await collect(await reader.openContentStream(record, { start: 6, end: 10 }))).toString()).toBe('there')
    expect((await collect(await reader.openContentStream({ blob: null, value: null }))).length).toBe(0)
  })
})

describe('rangeResponse', () => {
  it('says what part goes', () => {
    expect(rangeResponse(null, 10)).toMatchObject({ status: 200, start: 0, end: 9, headers: { 'Content-Length': '10', 'Accept-Ranges': 'bytes' } })
    expect(rangeResponse({ start: 2, end: 4 }, 10)).toMatchObject({ status: 206, headers: { 'Content-Length': '3', 'Content-Range': 'bytes 2-4/10' } })
    expect(rangeResponse('unsatisfiable', 10)).toMatchObject({ status: 416, headers: { 'Content-Range': 'bytes */10' } })
  })
})

describe.each([['Autobase', DRIVE_AUTOBASE], ['Hyperdrive', DRIVE_HYPERDRIVE]])('the phone’s drive gateway, an %s drive', (_, type) => {
  const film = bytesOf(BLOCK * 5 + 321)
  let store, manager, gateway, url
  const overlay = { staged: null, async read (_key, p) { return this.staged?.[p] ? { override: true, buf: this.staged[p] } : null } }

  beforeAll(async () => {
    store = await makeStore()
    manager = new DriveManager(store, overlay, { swarm: offline() })
    const d = await manager.createDrive(type, { title: 'Films' })
    const files = { '/film.mp4': film, '/notes.md': b4a.from('# Notes'), '/index.html': b4a.from('<h1>hi</h1>') }
    for (const [p, buf] of Object.entries(files)) await manager.writeFile(type, b4a.from(d.key, 'hex'), d.ns, p, buf)
    gateway = new HttpGateway(manager)
    url = (await gateway.urlFor(type, d.key)).replace(/\/$/, '')
  }, 60000)
  afterAll(async () => { gateway.close(); await manager.close().catch(() => {}); await store.close().catch(() => {}) })

  const get = (p, headers = {}, method = 'GET') => new Promise((resolve, reject) => {
    const req = nodeHttp.request(url + p, { method, headers }, (res) => {
      const out = []
      res.on('data', (c) => out.push(c))
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(out) }))
      res.on('error', reject)
    })
    req.on('error', reject)
    req.end()
  })

  it('answers a Range with that part', async () => {
    const res = await get('/film.mp4', { range: `bytes=${BLOCK - 3}-${BLOCK + 6}` })
    expect(res.status).toBe(206)
    expect(res.headers['content-range']).toBe(`bytes ${BLOCK - 3}-${BLOCK + 6}/${film.length}`)
    expect(res.headers['content-type']).toBe('video/mp4')
    expect(res.body.equals(film.subarray(BLOCK - 3, BLOCK + 7))).toBe(true)
  })

  it('answers the whole file, its length to HEAD, and 416 past the end', async () => {
    const whole = await get('/film.mp4')
    expect(whole.status).toBe(200)
    expect(whole.body.equals(film)).toBe(true)
    const head = await get('/film.mp4', {}, 'HEAD')
    expect([head.status, head.headers['content-length'], head.headers['accept-ranges'], head.body.length]).toEqual([200, String(film.length), 'bytes', 0])
    expect((await get('/film.mp4', { range: `bytes=${film.length}-` })).status).toBe(416)
  })

  it('still renders Markdown, and shows what a Draft stages', async () => {
    expect((await get('/notes.md', { accept: 'text/html' })).body.toString()).toMatch(/<h1[^>]*>Notes/)
    expect((await get('/missing.js')).status).toBe(404)
    overlay.staged = { '/index.html': b4a.from('<h1>draft</h1>') }
    expect((await get('/index.html')).body.toString()).toBe('<h1>draft</h1>')
    overlay.staged = null
    expect((await get('/index.html')).body.toString()).toBe('<h1>hi</h1>')
  })
})
