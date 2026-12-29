// The phone in the sealed sync (mobile/backend/lib/sealed-sync.mjs, ADR-0056 amendment): it runs
// the shared engine over its own Vault Autobase, keeps one file encrypted under the keystore's
// key, and trades logins with a computer running the same engine.
import { describe, it, expect, beforeAll } from 'vitest'
import { createRequire } from 'module'
import path from 'path'
import * as S from '../../shared/sealed-sync.mjs'
import { createSealedSync } from '../../shared/sealed-sync-engine.mjs'
import { decodeInlineJson } from '../../shared/fs-core.mjs'
import { createPhoneSealedSync } from '../../mobile/backend/lib/sealed-sync.mjs'

const b4a = createRequire(path.join(process.cwd(), 'mobile', 'package.json'))('b4a')

let sodium
let crypto
beforeAll(() => {
  sodium = createRequire(path.join(process.cwd(), 'mobile', 'package.json'))('sodium-universal')
  crypto = S.cryptoFromSodium(sodium)
})

const COMPUTER = 'a'.repeat(64)
const PHONE = 'f'.repeat(64)
const GH = 'https://github.com'
const EX = 'https://example.com'

// The phone's Vault Autobase, as far as the lib uses it: a linearised view of inline records.
function fakeBase (writerKey) {
  const recs = new Map()
  return {
    recs,
    key: b4a.from('11'.repeat(32), 'hex'),
    local: { key: b4a.from(writerKey, 'hex') },
    writable: true,
    view: {
      get: async (p) => (recs.has(p) ? { key: p, value: recs.get(p) } : null),
      createReadStream ({ gte, lt }) {
        const keys = [...recs.keys()].filter((k) => k >= gte && k < lt).sort()
        return (async function * () { for (const k of keys) yield { key: k, value: recs.get(k) } })()
      }
    },
    async append (op) {
      if (op.op === 'put') recs.set(op.path, { metadata: op.metadata, blob: null, value: op.value })
      else if (op.op === 'del') recs.delete(op.path)
    },
    async update () {}
  }
}

const decoded = (base, p) => (base.recs.has(p) ? decodeInlineJson(base.recs.get(p), b4a) : null)

function listDevice (base, key, platform) {
  return base.append({ op: 'put', path: `/.vault/devices/${key}.json`, value: b4a.toString(b4a.from(JSON.stringify({ key, platform })), 'base64'), metadata: {} })
}

// A computer on the same records, with the engine desktop runs.
function computer (base, clock) {
  const logins = new Map()
  const never = new Set()
  let state = null
  const vault = {
    read: async (p) => decoded(base, p),
    list: async (prefix) => [...base.recs.keys()].filter((p) => p.startsWith(prefix)).sort().map((p) => ({ path: p, value: decoded(base, p) })),
    put: async (p, obj) => base.append({ op: 'put', path: p, value: b4a.toString(b4a.from(JSON.stringify(obj)), 'base64'), metadata: {} }),
    del: async (p) => base.append({ op: 'del', path: p })
  }
  const secrets = new Map()
  const c = {
    logins,
    never,
    secrets,
    save (origin, username, password, at = clock.now()) {
      logins.set(`${origin}\n${username}`, { origin, username, password, createdAt: at, updatedAt: at, lastUsedAt: null })
    }
  }
  c.sync = createSealedSync({
    crypto,
    vault,
    me: async () => COMPUTER,
    devices: async () => (await vault.list('/.vault/devices/')).map((r) => r.value),
    vaultId: async () => '11'.repeat(32),
    now: () => clock.now(),
    collections: [{
      kind: 'secret',
      list: async () => [...secrets].map(([name, v]) => ({ name, data: v.data, stamp: v.stamp })),
      apply: async ({ upserts, removes }) => {
        for (const it of upserts) secrets.set(it.name, { data: it.data, stamp: it.stamp })
        for (const n of removes) secrets.delete(n)
      }
    }],
    local: {
      list: async () => [...logins.values()].map(({ password, ...l }) => l),
      never: async () => [...never],
      password: async (o, u) => logins.get(`${o}\n${u}`)?.password ?? null,
      apply: async ({ upserts, removes, neverAdd, neverRemove }) => {
        for (const u of upserts) logins.set(`${u.origin}\n${u.username}`, { ...u })
        for (const r of removes) logins.delete(`${r.origin}\n${r.username}`)
        for (const o of neverAdd) never.add(o)
        for (const o of neverRemove) never.delete(o)
      }
    },
    keystore: { wrap: async (b) => S.toBase64(b), unwrap: async (s) => S.fromBase64(s) },
    state: { load: async () => state && JSON.parse(JSON.stringify(state)), save: async (s) => { state = JSON.parse(JSON.stringify(s)) } }
  })
  return c
}

function phone (base, clock, store = { file: null, on: null }) {
  const p = createPhoneSealedSync({
    sodium,
    getVault: () => base,
    file: { read: () => store.file, write: (s) => { store.file = s }, remove: () => { store.file = null } },
    settings: { read: () => store.on, write: (s) => { store.on = s } },
    now: () => clock.now()
  })
  return { p, store }
}

async function world () {
  const base = fakeBase(PHONE)
  let t = Date.parse('2026-12-28T10:00:00.000Z')
  const clock = { now: () => new Date((t += 1000)).toISOString() }
  await listDevice(base, COMPUTER, 'desktop')
  await listDevice(base, PHONE, 'mobile')
  const comp = computer(base, clock)
  const ph = phone(base, clock)
  const settle = async (rounds = 3) => {
    for (let i = 0; i < rounds; i++) {
      await comp.sync.run()
      await ph.p.runNow()
    }
  }
  return { base, clock, comp, ph, settle }
}

describe('the phone in the sealed sync', () => {
  it('does nothing without the keystore’s key, then gets the computer’s passwords', async () => {
    const { base, comp, ph, settle } = await world()
    comp.save(GH, 'ilya', 'gh-secret')
    comp.never.add('https://news.ycombinator.com')
    await settle()
    expect(ph.p.status().state).toBe('locked')
    expect(base.recs.has(S.boxPath(PHONE))).toBe(false)

    ph.p.setKey(ph.p.newKey())
    await settle()
    expect(ph.p.status()).toMatchObject({ state: 'on', computers: 1, count: 1 })
    expect(ph.p.list()).toEqual({
      logins: [expect.objectContaining({ origin: GH, username: 'ilya' })],
      never: ['https://news.ycombinator.com']
    })
    expect(ph.p.list().logins[0].password).toBeUndefined()
    expect(ph.p.reveal(GH, 'ilya')).toBe('gh-secret')
  })

  it('keeps its copy encrypted: no site, username or password in the file', async () => {
    const { comp, ph, settle } = await world()
    comp.save(GH, 'ilya', 'gh-secret')
    ph.p.setKey(ph.p.newKey())
    await settle()
    expect(ph.store.file).toBeTruthy()
    for (const word of ['github', 'ilya', 'gh-secret']) expect(ph.store.file).not.toContain(word)
  })

  it('a delete on the phone reaches the computer; a new password on the computer reaches the phone', async () => {
    const { comp, ph, settle } = await world()
    comp.save(GH, 'ilya', 'gh-secret')
    comp.save(EX, 'me@example.com', 'ex-secret')
    ph.p.setKey(ph.p.newKey())
    await settle()
    expect(ph.p.remove(GH, 'ilya')).toBe(true)
    comp.save(EX, 'me@example.com', 'ex-new')
    await settle()
    expect([...comp.logins.keys()]).toEqual([`${EX}\nme@example.com`])
    expect(ph.p.list().logins.map((l) => l.origin)).toEqual([EX])
    expect(ph.p.reveal(EX, 'me@example.com')).toBe('ex-new')
  })

  it('a lost keystore key starts over and pulls everything again, deleting nothing', async () => {
    const { comp, ph, settle, base, clock } = await world()
    comp.save(GH, 'ilya', 'gh-secret')
    ph.p.setKey(ph.p.newKey())
    await settle()
    // The app's files stay, its keystore entry is gone: a new key that can't open the old file.
    const again = phone(base, clock, ph.store)
    again.p.setKey(again.p.newKey())
    for (let i = 0; i < 3; i++) { await comp.sync.run(); await again.p.runNow() }
    expect(again.p.reveal(GH, 'ilya')).toBe('gh-secret')
    expect(comp.logins.has(`${GH}\nilya`)).toBe(true)
  })

  it('off takes its box and keys out of the Vault and forgets its copy', async () => {
    const { base, comp, ph, settle } = await world()
    comp.save(GH, 'ilya', 'gh-secret')
    ph.p.setKey(ph.p.newKey())
    await settle()
    expect(base.recs.has(S.boxPath(PHONE))).toBe(true)
    await ph.p.setOn(false)
    expect(base.recs.has(S.boxPath(PHONE))).toBe(false)
    expect([...base.recs.keys()].some((k) => k.startsWith(S.KEYS_PREFIX + PHONE))).toBe(false)
    expect(ph.store.file).toBe(null)
    expect(ph.p.status()).toMatchObject({ on: false, state: 'off', count: 0 })
    // and the computer's passwords are untouched
    await settle()
    expect(comp.logins.has(`${GH}\nilya`)).toBe(true)
    // On again: handed the key again
    await ph.p.setOn(true)
    await settle()
    expect(ph.p.reveal(GH, 'ilya')).toBe('gh-secret')
  })

  it('a phone that can’t write the Vault yet waits; with no Vault it says so', async () => {
    const { base, ph } = await world()
    ph.p.setKey(ph.p.newKey())
    base.writable = false
    await ph.p.runNow()
    expect(ph.p.status().state).toBe('no-vault')
    const lone = phone(null, { now: () => new Date().toISOString() })
    lone.p.setKey(lone.p.newKey())
    await lone.p.runNow()
    expect(lone.p.status().state).toBe('no-vault')
  })

  it('gets the logins key only: it can’t open a Secret, and never makes a key of its own', async () => {
    const { base, comp, ph, settle } = await world()
    comp.save(GH, 'ilya', 'gh-secret')
    comp.secrets.set('GITHUB_TOKEN', { data: { rec: { name: 'GITHUB_TOKEN' }, value: 'ghp_x' }, stamp: '2026-12-28T09:00:00.000Z' })
    ph.p.setKey(ph.p.newKey())
    await settle()
    expect(ph.p.list().logins.length).toBe(1)
    const current = decoded(base, S.CURRENT_PATH)
    const phoneKeys = [...base.recs.keys()].filter((k) => k.startsWith(S.KEYS_PREFIX + PHONE))
    expect(phoneKeys.map((k) => decoded(base, k).scope)).toEqual(['logins'])
    expect(phoneKeys.map((k) => decoded(base, k).keyId)).toEqual([current.loginsKeyId])
    expect(decoded(base, S.boxPath(PHONE)).scope).toBe('logins')
    // What the phone keeps can't open the Secret's record.
    const box = JSON.parse(ph.store.file)
    expect(box.data).not.toContain('ghp_x')
    // With the computer's keys gone from the Vault, the phone waits instead of making new ones.
    for (const k of [...base.recs.keys()].filter((k) => k.startsWith(S.KEYS_PREFIX + COMPUTER))) base.recs.delete(k)
    await base.append({ op: 'del', path: S.CURRENT_PATH })
    const s = await ph.p.runNow()
    expect(s.state).toBe('waiting')
    expect(decoded(base, S.CURRENT_PATH)).toBe(null)
    // The computer makes new ones, and the Secret is still its own.
    await settle()
    expect(decoded(base, S.CURRENT_PATH).keyId).not.toBe(current.keyId)
    expect(ph.p.list().logins.length).toBe(1)
  })
})

describe('the Passwords screen’s wording (mobile/lib/passwordsView.ts)', () => {
  it('groups by site, searches every word, and says where the sync is', async () => {
    const v = await import('../../mobile/lib/passwordsView.ts')
    const logins = [
      { origin: 'https://github.com', username: 'zed' },
      { origin: 'http://localhost:8099', username: 'tester' },
      { origin: 'https://github.com', username: 'ilya' }
    ]
    expect(v.groupBySite(logins).map((g) => [g.site, g.logins.map((l) => l.username)])).toEqual([
      ['github.com', ['ilya', 'zed']],
      ['localhost:8099', ['tester']]
    ])
    expect(logins.filter((l) => v.matchesLogin(l, 'GIT ily')).map((l) => l.username)).toEqual(['ilya'])
    expect(v.matchesLogin(logins[0], 'https')).toBe(false)
    const now = Date.parse('2026-12-28T12:00:00Z')
    expect(v.statusLine({ on: true, state: 'on', computers: 2, at: '2026-12-28T11:58:00Z' }, now)).toBe('Synced with 2 of your devices, 2 minutes ago.')
    expect(v.statusLine({ on: true, state: 'on', computers: 1, at: null }, now)).toBe('Synced with one of your devices.')
    expect(v.statusLine({ on: false, state: 'off', computers: 0, at: null })).toMatch(/aren’t kept on this phone/)
    expect(v.statusLine(null)).toBe('Checking…')
  })
})
