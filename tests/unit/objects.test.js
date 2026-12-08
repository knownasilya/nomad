// Nomad objects (nomad.objects): the rules (shared/objects.mjs), the QuickJS sandbox
// (app/bg/objects/sandbox.ts), and one object run by two Devices over real Autobases replicating on a
// corestore stream pair (app/bg/objects/runtime.ts), checked to reach the same state.
//
// Deps load from app/node_modules (the repo root has none, see fs-core.mjs header).

import { describe, it, expect, beforeAll } from 'vitest'
import { createRequire } from 'module'
import { pathToFileURL } from 'url'
import path from 'path'
import os from 'os'
import fs from 'fs'
import { createFsCore, AUTOBASE_OPTS } from '../../shared/fs-core.mjs'
import * as O from '../../shared/objects.mjs'
import { createSandbox, STEPS } from '../../app/bg/objects/sandbox.ts'
import { createObject } from '../../app/bg/objects/runtime.ts'

let Autobase, Hyperbee, Corestore, b4a, hcrypto
let open, apply

async function loadAppDep (name) {
  const rq = createRequire(path.join(process.cwd(), 'app', 'package.json'))
  const m = await import(pathToFileURL(rq.resolve(name)).href)
  return m.default ?? m
}

beforeAll(async () => {
  ;[Autobase, Hyperbee, Corestore, b4a, hcrypto] = await Promise.all(
    ['autobase', 'hyperbee', 'corestore', 'b4a', 'hypercore-crypto'].map(loadAppDep)
  )
  ;({ open, apply } = createFsCore({ Hyperbee, b4a }))
})

const W1 = 'a'.repeat(64)
const W2 = 'b'.repeat(64)
let n = 0
const id = () => (++n).toString(16).padStart(32, '0')
const msg = (fields) => ({ ...O.makeMessage({ object: 'counter', id: id(), seq: 1, at: 1000, writer: W1, action: 'add', args: { by: 1 }, ...fields }), sig: 'f'.repeat(128) })

// A plain-JS stand-in for the sandbox, for the fold's own rules.
const counter = {
  initial: JSON.stringify({ n: 0, by: [] }),
  run (stateJson, m, ctx) {
    const s = JSON.parse(stateJson)
    if (m.action === 'fail') return { error: 'no' }
    if (m.action === 'remind') return { state: stateJson, alarms: [{ op: 'set', key: 'r', at: m.args.at, action: 'add', args: { by: 10 } }] }
    if (m.action === 'unremind') return { state: stateJson, alarms: [{ op: 'cancel', key: 'r' }] }
    s.n += m.args.by
    s.by.push(ctx.caller)
    return { state: JSON.stringify(s), alarms: [] }
  }
}

describe('object rules', () => {
  it('names, paths and canonical JSON', () => {
    expect(O.nameError('bakery-orders')).toBeNull()
    expect(O.nameError('Bakery')).toBeTruthy()
    expect(O.nameError('../x')).toBeTruthy()
    expect(O.codePath('bakery')).toBe('/objects/bakery.js')
    const m = msg({ seq: 7 })
    expect(O.messagePath(m)).toBe(`/.objects/counter/${W1}/000000000007-${m.id}.json`)
    expect(O.objectOfPath(O.messagePath(m))).toBe('counter')
    expect(O.canonical({ b: 1, a: [1, { d: undefined, c: 2 }] })).toBe('{"a":[1,{"c":2}],"b":1}')
    expect(O.signedText({ ...m, sig: 'x' })).toBe(O.signedText(m))
    expect(O.signedText(m).startsWith(O.SIG_CONTEXT)).toBe(true)
  })

  it('checks a message', () => {
    expect(O.messageError(msg())).toBeNull()
    expect(O.messageError({ ...msg(), sig: 'nope' })).toMatch(/signature/)
    expect(O.messageError({ ...msg(), action: 'no spaces' })).toMatch(/action/)
    expect(O.messageError({ ...msg(), writer: 'x' })).toMatch(/writer/)
    expect(O.messageError({ ...msg(), args: 'x'.repeat(O.MAX_ARGS_BYTES) })).toMatch(/too large/)
    expect(O.messageError({ ...msg(), relayed: true, alarm: { key: 'k', id: 'i' } })).toMatch(/never relayed/)
    expect(() => O.makeMessage({ object: 'x', id: 'short', seq: 1, at: 0, writer: W1, action: 'a' })).toThrow(/id/)
  })

  it('orders by seq, time, writer and id, and counts the next seq', () => {
    const a = msg({ seq: 2, at: 5 })
    const b = msg({ seq: 1, at: 9 })
    const c = msg({ seq: 2, at: 5, writer: W2 })
    expect(O.sortMessages([c, a, b]).map((m) => m.id)).toEqual([b.id, a.id, c.id])
    expect(O.nextSeq([a, b, c])).toBe(3)
    expect(O.nextSeq([])).toBe(1)
  })

  it('folds: callers, refusals, duplicates, and what fits', () => {
    const f = O.createFold(counter)
    const a = msg({ seq: 1 })
    expect(f.add(a)).toBe('applied')
    expect(f.add(a)).toBe('duplicate')
    expect(f.add(msg({ seq: 2, relayed: true }))).toBe('applied')
    expect(f.add(msg({ seq: 3, action: 'fail' }))).toBe('rejected')
    expect(JSON.parse(f.state)).toEqual({ n: 2, by: [W1, null] })
    expect(f.rejected).toEqual([expect.objectContaining({ error: 'no' })])
    expect(f.fits(msg({ seq: 2 }))).toBe(false)
    expect(f.fits(msg({ seq: 4 }))).toBe(true)
  })

  it('alarms: set, fire once, cancel, and replace by key', () => {
    const f = O.createFold(counter)
    const set = msg({ seq: 1, action: 'remind', args: { at: 5000 } })
    f.add(set)
    const [alarm] = f.alarms()
    expect(alarm).toMatchObject({ key: 'r', id: `${set.id}:0`, at: 5000, action: 'add' })
    const fire = msg({ seq: 2, at: 5000, action: 'add', args: { by: 10 }, alarm: { key: 'r', id: alarm.id } })
    const again = msg({ seq: 2, at: 5000, writer: W2, action: 'add', args: { by: 10 }, alarm: { key: 'r', id: alarm.id } })
    expect(f.add(fire)).toBe('applied')
    expect(f.add(again)).toBe('stale')
    expect(JSON.parse(f.state).n).toBe(10)
    expect(JSON.parse(f.state).by).toEqual([null])
    expect(f.alarms()).toEqual([])

    const g = O.createFold(counter)
    g.add(msg({ seq: 1, action: 'remind', args: { at: 5000 } }))
    g.add(msg({ seq: 2, action: 'unremind' }))
    expect(g.alarms()).toEqual([])
  })

  it('when alarms are due, for the host and for everyone else', () => {
    const alarms = [{ key: 'a', at: 1000 }, { key: 'b', at: 5000 }]
    expect(O.dueAlarms(alarms, 1000, { host: true }).map((a) => a.key)).toEqual(['a'])
    expect(O.dueAlarms(alarms, 1000, { host: false })).toEqual([])
    expect(O.dueAlarms(alarms, 1000 + O.ALARM_GRACE_MS, { host: false }).map((a) => a.key)).toEqual(['a'])
    expect(O.nextAlarmIn(alarms, 0, { host: true })).toBe(1000)
    expect(O.nextAlarmIn(alarms, 0, { host: false })).toBe(1000 + O.ALARM_GRACE_MS)
    expect(O.nextAlarmIn([], 0, { host: true })).toBeNull()
  })

  it('picks the lowest Writer key as host, and limits relayed calls', () => {
    expect(O.pickHost([W2, W1, 'junk'])).toBe(W1)
    expect(O.pickHost([])).toBeNull()
    let times = []
    for (let i = 0; i < O.RELAY_LIMIT; i++) {
      const r = O.relayAllowed(times, 1000)
      expect(r.ok).toBe(true)
      times = r.times
    }
    expect(O.relayAllowed(times, 1000).ok).toBe(false)
    expect(O.relayAllowed(times, 1000 + O.RELAY_WINDOW_MS).ok).toBe(true)
  })
})

const BAKERY = `
export default {
  initial: () => ({ orders: [], open: true }),
  actions: {
    order (state, { item, qty }, ctx) {
      if (!state.open) throw new Error('The bakery is closed')
      if (!item || !(qty > 0)) throw new Error('Order something')
      state.orders.push({ id: ctx.id, item, qty, by: ctx.caller, at: new Date().toISOString(), lucky: Math.random() < 2 })
      ctx.schedule(ctx.at + 60000, 'remind', { id: ctx.id }, 'remind:' + ctx.id)
    },
    remind (state, { id }) {
      const o = state.orders.find((x) => x.id === id)
      if (o) o.reminded = true
    },
    close (state, _, ctx) {
      if (!ctx.writer) throw new Error('Only the bakery closes')
      state.open = false
    }
  },
  view (state, ctx) {
    return { open: state.open, orders: state.orders.map((o) => ctx.caller ? o : { item: o.item, qty: o.qty }) }
  }
}
`

describe('the sandbox', () => {
  it('runs actions deterministically, with the message’s time and seeded randomness', async () => {
    const sb = await createSandbox(`export default { initial: { log: [] }, actions: {
      tick (s, a, ctx) { s.log.push([Date.now(), new Date().getTime(), Math.random(), ctx.caller]) } } }`)
    const run = () => sb.apply('{"log":[]}', { action: 'tick', args: null, at: 1234 }, { caller: W1, seed: O.seedOf('abc') })
    const a = run()
    expect(a).toEqual(run())
    const [[t1, t2, r, caller]] = JSON.parse(a.state).log
    expect([t1, t2, caller]).toEqual([1234, 1234, W1])
    expect(r).toBeGreaterThanOrEqual(0)
    expect(sb.actions()).toEqual(['tick'])
    sb.dispose()
  })

  it('refuses what fails, runs too long, is async or unknown, and has no host globals', async () => {
    const sb = await createSandbox(`export default { actions: {
      boom () { throw new Error('nope') }, spin () { for (;;) {} }, later: async () => {},
      peek (s) { s.seen = [typeof process, typeof require, typeof fetch, typeof setTimeout, typeof globalThis.__mod] } } }`)
    expect(sb.apply('{}', { action: 'boom', at: 1 }, { seed: 1 })).toEqual({ error: 'nope' })
    expect(sb.apply('{}', { action: 'spin', at: 1 }, { seed: 1 })).toEqual({ error: 'interrupted' })
    expect(sb.apply('{}', { action: 'later', at: 1 }, { seed: 1 }).error).toMatch(/async/)
    expect(sb.apply('{}', { action: 'missing', at: 1 }, { seed: 1 }).error).toMatch(/no action/)
    expect(sb.apply('{}', { action: 'toString', at: 1 }, { seed: 1 }).error).toMatch(/no action/)
    expect(JSON.parse(sb.apply('{}', { action: 'peek', at: 1 }, { seed: 1 }).state).seen).toEqual(['undefined', 'undefined', 'undefined', 'undefined', 'object'])
    expect(STEPS).toBeGreaterThan(0)
    sb.dispose()
  })

  it('throws the code’s own error when it doesn’t load', async () => {
    await expect(createSandbox('export default {')).rejects.toThrow()
  })

  it('gives a view per caller', async () => {
    const sb = await createSandbox(BAKERY)
    const init = sb.initial()
    const out = sb.apply(init, { id: 'x1', action: 'order', args: { item: 'bread', qty: 2 }, at: 10 }, { id: 'x1', caller: W1, writer: true, at: 10, seed: 1 })
    expect(out.alarms).toEqual([{ op: 'set', key: 'remind:x1', at: 60010, action: 'remind', args: { id: 'x1' } }])
    expect(JSON.parse(sb.view(out.state, { caller: null })).orders).toEqual([{ item: 'bread', qty: 2 }])
    expect(JSON.parse(sb.view(out.state, { caller: W1 })).orders[0]).toMatchObject({ by: W1, at: '1970-01-01T00:00:00.010Z' })
    sb.dispose()
  })
})

// --- Two Devices, one object -------------------------------------------------------------------------

async function until (fn, ms = 10000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await fn()) return
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error('timed out')
}

// The I/O bg/objects/index.ts gives an object, over a bare Autobase on the fs reducer.
function ioFor (base, store) {
  const hex = (b) => b4a.toString(b, 'hex')
  const put = (p, text) => base.append({ op: 'put', path: p, metadata: { mtime: 0, ctime: 0 }, value: b4a.toString(b4a.from(text), 'base64') }).then(() => base.update())
  return {
    put,
    async readCode () {
      const node = await base.view.get('/objects/bakery.js')
      return node?.value?.value ? b4a.toString(b4a.from(node.value.value, 'base64')) : null
    },
    async listMessages () {
      const out = []
      for await (const node of base.view.createReadStream({ gte: '/.objects/bakery/', lt: '/.objects/bakery/\xff' })) {
        if (node.value?.value) out.push({ path: node.key, text: b4a.toString(b4a.from(node.value.value, 'base64')) })
      }
      return out
    },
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

async function withTwo (fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'objects-'))
  const sa = new Corestore(path.join(dir, 'a'))
  const sb = new Corestore(path.join(dir, 'b'))
  const A = new Autobase(sa.namespace('a'), null, { ...AUTOBASE_OPTS, open, apply })
  await A.ready()
  const B = new Autobase(sb, A.key, { ...AUTOBASE_OPTS, open, apply })
  await B.ready()
  const s1 = sa.replicate(true)
  const s2 = sb.replicate(false)
  s1.pipe(s2).pipe(s1)
  await A.append({ addWriter: b4a.toString(B.local.key, 'hex') })
  await A.update()
  await until(async () => (await B.update(), B.writable))
  const ioA = ioFor(A, sa)
  const ioB = ioFor(B, sb)
  await ioA.put('/objects/bakery.js', BAKERY)
  let clock = 1_000_000
  const now = () => clock
  const objects = []
  const make = (io, host) => {
    const o = createObject({ name: 'bakery', io, createSandbox, now, isHost: () => host })
    objects.push(o)
    return o
  }
  try {
    await fn({ A, B, ioA, ioB, make, tick: (ms) => { clock += ms } })
  } finally {
    for (const o of objects) o.close()
    for (const s of [s1, s2]) s.destroy()
    await Promise.all([A.close(), B.close()])
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

describe('devtools (nomad://objects)', () => {
  it('lists every message with what it did, travels to the state after one, and fires an alarm now', { timeout: 30000 }, async () => {
    await withTwo(async ({ ioA, make }) => {
      const a = make(ioA, true)
      await a.open()
      const r1 = await a.call('order', { item: 'bread', qty: 2 })
      await a.call('order', { item: '', qty: 0 })
      const r3 = await a.call('order', { item: 'cake', qty: 1 })

      const now = await a.inspect()
      expect(now.actions).toEqual(['order', 'remind', 'close'])
      expect(now.code).toContain('export default')
      expect(now.entries.map((e) => [e.seq, e.action, e.outcome])).toEqual([[1, 'order', 'applied'], [2, 'order', 'rejected'], [3, 'order', 'applied']])
      expect(now.entries[1].error).toBe('Order something')
      expect(now.entries[0]).toMatchObject({ writer: ioA.writerKey(), relayed: false, alarm: null, args: { item: 'bread', qty: 2 } })
      expect(now.state.orders.map((o) => o.item)).toEqual(['bread', 'cake'])
      // Both alarms fall due at the same time, so they sort by key (the random message id).
      expect(now.alarms.map((x) => x.key).sort()).toEqual(['remind:' + r1.id, 'remind:' + r3.id].sort())
      expect(now.upTo).toBe(null)

      // The raw state right after the first order: one order, one alarm. The live fold is untouched.
      const then = await a.inspect(r1.id)
      expect(then.upTo).toBe(r1.id)
      expect(then.state.orders.map((o) => o.item)).toEqual(['bread'])
      expect(then.alarms.length).toBe(1)
      expect(then.entries.length).toBe(3)
      expect(a.read(ioA.writerKey()).state.orders.length).toBe(2)

      // Fire now: the alarm's message runs at once, and the alarm is no longer pending.
      const fired = await a.fireAlarm('remind:' + r1.id)
      expect(fired).toMatchObject({ applied: true, seq: 4 })
      const after = await a.inspect()
      expect(after.entries[3]).toMatchObject({ action: 'remind', alarm: 'remind:' + r1.id, outcome: 'applied' })
      expect(after.state.orders[0].reminded).toBe(true)
      expect(after.alarms.map((x) => x.key)).toEqual(['remind:' + r3.id])
      await expect(a.fireAlarm('remind:' + r1.id)).rejects.toThrow('No such alarm')
    })
  })
})

describe('one object, two Devices', () => {
  it('reach the same state from each other’s calls, with signed callers', { timeout: 30000 }, async () => {
    await withTwo(async ({ A, B, ioA, ioB, make }) => {
      const a = make(ioA, true)
      const b = make(ioB, false)
      await a.open()
      await until(async () => (await B.update(), await b.open(), b.info().ready))

      const r1 = await a.call('order', { item: 'bread', qty: 2 })
      expect(r1).toMatchObject({ applied: true, seq: 1 })
      // B has seen A's order, so its own sorts after it (seq 2).
      await until(async () => (await B.update(), await b.refresh(), b.info().messages === 1))
      const r2 = await b.call('order', { item: 'cake', qty: 1 })
      expect(r2).toMatchObject({ applied: true, seq: 2 })
      const bad = await b.call('order', { item: '', qty: 0 })
      expect(bad).toMatchObject({ applied: false, error: 'Order something' })

      await until(async () => (await a.refresh(), a.info().messages === 3))
      await b.refresh()
      expect(a.read(ioA.writerKey()).state).toEqual(b.read(ioA.writerKey()).state)
      const orders = a.read(ioA.writerKey()).state.orders
      expect(orders.map((o) => [o.item, o.by])).toEqual([['bread', ioA.writerKey()], ['cake', ioB.writerKey()]])
      expect(a.read(null).state.orders).toEqual([{ item: 'bread', qty: 2 }, { item: 'cake', qty: 1 }])
      expect(a.info().rejected).toEqual([expect.objectContaining({ error: 'Order something' })])
    })
  })

  it('ignores a forged message, one at the wrong path, and one from a key that never wrote the drive', { timeout: 30000 }, async () => {
    await withTwo(async ({ ioA, make }) => {
      const a = make(ioA, true)
      await a.open()
      await a.call('order', { item: 'bread', qty: 1 })
      const outsider = hcrypto.keyPair()
      const fake = O.makeMessage({ object: 'bakery', id: id(), seq: 5, at: 1, writer: b4a.toString(outsider.publicKey, 'hex'), action: 'close', args: null })
      fake.sig = b4a.toString(hcrypto.sign(b4a.from(O.signedText(fake)), outsider.secretKey), 'hex')
      await ioA.put(O.messagePath(fake), JSON.stringify(fake))
      const forged = O.makeMessage({ object: 'bakery', id: id(), seq: 6, at: 1, writer: ioA.writerKey(), action: 'close', args: null })
      forged.sig = 'ab'.repeat(64)
      await ioA.put(O.messagePath(forged), JSON.stringify(forged))
      const moved = O.makeMessage({ object: 'bakery', id: id(), seq: 7, at: 1, writer: ioA.writerKey(), action: 'close', args: null })
      moved.sig = ioA.sign(O.signedText(moved))
      await ioA.put(`/.objects/bakery/${ioA.writerKey()}/elsewhere.json`, JSON.stringify(moved))
      await a.refresh()
      expect(a.info().messages).toBe(1)
      expect(a.read(null).state.open).toBe(true)
    })
  })

  it('folds again when a message arrives that sorts before what was applied', { timeout: 30000 }, async () => {
    await withTwo(async ({ B, ioA, ioB, make }) => {
      const a = make(ioA, true)
      await a.open()
      await a.call('order', { item: 'first', qty: 1 })
      await a.call('order', { item: 'second', qty: 1 })
      // B writes seq 1 without having seen A's messages (as if offline), at an earlier time.
      await until(async () => (await B.update(), !!(await ioB.readCode())))
      const early = O.makeMessage({ object: 'bakery', id: id(), seq: 1, at: 1, writer: ioB.writerKey(), action: 'close', args: null })
      early.sig = ioB.sign(O.signedText(early))
      await ioB.put(O.messagePath(early), JSON.stringify(early))
      await until(async () => (await a.refresh(), a.info().messages === 3))
      // seq 1 at time 1 sorts first: the bakery closed before either order, so both are refused.
      expect(a.read(ioA.writerKey()).state).toEqual({ open: false, orders: [] })
      expect(a.info().rejected.map((r) => r.error)).toEqual(['The bakery is closed', 'The bakery is closed'])
    })
  })

  it('fires an alarm once: the host at once, another Writer only after the grace', { timeout: 30000 }, async () => {
    await withTwo(async ({ B, ioA, ioB, make, tick }) => {
      const a = make(ioA, true)
      const b = make(ioB, false)
      await a.open()
      await a.call('order', { item: 'bread', qty: 1 })
      await until(async () => (await B.update(), await b.refresh(), b.info().messages === 1))
      expect(a.info().alarms).toHaveLength(1)

      tick(60_000)
      await b.fireAlarms() // not the host, still within the grace
      expect(b.info().messages).toBe(1)
      await a.fireAlarms()
      expect(a.read(ioA.writerKey()).state.orders[0].reminded).toBe(true)
      expect(a.info().alarms).toEqual([])

      // B, after the grace, fires its stale copy too; the fold ignores the second one.
      tick(O.ALARM_GRACE_MS)
      await b.fireAlarms()
      await until(async () => (await b.refresh(), b.info().messages >= 2))
      expect(b.read(ioA.writerKey()).state.orders[0].reminded).toBe(true)
    })
  })

  it('says why when the drive has no code, and picks the code up when it comes', { timeout: 30000 }, async () => {
    await withTwo(async ({ ioA, make }) => {
      const io = { ...ioA, readCode: async () => code }
      let code = null
      const a = make(io, true)
      await a.open()
      expect(a.read(null)).toMatchObject({ ready: false, error: expect.stringMatching(/no \/objects\/bakery\.js/) })
      await expect(a.call('order', { item: 'x', qty: 1 })).rejects.toThrow(/no \/objects/)
      code = 'export default {'
      await a.refresh()
      expect(a.info().error).toMatch(/didn’t load/)
      code = BAKERY
      await a.refresh()
      expect(a.read(null)).toMatchObject({ ready: true, state: { open: true, orders: [] } })
    })
  })
})
