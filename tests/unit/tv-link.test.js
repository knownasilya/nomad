// Linking a TV with the code on its screen (shared/tv-link.mjs, ADR-0065). The last part links one over a
// local DHT testnet, with the phone's own code on the phone's side (mobile/backend/lib/add-tv.mjs) and
// the TV's on the other.

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { createRequire } from 'module'
import path from 'path'
import os from 'os'
import fs from 'fs'
import { makeCode, showCode, readCode, linkOf, keysOf, createMeeting, CODE_LENGTH } from '../../shared/tv-link.mjs'
import { createTvLink } from '../../mobile/backend/lib/tv-link.mjs'
import { addTv } from '../../mobile/backend/lib/add-tv.mjs'
import { localKeyOf, openVault, pairDevice } from '../../mobile/backend/lib/vault.mjs'
import { openAutobaseDrive } from '../../mobile/backend/lib/drive-manager.mjs'
import { decodeInlineJson } from '../../shared/fs-core.mjs'
import { tvCodeIn, routeLink } from '../../mobile/lib/webLinks.ts'
import { isBrowserLink } from '../../mobile/lib/systemLinks.ts'

const rq = createRequire(path.join(process.cwd(), 'mobile', 'package.json'))
const Corestore = rq('corestore')
const Hyperswarm = rq('hyperswarm')
const BlindPairing = rq('blind-pairing')
const createTestnet = rq('hyperdht/testnet')
const b4a = rq('b4a')
const sodium = rq('sodium-universal')
const lib = { Protomux: rq('protomux'), c: rq('compact-encoding'), b4a, sodium }
const randomBytes = (n) => { const b = b4a.alloc(n); sodium.randombytes_buf(b); return b }
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'nomad-tv-link-'))
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

describe('the code', () => {
  it('is 12 letters and numbers nobody mixes up, shown in fours', () => {
    const code = makeCode(randomBytes)
    expect(code).toHaveLength(CODE_LENGTH)
    expect(code).not.toMatch(/[01OI]/)
    expect(showCode('K7QP2MXD9RTA')).toBe('K7QP-2MXD-9RTA')
  })

  it('is read however it was typed', () => {
    expect(readCode(' k7qp 2mxd-9rta ')).toBe('K7QP2MXD9RTA')
    for (const bad of ['', null, 'K7QP-2MXD', 'K7QP-2MXD-9RTO', 'K7QP-2MXD-9RTA-X']) expect(readCode(bad)).toBe(null)
  })

  it('is in the QR code as a link the phone opens as a TV, and nothing else is', () => {
    const link = linkOf('K7QP-2MXD-9RTA')
    expect(link).toBe('https://nomad.pages.dev/tv/#K7QP2MXD9RTA')
    expect(readCode(tvCodeIn(link))).toBe('K7QP2MXD9RTA')
    expect(routeLink('nomad-tv:k7qp-2mxd-9rta')).toEqual({ to: 'tv', code: 'K7QP-2MXD-9RTA' })
    expect(isBrowserLink(link) && isBrowserLink('nomad-tv:K7QP2MXD9RTA')).toBe(true)
    for (const other of ['https://nomad.pages.dev/tv/', 'https://nomad.pages.dev/tv/#hello', 'https://evil.example/tv/#K7QP2MXD9RTA', 'nomad-tv:x']) {
      expect(tvCodeIn(other)).toBe(null)
      expect(routeLink(other).to).toBe('page')
    }
  })

  it('gives both sides the same keys, and another code others', async () => {
    const [a, b, other] = await Promise.all(['K7QP2MXD9RTA', 'K7QP2MXD9RTA', 'K7QP2MXD9RTB'].map((c) => keysOf(c, lib)))
    expect(b4a.equals(a.topic, b.topic) && b4a.equals(a.key, b.key)).toBe(true)
    expect(b4a.equals(a.topic, other.topic) || b4a.equals(a.key, other.key)).toBe(false)
  })
})

describe('a phone links a TV', () => {
  let testnet
  const closing = []
  const swarmOf = (store) => {
    const swarm = new Hyperswarm({ bootstrap: testnet.bootstrap })
    if (store) swarm.on('connection', (conn) => store.replicate(conn))
    closing.push(() => swarm.destroy())
    return swarm
  }
  beforeAll(async () => { testnet = await createTestnet(4, { teardown: () => {} }) })
  afterAll(async () => {
    await Promise.all(closing.map((f) => f().catch(() => {})))
    await testnet.destroy()
  }, 20000)

  it('by its code: the TV can write the Vault, and a wrong key or a stranger gets nothing', async () => {
    const phoneStore = new Corestore(tmp())
    const vault = openAutobaseDrive(phoneStore, null)
    await vault.ready()
    const phone = swarmOf(phoneStore)
    phone.join(vault.discoveryKey)

    const tvStore = new Corestore(tmp())
    const tv = swarmOf(tvStore)
    let paired
    const linked = new Promise((resolve) => { paired = resolve })
    const link = createTvLink({
      swarm: tv,
      deviceKey: () => localKeyOf(tvStore),
      randomBytes,
      lib,
      pair: (code, name) => pairDevice({ store: tvStore, swarm: tv, code, name, platform: 'tv' }).then(paired)
    })
    const { code } = await link.code('Living room TV')
    expect((await link.code('Living room TV')).code).toBe(code)
    await wait(300)

    // Someone on the same topic who doesn't have the code's key reads nothing.
    const { topic } = await keysOf(readCode(code), lib)
    const heard = []
    const stranger = createMeeting({ swarm: swarmOf(), role: 'computer', topic, key: randomBytes(32), lib, onFrame: (f) => heard.push(f) })

    const deps = { vault, swarm: phone, pairing: new BlindPairing(phone, { poll: 500 }), lib }
    await expect(addTv('nonsense', deps)).rejects.toThrow('12 letters')
    expect(await addTv(code, deps)).toEqual({ name: 'Living room TV' })
    const { vaultKey, deviceKey } = await linked
    expect(vaultKey).toBe(b4a.toString(vault.key, 'hex'))
    const record = decodeInlineJson((await vault.view.get(`/.vault/devices/${deviceKey}.json`)).value, b4a)
    expect(record).toMatchObject({ key: deviceKey, name: 'Living room TV', platform: 'tv' })

    const onTv = await openVault(tvStore, tv, vaultKey)
    for (let i = 0; i < 100 && !onTv.writable; i++) { await wait(100); await onTv.update() }
    expect(onTv.writable).toBe(true)
    expect(heard).toEqual([])
    await stranger.close()
    closing.unshift(() => vault.close(), () => onTv.close())
  }, 40000)

  it('says so when no TV shows the code', async () => {
    const vault = { writable: true, key: randomBytes(32) }
    await expect(addTv('K7QP-2MXD-9RTA', { vault, swarm: swarmOf(), pairing: null, lib, findMs: 300 })).rejects.toThrow('No TV with that code answered')
    await expect(addTv('K7QP-2MXD-9RTA', { vault: { writable: false }, lib })).rejects.toThrow('can’t write to your Vault yet')
  })
})
