// A Space's pinned tabs reach its pin list only once desktop trusts what it read (pinsReadable in
// shared/pins.mjs). An empty view that this Device can write must be a drive nobody has written,
// never one still syncing: this checks that on real Autobase drives with the Drive reducer, the
// way app/bg/hyper/autobases.ts makes and joins them.
import { describe, it, expect, beforeAll, afterEach } from 'vitest'
import { createRequire } from 'module'
import { pathToFileURL } from 'url'
import path from 'path'
import os from 'os'
import fs from 'fs'
import { randomBytes } from 'crypto'
import { createFsCore, AUTOBASE_OPTS, makeMetadata } from '../../shared/fs-core.mjs'
import { pinsReadable, PINS_PATH } from '../../shared/pins.mjs'

let Corestore, Autobase, Hyperbee, b4a
let open, apply

async function loadDep (name) {
  const rq = createRequire(path.join(process.cwd(), 'app', 'package.json'))
  const m = await import(pathToFileURL(rq.resolve(name)).href)
  return m.default ?? m
}

beforeAll(async () => {
  ;[Corestore, Autobase, Hyperbee, b4a] = await Promise.all(['corestore', 'autobase', 'hyperbee', 'b4a'].map(loadDep))
  ;({ open, apply } = createFsCore({ Hyperbee, b4a }))
})

const dirs = []
const closers = []
afterEach(async () => {
  while (closers.length) await closers.pop()().catch(() => {})
  while (dirs.length) fs.rmSync(dirs.pop(), { recursive: true, force: true })
})

async function makeStore () {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'space-pins-'))
  dirs.push(dir)
  const store = new Corestore(dir)
  await store.ready()
  closers.push(() => store.close())
  return store
}

const viewEmpty = (base) => !base.view || !base.view.core || base.view.core.length === 0
const meta = makeMetadata({ mtime: 1, ctime: 1 })
const inline = (s) => b4a.toString(b4a.from(s), 'base64')

function connect (a, b) {
  const sa = a.replicate(true)
  const sb = b.replicate(false)
  sa.pipe(sb).pipe(sa)
  closers.push(async () => { sa.destroy(); sb.destroy() })
}

async function until (fn, ms = 8000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await fn()) return true
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return false
}

describe('an empty Space drive', () => {
  it('is writable and empty on the Device that made it, until something is written', async () => {
    const store = await makeStore()
    // As createCollaborativeDrive makes a Space's Root Drive: no index.json, nothing written.
    const base = new Autobase(store.namespace(randomBytes(32)), null, { open, apply, ...AUTOBASE_OPTS })
    closers.push(() => base.close())
    await base.ready()
    expect(base.writable).toBe(true)
    expect(viewEmpty(base)).toBe(true)
    expect(pinsReadable({ viewEmpty: viewEmpty(base), writable: base.writable })).toBe(true)

    await base.append({ op: 'put', path: PINS_PATH, metadata: meta, value: inline('["https://example.com/"]') })
    await base.update()
    expect(viewEmpty(base)).toBe(false)
  })

  it('is never writable and empty on another Device: being added writes a record first', async () => {
    const a = await makeStore()
    const b = await makeStore()
    const owner = new Autobase(a.namespace(randomBytes(32)), null, { open, apply, ...AUTOBASE_OPTS })
    closers.push(() => owner.close())
    await owner.ready()

    const other = new Autobase(b.namespace(randomBytes(32)), owner.key, { open, apply, ...AUTOBASE_OPTS })
    closers.push(() => other.close())
    await other.ready()
    // Not synced and not a writer: empty, so its pins are not trusted (pinned tabs stay as they are).
    expect(other.writable).toBe(false)
    expect(pinsReadable({ viewEmpty: viewEmpty(other), writable: other.writable })).toBe(false)

    connect(a, b)
    await owner.append({ addWriter: b4a.toString(other.local.key, 'hex') })
    await owner.update()
    expect(await until(async () => { await other.update().catch(() => {}); return other.writable })).toBe(true)
    // By the time it can write, its view holds the writer record the reducer wrote.
    expect(viewEmpty(other)).toBe(false)
  })
})
