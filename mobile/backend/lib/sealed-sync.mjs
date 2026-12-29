// The phone's side of the sealed sync (ADR-0056 amendment, shared/sealed-sync*.mjs): saved
// passwords from the user's computers, sealed with a key only the user's Devices hold. The phone
// runs the same engine as desktop (app/bg/lib/sealed-sync.ts): it publishes its own box in the
// Vault, a computer seals the sync key to it, and from then on it merges logins and Never sites
// both ways. A delete here reaches the computers as a tombstone.
//
// What it keeps: one file, `<storage>/sealed-sync.json`, holding the engine's state (box, keys,
// base) and the logins with their passwords, encrypted as a whole with crypto_secretbox under a
// key the app keeps in Android's keystore (expo-secure-store, mobile/lib/sealedSyncKey.ts). The
// UI hands that key over (`setKey`) each time the app starts; it is only ever in memory here. With
// no key, nothing runs and nothing can be read. A file the key can't open (the app's data kept,
// its keystore entry lost) is dropped whole, state and logins together, so the next round pulls
// everything again and never mistakes the empty list for deletions.
//
// Passkeys and Secrets are left out: the phone runs the engine with `scope: 'logins'`, so it gets
// only the logins key and can't open them at all (and it couldn't use either yet: Android's WebView
// has no WebAuthn hook for Nomad, and the phone's AI turns run on a computer). It never makes,
// replaces or hands on a key either: the computers do, and seal the logins key to it.
//
// The switch is this phone's own (`setOn`, kept in `<storage>/sealed-sync-on.json`). Off deletes
// the copy here and this phone's box and key records, so the computers stop sealing to it.

import b4a from 'b4a'
import * as S from '../../../shared/sealed-sync.mjs'
import { createSealedSync } from '../../../shared/sealed-sync-engine.mjs'
import { utf8, fromUtf8 } from '../../../shared/inbox.mjs'
import { decodeInlineJson } from '../../../shared/fs-core.mjs'
import { inlineOp } from './vault.mjs'

const FILE_VERSION = 1
const VAULT_DEBOUNCE_MS = 1500
const LOCAL_DEBOUNCE_MS = 300
const RETRY_MS = 15000
const MAX_PASSWORD = 4096

const hex = (b) => (b ? b4a.toString(b, 'hex') : null)

/**
 * @param {object} deps
 * @param {any} deps.sodium            sodium-universal
 * @param {() => any} deps.getVault    the opened Vault Autobase, or null
 * @param {{ read(): string | null, write(s: string): void, remove(): void }} deps.file      the encrypted copy
 * @param {{ read(): string | null, write(s: string): void }} deps.settings                  the switch
 * @param {(status: object) => void} [deps.onStatus]
 * @param {() => string} [deps.now]
 * @param {{ info: Function, warn: Function }} [deps.log]
 */
export function createPhoneSealedSync (deps) {
  const crypto = S.cryptoFromSodium(deps.sodium)
  const log = deps.log || { info () {}, warn () {} }
  const now = deps.now || (() => new Date().toISOString())

  let localKey = null // Uint8Array(32), from the keystore
  let data = null // { state, logins: [{ origin, username, password, createdAt, updatedAt, lastUsedAt }], never: [] }
  let status = { on: true, state: 'starting', computers: 0, at: null }
  let timer = null
  let retry = null
  let inflight = null // the engine's round, while one runs

  function isOn () {
    try {
      const raw = deps.settings.read()
      return raw === null ? true : JSON.parse(raw).on !== false
    } catch {
      return true
    }
  }

  function emptyData () {
    return { state: null, logins: [], never: [] }
  }

  // The whole file, opened with the keystore's key. Anything wrong with it starts over.
  function load () {
    if (data) return data
    data = emptyData()
    let raw = null
    try { raw = deps.file.read() } catch {}
    if (!raw) return data
    try {
      const f = JSON.parse(raw)
      if (f.v !== FILE_VERSION) throw new Error('version')
      const plain = crypto.secretboxOpen(S.fromBase64(f.data), S.fromBase64(f.nonce), localKey)
      if (!plain) throw new Error('key')
      const d = JSON.parse(fromUtf8(plain))
      data = {
        state: d.state || null,
        logins: Array.isArray(d.logins) ? d.logins : [],
        never: Array.isArray(d.never) ? d.never : []
      }
    } catch (e) {
      log.warn('Sealed sync: this phone’s copy can’t be opened, starting over', { error: String(e?.message || e) })
      data = emptyData()
    }
    return data
  }

  function save () {
    const nonce = crypto.randomBytes(24)
    const sealed = crypto.secretbox(utf8(JSON.stringify(data)), nonce, localKey)
    deps.file.write(JSON.stringify({ v: FILE_VERSION, nonce: S.toBase64(nonce), data: S.toBase64(sealed) }))
  }

  // The Vault, through the phone's opened Autobase.
  const vault = {
    async read (path) {
      const base = deps.getVault()
      const node = base ? await base.view.get(path) : null
      return node ? decodeInlineJson(node.value, b4a) : null
    },
    async list (prefix) {
      const base = deps.getVault()
      if (!base) return []
      const out = []
      for await (const node of base.view.createReadStream({ gte: prefix, lt: prefix + '\xff' })) {
        const value = decodeInlineJson(node.value, b4a)
        if (value) out.push({ path: node.key, value })
      }
      return out
    },
    async put (path, obj) {
      const base = deps.getVault()
      await base.append(inlineOp(path, obj))
      await base.update()
    },
    async del (path) {
      const base = deps.getVault()
      await base.append({ op: 'del', path })
      await base.update()
    }
  }

  const engine = createSealedSync({
    crypto,
    vault,
    me: () => {
      const base = deps.getVault()
      return base?.writable ? hex(base.local?.key) : null
    },
    devices: async () => (await vault.list('/.vault/devices/')).map((r) => r.value).filter((d) => d && d.key),
    // Only the logins key: a phone can never open a passkey or a Secret, and never makes a key.
    scope: 'logins',
    vaultId: () => hex(deps.getVault()?.key),
    local: {
      list: () => load().logins.map(({ password, ...l }) => l),
      never: () => [...load().never],
      password: (origin, username) => load().logins.find((l) => l.origin === origin && l.username === username)?.password ?? null,
      apply: (changes) => applySynced(changes)
    },
    collections: [],
    // The file is encrypted as a whole, so the box and keys inside it need no second wrap.
    keystore: {
      wrap: (bytes) => S.toBase64(bytes),
      unwrap: (s) => S.fromBase64(s)
    },
    state: {
      load: () => load().state,
      save: (state) => {
        load().state = state
        save()
      }
    },
    now,
    log
  })

  function applySynced ({ upserts = [], removes = [], used = [], neverAdd = [], neverRemove = [] }) {
    const d = load()
    const find = (origin, username) => d.logins.findIndex((l) => l.origin === origin && l.username === username)
    for (const u of upserts) {
      if (typeof u.password !== 'string' || !u.password || u.password.length > MAX_PASSWORD) continue
      const login = {
        origin: u.origin,
        username: u.username,
        password: u.password,
        createdAt: u.createdAt || u.updatedAt,
        updatedAt: u.updatedAt,
        lastUsedAt: u.lastUsedAt || null
      }
      const i = find(u.origin, u.username)
      if (i >= 0) d.logins[i] = login
      else d.logins.push(login)
    }
    for (const r of removes) {
      const i = find(r.origin, r.username)
      if (i >= 0) d.logins.splice(i, 1)
    }
    for (const u of used) {
      const l = d.logins[find(u.origin, u.username)]
      if (l && (!l.lastUsedAt || Date.parse(u.lastUsedAt) > Date.parse(l.lastUsedAt))) l.lastUsedAt = u.lastUsedAt
    }
    for (const o of neverAdd) if (!d.never.includes(o)) d.never.push(o)
    d.never = d.never.filter((o) => !neverRemove.includes(o))
    save()
  }

  function setStatus (next) {
    const same = JSON.stringify(next) === JSON.stringify(status)
    status = next
    if (!same) deps.onStatus?.(status)
  }

  async function runNow () {
    if (!isOn()) return setStatus({ on: false, state: 'off', computers: 0, at: null })
    if (!localKey) return setStatus({ on: true, state: 'locked', computers: 0, at: null })
    if (!deps.getVault()) return setStatus({ on: true, state: 'no-vault', computers: 0, at: null })
    inflight = engine.run()
    const s = await inflight.finally(() => { inflight = null })
    setStatus({ on: true, ...s })
    clearTimeout(retry)
    // A phone that just linked can't write the Vault until a computer finishes adding it, and that
    // brings no Vault update of its own here: try again.
    if (s.state === 'not-ready' || s.state === 'waiting' || s.state === 'error') {
      retry = setTimeout(() => runNow().catch(() => {}), RETRY_MS)
    }
    return status
  }

  function schedule (ms) {
    clearTimeout(timer)
    timer = setTimeout(() => runNow().catch(() => {}), ms)
  }

  // The keystore's key arrives from the UI.
  function setKey (b64) {
    const k = S.fromBase64(String(b64 || ''))
    if (k.length !== 32) throw new Error('Not a key')
    if (localKey && b4a.equals(localKey, k)) return status
    localKey = k
    data = null
    schedule(0)
    return status
  }

  function newKey () {
    return S.toBase64(crypto.randomBytes(32))
  }

  function requireKey () {
    if (!localKey) throw new Error('Passwords are locked. Open Nomad again to unlock them.')
  }

  function list () {
    if (!localKey) return { logins: [], never: [] }
    const d = load()
    return {
      logins: d.logins
        .map(({ password, ...l }) => l)
        .sort((a, b) => a.origin.localeCompare(b.origin) || a.username.localeCompare(b.username)),
      never: [...d.never].sort()
    }
  }

  function reveal (origin, username) {
    requireKey()
    const l = load().logins.find((x) => x.origin === origin && x.username === username)
    if (!l) throw new Error('That password isn’t here any more')
    return l.password
  }

  function remove (origin, username) {
    requireKey()
    const d = load()
    const before = d.logins.length
    d.logins = d.logins.filter((l) => !(l.origin === origin && l.username === username))
    if (d.logins.length === before) return false
    save()
    schedule(LOCAL_DEBOUNCE_MS)
    return true
  }

  function forgetNever (origin) {
    requireKey()
    const d = load()
    if (!d.never.includes(origin)) return false
    d.never = d.never.filter((o) => o !== origin)
    save()
    schedule(LOCAL_DEBOUNCE_MS)
    return true
  }

  // Off: this phone stops, forgets what it has, and takes its box and keys out of the Vault so
  // the computers seal nothing more to it.
  async function setOn (on) {
    deps.settings.write(JSON.stringify({ on: !!on }))
    if (on) {
      schedule(0)
      return status
    }
    clearTimeout(timer)
    clearTimeout(retry)
    await engineIdle()
    await dropOwnRecords().catch((e) => log.warn('Sealed sync: couldn’t take this phone’s box out of the Vault', { error: String(e?.message || e) }))
    wipe()
    setStatus({ on: false, state: 'off', computers: 0, at: null })
    return status
  }

  // Lets a round that already started finish (without starting one).
  async function engineIdle () {
    try { await inflight } catch {}
  }

  async function dropOwnRecords () {
    const base = deps.getVault()
    if (!base?.writable) return
    const me = hex(base.local?.key)
    if (!me) return
    for (const { path } of await vault.list(S.KEYS_PREFIX + me + '/')) await vault.del(path)
    if (await vault.read(S.boxPath(me))) await vault.del(S.boxPath(me))
  }

  // The phone left the Vault (unlinked here or removed elsewhere): nothing of it stays.
  function wipe () {
    data = null
    try { deps.file.remove() } catch {}
  }

  function vaultChanged () {
    if (!deps.getVault()) {
      clearTimeout(timer)
      clearTimeout(retry)
      setStatus({ on: isOn(), state: isOn() ? 'no-vault' : 'off', computers: 0, at: null })
      return
    }
    schedule(VAULT_DEBOUNCE_MS)
  }

  return {
    setKey,
    newKey,
    status: () => ({ ...status, count: localKey ? load().logins.length : 0 }),
    list,
    reveal,
    remove,
    forgetNever,
    setOn,
    wipe,
    vaultChanged,
    runNow
  }
}
