// Family-only drives on the phone and the always-on Peer (ADR-0054): the replication gate, the
// nomad/family link, and the switch. The same shared modules as desktop's app/bg/hyper/family.ts:
// shared/family-gate.mjs (which cores go where), shared/family-link.mjs (the proof) and
// shared/family-drives.mjs (the records and rules).
//
// The gate goes on the Corestore before anything opens or connects (createFamilyGateFor), and
// remembers what it knew in <storage>/family-cores.json, so after a restart a stranger who asks for a
// Family-only core by its discovery key is held before the Vault or the drive has loaded. Every
// Autobase this backend opens goes through lib/drive-manager.mjs openAutobaseDrive, which tracks its
// cores with the gate (useFamilyGate).

import Protomux from 'protomux'
import c from 'compact-encoding'
import b4a from 'b4a'
import crypto from 'hypercore-crypto'
import sodium from 'sodium-universal'
import { createFamilyGate } from '../../../shared/family-gate.mjs'
import { createFamilyLink, signsForCore } from '../../../shared/family-link.mjs'
import * as fam from '../../../shared/family-drives.mjs'
import * as sl from '../../../shared/space-library.mjs'
import { PEERS_PREFIX } from '../../../shared/peers.mjs'
import { decodeInlineJson } from '../../../shared/fs-core.mjs'
import { inlineOp } from './vault.mjs'

const FILE = 'family-cores.json'
const hex = (buf) => (buf ? b4a.toString(buf, 'hex') : null)
const log = (...args) => console.log('[family]', ...args)

function hash (bytes) {
  const out = b4a.alloc(32)
  sodium.crypto_generichash(out, bytes)
  return out
}

async function readPrefix (base, prefix) {
  const out = []
  if (!base?.view) return out
  for await (const node of base.view.createReadStream({ gte: prefix, lt: prefix + '\xff' })) {
    const rec = decodeInlineJson(node.value, b4a)
    if (rec) out.push(rec)
  }
  return out
}

/**
 * The gate, installed on `store` with what it knew last time. `fs`/`join`: the runtime's (bare-fs
 * and bare-path on the phone, node's on the Peer); `dir`: the storage folder.
 */
export function createFamilyGateFor ({ store, fs, join, dir }) {
  const gate = createFamilyGate({ b4a, discoveryKey: (k) => crypto.discoveryKey(k), log })
  const file = join(dir, FILE)
  try {
    if (fs.existsSync(file)) {
      const saved = JSON.parse(b4a.toString(fs.readFileSync(file)))
      if (saved && saved.version === 1) gate.restore(saved.drives)
    }
  } catch (err) {
    log('could not read', FILE, err && err.message)
  }
  gate.install(store)
  let timer = null
  gate.onChange(() => {
    if (timer) return
    timer = setTimeout(() => {
      timer = null
      try {
        fs.writeFileSync(file, b4a.from(JSON.stringify({ version: 1, drives: gate.snapshot() })))
      } catch (err) {
        log('could not save', FILE, err && err.message)
      }
    }, 500)
  })
  return gate
}

/**
 * The link and the records, once the swarm exists.
 * gate            from createFamilyGateFor
 * swarm           the backend's Hyperswarm
 * getVault()      the opened Vault Autobase, or null before pairing
 * libraryOf(space) -> the open Space Library ({ base, library, role, memberId, writable }) or null
 * driveOf(key)    -> the open Autobase of drive `key` (hex), or null: to note its files' cores
 */
export function createPhoneFamily ({ gate, swarm, getVault, libraryOf = async () => null, driveOf = () => null }) {
  let HypercoreClass = null
  const coreKey = (manifest) => (HypercoreClass ? HypercoreClass.key(manifest) : null)
  const signer = (kp) => (message) => (kp?.secretKey ? hex(crypto.sign(b4a.from(message), kp.secretKey)) : '')

  async function sharedSpaces () {
    const v = getVault()
    if (!v) return []
    const spaces = await readPrefix(v, '/.vault/spaces/').catch(() => [])
    return spaces.filter((s) => sl.isShared(s) && !s.movedTo && !s.removed && !s.deleted)
  }

  async function scopes () {
    const out = []
    const v = getVault()
    const local = v?.local
    if (!v || !local?.key || !local.keyPair) return out
    if (!HypercoreClass) HypercoreClass = local.constructor
    out.push({ id: fam.VAULT_SCOPE, key: hex(v.key), writerKey: hex(local.key), publicKey: hex(local.keyPair.publicKey), sign: signer(local.keyPair) })
    for (const s of await sharedSpaces()) {
      const lib = await libraryOf(s.rootDriveKey).catch(() => null)
      const l = lib?.base?.local
      if (!lib || !l?.key || !l.keyPair) continue
      out.push({ id: fam.spaceScope(lib.library), key: lib.library, writerKey: hex(l.key), publicKey: hex(l.keyPair.publicKey), sign: signer(l.keyPair) })
    }
    return out
  }

  async function listedNow (scope, key) {
    const v = getVault()
    if (!v) return false
    if (scope === fam.VAULT_SCOPE) {
      const [devices, peers] = await Promise.all([readPrefix(v, '/.vault/devices/'), readPrefix(v, PEERS_PREFIX)])
      return fam.listedFor(scope, key, { devices: devices.map((d) => d.key), peers: peers.map((p) => p.key) })
    }
    const library = fam.scopeLibrary(scope)
    const space = library && (await sharedSpaces()).find((s) => s.library === library)
    if (!space) return false
    const lib = await libraryOf(space.rootDriveKey).catch(() => null)
    if (!lib) return false
    return fam.listedFor(scope, key, { members: (await readPrefix(lib.base, sl.MEMBERS_PREFIX)).filter(sl.isMember) })
  }

  async function check (scope, key, publicKey, message, sigHex) {
    try {
      if (!(await listedNow(scope, key))) return false
      if (message === null) return true
      if (!signsForCore({ b4a, coreKey }, key, publicKey)) return false
      const sig = b4a.from(sigHex, 'hex')
      return sig.length === 64 && crypto.verify(b4a.from(message), sig, b4a.from(publicKey, 'hex'))
    } catch (err) {
      log('proof check failed', err && err.message)
      return false
    }
  }

  // Every Family-only drive this Device knows, with its scopes; null when something couldn't be read.
  async function readAll () {
    try {
      const v = getVault()
      const own = v ? await readPrefix(v, fam.VAULT_FAMILY_PREFIX) : []
      const libraries = []
      for (const s of await sharedSpaces()) {
        const lib = await libraryOf(s.rootDriveKey).catch(() => null)
        if (!lib) continue
        watch(lib.base)
        libraries.push({ library: lib.library, records: await readPrefix(lib.base, fam.LIB_FAMILY_PREFIX) })
      }
      return fam.familyScopes(own, libraries)
    } catch (err) {
      log('could not read the family-only drives', err && err.message)
      return null
    }
  }

  // A Library's records or members change: look again, once for a burst.
  const watched = new WeakSet()
  let soon = null
  function watch (base) {
    if (!base || watched.has(base) || typeof base.on !== 'function') return
    watched.add(base)
    base.on('update', () => {
      clearTimeout(soon)
      soon = setTimeout(() => changed(), 1000)
    })
  }

  let running = null
  let again = false
  function sync () {
    if (running) {
      again = true
      return running
    }
    running = (async () => {
      do {
        again = false
        const map = await readAll()
        if (!map) break
        for (const d of gate.familyDrives()) if (!map.has(d)) gate.setFamily(d, null)
        for (const [d, sc] of map) {
          const was = gate.isFamily(d)
          gate.setFamily(d, sc)
          if (!was) noteFiles(d).catch(() => {})
        }
      } while (again)
    })().finally(() => { running = null })
    return running
  }

  // The blobs cores a drive's files are in, from its view, for a drive just switched on.
  async function noteFiles (drive) {
    const base = driveOf(drive)
    if (!base?.view) return
    const seen = new Set()
    for await (const node of base.view.createReadStream()) {
      const k = node?.value?.blob?.core
      if (typeof k === 'string' && /^[0-9a-f]{64}$/.test(k) && !seen.has(k)) {
        seen.add(k)
        gate.addCore(drive, hex(crypto.discoveryKey(b4a.from(k, 'hex'))))
      }
    }
  }

  const link = createFamilyLink({
    swarm,
    Protomux,
    c,
    b4a,
    hash,
    randomHex: () => hex(crypto.randomBytes(32)),
    scopes,
    check,
    onProof: (mux, scope, up) => (up ? gate.prove(mux, scope) : gate.unprove(mux, scope)),
    log
  })

  function install () {
    link.install()
    sync().catch(() => {})
  }

  // The Vault or a Library changed: the records again, new tags, and every proof checked again.
  function changed () {
    sync().catch(() => {})
    link.refresh().catch(() => {})
    link.recheck().catch(() => {})
  }

  return { install, changed, sync, gate }
}

/**
 * The switch on the phone. `where`: { rootDriveKey, name } of the Space whose library has the
 * drive, or null; `autobase`: whether it is an Autobase drive.
 */
export async function familyStatus ({ gate, getVault, libraryOf }, drive, where, { autobase = true } = {}) {
  const on = gate.isFamily(drive)
  const share = where ? await libraryOf(where.rootDriveKey).catch(() => null) : null
  const shared = !!share
  const members = shared ? (await readPrefix(share.base, sl.MEMBERS_PREFIX)).filter(sl.isMember).length : 0
  const reason = getVault() ? fam.switchError({ inSpace: !!where, autobase, shared, role: share?.role || null }) : 'Link this phone to your other devices first'
  return {
    on,
    canChange: !reason,
    reason,
    shared,
    space: where ? { rootDriveKey: where.rootDriveKey, name: where.name || 'Space' } : null,
    words: fam.familyWords({ shared, spaceName: where?.name || '', members })
  }
}

export async function setFamilyDrive (ctx, drive, where, on, { autobase = true } = {}) {
  const st = await familyStatus(ctx, drive, where, { autobase })
  if (!st.canChange) throw new Error(st.reason || 'This drive can’t be family only')
  const v = ctx.getVault()
  const lib = st.shared ? await ctx.libraryOf(where.rootDriveKey) : null
  const base = lib ? lib.base : v
  if (!base?.writable) throw new Error(lib ? 'You can view this Space, but not change it' : 'This phone can’t write to your Vault yet')
  const path = lib ? fam.libFamilyPath(drive) : fam.vaultFamilyPath(drive)
  if (on) await base.append(inlineOp(path, fam.makeFamilyDrive({ drive, space: where.rootDriveKey, by: hex(v?.local?.key) })))
  else await base.append({ op: 'del', path })
  await base.update()
  // An own drive's record may also sit in the Vault from before the Space was shared.
  if (!on && lib && v?.writable) {
    await v.append({ op: 'del', path: fam.vaultFamilyPath(drive) }).then(() => v.update()).catch(() => {})
  }
  if (ctx.sync) await ctx.sync()
  return familyStatus(ctx, drive, where, { autobase })
}
