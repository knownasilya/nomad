// The replication gate for Family-only drives (shared/family-gate.mjs, ADR-0054 §3), against real
// Corestores and Autobase drives: a stranger who knows the key gets no block, a proven connection
// gets everything, a held attach runs after a late proof, turning the switch on cuts a stranger off,
// and a restart remembers the drive's cores before it is opened. A Corestore or Hypercore upgrade
// that moves `replicator.attachTo` fails here.

import { describe, it, expect, beforeAll, afterEach } from 'vitest'
import { createRequire } from 'module'
import { pathToFileURL } from 'url'
import path from 'path'
import os from 'os'
import fs from 'fs'
import { randomBytes } from 'crypto'
import { createFamilyGate } from '../../shared/family-gate.mjs'
import { createFsCore, AUTOBASE_OPTS, makeMetadata, createBlobStore } from '../../shared/fs-core.mjs'

let Corestore, Autobase, Hyperbee, Hyperblobs, SecretStream, Protomux, b4a, crypto
let open, apply

async function loadDep (name) {
  const rq = createRequire(path.join(process.cwd(), 'app', 'package.json'))
  const m = await import(pathToFileURL(rq.resolve(name)).href)
  return m.default ?? m
}

beforeAll(async () => {
  ;[Corestore, Autobase, Hyperbee, Hyperblobs, SecretStream, Protomux, b4a, crypto] = await Promise.all(
    ['corestore', 'autobase', 'hyperbee', 'hyperblobs', '@hyperswarm/secret-stream', 'protomux', 'b4a', 'hypercore-crypto'].map(loadDep)
  )
  ;({ open, apply } = createFsCore({ Hyperbee, b4a }))
})

const dirs = []
const closers = []
afterEach(async () => {
  while (closers.length) await closers.pop()().catch(() => {})
  while (dirs.length) fs.rmSync(dirs.pop(), { recursive: true, force: true })
})

const hex = (b) => b4a.toString(b, 'hex')

async function makeStore () {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'family-gate-'))
  dirs.push(dir)
  const store = new Corestore(dir)
  await store.ready()
  closers.push(() => store.close())
  return { store, dir }
}

function gateOn (store) {
  const gate = createFamilyGate({ b4a, discoveryKey: crypto.discoveryKey })
  gate.install(store)
  return gate
}

// Connect two stores as a swarm would: a Noise stream each way, replicate on both. Returns each
// side's muxer (what the gate and the family link see).
function connect (a, b) {
  const sa = new SecretStream(true)
  const sb = new SecretStream(false)
  sa.rawStream.pipe(sb.rawStream).pipe(sa.rawStream)
  a.replicate(sa)
  b.replicate(sb)
  closers.push(async () => { sa.destroy(); sb.destroy() })
  return { muxA: Protomux.from(sa), muxB: Protomux.from(sb), sa, sb }
}

// Whether `core` gets block `i` within `ms`.
async function gets (core, i, ms = 1500) {
  try {
    await core.get(i, { timeout: ms })
    return true
  } catch {
    return false
  }
}

async function plainCore (store, blocks = ['one', 'two']) {
  const core = store.get({ name: 'x-' + randomBytes(4).toString('hex') })
  await core.ready()
  for (const b of blocks) await core.append(b)
  return core
}

describe('family gate on plain cores', () => {
  it('sends a Family-only core to no stranger, even one that knows the key', async () => {
    const { store: a } = await makeStore()
    const { store: b } = await makeStore()
    const gate = gateOn(a)
    const core = await plainCore(a)
    gate.setFamily(hex(core.key), ['vault'])
    connect(a, b)
    const remote = b.get({ key: core.key })
    await remote.ready()
    expect(await gets(remote, 0)).toBe(false)
    expect(gate.heldCount()).toBeGreaterThan(0)
  })

  it('still sends every other core', async () => {
    const { store: a } = await makeStore()
    const { store: b } = await makeStore()
    const gate = gateOn(a)
    const fam = await plainCore(a)
    const pub = await plainCore(a)
    gate.setFamily(hex(fam.key), ['vault'])
    connect(a, b)
    const remote = b.get({ key: pub.key })
    await remote.ready()
    expect(await gets(remote, 1)).toBe(true)
  })

  it('sends it once the connection proves the drive’s scope, and not for another scope', async () => {
    const { store: a } = await makeStore()
    const { store: b } = await makeStore()
    const gate = gateOn(a)
    const core = await plainCore(a)
    gate.setFamily(hex(core.key), ['vault', 'space:' + 'ab'.repeat(32)])
    const { muxA } = connect(a, b)
    const remote = b.get({ key: core.key })
    await remote.ready()
    expect(await gets(remote, 0, 500)).toBe(false)
    gate.prove(muxA, 'space:' + 'cd'.repeat(32)) // another Space's
    expect(await gets(remote, 0, 500)).toBe(false)
    gate.prove(muxA, 'space:' + 'ab'.repeat(32))
    expect(await gets(remote, 1)).toBe(true)
  })

  it('cuts off a stranger already syncing when the switch goes on', async () => {
    const { store: a } = await makeStore()
    const { store: b } = await makeStore()
    const gate = gateOn(a)
    const core = await plainCore(a)
    connect(a, b)
    const remote = b.get({ key: core.key })
    await remote.ready()
    expect(await gets(remote, 1)).toBe(true)
    gate.setFamily(hex(core.key), ['vault'])
    await new Promise((r) => setTimeout(r, 100))
    await core.append('three')
    expect(await gets(remote, 2, 800)).toBe(false)
  })

  it('lets go when the switch goes off', async () => {
    const { store: a } = await makeStore()
    const { store: b } = await makeStore()
    const gate = gateOn(a)
    const core = await plainCore(a)
    gate.setFamily(hex(core.key), ['vault'])
    connect(a, b)
    const remote = b.get({ key: core.key })
    await remote.ready()
    expect(await gets(remote, 0, 500)).toBe(false)
    gate.setFamily(hex(core.key), null)
    expect(await gets(remote, 1)).toBe(true)
  })

  it('loses the drive with the scope', async () => {
    const { store: a } = await makeStore()
    const { store: b } = await makeStore()
    const gate = gateOn(a)
    const core = await plainCore(a)
    gate.setFamily(hex(core.key), ['vault'])
    const { muxA } = connect(a, b)
    gate.prove(muxA, 'vault')
    const remote = b.get({ key: core.key })
    await remote.ready()
    expect(await gets(remote, 1)).toBe(true)
    gate.unprove(muxA, 'vault')
    await new Promise((r) => setTimeout(r, 100))
    await core.append('three')
    expect(await gets(remote, 2, 800)).toBe(false)
  })
})

describe('family gate on an Autobase drive', () => {
  async function makeDrive (store, gate) {
    let key = null
    const tracked = gate.trackStore(() => key, store.namespace(randomBytes(32)))
    const base = new Autobase(tracked, null, { open, apply, ...AUTOBASE_OPTS })
    await base.ready()
    key = hex(base.key)
    tracked.flushFamilyCores()
    const blobs = new Hyperblobs(tracked.get({ name: 'blobs' }))
    await blobs.ready()
    const { putBlob } = createBlobStore({ Hyperblobs, b4a })
    const blob = await putBlob(blobs, b4a.from('secret bytes'))
    await base.append({ op: 'put', path: '/secret.txt', metadata: makeMetadata({ mtime: 1, ctime: 1 }), blob })
    await base.append({ op: 'put', path: '/index.json', metadata: makeMetadata({ mtime: 1, ctime: 1 }), value: b4a.toString(b4a.from('{"title":"Home"}'), 'base64') })
    await base.update()
    closers.push(() => base.close())
    return { base, key, blobs, blob }
  }

  it('knows every core the drive opened: bootstrap, system, view and blobs', async () => {
    const { store: a } = await makeStore()
    const gate = gateOn(a)
    const { base, key, blobs } = await makeDrive(a, gate)
    await new Promise((r) => setTimeout(r, 50))
    const cores = new Set(gate.coresOf(key))
    expect(cores.has(hex(base.local.discoveryKey))).toBe(true)
    expect(cores.has(hex(base.core.discoveryKey))).toBe(true) // the system view
    expect(cores.has(hex(base.view.core.discoveryKey))).toBe(true) // the Hyperbee view
    expect(cores.has(hex(blobs.core.discoveryKey))).toBe(true)
  })

  it('gives a stranger with the drive key nothing, and family the files', async () => {
    const { store: a } = await makeStore()
    const { store: b } = await makeStore()
    const gate = gateOn(a)
    const { key, base, blobs } = await makeDrive(a, gate)
    gate.setFamily(key, ['vault'])
    const { muxA } = connect(a, b)

    // Asked for directly by key: the bootstrap, the system view, the Hyperbee view, the blobs.
    for (const k of [base.key, base.core.key, base.view.core.key, blobs.core.key]) {
      const raw = b.get({ key: k })
      await raw.ready()
      expect(await gets(raw, 0, 400)).toBe(false)
    }

    const remote = new Autobase(b.namespace('r'), b4a.from(key, 'hex'), { open, apply, ...AUTOBASE_OPTS })
    closers.push(() => remote.close())
    await remote.ready()
    const late = Promise.race([remote.update().then(() => remote.view.get('/index.json')), new Promise((r) => setTimeout(() => r('timeout'), 1500))])
    const first = await late
    expect(first === 'timeout' || first === null).toBe(true)

    gate.prove(muxA, 'vault')
    const end = Date.now() + 5000
    let node = null
    while (!node && Date.now() < end) {
      await remote.update().catch(() => {})
      node = await remote.view.get('/index.json').catch(() => null)
      if (!node) await new Promise((r) => setTimeout(r, 50))
    }
    expect(node).toBeTruthy()
  })

  it('remembers the drive’s cores across a restart, before the drive opens', async () => {
    const { store: a, dir } = await makeStore()
    const gate = gateOn(a)
    const { key, base, blobs } = await makeDrive(a, gate)
    gate.setFamily(key, ['vault'])
    const saved = gate.snapshot()
    expect(saved[key].scopes).toEqual(['vault'])
    const blobKey = blobs.core.key
    await blobs.close()
    await base.close()
    await a.close()

    const a2 = new Corestore(dir)
    await a2.ready()
    closers.push(() => a2.close())
    const gate2 = gateOn(a2)
    gate2.restore(saved)
    const { store: b } = await makeStore()
    connect(a2, b)
    // The stranger asks for the blobs core by key; the drive isn't open on a2.
    const remote = b.get({ key: blobKey })
    await remote.ready()
    expect(await gets(remote, 0, 1000)).toBe(false)
  })
})
