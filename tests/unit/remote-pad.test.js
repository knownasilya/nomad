// The phone as a remote and a controller (ADR-0064): the frames (shared/remote-pad.mjs) and the
// phone's side (mobile/backend/lib/remote-pad.mjs) over the real link, to a stand-in computer.
import { describe, it, expect, beforeAll, vi } from 'vitest'
import { EventEmitter } from 'events'
import { createRequire } from 'module'
import { pathToFileURL } from 'url'
import path from 'path'
import { createNoteLink, proofMessage } from '../../shared/note-live.mjs'
import { REMOTE, REMOTE_PROTOCOL, decodeRemote, gamepadShape, newlyPressed, padFrame, screenFrame } from '../../shared/remote-pad.mjs'
import { createRemotePad } from '../../mobile/backend/lib/remote-pad.mjs'

let Protomux, c, b4a, SecretStream, crypto
beforeAll(async () => {
  const dep = async (name) => {
    const m = await import(pathToFileURL(createRequire(path.join(process.cwd(), 'app', 'package.json')).resolve(name)).href)
    return m.default ?? m
  }
  ;[Protomux, c, b4a, SecretStream, crypto] = await Promise.all(['protomux', 'compact-encoding', 'b4a', '@hyperswarm/secret-stream', 'hypercore-crypto'].map(dep))
})

describe('frames', () => {
  it('keep only what each may carry', () => {
    expect(decodeRemote({ t: 'pad', buttons: ['ok', 'nope', 'ok'], x: 9, y: 'a', extra: 1 })).toEqual({ t: 'pad', buttons: ['ok'], x: 1, y: 0, x2: 0, y2: 0 })
    expect(decodeRemote({ t: 'use' })).toEqual({ t: 'use', name: 'Phone' })
    expect(decodeRemote({ t: 'text' })).toBe(null)
    expect(decodeRemote({ t: 'text', text: 'x'.repeat(900), done: 1 })).toEqual({ t: 'text', text: 'x'.repeat(500), done: false })
    expect(decodeRemote({ t: 'say', text: ' play Dune ', url: 'x' })).toEqual({ t: 'say', text: 'play Dune' })
    expect(decodeRemote({ t: 'say', text: '  ' })).toBe(null)
    expect(decodeRemote({ t: 'volume', by: 50 }).by).toBe(1)
    expect(decodeRemote({ t: 'rumble', ms: 1e9, strong: -4 })).toEqual({ t: 'rumble', ms: 2000, strong: 0 })
    expect(decodeRemote({ t: 'newer' })).toBe(null)
  })

  it('never say what is in a password field', () => {
    expect(screenFrame({ screen: 'page', field: { label: 'Password', text: 'hunter2', secret: true } }).field).toEqual({ label: 'Password', text: '', secret: true })
  })

  it('tell a new press, and look like a gamepad', () => {
    expect(newlyPressed(['ok'], ['ok', 'up'])).toEqual(['up'])
    const g = gamepadShape({ id: 'a', name: 'Pixel', buttons: ['back'], x: 0.5 })
    expect(g.buttons.map((b) => b.pressed).indexOf(true)).toBe(1)
    expect(g.axes).toEqual([0.5, 0, 0, 0])
  })

  it('sign for a protocol of their own', () => {
    expect(proofMessage('ab', 'cd', REMOTE_PROTOCOL)).toBe('nomad/remote-pad\nab\ncd')
  })
})

describe('the phone', () => {
  const until = async (fn) => { const end = Date.now() + 3000; while (!fn()) { if (Date.now() > end) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 5)) } }
  const key = (kp) => b4a.toString(kp.publicKey, 'hex')
  const maker = (kp, members, swarm) => (opts) => createNoteLink({
    swarm, Protomux, c, b4a,
    getVaultKey: () => 'aa'.repeat(32),
    getDeviceKey: () => key(kp),
    randomHex: () => b4a.toString(crypto.randomBytes(32), 'hex'),
    sign: async (m) => b4a.toString(crypto.sign(b4a.from(m), kp.secretKey), 'hex'),
    verify: async (k, m, sig) => members.has(k) && crypto.verify(b4a.from(m), b4a.from(sig, 'hex'), b4a.from(k, 'hex')),
    ...opts
  })
  const swarm = () => { const s = new EventEmitter(); s.connections = new Set(); s.join = (conn) => { s.connections.add(conn); s.emit('connection', conn) }; return s }

  function pair ({ listed = true } = {}) {
    const [kp, kc] = [crypto.keyPair(), crypto.keyPair()]
    const members = new Set(listed ? [key(kp), key(kc)] : [key(kc)])
    const [sp, sc] = [swarm(), swarm()]
    const got = []
    const events = []
    const computer = maker(kc, members, sc)({
      protocol: REMOTE_PROTOCOL, decodeOther: decodeRemote, hello: () => null,
      onPeer: (k, up) => up && computer.send(k, screenFrame({ screen: 'tv', title: 'TV mode' })),
      onFrame: (k, f) => got.push(f)
    })
    const phone = createRemotePad({
      makeLink: maker(kp, members, sp),
      listDevices: async () => [{ key: key(kp), name: 'Pixel', platform: 'mobile' }, { key: 'bb'.repeat(32), name: 'Old Mac', platform: 'desktop' }, { key: key(kc), name: 'Living room', platform: 'desktop' }],
      ownName: async () => 'Pixel',
      emit: (e) => events.push(e)
    })
    // Live Notes' own link on the same connection, as in the app.
    const notes = [maker(kp, members, sp)({}), maker(kc, members, sc)({})]
    notes.forEach((l) => l.install())
    computer.install()
    phone.install()
    const a = new SecretStream(true)
    const b = new SecretStream(false)
    a.rawStream.pipe(b.rawStream).pipe(a.rawStream)
    sp.join(a)
    sc.join(b)
    return { phone, computer, got, events, notes, computerKey: key(kc), phoneKey: key(kp), end: () => a.destroy() }
  }

  it('lists the computers in reach first, presses a button there, and types', async () => {
    const t = pair()
    await until(() => t.events.some((e) => e.kind === 'computers'))
    await until(() => t.notes[0].devices().length === 1)
    const list = await t.phone.handle({ action: 'computers' })
    expect(list.map((x) => [x.name, x.screen?.screen || null])).toEqual([['Living room', 'tv'], ['Old Mac', null]])

    expect(await t.phone.handle({ action: 'text', text: 'early' })).toBe(false) // not in use yet
    expect(await t.phone.handle({ action: 'use', key: t.computerKey })).toBe(true)
    await t.phone.handle({ action: 'pad', pad: { buttons: ['ok'] } })
    await t.phone.handle({ action: 'pad', pad: { buttons: [] } })
    await t.phone.handle({ action: 'text', text: 'moon', done: true })
    await until(() => t.got.length >= 4)
    expect(t.got).toEqual([{ t: 'use', name: 'Pixel' }, padFrame({ buttons: ['ok'] }), padFrame(), { t: 'text', text: 'moon', done: true }])

    t.computer.send(t.phoneKey, { t: REMOTE.RUMBLE, ms: 200, strong: 1 })
    await until(() => t.events.some((e) => e.kind === 'rumble'))
    await t.phone.handle({ action: 'leave' })
    await until(() => t.got.at(-1).t === 'bye')
    t.end()
    await until(() => t.events.at(-1).computers?.every((x) => !x.screen))
  })

  it('says a held button again while it is held, and no longer', async () => {
    const t = pair()
    await until(() => t.events.length)
    await t.phone.handle({ action: 'use', key: t.computerKey })
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      await t.phone.handle({ action: 'pad', pad: { buttons: ['up'] } })
      vi.advanceTimersByTime(2000)
      await t.phone.handle({ action: 'pad', pad: {} })
      vi.advanceTimersByTime(5000)
    } finally { vi.useRealTimers() }
    await until(() => t.got.length >= 5)
    expect(t.got.slice(1).map((f) => f.buttons.length)).toEqual([1, 1, 1, 0])
    t.end()
  })

  it('a Device the Vault doesn’t list sees no computer and presses nothing', async () => {
    const t = pair({ listed: false })
    await new Promise((r) => setTimeout(r, 300))
    expect((await t.phone.handle({ action: 'computers' })).every((x) => !x.screen)).toBe(true)
    await t.phone.handle({ action: 'use', key: t.computerKey })
    await t.phone.handle({ action: 'pad', pad: { buttons: ['ok'] } })
    await new Promise((r) => setTimeout(r, 50))
    expect(t.got).toEqual([])
    t.end()
  })
})
