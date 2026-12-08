// nomad.objects on the phone (mobile/backend/lib/objects.mjs, ADR-0052 amendment 2): the phone runs
// desktop's object with the same shared files and its own QuickJS build (the WebAssembly inlined,
// mobile/backend/lib/objects-quickjs.mjs). One side here is the phone; the other is a computer built
// the way app/bg/objects/index.ts builds it (desktop's sandbox, runtime and channel), over real
// Autobases replicating on a corestore stream pair.
//
// Deps load from app/node_modules (the repo root has none, see fs-core.mjs header). The phone's
// QuickJS loads from mobile/node_modules, as its bundle does.

import { describe, it, expect, beforeAll } from 'vitest'
import { createRequire } from 'module'
import { pathToFileURL } from 'url'
import { EventEmitter } from 'events'
import { createHash, randomBytes } from 'crypto'
import path from 'path'
import os from 'os'
import fs from 'fs'
import { createFsCore, AUTOBASE_OPTS } from '../../shared/fs-core.mjs'
import * as O from '../../shared/objects.mjs'
import { sandboxFactory } from '../../shared/objects-sandbox.mjs'
import { createSandbox as desktopSandbox } from '../../app/bg/objects/sandbox.ts'
import { createObject } from '../../app/bg/objects/runtime.ts'
import { createObjectChannel } from '../../app/bg/objects/channel.ts'
import { quickjs as phoneQuickJS } from '../../mobile/backend/lib/objects-quickjs.mjs'
import { createPhoneObjects } from '../../mobile/backend/lib/objects.mjs'
import { backendObjectCall, callId, changeScript, resultScript, tabsForDrive, NOT_A_DRIVE } from '../../mobile/lib/objectsBridge.ts'
import { OBJECTS_SHIM } from '../../mobile/lib/types.ts'

let Autobase, Hyperbee, Corestore, Protomux, c, b4a, hcrypto
let open, apply
const phoneSandbox = sandboxFactory(phoneQuickJS)

async function loadAppDep (name) {
  const rq = createRequire(path.join(process.cwd(), 'app', 'package.json'))
  const m = await import(pathToFileURL(rq.resolve(name)).href)
  return m.default ?? m
}

beforeAll(async () => {
  ;[Autobase, Hyperbee, Corestore, Protomux, c, b4a, hcrypto] = await Promise.all(
    ['autobase', 'hyperbee', 'corestore', 'protomux', 'compact-encoding', 'b4a', 'hypercore-crypto'].map(loadAppDep)
  )
  ;({ open, apply } = createFsCore({ Hyperbee, b4a }))
})

async function until (fn, ms = 15000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await fn()) return
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error('timed out')
}

const hex = (b) => b4a.toString(b, 'hex')
const swarmOf = (conn) => Object.assign(new EventEmitter(), { connections: new Set([conn]) })
const inline = (text) => b4a.toString(b4a.from(text), 'base64')
const putInline = (base, p, text) => base.append({ op: 'put', path: p, metadata: { mtime: 0, ctime: 0 }, value: inline(text) }).then(() => base.update())
const readInline = async (base, p) => {
  const node = await base.view.get(p)
  return node?.value?.value ? b4a.from(node.value.value, 'base64') : null
}

const ORDERS = `
export default {
  initial: { open: true, orders: [], next: 1 },
  actions: {
    order (s, a, ctx) {
      if (!s.open) throw new Error('The bakery is closed')
      if (!a || !a.item) throw new Error('Order something')
      s.orders.push({ n: s.next++, item: a.item, staff: ctx.writer, at: Date.now() })
    },
    close (s, a, ctx) {
      if (!ctx.writer) throw new Error('Only staff can close')
      s.open = false
    }
  },
  view (s, ctx) { return { ...s, staff: ctx.writer } }
}`

// A computer's object, built the way app/bg/objects/index.ts builds it.
function desktopIo (base, store) {
  return {
    readCode: async () => {
      const buf = await readInline(base, '/objects/orders.js')
      return buf ? b4a.toString(buf) : null
    },
    async listMessages () {
      const out = []
      for await (const node of base.view.createReadStream({ gte: '/.objects/orders/', lt: '/.objects/orders/\xff' })) {
        if (node.value?.value) out.push({ path: node.key, text: b4a.toString(b4a.from(node.value.value, 'base64')) })
      }
      return out
    },
    put: (p, text) => putInline(base, p, text),
    writerKey: () => (base.writable ? hex(base.local.key) : null),
    sign: (text) => hex(hcrypto.sign(b4a.from(text), base.local.keyPair.secretKey)),
    async verify (m) {
      const key = b4a.from(m.writer, 'hex')
      if (!b4a.equals(key, base.key) && !(await base.system.get(key))) return false
      const core = store.get({ key })
      await core.ready()
      while (!core.manifest) await new Promise((r) => setTimeout(r, 10))
      const signer = core.manifest.signers[0].publicKey
      await core.close()
      return hcrypto.verify(b4a.from(O.signedText(m)), b4a.from(m.sig, 'hex'), signer)
    },
    onUpdate (fn) {
      base.on('update', fn)
      return () => base.removeListener('update', fn)
    }
  }
}

function makeComputer (base, store, swarm) {
  const io = desktopIo(base, store)
  let object = null
  const channel = createObjectChannel({
    driveKey: hex(base.key),
    name: 'orders',
    swarm,
    store,
    base: () => base,
    myWriterKey: io.writerKey,
    onCall: (action, args) => object.call(action, args, { relayed: true }),
    onPeersChanged: () => object && object.hostChanged()
  })
  object = createObject({ name: 'orders', io, createSandbox: desktopSandbox, isHost: () => channel.isHost() })
  return { io, object, channel, close: () => { object.close(); channel.close() } }
}

function makePhone (base, store, swarm, events) {
  return createPhoneObjects({
    swarm,
    store,
    getBase: async () => base,
    peekBase: () => base,
    readFile: readInline,
    putInline,
    createSandbox: phoneSandbox,
    emit: (e) => events.push(e),
    lib: {
      Protomux,
      c,
      b4a,
      crypto: hcrypto,
      sha256: (buf) => createHash('sha256').update(buf).digest(),
      randomHex: (n) => randomBytes(n).toString('hex')
    }
  })
}

// A computer (A, writes the drive) and a phone (P), replicating. `phoneWrites` adds the phone as a
// Writer first.
async function withComputerAndPhone ({ phoneWrites = false } = {}, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mobile-objects-'))
  const sa = new Corestore(path.join(dir, 'a'))
  const sp = new Corestore(path.join(dir, 'p'))
  const A = new Autobase(sa.namespace('a'), null, { ...AUTOBASE_OPTS, open, apply })
  await A.ready()
  const P = new Autobase(sp, A.key, { ...AUTOBASE_OPTS, open, apply })
  await P.ready()
  const s1 = sa.replicate(true)
  const s2 = sp.replicate(false)
  s1.pipe(s2).pipe(s1)
  if (phoneWrites) {
    await A.append({ addWriter: hex(P.local.key) })
    await A.update()
    await until(async () => (await P.update(), P.writable))
  }
  await putInline(A, '/objects/orders.js', ORDERS)
  await until(async () => (await P.update(), !!(await readInline(P, '/objects/orders.js'))))
  const computer = makeComputer(A, sa, swarmOf(s1.noiseStream))
  await computer.object.open()
  const events = []
  const phone = makePhone(P, sp, swarmOf(s2.noiseStream), events)
  try {
    await fn({ A, P, computer, phone, events, drive: hex(A.key) })
  } finally {
    await phone.closeAll()
    computer.close()
    for (const s of [s1, s2]) s.destroy()
    await Promise.all([A.close(), P.close()])
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

describe('QuickJS on the phone', () => {
  // The step budget must stop code at the same point on every Device: the phone's inlined build
  // must count interrupts like desktop's .wasm one.
  it('stops a busy loop at the same step as desktop’s build', async () => {
    const rq = createRequire(path.join(process.cwd(), 'app', 'package.json'))
    const core = await import(pathToFileURL(rq.resolve('quickjs-emscripten-core')).href)
    const fileVariant = await import(pathToFileURL(rq.resolve('@jitl/quickjs-wasmfile-release-sync')).href)
    const desktop = await core.newQuickJSWASMModuleFromVariant(fileVariant.default ?? fileVariant)
    const phone = await phoneQuickJS()
    const count = (Q, code) => {
      const rt = Q.newRuntime()
      const vm = rt.newContext()
      let steps = 0
      rt.setInterruptHandler(() => ++steps > 40) // a short budget: the cadence is what's compared
      const r = vm.evalCode(code)
      ;(r.error || r.value).dispose()
      rt.setInterruptHandler(() => false)
      const out = vm.evalCode('JSON.stringify(globalThis.n)')
      const text = vm.getString(out.value)
      out.value.dispose()
      vm.dispose()
      rt.dispose()
      return text
    }
    for (const code of [
      'globalThis.n = 0; while (true) n++',
      'globalThis.n = []; while (true) n.push(JSON.stringify({ a: n.length }).length)',
      'globalThis.n = 0; const f = (k) => k < 2 ? k : f(k - 1) + f(k - 2); while (true) { f(12); n++ }'
    ]) {
      expect(count(phone, code)).toBe(count(desktop, code))
    }
  })

  it('runs an object’s code in the shared sandbox, with the message’s time', async () => {
    const sb = await phoneSandbox(ORDERS, '/objects/orders.js')
    const out = sb.apply(sb.initial(), { action: 'order', args: { item: 'bread' }, at: 5000 }, { caller: null, writer: false, at: 5000, id: 'x', seq: 1, seed: 1 })
    expect(JSON.parse(out.state).orders).toEqual([{ n: 1, item: 'bread', staff: false, at: 5000 }])
    sb.dispose()
  })
})

describe('an object on the phone and a computer', () => {
  it('reads the computer’s state on a phone that doesn’t write the drive, and relays its calls', { timeout: 40000 }, async () => {
    await withComputerAndPhone({}, async ({ P, computer, phone, events, drive }) => {
      await computer.object.call('order', { item: 'bread' })
      await until(async () => (await P.update(), (await phone.read({ driveKey: drive, name: 'orders' })).state?.orders?.length === 1))
      const first = await phone.read({ driveKey: drive, name: 'orders' })
      expect(first).toMatchObject({ ready: true, state: { open: true, staff: false } })
      expect(first.state.orders[0]).toMatchObject({ n: 1, item: 'bread', staff: true })

      // The phone writes nothing: its call goes to the computer, which appends it as relayed.
      await until(async () => (await phone.info({ driveKey: drive, name: 'orders' })).writersOnline === 1)
      const info = await phone.info({ driveKey: drive, name: 'orders' })
      expect(info).toMatchObject({ writable: false, host: false, ready: true })
      const r = await phone.call({ driveKey: drive, name: 'orders', action: 'order', args: { item: 'cake' } })
      expect(r).toMatchObject({ applied: true })
      await expect(phone.call({ driveKey: drive, name: 'orders', action: 'close', args: null })).resolves.toMatchObject({ applied: false, error: 'Only staff can close' })

      await until(async () => (await P.update(), (await phone.read({ driveKey: drive, name: 'orders' })).state.orders.length === 2))
      const phoneState = (await phone.read({ driveKey: drive, name: 'orders' })).state
      const computerState = computer.object.read(null).state
      expect(phoneState.orders).toEqual(computerState.orders)
      expect(phoneState.orders[1]).toMatchObject({ n: 2, item: 'cake', staff: false })
      expect(events.some((e) => e.drive === drive && e.name === 'orders' && e.version > 0)).toBe(true)
    })
  })

  it('writes its own calls on a phone that writes the drive, which the computer verifies', { timeout: 40000 }, async () => {
    await withComputerAndPhone({ phoneWrites: true }, async ({ P, computer, phone, drive }) => {
      const r = await phone.call({ driveKey: drive, name: 'orders', action: 'order', args: { item: 'rye' } })
      expect(r).toMatchObject({ applied: true, seq: 1 })
      const mine = await phone.read({ driveKey: drive, name: 'orders' })
      expect(mine.state).toMatchObject({ staff: true, orders: [{ n: 1, item: 'rye', staff: true }] })
      await until(async () => (await computer.object.refresh(), computer.object.info().messages === 1))
      expect(computer.object.read(null).state.orders).toEqual(mine.state.orders)
      await expect(phone.call({ driveKey: drive, name: 'orders', action: 'close', args: null })).resolves.toMatchObject({ applied: true })
      await until(async () => (await computer.object.refresh(), computer.object.read(null).state.open === false))
      expect((await phone.info({ driveKey: drive, name: 'orders' })).writable).toBe(true)
      expect(P.writable).toBe(true)
    })
  })

  it('refuses a bad drive or name', async () => {
    const phone = makePhone(null, null, swarmOf(null), [])
    await expect(phone.handle({ op: 'read', driveKey: 'nope', name: 'orders' })).rejects.toThrow(/collaborative drive/)
    await expect(phone.handle({ op: 'read', driveKey: 'a'.repeat(64), name: 'Bad Name' })).rejects.toThrow()
    await expect(phone.handle({ op: 'drop', driveKey: 'a'.repeat(64), name: 'orders' })).rejects.toThrow(/Unknown/)
  })
})

describe('the page side (lib/objectsBridge.ts, OBJECTS_SHIM)', () => {
  const tab = { id: 't1', kind: 'hyper', driveType: 'autobase', driveKey: 'AB'.repeat(32) }

  it('takes the drive from the tab, never the page', () => {
    expect(backendObjectCall(tab, { id: 'o1', action: 'read', name: 'orders', driveKey: 'cd'.repeat(32) })).toEqual({ op: 'read', args: { driveKey: 'ab'.repeat(32), name: 'orders' } })
    expect(backendObjectCall(tab, { id: 'o2', action: 'call', name: 'orders', call: 'order', args: { item: 'bread' } })).toEqual({
      op: 'call', args: { driveKey: 'ab'.repeat(32), name: 'orders', action: 'order', args: { item: 'bread' } }
    })
    expect(backendObjectCall({ ...tab, driveType: 'hyperdrive' }, { id: 'o3', action: 'read', name: 'orders' })).toEqual({ error: NOT_A_DRIVE })
    expect(backendObjectCall({ ...tab, kind: 'web' }, { id: 'o3', action: 'read', name: 'orders' })).toEqual({ error: NOT_A_DRIVE })
    expect(backendObjectCall(tab, { id: 'o4', action: 'eval', name: 'orders' })).toEqual({ error: 'Unknown nomad.objects call' })
    expect(callId({ id: 'o12' })).toBe('o12')
    expect(callId({ id: 'x");alert(1);("' })).toBe(null)
  })

  it('sends changes only to the tabs showing the drive', () => {
    const tabs = [tab, { id: 't2', kind: 'hyper', driveKey: 'cd'.repeat(32) }, { id: 't3', kind: 'web' }]
    expect(tabsForDrive(tabs, 'ab'.repeat(32)).map((t) => t.id)).toEqual(['t1'])
    expect(changeScript({ drive: 'x', name: 'orders', version: 3 })).toContain('__nomadObjectEvent("orders", 3)')
    expect(resultScript('o1', { ok: false, message: 'Nope' })).toContain('{"ok":false,"message":"Nope"}')
  })

  it('gives a page nomad.objects with desktop’s handle', async () => {
    const posted = []
    const win = { ReactNativeWebView: { postMessage: (s) => posted.push(JSON.parse(s)) } }
    new Function('window', OBJECTS_SHIM)(win)
    const h = win.__nomadObjects.get('orders')
    const read = h.read()
    expect(posted[0]).toMatchObject({ type: 'nomad-object', payload: { action: 'read', name: 'orders', id: 'o1' } })
    win.__nomadObjectResult('o1', { ok: true, value: { ready: true, state: { open: true } } })
    await expect(read).resolves.toEqual({ open: true })
    const call = h.call('order', { item: 'bread' })
    expect(posted[1].payload).toMatchObject({ action: 'call', call: 'order', args: { item: 'bread' } })
    win.__nomadObjectResult('o2', { ok: false, message: 'No one who writes this drive is online to take the call' })
    await expect(call).rejects.toThrow(/No one who writes/)
    let version = null
    h.addEventListener('change', (e) => { version = e.version })
    expect(posted[2].payload).toMatchObject({ action: 'watch', name: 'orders' })
    win.__nomadObjectEvent('orders', 7)
    expect(version).toBe(7)
  })
})
