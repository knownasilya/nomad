// Guests' phones as game controllers: shared/guest-pads.mjs, over real sockets on loopback.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import net from 'net'
import http from 'http'
import crypto from 'crypto'
import { createRequire } from 'module'
import { createGuestPads, homeAddress, isHomeAddress, readFrame, sha1, MAX_GUESTS, IDLE_MS } from '../../shared/guest-pads.mjs'

const b4a = createRequire(new URL('../../app/package.json', import.meta.url))('b4a')

let pads, events, clock, open
const me = (n) => String(n).repeat(16).slice(0, 16)
const until = async (fn) => { for (let i = 0; i < 200; i++) { const v = fn(); if (v) return v; await new Promise((r) => setTimeout(r, 10)) } throw new Error('waited too long for ' + fn) }

beforeEach(() => {
  events = []
  clock = null
  open = []
  pads = createGuestPads({ net, b4a, page: '<h1>pad</h1>', interfaces: () => ({}), random: (n) => crypto.randomBytes(n).toString('hex'), screen: () => 'Den TV', emit: (e) => events.push(e), now: () => clock ?? Date.now(), host: '127.0.0.1', address: '127.0.0.1' })
})
afterEach(() => { for (const g of open) g.ws.close(); pads.stop() })

// A guest's page: the browser's own WebSocket, which Node has too. Node sends no Origin, so it's given.
async function join (url, hello = {}) {
  const at = new URL(url)
  const got = []
  const ws = new WebSocket(`ws://${at.host}/pad`, { headers: { origin: at.origin } })
  ws.onmessage = (e) => got.push(JSON.parse(e.data))
  const g = { ws, got, closed: false, send: (m) => ws.send(JSON.stringify(m)) }
  ws.onclose = () => { g.closed = true }
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error('refused')) })
  g.send({ t: 'hi', code: at.hash.slice(1), me: me(1), name: 'Sam', ...hello })
  open.push(g)
  return g
}
const get = (url, headers = {}) => new Promise((resolve, reject) => http.get(url, { headers }, (res) => { let t = ''; res.on('data', (d) => { t += d }); res.on('end', () => resolve([res.statusCode, t])) }).on('error', reject))

describe('a guest’s phone as a controller', () => {
  it('serves its page, and only by its own address', async () => {
    const { url } = await pads.start()
    expect(await get(url)).toEqual([200, '<h1>pad</h1>'])
    expect((await get(new URL('/etc/passwd', url)))[0]).toBe(404)
    expect((await get(url, { Host: 'evil.example' }))[0]).toBe(404)
  })

  it('takes one with the code, and hears what it holds', async () => {
    const { url } = await pads.start()
    pads.setGame('Magpies')
    const g = await join(url)
    await until(() => g.got.length >= 2)
    expect(g.got).toEqual([{ t: 'you', color: expect.stringMatching(/^#/), screen: 'Den TV' }, { t: 'game', title: 'Magpies' }])
    expect(pads.state().players).toEqual([{ id: `guest:${me(1)}`, name: 'Sam', color: g.got[0].color, here: true }])
    g.send({ t: 'pad', buttons: ['ok', 'home', 'play', 'nonsense'], x: 5, y: 'a' })
    const e = await until(() => events.find((x) => x.pressed?.length))
    expect(e).toMatchObject({ kind: 'pad', name: 'Sam', pressed: ['ok'], pad: { buttons: ['ok'], x: 1, y: 0 } }) // never Home or Play
    expect(pads.rumble(`guest:${me(1)}`, 9000, 2)).toBe(true)
    await until(() => g.got.find((m) => m.t === 'rumble' && m.ms === 2000 && m.strong === 1))
  })

  it('turns away one without the code, and stops when someone keeps guessing', async () => {
    const { url } = await pads.start()
    const g = await join(url, { code: 'nope' })
    await until(() => g.closed)
    expect(g.got).toEqual([{ t: 'bye', why: 'code' }])
    expect(events.some((e) => e.kind === 'pad')).toBe(false)
    for (let i = 0; i < 9; i++) await join(url, { code: 'nope' })
    await until(() => !pads.state().on)
  })

  it('turns away another site’s page', async () => {
    const { url } = await pads.start()
    await expect(new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://${new URL(url).host}/pad`, { headers: { origin: 'https://evil.example' } })
      ws.onopen = resolve
      ws.onerror = () => reject(new Error('refused'))
    })).rejects.toThrow('refused')
  })

  it('lets go when a phone goes, and keeps its place for it', async () => {
    const { url } = await pads.start()
    const g = await join(url)
    g.send({ t: 'pad', buttons: ['ok'], x: 1, y: 0 })
    await until(() => events.some((e) => e.pressed?.includes('ok')))
    const color = g.got[0].color
    g.ws.close()
    await until(() => events.some((e) => e.kind === 'gone'))
    expect(pads.state().players).toMatchObject([{ here: false }])
    await join(url, { name: '' })
    await until(() => pads.state().players[0].here)
    expect(pads.state().players).toMatchObject([{ name: 'Sam', color }])
  })

  it('holds so many', async () => {
    const { url } = await pads.start()
    for (let i = 0; i < MAX_GUESTS; i++) await join(url, { me: me(i) })
    await until(() => pads.state().players.length === MAX_GUESTS)
    expect(new Set(pads.state().players.map((p) => p.color)).size).toBe(MAX_GUESTS)
    const late = await join(url, { me: me('a') })
    await until(() => late.got.find((m) => m.t === 'bye' && m.why === 'full'))
  })

  it('ends by itself when nobody is there, and tells everyone when it’s stopped', async () => {
    const { url } = await pads.start()
    const g = await join(url)
    await until(() => g.got.length)
    pads.stop()
    await until(() => g.got.find((m) => m.t === 'bye') && g.closed)
    await expect(get(url)).rejects.toThrow()
    clock = 0
    await pads.start()
    clock = IDLE_MS + 1
    await until(() => !pads.state().on)
  })
})

describe('its parts', () => {
  it('finds the address a phone can reach', () => {
    const v4 = (address, internal = false) => [{ address, family: 'IPv4', internal }]
    expect(homeAddress({ lo: v4('127.0.0.1', true), docker0: v4('172.17.0.1'), en0: v4('10.0.0.5') })).toBe('10.0.0.5')
    expect(homeAddress({ utun3: v4('10.8.0.2'), 'Wi-Fi': v4('192.168.1.9') })).toBe('192.168.1.9')
    expect(homeAddress({ eth0: v4('203.0.113.9') })).toBe('')
    expect(['192.168.0.2', '::ffff:10.0.0.1', '172.31.0.1'].every(isHomeAddress)).toBe(true)
    expect(['8.8.8.8', '172.32.0.1', '10.evil.com', 'fe80::1', undefined].some(isHomeAddress)).toBe(false)
  })
  it('makes the hash a WebSocket asks for', () => {
    for (const s of ['', 'abc', 'x'.repeat(55), 'x'.repeat(64), 'y'.repeat(200)]) expect(Buffer.from(sha1(Buffer.from(s))).toString('hex')).toBe(crypto.createHash('sha1').update(s).digest('hex'))
  })
  it('refuses frames no page of ours sends', () => {
    expect(readFrame(Buffer.from([0x81]))).toBe(null)
    expect(readFrame(Buffer.from([0x81, 2, 1, 1]))).toEqual({ bad: true }) // not masked
    expect(readFrame(Buffer.from([0x01, 0x80, 0, 0, 0, 0]))).toEqual({ bad: true }) // in parts
    expect(readFrame(Buffer.from([0x81, 0xff, 0, 0, 0, 0]))).toEqual({ bad: true }) // huge
  })
})
