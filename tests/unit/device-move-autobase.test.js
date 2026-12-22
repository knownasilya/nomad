// A takeover (ADR-0061) on real Corestores and Autobase drives: the old computer made the drive, the
// new one is added as a writer, copies everything, then takes the old one's writer key off. After
// that the new computer is the only indexer, its writes are indexed with the old one gone, and a
// newcomer that meets only the new computer reads every file, the old computer's blobs too. An
// Autobase upgrade that stops allowing the bootstrap writer to be removed fails here.

import { describe, it, expect, beforeAll, afterEach } from 'vitest'
import { createRequire } from 'module'
import { pathToFileURL } from 'url'
import path from 'path'
import os from 'os'
import fs from 'fs'
import { randomBytes } from 'crypto'
import { createFsCore, AUTOBASE_OPTS, makeMetadata, createBlobStore, createContentReader } from '../../shared/fs-core.mjs'

let Corestore, Autobase, Hyperbee, Hyperblobs, SecretStream, b4a
let open, apply, putBlob, readContent

async function loadDep (name) {
  const rq = createRequire(path.join(process.cwd(), 'app', 'package.json'))
  const m = await import(pathToFileURL(rq.resolve(name)).href)
  return m.default ?? m
}

beforeAll(async () => {
  ;[Corestore, Autobase, Hyperbee, Hyperblobs, SecretStream, b4a] = await Promise.all(
    ['corestore', 'autobase', 'hyperbee', 'hyperblobs', '@hyperswarm/secret-stream', 'b4a'].map(loadDep)
  )
  ;({ open, apply } = createFsCore({ Hyperbee, b4a }))
  ;({ putBlob } = createBlobStore({ Hyperblobs, b4a }))
  const reader = createContentReader({ b4a, Hyperblobs })
  readContent = reader.readContent || reader.read || reader
})

const dirs = []
const closers = []
afterEach(async () => {
  while (closers.length) await closers.pop()().catch(() => {})
  while (dirs.length) fs.rmSync(dirs.pop(), { recursive: true, force: true })
})

const hex = (b) => b4a.toString(b, 'hex')
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
async function until (fn, ms = 15000, label = '') {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await fn()) return true
    await wait(100)
  }
  throw new Error('timed out ' + label)
}

async function makeStore () {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'device-move-'))
  dirs.push(dir)
  const store = new Corestore(dir)
  await store.ready()
  closers.push(() => store.close())
  return store
}

function connect (a, b) {
  const sa = new SecretStream(true)
  const sb = new SecretStream(false)
  sa.rawStream.pipe(sb.rawStream).pipe(sa.rawStream)
  a.replicate(sa)
  b.replicate(sb)
  const cut = () => { sa.destroy(); sb.destroy() }
  closers.push(async () => cut())
  return cut
}

async function openBase (store, key = null) {
  const base = new Autobase(store.namespace(randomBytes(32)), key, { open, apply, ...AUTOBASE_OPTS })
  await base.ready()
  closers.push(() => base.close())
  return base
}

async function putText (store, base, p, text) {
  const blobs = new Hyperblobs(store.get({ name: 'blobs-' + hex(base.local.key).slice(0, 8) }))
  await blobs.ready()
  const blob = await putBlob(blobs, b4a.from(text))
  await base.append({ op: 'put', path: p, metadata: makeMetadata({ mtime: 1, ctime: 1 }), blob })
  await base.update()
  return blobs
}

async function readText (store, base, p) {
  await base.update()
  const node = await base.view.get(p)
  if (!node) return null
  const ptr = node.value.blob
  const core = store.get({ key: b4a.from(ptr.core, 'hex') })
  await core.ready()
  const blobs = new Hyperblobs(core)
  const buf = await blobs.get(ptr, { timeout: 5000 })
  return buf ? b4a.toString(buf) : null
}

describe('a takeover on a real Autobase drive', () => {
  it('leaves the new computer the only indexer, and a newcomer reads everything from it', async () => {
    const oldStore = await makeStore()
    const newStore = await makeStore()
    const oldBase = await openBase(oldStore)
    const oldBlobs = await putText(oldStore, oldBase, '/old.txt', 'made on the old computer')

    const newBase = await openBase(newStore, oldBase.key)
    const cutOld = connect(oldStore, newStore)
    await oldBase.append({ addWriter: hex(newBase.local.key) })
    await oldBase.update()
    await until(async () => { await newBase.update(); return newBase.writable }, 15000, 'writable')
    await putText(newStore, newBase, '/new.txt', 'made on the new computer')

    // Copy everything: the old computer's blob core, in full.
    const copy = newStore.get({ key: oldBlobs.core.key })
    await copy.ready()
    await copy.update({ wait: true })
    await copy.download({ start: 0, end: copy.length }).done()
    expect(await readText(newStore, newBase, '/old.txt')).toBe('made on the old computer')

    // Take the old computer's key off. The old one is online, so the removal is indexed.
    await newBase.append({ removeWriter: hex(oldBase.local.key) })
    await newBase.update()
    await until(async () => {
      await newBase.update()
      return newBase.linearizer.indexers.length === 1 && b4a.equals(newBase.linearizer.indexers[0].core.key, newBase.local.key)
    }, 15000, 'indexer')

    // The old computer goes away for good.
    cutOld()
    await oldBase.close()

    // The new computer alone still gets its writes indexed.
    const before = newBase.view.core.signedLength
    await putText(newStore, newBase, '/after.txt', 'after the move')
    await until(async () => { await newBase.update(); return newBase.view.core.signedLength > before }, 15000, 'signed')

    // A newcomer that meets only the new computer reads every file.
    const otherStore = await makeStore()
    const other = await openBase(otherStore, oldBase.key)
    connect(newStore, otherStore)
    await until(async () => { await other.update(); return !!(await other.view.get('/after.txt')) }, 15000, 'other')
    expect(await readText(otherStore, other, '/old.txt')).toBe('made on the old computer')
    expect(await readText(otherStore, other, '/new.txt')).toBe('made on the new computer')
    expect(await readText(otherStore, other, '/after.txt')).toBe('after the move')
  }, 60000)

  it('waits for the old computer to be online before the removal holds', async () => {
    const oldStore = await makeStore()
    const newStore = await makeStore()
    const oldBase = await openBase(oldStore)
    await putText(oldStore, oldBase, '/old.txt', 'old')
    const newBase = await openBase(newStore, oldBase.key)
    const cut = connect(oldStore, newStore)
    await oldBase.append({ addWriter: hex(newBase.local.key) })
    await oldBase.update()
    await until(async () => { await newBase.update(); return newBase.writable }, 15000, 'writable')
    await until(async () => { await newBase.update(); return newBase.linearizer.indexers.length === 2 }, 15000, 'two')

    cut()
    await newBase.append({ removeWriter: hex(oldBase.local.key) })
    await newBase.update()
    await wait(1500)
    await newBase.update()
    expect(newBase.linearizer.indexers.length).toBe(2) // two indexers: the old one must sign too

    connect(oldStore, newStore)
    await until(async () => { await newBase.update(); return newBase.linearizer.indexers.length === 1 }, 15000, 'one')
  }, 60000)
})
