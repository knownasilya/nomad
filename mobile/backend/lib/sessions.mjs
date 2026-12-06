// nomad.session on the phone (ADR-0031 §7–10, phone rollout step 4): a page in a tab asks "who are
// you?" and the phone answers with one of the user's Personas after the user says yes in its login
// sheet (mobile/components/PersonaLogin.tsx). The records are the Vault's, the same ones desktop
// reads and writes (shared/personas.mjs), so a site the user logged in to on the computer is logged in
// on the phone too, in the same Space, with the same Session id, and logging out on one logs out on
// both.
//
// The UI never says which page asks: it hands in the tab's own address (`url`), never one the page
// sent. backend.mjs makes this once (createPhoneSessions) and reaches it over RPC_APPS `personas`.
//
//   session    { space, url }                       the page's Session, or null (getCurrent)
//   loginStart { space, url, perms, maxAge }       { session } when the page already has all it
//                                                  asks for, { invalid } for a bad argument, else
//                                                  { choices } for the login sheet
//   login      { space, url, perms, maxAge, answer } the sheet's yes: makes (or widens) the Session
//   logout     { space, url }                       the page's revoke()

import b4a from 'b4a'
import sodium from 'sodium-universal'
import hcrypto from 'hypercore-crypto'
import * as pe from '../../../shared/personas.mjs'
import * as vaultApps from './vault-apps.mjs'

export function sha256hex (s) {
  const out = b4a.alloc(32)
  sodium.crypto_hash_sha256(out, b4a.from(String(s)))
  return b4a.toString(out, 'hex')
}

const THUMB_MIME = Object.fromEntries(Object.entries(pe.THUMB_TYPES).map(([m, ext]) => [ext, m]))
const HEX64 = /^[0-9a-f]{64}$/

// deps from backend.mjs:
//   vault()                     the opened Vault Autobase, or null
//   openProfile(url, ms)        -> { drive, reader } | null
//   profileWriters(drive)       -> writer keys the drive added
//   driveTitle(key)             -> a drive's /index.json title, or '' (who is asking, for a drive)
//   createPersona({ label, title, email }) -> { id }   (backend.mjs createPersona)
//   vouches                     { loginChoices(personaIds), sessionVouches(personaId, ids) }
//   randomBytes(n)              (tests pass their own)
export function createPhoneSessions (deps) {
  const randomBytes = deps.randomBytes || ((n) => hcrypto.randomBytes(n))
  // Each Persona's profile as last read (title and picture path), so a Session's view has a name
  // when the drive is slow to open.
  const profiles = new Map()

  function vault () {
    const base = deps.vault()
    if (!base) throw new Error('Link this phone to your computer to log in with a Persona')
    return base
  }

  function originOf (url) {
    const origin = pe.sessionOrigin(url)
    if (!origin) throw new Error('Only http(s):// sites and hyper:// drives (by key) can ask you to log in')
    return origin
  }

  function spaceOf (space) {
    const key = String(space || '')
    if (!HEX64.test(key)) throw new Error('This Space isn’t ready yet. Try again in a moment.')
    return key
  }

  // The Persona's profile: its manifest's title and picture path, and the picture as a data: URL
  // for the sheet when `withThumb`. Never throws.
  async function readProfile (p, { ms = 4000, withThumb = false } = {}) {
    const entry = await deps.openProfile(p.profileUrl, ms).catch(() => null)
    if (!entry) return { entry: null, info: profiles.get(p.id) || null, thumbData: null }
    let manifest = null
    const buf = await entry.reader.read('/index.json').catch(() => null)
    try { manifest = buf ? JSON.parse(b4a.toString(buf)) : null } catch {}
    const info = {
      title: String(manifest?.title || ''),
      thumb: typeof manifest?.thumb === 'string' ? manifest.thumb : ''
    }
    if (manifest) profiles.set(p.id, info)
    let thumbData = null
    const ext = info.thumb.split('.').pop().toLowerCase()
    if (withThumb && THUMB_MIME[ext]) {
      const pic = await entry.reader.read(info.thumb).catch(() => null)
      if (pic && pic.length <= pe.MAX_THUMB) thumbData = `data:${THUMB_MIME[ext]};base64,${b4a.toString(pic, 'base64')}`
    }
    return { entry, info: manifest ? info : profiles.get(p.id) || null, thumbData }
  }

  // The writer check (ADR-0031 §5), run on every login like desktop's loginChoices.
  async function check (p, st) {
    const { entry, info, thumbData } = await readProfile(p, { ms: 8000, withThumb: true })
    const driveKey = pe.driveKeyOf(p.profileUrl)
    let writers = null
    if (entry?.drive) writers = await deps.profileWriters(entry.drive).catch(() => null)
    const state = pe.profileState({
      persona: p,
      vaultReady: st.writable,
      deviceKeys: st.deviceKeys,
      writers,
      ownWriters: pe.ownWriterKeys(st.asks, { driveKey, deviceKeys: st.deviceKeys }),
      loaded: !!entry
    })
    return {
      id: p.id,
      label: p.label,
      email: p.email || '',
      title: info?.title || '',
      thumb: thumbData,
      state: state.state,
      reason: !st.writable ? 'This phone can’t write to your Vault yet. Keep your computer online until it syncs.' : state.reason || ''
    }
  }

  // The live Session a page at `origin` has in `space`: the one for the Space's current Persona.
  async function current (base, space, origin, st = null) {
    const s = st || await vaultApps.personaLoginState(base, space)
    const p = s.resolved
    if (!p) return null
    const path = pe.sessionPath(space, p.id, sha256hex(pe.originHashInput(origin)))
    const rec = await vaultApps.readPersonaSession(base, path)
    if (!rec || rec.origin !== origin || pe.isExpired(rec)) return null
    return { rec, persona: p, path }
  }

  async function view (cur) {
    if (!cur) return null
    const { rec, persona: p } = cur
    const info = rec.perms.includes('profile') ? (await readProfile(p, { ms: 3000 })).info : null
    const profile = { url: p.profileUrl, title: info?.title || p.label, thumb: info?.thumb || '' }
    const vouches = rec.perms.includes('vouches') ? await Promise.resolve(deps.vouches?.sessionVouches?.(p.id, rec.vouches || []) || []).catch(() => []) : null
    return pe.sessionView(rec, profile, p.email || null, vouches)
  }

  // Who is asking (§7.3): a drive's title, read here, with its key; a web site's host.
  async function siteOf (url, origin) {
    const key = pe.driveKeyOf(`${origin}/`)
    if (key) {
      const title = String((await Promise.resolve(deps.driveTitle?.(key)).catch(() => '')) || '').slice(0, 200)
      return { kind: 'drive', key, title, origin }
    }
    const u = new URL(url)
    return { kind: 'web', host: u.host, secure: u.protocol === 'https:', origin }
  }

  async function session ({ space, url }) {
    const origin = pe.sessionOrigin(url)
    if (!origin || !HEX64.test(String(space || ''))) return null
    const base = vault()
    return view(await current(base, space, origin))
  }

  async function loginStart ({ space, url, perms, maxAge }) {
    const origin = originOf(url)
    const key = spaceOf(space)
    // A drive author's mistakes fail at once, before any sheet, as the TypeError desktop throws.
    try {
      pe.requestedPerms(Array.isArray(perms) ? perms.map((x) => String(x).split(':')[0]) : perms, null)
      if (maxAge != null) pe.normalizeMaxAge(maxAge)
    } catch (e) {
      return { invalid: { name: 'TypeError', message: e.message } }
    }
    const base = vault()
    const st = await vaultApps.personaLoginState(base, key)
    // Logged in already, with everything asked: that Session. It's the one a prompt made.
    const cur = await current(base, key, origin, st)
    if (cur) {
      const want = pe.requestedPerms(perms ?? [], pe.driveKeyOf(cur.persona.profileUrl))
      if (want.every((t) => cur.rec.perms.includes(t))) return { session: await view(cur) }
    }
    const list = await Promise.all(st.personas.map((p) => check(p, st)))
    const usable = new Set(list.filter((p) => p.state === 'usable').map((p) => p.id))
    const picked = pe.resolvePersona({ spaceOverride: st.override, defaultId: st.defaultId, personas: st.personas, usable: (p) => usable.has(p.id) })
    const asked = [...new Set((Array.isArray(perms) ? perms : []).map((x) => String(x).split(':')[0]))]
    if (asked.includes('vouches') && !asked.includes('profile')) asked.unshift('profile')
    const vouches = asked.includes('vouches')
      ? await Promise.resolve(deps.vouches?.loginChoices?.(st.personas.map((p) => p.id)) || {}).catch(() => ({}))
      : {}
    return {
      choices: {
        site: await siteOf(url, origin),
        personas: list,
        pickedId: picked?.id || null,
        perms: asked,
        vouches,
        vaultReady: st.writable
      }
    }
  }

  // The sheet's yes. `answer`: { personaId, perms, vouches?, email? } or { create: { title, label },
  // perms, email? }. Mirrors desktop's session.ts requestLogin after its modal.
  async function login ({ space, url, perms, maxAge, answer }) {
    const origin = originOf(url)
    const key = spaceOf(space)
    const age = pe.normalizeMaxAge(maxAge)
    const base = vault()
    const a = answer && typeof answer === 'object' ? answer : {}
    const email = a.email ? pe.normalizeEmail(a.email) : null
    let personaId = String(a.personaId || '')
    if (a.create) {
      personaId = (await deps.createPersona({ label: a.create.label || 'Me', title: a.create.title, email: email || undefined })).id
    }
    let st = await vaultApps.personaLoginState(base, key)
    let p = st.personas.find((x) => x.id === personaId)
    if (!p) throw new Error('That Persona is gone')
    // An email typed in the sheet for a Persona that had none is saved on the Persona.
    if (email && !p.email) {
      await vaultApps.updatePersona(base, p.id, { email })
      st = await vaultApps.personaLoginState(base, key)
      p = st.personas.find((x) => x.id === personaId)
    }
    if ((await check(p, st)).state !== 'usable') throw new Error('That Persona can’t log in right now. See My Library → Personas.')

    // One Session per site in a Space (§8): logging in as another Persona switches the Space's.
    if (!st.resolved) await vaultApps.setDefaultPersona(base, p.id)
    else if (st.resolved.id !== p.id) await vaultApps.setSpacePersona(base, key, p.id)

    const profileKey = pe.driveKeyOf(p.profileUrl)
    const requested = pe.requestedPerms(perms ?? [], profileKey)
    const offered = new Set()
    if (requested.includes('vouches')) {
      const choices = await Promise.resolve(deps.vouches?.loginChoices?.([p.id]) || {}).catch(() => ({}))
      for (const v of choices[p.id] || []) offered.add(v.id)
    }
    const picked = (Array.isArray(a.vouches) ? a.vouches : []).map(String).filter((id) => offered.has(id))
    const granted = pe.grantedPerms(
      requested,
      pe.requestedPerms((Array.isArray(a.perms) ? a.perms : []).map((x) => String(x).split(':')[0]), profileKey),
      { hasEmail: !!p.email, vouches: picked.length }
    )
    const path = pe.sessionPath(key, p.id, sha256hex(pe.originHashInput(origin)))
    const prev = await vaultApps.readPersonaSession(base, path)
    const id = prev && !pe.isExpired(prev) ? prev.id : pe.newSessionId(randomBytes(16))
    const rec = pe.makeSession({ id, origin, personaId: p.id, space: key, perms: granted, vouches: picked, maxAge: age })
    await vaultApps.putPersonaSession(base, path, rec)
    return view({ rec, persona: p, path })
  }

  async function logout ({ space, url }) {
    const origin = pe.sessionOrigin(url)
    if (!origin || !HEX64.test(String(space || ''))) return true
    const base = vault()
    const cur = await current(base, space, origin)
    if (cur) await vaultApps.endPersonaSession(base, cur.path)
    return true
  }

  return { session, loginStart, login, logout }
}
