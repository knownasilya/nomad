import RPC from 'bare-rpc'
import http from 'bare-http1'
import URL from 'bare-url'
import fs from 'bare-fs'
import net from 'bare-tcp'
import os from 'bare-os'
import b4a from 'b4a'
import { join } from 'bare-path'
import Corestore from 'corestore'
import goodbye from 'graceful-goodbye'

import DriveManager, { useFamilyGate } from './lib/drive-manager.mjs'
import { createFamilyGateFor, createPhoneFamily, familyStatus, setFamilyDrive } from './lib/family.mjs'
import { createPhoneSealedSync } from './lib/sealed-sync.mjs'
import { HttpGateway } from './lib/http-gateway.mjs'
import { parseHyperUrl } from './lib/hyper-url.mjs'
import { listPeers, setPeerSpace, removePeer, peersForDrive, setPeerDrive } from './lib/peers.mjs'
import { pairDevice, localKeyOf, openVault, readVaultIndex, renameDevice, removeDevice, addSpaceToVault, updateSpaceInVault, deleteSpaceInVault, publishOwnSpaces, publishOwnVersion } from './lib/vault.mjs'
import * as drafts from './lib/drafts.mjs'
import { createPageUploads } from './lib/page-uploads.mjs'
import { skipsDraft } from '../../shared/draft-rules.mjs'
import * as vaultApps from './lib/vault-apps.mjs'
import * as pe from '../../shared/personas.mjs'
import hcrypto from 'hypercore-crypto'
import { decodeInlineJson, WRITERS_PREFIX as DRIVE_WRITERS } from '../../shared/fs-core.mjs'
import * as fsRead from '../../shared/fs-read.mjs'
import { jobPath } from '../../shared/jobs.mjs'
import * as spaceLib from './lib/space-library.mjs'
import * as calendar from './lib/calendar.mjs'
import * as homeDash from '../../shared/home-dashboard.mjs'
import { localWallTime, isDateTime } from '../../shared/calendar.mjs'
import * as householdContacts from './lib/household-contacts.mjs'
import { createAssets, localPathIn } from './lib/assets.mjs'
import { createAssetStreams } from './lib/asset-stream.mjs'
import { createAiBridge } from './lib/ai-bridge.mjs'
import { createPhoneInbox } from './lib/inbox.mjs'
import { createPhoneVouches } from './lib/vouches.mjs'
import { createInvites } from './lib/invites.mjs'
import { createPhoneSessions } from './lib/sessions.mjs'
import Protomux from 'protomux'
import c from 'compact-encoding'
import { createGuestPads } from '../../shared/guest-pads.mjs'
import { GUEST_PAGE } from '../../shared/guest-page.mjs'
import { gamepadShape } from '../../shared/remote-pad.mjs'
import { picksMessages, readPicks } from '../../shared/tv-picks.mjs'
import { createDevicePresence } from '../../shared/device-presence.mjs'
import * as deviceActivity from '../../shared/device-activity.mjs'
import { createLogStore } from './lib/log-store.mjs'
import { createAiChats } from './lib/ai-chats.mjs'
import { createDriveHistory } from './lib/drive-history.mjs'
import { createDriveSearch } from './lib/drive-search.mjs'
import { createDriveTitles } from './lib/drive-titles.mjs'
import { createHomeWidgets } from './lib/home-widgets.mjs'
import { createPhoneLiveNotes } from './lib/live-notes.mjs'
import { createRemotePad } from './lib/remote-pad.mjs'
import { createRemoteScreen } from './lib/remote-screen.mjs'
import { createTvLink } from './lib/tv-link.mjs'
import { addTv } from './lib/add-tv.mjs'
import { createTv } from './lib/tv.mjs'
import { createPhoneChat } from './lib/space-chat.mjs'
import { createPeersockets } from './lib/peersockets.mjs'
import { createPhoneObjects } from './lib/objects.mjs'
import { quickjs } from './lib/objects-quickjs.mjs'
import { sandboxFactory } from '../../shared/objects-sandbox.mjs'
import sodium from 'sodium-universal'
import {
  RPC_OPEN,
  RPC_CLOSE,
  RPC_CREATE,
  RPC_PAIR_SUBMIT,
  RPC_VAULT_STATUS,
  RPC_RENAME_DEVICE,
  RPC_REMOVE_DEVICE,
  RPC_VAULT_ADD_SPACE,
  RPC_SPACE_DRIVES,
  RPC_SPACE_ADD_DRIVE,
  RPC_HOSTING,
  RPC_BOOKMARKS,
  RPC_FS_LIST,
  RPC_FS_READ,
  RPC_FS_WRITE,
  RPC_FS_DELETE,
  RPC_FS_RENAME,
  RPC_FS_MKDIR,
  RPC_STATUS,
  RPC_CONTENT,
  RPC_ERROR,
  RPC_CREATED,
  RPC_PAIRED,
  RPC_VAULT,
  RPC_FS_RESULT,
  RPC_SPACE_DRIVES_RESULT,
  RPC_BOOKMARKS_RESULT,
  RPC_HOSTING_RESULT,
  RPC_NOMAD,
  RPC_NOMAD_RESULT,
  RPC_AI_CHAT,
  RPC_AI_CANCEL,
  RPC_AI_PROMPT_RESULT,
  RPC_AI_STEER,
  RPC_AI_UNSTEER,
  RPC_AI_STEER_NOW,
  RPC_AI_EVENT,
  RPC_APPS,
  RPC_CHAT_EVENT,
  RPC_APPS_RESULT,
  RPC_LOGS,
  RPC_LOGS_RESULT,
  RPC_VAULT_CHANGED,
  RPC_NOTE_LIVE,
  RPC_NOTE_LIVE_RESULT,
  RPC_NOTE_LIVE_EVENT,
  RPC_PEERSOCKET,
  RPC_PEERSOCKET_RESULT,
  RPC_PEERSOCKET_EVENT,
  RPC_OBJECT,
  RPC_OBJECT_RESULT,
  RPC_OBJECT_EVENT,
  RPC_REMOTE,
  RPC_REMOTE_RESULT,
  RPC_REMOTE_EVENT,
  DRIVE_HYPERDRIVE,
  DRIVE_AUTOBASE
} from '../rpc-commands.mjs'

const { IPC } = BareKit

// Prefix every backend log line with [nomad] so the Bare worklet's logs land under the same
// filterable tag as the React-Native side (see lib/log.ts) in adb logcat / Xcode console.
// Every line also goes to the Logs page's store (created below, once the storage path is known).
let logStore = null
for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
  const orig = typeof console[level] === 'function' ? console[level].bind(console) : null
  if (orig) {
    console[level] = (...args) => {
      orig('[nomad]', ...args)
      try { logStore?.add(level, args) } catch {}
    }
  }
}

// Resilience: a rejected BACKGROUND promise deep in the P2P stack (e.g. autobase catching up a Vault
// whose writer core hasn't replicated yet — the "reading 'download' of null" TypeError) must NOT tear
// down the whole backend worklet. Log it and keep running; the drive/vault layer recovers on the next
// update. We deliberately do NOT swallow uncaughtException — a genuinely fatal error should let the
// worklet restart clean rather than limp on with a half-closed corestore ("closing core" cascades).
// Guarded because Bare's error-event surface can vary by version.
try {
  if (typeof Bare?.on === 'function') {
    Bare.on('unhandledRejection', (err) =>
      console.error('[nomad] unhandledRejection (ignored):', (err && (err.stack || err.message)) || err))
  }
} catch {}

// Bare.argv[0] is the app's document directory, passed in from the RN side.
const storagePath = join(URL.fileURLToPath(Bare.argv[0]), 'hyper-browser')
if (!fs.existsSync(storagePath)) fs.mkdirSync(storagePath, { recursive: true })
// Next to the corestore, not inside it: that folder belongs to its storage engine.
logStore = createLogStore({ fs, join, dir: join(URL.fileURLToPath(Bare.argv[0]), 'nomad-logs') })

const store = new Corestore(storagePath)
// Family-only drives (ADR-0054, lib/family.mjs): the gate goes on the store before any drive opens
// or any peer connects, with what it knew last run.
const familyGate = createFamilyGateFor({ store, fs, join, dir: storagePath })
useFamilyGate(familyGate)
// Draft Mode (ADR-0012): the serve path resolves reads through this overlay when a Drive is being
// previewed, so a navigated page shows the merged Draft (not just the in-page bridge). `vault` is
// assigned later on pairing; the closure reads it at request time.
const manager = new DriveManager(store, {
  read: async (keyHex, path) =>
    drafts.isPreview(keyHex) ? drafts.stagedContent(vault, keyHex, path) : { override: false }
})
goodbye(() => manager.close())
const pageUploads = createPageUploads({ fs, dir: join(storagePath, 'page-uploads') })

// Loopback HTTP gateway — serves drive content to the WebView from http://127.0.0.1:<port>
// (one port per drive), the mobile stand-in for desktop's native hyper:// protocol handler.
const gateway = new HttpGateway(manager)
goodbye(() => gateway.close())

// The Vault key (this device's link to its identity) is persisted next to the corestore.
const vaultKeyPath = join(storagePath, 'vault-key')
let vault = null // the opened Vault Autobase, once paired

// Tell the UI when the Vault changes, so an open Reader or Notes screen shows another Device's
// subscriptions, read marks and notes without being reopened (desktop: vault-apps.ts watch()).
// One event for a burst of updates. Every assignment to `vault` goes through setVault.
let vaultChangedTimer = null
let personaWritersTimer = null // syncPersonaWriters, below
let personaWritersRun = null
function vaultChanged () {
  clearTimeout(vaultChangedTimer)
  vaultChangedTimer = setTimeout(() => {
    send(RPC_VAULT_CHANGED, {})
    liveNotes.recordsChanged().catch(() => {})
    family.changed()
    liveNotes.syncSpaces().catch(() => {})
    chatRefreshSoon()
    sealedSync.vaultChanged()
  }, 400)
}

function setVault (base) {
  if (vault === base) return
  if (vault) vault.removeListener('update', vaultChanged)
  if (vault) vault.removeListener('update', personaWritersSoon)
  if (vault) vault.removeListener('update', inboxVaultUpdated)
  vault = base
  if (vault) vault.on('update', vaultChanged)
  if (vault) vault.on('update', personaWritersSoon)
  if (vault) vault.on('update', inboxVaultUpdated)
  vaultChanged()
  personaWritersSoon()
  invitesListenSoon()
  inbox.setVault(vault).catch((e) => console.log('[inbox] setVault', e?.message || e))
  vouches.setVault(vault)
}

// The Persona Inbox (ADR-0036, lib/inbox.mjs): this phone's mailboxes and outbox. While the worklet
// is suspended nothing runs; on resume it listens again and retries the outbox.
const inbox = createPhoneInbox({
  dht: manager.swarm.dht,
  openProfile: (url, ms) => openProfile(url, ms),
  profileWriters: (base) => profileWriters(base),
  writeProfileJson: async (url, manifest) => {
    const key = pe.driveKeyOf(url)
    await manager.writeFile(DRIVE_AUTOBASE, keyBuf(key), drivesNs[key] || null, '/index.json', b4a.from(JSON.stringify(manifest, null, 2)))
  },
  onChange: () => vaultChanged()
})
let inboxTimer = null
function inboxVaultUpdated () {
  clearTimeout(inboxTimer)
  inboxTimer = setTimeout(() => {
    inbox.vaultUpdated()
    vouches.vaultUpdated()
    invites.listenAll().catch(() => {})
  }, 1000)
}

// Vouches between Personas (ADR-0045, lib/vouches.mjs): taken in from Messages any Device received,
// accepted, shown, renewed and withdrawn here as on a computer.
const vouches = createPhoneVouches({
  inbox,
  openProfile: (url, ms) => openProfile(url, ms),
  writeProfileFile: async (url, path, bytes) => {
    const key = pe.driveKeyOf(url)
    const kb = keyBuf(key)
    const ns = drivesNs[key] || null
    if (bytes) await manager.writeFile(DRIVE_AUTOBASE, kb, ns, path, bytes)
    else await manager.deletePath(DRIVE_AUTOBASE, kb, ns, path, false).catch(() => {})
  },
  onChange: () => vaultChanged()
})
goodbye(() => vouches.close())

// nomad.session in a tab (ADR-0031, lib/sessions.mjs): the login sheet's choices and the Sessions
// sites hold, in the Vault records desktop uses.
const sessions = createPhoneSessions({
  vault: () => vault,
  openProfile: (url, ms) => openProfile(url, ms),
  profileWriters: (base) => profileWriters(base),
  driveTitle: (key) => driveTitle(key),
  createPersona: (args) => createPersona(args),
  vouches
})

// Who is asking, for a drive page's login sheet: its /index.json title, or '' when it can't be read
// in a few seconds (the sheet then shows the drive's key alone).
async function driveTitle (key) {
  const entry = await withTimeout(manager.open(DRIVE_AUTOBASE, keyBuf(key), () => {}, drivesNs[key] || null).catch(() => null), 3000)
  const buf = entry ? await entry.reader.read('/index.json').catch(() => null) : null
  try { return buf ? String(JSON.parse(b4a.toString(buf)).title || '') : '' } catch { return '' }
}

// Invite links (ADR-0040, lib/invites.mjs): make them for a shared Space this phone owns, answer the
// joins they bring, and read one a friend sent. The UI notifies from `pending` (useInviteJoins).
const invites = createInvites({
  vault: () => vault,
  manager,
  inbox,
  onChange: () => vaultChanged()
})
var invitesTimer = null // var: setVault can run before this line
function invitesListenSoon () {
  clearTimeout(invitesTimer)
  invitesTimer = setTimeout(() => { invites.listenAll().catch((e) => console.log('[invites] listen', e?.message || e)) }, 2000)
}
Bare.on('resume', () => inbox.resume())
goodbye(() => inbox.close())

// Shared Spaces (ADR-0029, lib/space-library.mjs). A shared Space's feeds, Notes, Names and drive
// list are in its Space Library. Each Library this phone opens tells the UI when it changes, as the
// Vault does, and keeps this phone's writer key asked for (or listed) while this person can edit.
// `space-libraries.json` keeps the namespace of each Library this phone joined itself.
const joinedNsPath = join(storagePath, 'space-libraries.json')
try {
  const saved = fs.existsSync(joinedNsPath) ? JSON.parse(b4a.toString(fs.readFileSync(joinedNsPath))) : {}
  for (const [key, ns] of Object.entries(saved)) manager.joinedNs.set(key, ns)
} catch {}
function rememberJoined (library, ns) {
  try { fs.writeFileSync(joinedNsPath, b4a.from(JSON.stringify(Object.fromEntries(manager.joinedNs)))) } catch {}
}
const watchedLibraries = new Set()
const keptAt = new Map() // library -> last keepWriter time
async function libraryOf (space) {
  const lib = await spaceLib.libraryFor({ vault, manager }, space)
  if (!lib) return null
  if (!watchedLibraries.has(lib.library)) {
    watchedLibraries.add(lib.library)
    lib.base.on('update', vaultChanged)
  }
  if (Date.now() - (keptAt.get(lib.library) || 0) > 60000) {
    keptAt.set(lib.library, Date.now())
    spaceLib.keepWriter({ vault }, lib).catch((err) => console.log('[space-library] keepWriter', err && err.message))
  }
  return lib
}
vaultApps.useSpaceLibraries(libraryOf)
// A Space's Assets (ADR-0044): in its Library once shared, else the Vault.
// Files move to and from the app as files in its own folders (Bare.argv: its documents, then its cache).
// The app says when it's on a TV (ADR-0065).
const onTv = Bare.argv[2] === 'tv'
const appRoots = Bare.argv.slice(0, 2).filter(Boolean).map((u) => URL.fileURLToPath(u))
const assetStreams = createAssetStreams({ http, randomToken: () => b4a.toString(hcrypto.randomBytes(24), 'hex') })
goodbye(() => assetStreams.close())
const assets = createAssets({
  libraryOf,
  vaultOf: () => vault,
  blobs: {
    putBlobFor: (base, buf) => manager.putBlobFor(base, buf),
    putBlobFromFor: (base, chunks) => manager.putBlobFromFor(base, chunks),
    readFileOf: (base, path, range) => manager.readFileOf(base, path, range),
    fileSizeOf: (base, path) => manager.fileSizeOf(base, path),
    streamFileOf: (base, path, start, end) => manager.streamFileOf(base, path, start, end)
  },
  fs,
  roots: appRoots,
  // Videos and recordings play while they arrive, from a loopback server (lib/asset-stream.mjs).
  streams: assetStreams
})

// Open every shared Space's Library in the background, so a Space switch or a name lookup finds it
// warm instead of waiting on the swarm.
async function warmLibraries (spaces) {
  for (const sp of spaces || []) {
    if (sp && sp.library && !sp.movedTo) libraryOf(sp.rootDriveKey).catch(() => {})
  }
}

// AI Bridge (ADR-0013): this phone is the AI Client. `getVault` is late-bound — it returns the
// Vault only once paired, which is exactly when the Bridge can key its channel and sign the auth
// challenge. install() is re-run after the Vault opens (below) to catch already-open connections.
const aiBridge = createAiBridge({ swarm: manager.swarm, getVault: () => vault })
// Which of the user's other Devices are connected right now (shared/device-presence.mjs), for the
// Devices screen. Late-bound to the Vault like the Bridge; install() again once the Vault opens.
const presence = createDevicePresence({
  swarm: manager.swarm,
  Protomux,
  c,
  b4a,
  getVaultKey: () => (vault && vault.key ? b4a.toString(vault.key, 'hex') : null),
  getDeviceKey: () => (vault && vault.local?.key ? b4a.toString(vault.local.key, 'hex') : null),
  getActivity: () => deviceActivity.activityFrame(phoneLastActive(), Date.now())
})
// When the user last used this phone, for the HELLO above, so a notification shows only on the
// Device they're using (shared/device-activity.mjs). The UI says (mobile/lib/deviceActivity.ts): every
// PING while the app is on screen, and once when it leaves. A ping more than ACTIVE_PING_MS old
// means the UI went away without saying so.
const ACTIVE_PING_MS = 30e3
let phoneActive = false
let phonePingAt = null
let sentActiveAt = null
function phoneLastActive () {
  const now = Date.now()
  return phoneActive && phonePingAt !== null && now - phonePingAt < ACTIVE_PING_MS ? now : phonePingAt
}
function setPhoneActive (active) {
  const was = phoneActive
  phoneActive = !!active
  if (active || was) phonePingAt = Date.now()
  const at = phoneLastActive()
  if ((was && !active) || deviceActivity.needsResend(at, sentActiveAt)) {
    sentActiveAt = at
    presence.announce().catch(() => {})
  }
}
// Family-only drives (ADR-0054): the nomad/family link proves this phone to the user's other
// Devices and the people in their shared Spaces, and the gate follows the Vault's and Libraries'
// records. Late-bound to the Vault like the rest.
const family = createPhoneFamily({
  gate: familyGate,
  swarm: manager.swarm,
  getVault: () => vault,
  libraryOf: (space) => libraryOf(space),
  driveOf: (key) => manager.drives.get(manager.cacheKey(DRIVE_AUTOBASE, key))?.drive || null
})
family.install()
const familyCtx = { gate: familyGate, getVault: () => vault, libraryOf: (space) => libraryOf(space), sync: () => family.sync() }
// Saved passwords from the user's computers, sealed end to end (lib/sealed-sync.mjs, ADR-0056
// amendment). Runs once the UI hands over the keystore's key (`passwords`/`setKey`).
const sealedSyncFile = join(storagePath, 'sealed-sync.json')
const sealedSyncOnFile = join(storagePath, 'sealed-sync-on.json')
const readText = (p) => (fs.existsSync(p) ? b4a.toString(fs.readFileSync(p)) : null)
const sealedSync = createPhoneSealedSync({
  sodium,
  getVault: () => vault,
  file: {
    read: () => readText(sealedSyncFile),
    write: (text) => {
      fs.writeFileSync(sealedSyncFile + '.tmp', b4a.from(text))
      fs.renameSync(sealedSyncFile + '.tmp', sealedSyncFile)
    },
    remove: () => { if (fs.existsSync(sealedSyncFile)) fs.unlinkSync(sealedSyncFile) }
  },
  settings: { read: () => readText(sealedSyncOnFile), write: (text) => fs.writeFileSync(sealedSyncOnFile, b4a.from(text)) },
  log: { info: (msg, meta) => console.log('[sealed-sync]', msg, meta ? JSON.stringify(meta) : ''), warn: (msg, meta) => console.log('[sealed-sync]', msg, meta ? JSON.stringify(meta) : '') }
})
// Live Notes (ADR-0041, lib/live-notes.mjs): the Note open in the editor is a session joined to the
// same Note open on the user's computers, and on the other members' Devices in a shared Space.
// Late-bound to the Vault like the two above.
const liveNotes = createPhoneLiveNotes({
  swarm: manager.swarm,
  store,
  getVault: () => vault,
  libraryOf: (space) => libraryOf(space),
  emit: (event) => send(RPC_NOTE_LIVE_EVENT, event)
})
// This phone as a remote and a controller for the user's computers (ADR-0064, lib/remote-pad.mjs).
// A TV is the other end: phones are its remotes (lib/remote-screen.mjs).
const remotePad = (onTv ? createRemoteScreen : createRemotePad)({
  makeLink: liveNotes.vaultLink,
  listDevices: async () => (vault ? (await readVaultIndex(vault)).devices : []),
  ownName: async () => (await liveNotes.me()).name,
  emit: (event) => send(RPC_REMOTE_EVENT, event)
})
// Guests' phones as controllers for the game on a TV (ADR-0066). The UI gives them only to a game
// (app/index.tsx), and the phone's own screens never see them.
const guestPads = createGuestPads({
  net,
  b4a,
  page: GUEST_PAGE,
  interfaces: () => os.networkInterfaces(),
  random: (n) => b4a.toString(hcrypto.randomBytes(n), 'hex'),
  emit (e) {
    if (e.kind === 'pad') send(RPC_REMOTE_EVENT, { kind: 'guest', id: e.id, name: e.name, pad: gamepadShape({ ...e.pad, id: e.id, name: e.name }) })
    else if (e.kind === 'gone') send(RPC_REMOTE_EVENT, { kind: 'gone', id: e.id })
    else send(RPC_REMOTE_EVENT, { kind: 'guests' })
  }
})
// nomad.peersockets for drive pages (lib/peersockets.mjs), on desktop's wire. A room proves this
// phone writes the drive with the drive's own Autobase, the one the page's tab opened.
const peersockets = createPeersockets({
  swarm: manager.swarm,
  store,
  getBase: (keyHex) => manager.drives.get(manager.cacheKey(DRIVE_AUTOBASE, keyHex))?.drive || null,
  emit: (event) => send(RPC_PEERSOCKET_EVENT, event),
  deps: {
    Protomux,
    c,
    b4a,
    crypto: hcrypto,
    sha256: (buf) => {
      const out = b4a.alloc(32)
      sodium.crypto_hash_sha256(out, buf)
      return out
    }
  }
})
// nomad.objects for drive pages (lib/objects.mjs, ADR-0052 amendment 2): desktop's object, run by the
// same files. The drive's Autobase is the one its tab opened, or opened again (writable when this
// phone made the drive) once a tab closed it.
const sha256 = (buf) => {
  const out = b4a.alloc(32)
  sodium.crypto_hash_sha256(out, buf)
  return out
}
const objects = createPhoneObjects({
  swarm: manager.swarm,
  store,
  getBase: async (keyHex) => (await manager.open(DRIVE_AUTOBASE, keyBuf(keyHex), () => {}, drivesNs[keyHex] || null)).drive,
  peekBase: (keyHex) => {
    const base = manager.drives.get(manager.cacheKey(DRIVE_AUTOBASE, keyHex))?.drive || null
    return base && !base.closing ? base : null
  },
  readFile: (base, path) => manager.readFileOf(base, path),
  putInline: (base, path, text) => manager._put(DRIVE_AUTOBASE, base, path, b4a.from(text), { inline: true }),
  createSandbox: sandboxFactory(quickjs),
  emit: (event) => send(RPC_OBJECT_EVENT, event),
  lib: {
    Protomux,
    c,
    b4a,
    crypto: hcrypto,
    sha256,
    randomHex: (bytes) => b4a.toString(hcrypto.randomBytes(bytes), 'hex')
  }
})
goodbye(() => objects.closeAll())
// Chat in a shared Space (ADR-0051 §9, lib/space-chat.mjs): each shared Space's chat is opened
// once the Vault is here, so messages replicate and mention notifications reach this phone while
// the app runs. A change, or someone typing, goes to the UI as RPC_CHAT_EVENT.
const phoneChat = createPhoneChat({
  getVault: () => vault,
  manager,
  emit: (event) => send(RPC_CHAT_EVENT, event),
  personFor: (space) => chatPersonFor(space),
  readProfileFile: async (url, path) => {
    const entry = await openProfile(url, 4000)
    return entry ? entry.reader.read(path).catch(() => null) : null
  }
})
let chatRefreshTimer = null
function chatRefreshSoon () {
  if (chatRefreshTimer) return
  chatRefreshTimer = setTimeout(() => {
    chatRefreshTimer = null
    if (vault) phoneChat.refreshAll().catch((e) => console.log('[space-chat] refreshAll', e?.message || e))
  }, 3000)
}

// The Person this member shows as in a Space's chat: the Persona the Space uses (its Profile
// Drive's title and picture, and the link that reaches its Inbox), or null.
async function chatPersonFor (space) {
  if (!vault) return null
  const list = await vaultApps.listPersonas(vault, space)
  const p = list.personas.find((x) => x.id === list.resolvedId)
  if (!p) return null
  const entry = await openProfile(p.profileUrl, 4000)
  let manifest = null
  const buf = entry ? await entry.reader.read('/index.json').catch(() => null) : null
  try { manifest = buf ? JSON.parse(b4a.toString(buf)) : null } catch {}
  const messageLink = await inbox.handle('link', { personaId: p.id }).catch(() => null)
  return {
    name: String(manifest?.title || '') || null,
    profileUrl: p.profileUrl,
    thumb: typeof manifest?.thumb === 'string' ? manifest.thumb : null,
    messageLink: typeof messageLink === 'string' ? messageLink : null
  }
}

// Set once we've seen THIS device's own record in the Vault index. If it later disappears while the
// index still holds other records, this device was removed on another device — see handleVaultStatus.
let ownDeviceSeen = false

function loadVaultKey () {
  try {
    return fs.existsSync(vaultKeyPath) ? b4a.toString(fs.readFileSync(vaultKeyPath)).trim() : null
  } catch {
    return null
  }
}

function saveVaultKey (key) {
  fs.writeFileSync(vaultKeyPath, b4a.from(key))
}

// Namespaces of drives CREATED on this device, keyed by drive key (hex). Lets the in-page
// nomad.fs bridge reopen an owned drive WRITABLE across restarts (the RN UI passes `ns` for its
// own writes; the WebView bridge only sees a URL, so we resolve `ns` from here). A drive with no
// entry here is read-only on this device — manager.writeFile throws a clear error for that.
const drivesNsPath = join(storagePath, 'drives-ns.json')
let drivesNs = {}
function loadDrivesNs () {
  try { return fs.existsSync(drivesNsPath) ? JSON.parse(b4a.toString(fs.readFileSync(drivesNsPath))) : {} } catch { return {} }
}
function saveDrivesNs () {
  try { fs.writeFileSync(drivesNsPath, b4a.from(JSON.stringify(drivesNs))) } catch {}
}
drivesNs = loadDrivesNs()

// Drives this device HOSTS (seeds) — desktop's "Host This Hyperdrive". Keyed
// `<driveType>:<keyHex>` → { key, type }. Persisted so hosting survives restarts:
// each entry is reopened and swarm-announced on boot (below), and pinned open by
// the manager so closing its tab doesn't stop seeding.
const hostedPath = join(storagePath, 'hosted-drives.json')
let hostedDrives = {}
function loadHostedDrives () {
  try { return fs.existsSync(hostedPath) ? JSON.parse(b4a.toString(fs.readFileSync(hostedPath))) : {} } catch { return {} }
}
function saveHostedDrives () {
  try { fs.writeFileSync(hostedPath, b4a.from(JSON.stringify(hostedDrives))) } catch {}
}
hostedDrives = loadHostedDrives()

// Daily hosting budget: hosting costs the phone real bandwidth (the mirror download plus
// serving peers), so the user can cap it. Metered bytes (manager.onHostingBytes) accrue
// against today's usage; crossing the cap PAUSES hosting — every hosted drive drops back
// to lookup-only and mirroring stops — until the day rolls over (or the limit is raised).
// The hosted list itself is untouched by a pause: hosting resumes automatically.
// Battery Saver pauses it the same way, for as long as it's on: the app says when it turns on or
// off (hosting 'power', from mobile/lib/hostingService.ts). The Hosting screen's "Pause in Battery
// Saver" switch (`pauseInBatterySaver`, on unless set false) turns that off.
const hostingSettingsPath = join(storagePath, 'hosting-settings.json')
const hostingUsagePath = join(storagePath, 'hosting-usage.json')
const hostingToday = () => new Date().toISOString().slice(0, 10)
let hostingSettings = { dailyLimitMB: 0, pauseInBatterySaver: true } // 0 = unlimited
let hostingUsage = { day: hostingToday(), bytes: 0 }
let hostingPaused = false
let batterySaver = false
try { if (fs.existsSync(hostingSettingsPath)) hostingSettings = { dailyLimitMB: 0, pauseInBatterySaver: true, ...JSON.parse(b4a.toString(fs.readFileSync(hostingSettingsPath))) } } catch {}
try { if (fs.existsSync(hostingUsagePath)) hostingUsage = { day: hostingToday(), bytes: 0, ...JSON.parse(b4a.toString(fs.readFileSync(hostingUsagePath))) } } catch {}
function saveHostingSettings () {
  try { fs.writeFileSync(hostingSettingsPath, b4a.from(JSON.stringify(hostingSettings))) } catch {}
}
function saveHostingUsage () {
  try { fs.writeFileSync(hostingUsagePath, b4a.from(JSON.stringify(hostingUsage))) } catch {}
}
const hostingOverBudget = () =>
  hostingSettings.dailyLimitMB > 0 &&
  hostingUsage.day === hostingToday() &&
  hostingUsage.bytes >= hostingSettings.dailyLimitMB * 1024 * 1024

// Why hosting is paused: Battery Saver first (it ends on its own, the budget only tomorrow), or null.
const hostingPauseReason = () =>
  batterySaver && hostingSettings.pauseInBatterySaver !== false ? 'battery-saver' : hostingOverBudget() ? 'budget' : null

function setAllHosting (on) {
  for (const { key, type } of Object.values(hostedDrives)) {
    manager.setHosting(type, b4a.from(key, 'hex'), on).catch(() => {})
  }
}

// Rolls usage to a new day and reconciles the paused state with the budget and Battery Saver.
// Called on boot, on every metered chunk, and on every hosting RPC — cheap, idempotent.
function reconcileHostingBudget () {
  if (hostingUsage.day !== hostingToday()) {
    hostingUsage = { day: hostingToday(), bytes: 0 }
    saveHostingUsage()
  }
  const pause = !!hostingPauseReason()
  if (pause === hostingPaused) return
  hostingPaused = pause
  if (pause) saveHostingUsage()
  setAllHosting(!pause)
}

let hostingUnsavedBytes = 0
manager.onHostingBytes = (n) => {
  if (hostingUsage.day !== hostingToday()) hostingUsage = { day: hostingToday(), bytes: 0 }
  hostingUsage.bytes += n
  hostingUnsavedBytes += n
  if (hostingUnsavedBytes >= 262144) { // persist every 256 KiB, not every block
    hostingUnsavedBytes = 0
    saveHostingUsage()
  }
  if (!hostingPaused && hostingOverBudget()) reconcileHostingBudget()
}

// Rejoin the swarm (announcing) for every hosted drive on boot — best-effort and
// sequential in the background, so a stale/unreachable drive can't block startup.
// Skipped while today's budget is already spent; reconcile flips it back on tomorrow.
;(async () => {
  if (hostingOverBudget()) { hostingPaused = true; return }
  for (const { key, type } of Object.values(hostedDrives)) {
    // Battery Saver may come on while this runs (the app says so once the backend is up).
    if (hostingPaused) return
    try { await manager.setHosting(type, b4a.from(key, 'hex'), true) } catch {}
  }
})()

// Reopen the Vault on startup if this device has already been paired.
;(async () => {
  const key = loadVaultKey()
  if (key) {
    try {
      setVault(await openVault(store, manager.swarm, key))
      // Open the Bridge channel proactively now the Vault is up — matches the desktop + the
      // peersockets/autobase-control pattern (both sides open on connection). Safe: openOnConn is
      // fully guarded so it can never throw into the swarm emitter.
      aiBridge.install()
      presence.install()
      liveNotes.install(); remotePad.install()
    } catch (err) {
      // leave vault null; the UI will show an unpaired state and can retry
    }
  }
})()

const rpc = new RPC(IPC, (req) => {
  const msg = decode(req.data)
  if (req.command === RPC_OPEN) handleOpen(msg)
  else if (req.command === RPC_CLOSE) handleClose(msg)
  else if (req.command === RPC_CREATE) handleCreate(msg)
  else if (req.command === RPC_PAIR_SUBMIT) handlePairSubmit(msg)
  else if (req.command === RPC_VAULT_STATUS) handleVaultStatus(msg)
  else if (req.command === RPC_RENAME_DEVICE) handleRenameDevice(msg)
  else if (req.command === RPC_REMOVE_DEVICE) handleRemoveDevice(msg)
  else if (req.command === RPC_VAULT_ADD_SPACE) handleAddVaultSpace(msg)
  else if (req.command === RPC_SPACE_DRIVES) handleSpaceDrives(msg)
  else if (req.command === RPC_SPACE_ADD_DRIVE) handleSpaceAddDrive(msg)
  else if (req.command === RPC_HOSTING) handleHosting(msg)
  else if (req.command === RPC_BOOKMARKS) handleBookmarks(msg)
  else if (req.command === RPC_FS_LIST) handleFsList(msg)
  else if (req.command === RPC_FS_READ) handleFsRead(msg)
  else if (req.command === RPC_FS_WRITE) handleFsWrite(msg)
  else if (req.command === RPC_FS_DELETE) handleFsDelete(msg)
  else if (req.command === RPC_FS_RENAME) handleFsRename(msg)
  else if (req.command === RPC_FS_MKDIR) handleFsMkdir(msg)
  else if (req.command === RPC_NOMAD) handleNomad(msg)
  else if (req.command === RPC_AI_CHAT) handleAiChat(msg)
  else if (req.command === RPC_AI_CANCEL) handleAiCancel(msg)
  else if (req.command === RPC_AI_PROMPT_RESULT) handleAiPromptResult(msg)
  else if (req.command === RPC_AI_STEER) handleAiSteer('steer', msg)
  else if (req.command === RPC_AI_UNSTEER) handleAiSteer('unsteer', msg)
  else if (req.command === RPC_AI_STEER_NOW) handleAiSteer('now', msg)
  else if (req.command === RPC_APPS) handleApps(msg)
  else if (req.command === RPC_LOGS) handleLogs(msg)
  else if (req.command === RPC_NOTE_LIVE) handleNoteLive(msg)
  else if (req.command === RPC_PEERSOCKET) handlePeersocket(msg)
  else if (req.command === RPC_OBJECT) handleObject(msg)
  else if (req.command === RPC_REMOTE) handleRemote(msg)
})

// The Logs page: this session's lines after `since`, and the previous session's when asked (to read
// what happened before a crash).
// Live Notes (ADR-0041). 'send' carries the editor's keystrokes, so it gets no reply.
async function handleNoteLive (msg) {
  try {
    const value = await liveNotes.handle(msg)
    if (msg.action !== 'send') send(RPC_NOTE_LIVE_RESULT, { reqId: msg.reqId, ok: true, value })
  } catch (err) {
    if (msg.action !== 'send') send(RPC_NOTE_LIVE_RESULT, { reqId: msg.reqId, ok: false, message: err.message || String(err) })
  }
}

// This phone as a remote. 'pad' is each button press, so it gets no reply.
async function handleRemote (msg) {
  try {
    if (msg.action === 'screen') guestPads.setGame(msg.screen === 'page' ? String(msg.title || 'a game').slice(0, 80) : '')
    if (msg.action === 'again') guestPads.again()
    const guest = msg.action === 'rumble' && String(msg.id).startsWith('guest:')
    const value = guest ? guestPads.rumble(msg.id, msg.ms, msg.strong) : await remotePad.handle(msg)
    if (msg.action !== 'pad') send(RPC_REMOTE_RESULT, { reqId: msg.reqId, ok: true, value })
  } catch (err) {
    if (msg.action !== 'pad') send(RPC_REMOTE_RESULT, { reqId: msg.reqId, ok: false, message: err.message || String(err) })
  }
}

// nomad.peersockets. 'send' carries the page's messages, so it gets no reply.
async function handlePeersocket (msg) {
  try {
    const value = await peersockets.handle(msg)
    if (msg.action !== 'send') send(RPC_PEERSOCKET_RESULT, { reqId: msg.reqId, ok: true, value })
  } catch (err) {
    if (msg.action !== 'send') send(RPC_PEERSOCKET_RESULT, { reqId: msg.reqId, ok: false, message: err.message || String(err) })
  }
}

// nomad.objects: one answer per call.
async function handleObject (msg) {
  try {
    send(RPC_OBJECT_RESULT, { reqId: msg.reqId, ok: true, value: await objects.handle(msg) })
  } catch (err) {
    send(RPC_OBJECT_RESULT, { reqId: msg.reqId, ok: false, message: err.message || String(err) })
  }
}

function handleLogs ({ reqId, since = 0, previous = false }) {
  try {
    send(RPC_LOGS_RESULT, { reqId, ok: true, entries: logStore ? logStore.since(since) : [], ...(previous ? { previous: logStore ? logStore.previous() : [] } : {}) })
  } catch (err) {
    send(RPC_LOGS_RESULT, { reqId, ok: false, entries: [], message: err.message || String(err) })
  }
}

// --- file-system ops on writable drives you own --------------------------
// Each replies with a single RPC_FS_RESULT keyed by reqId. `key` is the drive
// key hex; the manager opens the drive writable via its namespace `ns`.
const keyBuf = (key) => b4a.from(key, 'hex')
const fsFail = (reqId, err) => send(RPC_FS_RESULT, { reqId, ok: false, message: err.message || String(err) })

async function handleFsList ({ reqId, driveType, key, ns, path = '/' }) {
  try {
    const { entries, writable } = await manager.listDir(driveType, keyBuf(key), ns, path)
    send(RPC_FS_RESULT, { reqId, ok: true, entries, writable })
  } catch (err) { fsFail(reqId, err) }
}

async function handleFsRead ({ reqId, driveType, key, ns, path }) {
  try {
    const { buf, mime } = await manager.readFile(driveType, keyBuf(key), ns, path)
    send(RPC_FS_RESULT, { reqId, ok: true, exists: !!buf, mime, base64: buf ? b4a.toString(buf, 'base64') : '' })
  } catch (err) { fsFail(reqId, err) }
}

// `fromPath`: a file the app picked, in its own folders (Bare.argv), read here a piece at a time.
async function handleFsWrite ({ reqId, driveType, key, ns, path, base64 = '', fromPath = null }) {
  try {
    if (fromPath) {
      const from = localPathIn(appRoots, fs, fromPath)
      await manager.writeFileFrom(driveType, keyBuf(key), ns, path, fs.createReadStream(from))
      send(RPC_FS_RESULT, { reqId, ok: true })
      return
    }
    await manager.writeFile(driveType, keyBuf(key), ns, path, b4a.from(base64, 'base64'))
    send(RPC_FS_RESULT, { reqId, ok: true })
  } catch (err) { fsFail(reqId, err) }
}

async function handleFsDelete ({ reqId, driveType, key, ns, path, isDir = false }) {
  try {
    await manager.deletePath(driveType, keyBuf(key), ns, path, isDir)
    send(RPC_FS_RESULT, { reqId, ok: true })
  } catch (err) { fsFail(reqId, err) }
}

async function handleFsRename ({ reqId, driveType, key, ns, from, to, isDir = false }) {
  try {
    await manager.renamePath(driveType, keyBuf(key), ns, from, to, isDir)
    send(RPC_FS_RESULT, { reqId, ok: true })
  } catch (err) { fsFail(reqId, err) }
}

async function handleFsMkdir ({ reqId, driveType, key, ns, path }) {
  try {
    await manager.mkdir(driveType, keyBuf(key), ns, path)
    send(RPC_FS_RESULT, { reqId, ok: true })
  } catch (err) { fsFail(reqId, err) }
}

// --- in-page nomad.* bridge ---------------------------------------------
// Backs the window.nomad shim injected into drive WebViews (see lib/types.ts
// NOMAD_SHIM). Each call from a page is forwarded here and replied to with a
// single RPC_NOMAD_RESULT keyed by reqId. Only the surface the blog template
// uses is implemented; reads work, writing/writer-management are stubbed until
// the mobile Vault exposes writable drives.
async function handleNomad ({ reqId, api, method, url, args = [] }) {
  try {
    const value = await dispatchNomad(api, method, url, args)
    send(RPC_NOMAD_RESULT, { reqId, ok: true, value })
  } catch (err) {
    send(RPC_NOMAD_RESULT, { reqId, ok: false, error: err.message || String(err) })
  }
}

// --- AI chat (streaming, over the AI Bridge) -----------------------------
// nomad.ai.chat() is a readable, so unlike handleNomad each RPC_AI_CHAT fans out many RPC_AI_EVENT
// frames keyed by reqId. The turn runs on a remote AI Provider (desktop); this phone is the Client.
const aiTurns = new Map() // reqId -> { signal, abort, promptResolve, steer }

// Minimal AbortController-shaped primitive — Bare has no guaranteed global AbortController, and the
// Bridge only needs { aborted, addEventListener('abort'), abort() }.
function makeAbort () {
  const listeners = []
  const signal = {
    aborted: false,
    addEventListener: (type, cb) => { if (type === 'abort') listeners.push(cb) },
    removeEventListener: () => {}
  }
  return {
    signal,
    abort: () => {
      if (signal.aborted) return
      signal.aborted = true
      for (const cb of listeners) { try { cb() } catch {} }
    }
  }
}

async function handleAiChat ({ reqId, messages, opts = {} }) {
  console.log('[ai-bridge] handleAiChat', reqId)
  const { signal, abort } = makeAbort()
  // Messages the user sends while the turn runs; the Bridge sends them once the REQUEST is out.
  const steer = { queue: [], send: null }
  const entry = { signal, abort, promptResolve: null, steer }
  aiTurns.set(reqId, entry)
  try {
    await aiBridge.requestRemoteChat({
      messages,
      opts,
      signal,
      onChunk: (text) => send(RPC_AI_EVENT, { reqId, kind: 'chunk', text }),
      onTool: (event) => send(RPC_AI_EVENT, { reqId, kind: 'tool', event }),
      onReasoning: (text) => send(RPC_AI_EVENT, { reqId, kind: 'reasoning', text }),
      steer,
      onSteered: ({ ids, texts }) => send(RPC_AI_EVENT, { reqId, kind: 'steer', ids, texts }),
      // Provider keepalive during model load / slow first token — resets the UI idle timeout.
      onHeartbeat: () => send(RPC_AI_EVENT, { reqId, kind: 'heartbeat' }),
      // Relayed modifyDrive consent — the human is on THIS phone. Surface it to the RN UI and wait.
      // `similar` labels the box that keeps the yes longer; ticked, the answer is 'similar'.
      // `wider` labels a second, wider choice beside it, answered 'wider'.
      onPrompt: (permission, request, similar, wider, doing) => new Promise((resolve) => {
        entry.promptResolve = resolve
        send(RPC_AI_EVENT, { reqId, kind: 'prompt', permission, request: request || null, similar: similar || null, wider: wider || null, doing: doing || null })
      })
    })
    send(RPC_AI_EVENT, { reqId, kind: 'done' })
  } catch (err) {
    send(RPC_AI_EVENT, { reqId, kind: 'error', message: err && err.message ? err.message : String(err) })
  } finally {
    aiTurns.delete(reqId)
  }
}

function handleAiCancel ({ reqId }) {
  console.log('[ai-bridge] handleAiCancel', reqId, '(if this fires right after handleAiChat, the UI is cancelling spuriously)')
  const entry = aiTurns.get(reqId)
  if (entry) entry.abort()
}

// A message sent while the turn runs ('steer'), taken back ('unsteer'), or sent now ('now'). A turn
// that already ended drops it: the panel sends a message that got no 'steer' event as the next turn.
// Before the REQUEST is out they wait in steer.queue, in order.
function handleAiSteer (type, { reqId, steerId, text }) {
  const steer = aiTurns.get(reqId)?.steer
  if (!steer || typeof steerId !== 'string') return
  if (type === 'steer' && (typeof text !== 'string' || !text.trim())) return
  const m = type === 'steer' ? { type, id: steerId, text } : { type, id: steerId }
  if (steer.send) steer.send(m)
  else if (type === 'unsteer') steer.queue = steer.queue.filter((q) => q.id !== steerId)
  else steer.queue.push(m)
}

function handleAiPromptResult ({ reqId, allow }) {
  const entry = aiTurns.get(reqId)
  if (entry && entry.promptResolve) {
    const resolve = entry.promptResolve
    entry.promptResolve = null
    resolve(allow === 'similar' || allow === 'wider' ? allow : allow === true)
  }
}

// nomad.fs methods NOT yet supported on mobile: per-drive writer management (mobile's writer story
// is Vault device-pairing, not per-drive invites) + Hyperdrive-only / metadata ops. File writes
// (put/writeFile/del/mkdir) and createDrive ARE supported for drives owned on this device.
const NOMAD_UNSUPPORTED_METHODS = [
  'createInvite', 'claimInvite', 'requestAccess', 'approveRequest', 'denyRequest', 'removeWriter',
  'listWriters', 'listRequests', 'forkDrive', 'configure', 'updateMetadata', 'deleteMetadata',
  'symlink', 'importFromFilesystem', 'exportToFilesystem', 'exportToDrive',
  'diff', 'loadDrive'
]

async function dispatchNomad (api, method, url, args) {
  // Normalize loopback-gateway URLs to hyper:// before any key parsing. Drive apps written
  // against desktop semantics may derive URLs from `location` (there it IS the hyper origin);
  // on mobile that yields http://127.0.0.1:<port>/…, which would otherwise fail with
  // 'Invalid hyper key: "http:"' (e.g. blogs created from pre-nomad.page templates).
  if (url) url = gateway.toHyperUrl(url) || url
  if (api === 'markdown' && method === 'toHTML') return manager.bridgeMarkdown(args[0])
  if (api === 'schemas' && method === 'validate') return validateRecord(args[0], args[1])
  if (api === 'hyperdrive' && method === 'readFile') {
    const { key, path } = parseHyperUrl(url)
    return manager.bridgeRead(DRIVE_HYPERDRIVE, key, path)
  }
  // nomad.fs — the unified API (ADR-0010). All Nomad drives are Autobase. Reads route to the
  // Autobase bridge; writes go through the owned-drive path (ns resolved from drivesNs), so a page
  // can edit a drive this device created. Per-drive writer management is still deferred (see list).
  if (api === 'fs') {
    if (method === 'watch' || method === 'watchRequests' || method === 'watchDraft') return null // no live events on mobile yet
    if (method === 'isCollaborativeDrive') return true // every Nomad drive is an Autobase

    if (method === 'createDrive' || method === 'createCollaborativeDrive') {
      const meta = args[0] || {}
      const res = await manager.createDrive(DRIVE_AUTOBASE, meta)
      if (res && res.ns) { drivesNs[res.key] = res.ns; saveDrivesNs() }
      return `hyper://${res.key}/` // the shim wraps this into a scoped drive handle
    }

    // `key` is a Buffer (what the manager's bridge/write methods want); `keyHex` is the hex string
    // that the Vault-hosted Draft is keyed by (matching what desktop wrote), so drafts.* take keyHex.
    const { key, keyHex, path } = parseHyperUrl(url)

    // Draft Mode (ADR-0012). Drafts live in the Vault (writable on any device), so stage/preview/
    // discard work here; Publish is gated to drives owned on this device (drivesNs).
    if (method === 'beginDraft') return drafts.setMode(vault, keyHex, true)
    if (method === 'endDraft') return drafts.setMode(vault, keyHex, false)
    if (method === 'draftStatus') return drafts.draftStatus(vault, keyHex)
    if (method === 'publishDraft') return drafts.publish(vault, manager, drivesNs, keyHex, args[0] || {})
    if (method === 'discardDraft') return drafts.discard(vault, manager, keyHex, args[0] || {})
    if (method === 'setDraftPreview') {
      const on = !!args[0]
      drafts.setPreview(keyHex, on)
      return { on }
    }

    // Draft Mode stages a write unless `{ draft: false }`, or the path is one the user set to skip
    // the Draft (#292); `{ draft: true }` always stages.
    const draftOn = async (opts) => {
      if (opts && opts.draft === true) return true
      if (opts && opts.draft === false) return false
      if (!(await drafts.getMode(vault, keyHex))) return false
      return !skipsDraft(path, await drafts.getLivePaths(vault, keyHex))
    }

    // Writes — stage into the Vault-hosted Draft while Draft Mode is on; otherwise write live (owned
    // drives only: manager.writeFile throws a clear read-only error when drivesNs[key] is undefined).
    if (method === 'put' || method === 'writeFile') {
      const data = args[0]; const opts = fsRead.readOptions(args[1])
      const buf = opts && opts.encoding === 'base64' ? b4a.from(String(data), 'base64') : b4a.from(String(data == null ? '' : data))
      if (await draftOn(opts)) { await drafts.stagePut(vault, manager, keyHex, path, buf, opts); return true }
      await manager.writeFile(DRIVE_AUTOBASE, keyBuf(key), drivesNs[keyHex], path, buf)
      return true
    }
    // A File too big for one message, sent in pieces by the shim (lib/page-uploads.mjs).
    if (method === 'beginUpload') {
      const opts = fsRead.readOptions(args[1])
      if (!(await draftOn(opts))) await manager.assertCanWrite(DRIVE_AUTOBASE, keyBuf(key), drivesNs[keyHex])
      return pageUploads.begin(url, args[0], opts)
    }
    if (method === 'uploadPiece') return pageUploads.piece(url, args[0], args[1], args[2])
    if (method === 'abortUpload') return pageUploads.abort(url, args[0])
    if (method === 'finishUpload') {
      return pageUploads.finish(url, args[0], async ({ chunks, size, opts }) => {
        if (await draftOn(opts)) await drafts.stagePutFrom(vault, manager, keyHex, path, chunks, size, opts)
        else await manager.writeFileFrom(DRIVE_AUTOBASE, keyBuf(key), drivesNs[keyHex], path, chunks)
        return true
      })
    }
    if (method === 'del' || method === 'unlink') {
      const opts = args[0] || {}
      if (await draftOn(opts)) { await drafts.stageDel(vault, manager, keyHex, path); return true }
      await manager.deletePath(DRIVE_AUTOBASE, keyBuf(key), drivesNs[keyHex], path, false)
      return true
    }
    if (method === 'mkdir') {
      await manager.mkdir(DRIVE_AUTOBASE, keyBuf(key), drivesNs[keyHex], path)
      return true
    }

    if (NOMAD_UNSUPPORTED_METHODS.includes(method)) {
      throw new Error(`nomad.fs.${method} isn’t supported on mobile yet`)
    }

    // Reads. Merge the Draft over the base when { draft:true } is passed OR this Drive is being
    // previewed (drafts.isPreview) — so a drive app rendered in a previewing tab reads its own
    // merged content, mirroring desktop. { draft:false } opts out.
    const wantMerge = (opts) =>
      opts.draft === true ? true : opts.draft === false ? false : drafts.isPreview(keyHex)
    if (method === 'getInfo') return manager.bridgeInfo(DRIVE_AUTOBASE, key)
    // get/readFile take an encoding as desktop's do (a string or { encoding }): 'json' parses,
    // 'base64'/'hex' encode, 'binary' crosses as base64 for the shim to turn into bytes
    // (shared/fs-read.mjs). Before, every read came back as text, so get(path, 'json') gave a page
    // a string where desktop gives the parsed value.
    if (method === 'get' || method === 'readFile') {
      const opts = fsRead.readOptions(args[0])
      const buf = wantMerge(opts)
        ? await drafts.readMergedBytes(vault, manager, keyHex, path)
        : await manager.bridgeReadBytes(DRIVE_AUTOBASE, key, path)
      return fsRead.decodeRead(buf, opts.encoding, b4a)
    }
    if (method === 'list' || method === 'query' || method === 'readdir') {
      const opts = fsRead.readOptions(args[0])
      let keys = await manager.bridgeListKeys(DRIVE_AUTOBASE, key, path)
      if (wantMerge(opts)) {
        const { removed, put } = await drafts.dirOverlay(vault, keyHex, path)
        keys = keys.filter((k) => !removed.has(k))
        for (const p of put) if (!keys.includes(p)) keys.push(p)
      }
      // readdir is the folder's own names, as on desktop; includeStats adds a stat the shim wraps.
      if (method === 'readdir') {
        const children = fsRead.childNames(keys, path)
        if (opts.includeStats) return children.map((c) => ({ name: c.name, stat: fsRead.plainStat(c.isDir) }))
        return children.map((c) => c.name)
      }
      return keys.map((k) => ({ key: k, value: {} }))
    }
    // stat/entry not wired yet (bridge has no per-file stat) — reject clearly rather than fake it.
    throw new Error(`nomad.fs.${method} isn’t supported on mobile yet`)
  }
  throw new Error(`Unsupported nomad call: ${api}.${method}`)
}

// --- The home page (shared/home-dashboard.mjs) ---------------------------
// The newest Notes and Assets, the calendar from `now` (the UI's wall time: it knows the phone's
// zone), the Jobs that run next, and recent notifications, for the active Space. A source that fails
// or is slow leaves its section empty rather than holding up the rest.
const settle = (p, ms = 4000) => Promise.race([
  Promise.resolve().then(() => p).catch(() => null),
  new Promise((resolve) => setTimeout(() => resolve(null), ms))
])
async function homeDashboard (space, now) {
  now = isDateTime(now) ? String(now).slice(0, 16) : localWallTime()
  const today = now.slice(0, 10)
  const [jobs, notes, files, cal, src, mail] = await Promise.all([
    settle(vaultApps.listJobs(vault)),
    settle(vaultApps.listNotes(vault, space)),
    space ? settle(assets.list(space)) : null,
    settle(calendar.listCalendar(vault, space, { from: today, to: homeDash.addDays(today, homeDash.EVENT_DAYS) })),
    settle(vaultApps.homeSources(vault, space)),
    settle(inbox.handle('summary', {}))
  ])
  return homeDash.dashboard({
    jobs: jobs?.jobs || [],
    runs: src?.runs || [],
    notes: notes?.notes || [],
    assets: files?.assets || [],
    occurrences: cal?.occurrences || [],
    notices: src?.notices || [],
    memberId: src?.memberId || null,
    spaceName: src?.spaceName || '',
    dismissed: src?.dismissed || null,
    conversations: mail?.conversations || [],
    // Someone asking to join a shared Space this phone can let them into (any Space, named).
    joins: invites.pending().map((j) => ({ memberId: j.memberId, name: j.name, role: j.role, space: j.space, spaceName: j.spaceName }))
  }, { now })
}

// --- Version history, search and titles of drives ---------------------------------
const driveHistory = createDriveHistory(manager)
const driveSearch = createDriveSearch(manager)
const driveTitles = createDriveTitles(manager)
// A drive's widgets on the home tab and in My Library (lib/home-widgets.mjs, ADR-0060).
const homeWidgets = createHomeWidgets({
  manager,
  gateway,
  homeCards: (space) => vaultApps.homeCards(vault, space),
  allHomes: () => vaultApps.allHomeCards(vault)
})

async function handleDrives (action, args) {
  const drive = args.drive || {}
  if (action === 'history') return driveHistory.history(drive, { before: args.before ?? null, path: args.path || null })
  if (action === 'fileAt') return driveHistory.fileAt(drive, args.path, args.version)
  if (action === 'restoreFile') return driveHistory.restoreFile(drive, args.path, args.version)
  if (action === 'restorePreview') return driveHistory.restorePreview(drive, args.version)
  if (action === 'restoreDrive') return driveHistory.restoreDrive(drive, args.version)
  if (action === 'search') return driveSearch.search(args.query, args.drives)
  // My Library's names for its drives, read before anyone opens them (lib/drive-titles.mjs).
  if (action === 'titles') return driveTitles.titles(args.drives)
  throw new Error(`Unknown drives action: ${action}`)
}

// --- Saved passwords (ADR-0056 amendment) -----------------------------------
async function handlePasswords (action, args) {
  if (action === 'newKey') return sealedSync.newKey()
  if (action === 'setKey') return sealedSync.setKey(args.key)
  if (action === 'status') return sealedSync.status()
  if (action === 'list') return sealedSync.list()
  if (action === 'reveal') return sealedSync.reveal(String(args.origin || ''), String(args.username ?? ''))
  if (action === 'delete') return sealedSync.remove(String(args.origin || ''), String(args.username ?? ''))
  if (action === 'forgetNever') return sealedSync.forgetNever(String(args.origin || ''))
  if (action === 'setOn') return await sealedSync.setOn(!!args.on)
  if (action === 'sync') return await sealedSync.runNow()
  throw new Error('Unknown passwords action ' + action)
}

// --- TV mode on an Android TV (ADR-0065) --------------------------------------
const tvLink = createTvLink({
  swarm: manager.swarm,
  deviceKey: () => localKeyOf(store),
  pair: pairWith,
  randomBytes: (n) => hcrypto.randomBytes(n),
  lib: { Protomux, c, b4a, sodium }
})
const tv = createTv({
  vaultOf: () => vault,
  assets,
  drivesOf: (space, ns) => registryOf(space, ns || null),
  manager,
  streams: assetStreams,
  fs,
  roots: appRoots,
  onLate: vaultChanged
})

// Ask your AI on a TV, which has none: one of the user's computers answers over the AI Bridge. It's a
// page's turn there with no tools, so it can read and change nothing.
async function askForTv ({ words, things, when }) {
  if (!Array.isArray(things) || !things.length) return { picks: [], why: '' }
  const { signal, abort } = makeAbort()
  let text = ''
  let timer = null
  const late = new Promise((resolve, reject) => {
    timer = setTimeout(() => { abort(); reject(new Error('Your AI took too long to answer.')) }, 60e3)
  })
  try {
    await Promise.race([late, aiBridge.requestRemoteChat({
      messages: picksMessages(words, things, String(when || '')),
      opts: { tools: false, think: false, maxTokens: 300 },
      signal,
      onChunk: (t) => { text += t },
      onTool () {},
      onReasoning () {},
      onHeartbeat () {},
      onPrompt: async () => false
    })])
  } finally { clearTimeout(timer) }
  const got = readPicks(text, things.length)
  if (!got) throw new Error('Your AI didn’t give an answer TV mode can use')
  return got
}
const canAskForTv = async () => (await aiBridge.listRuntimes({ timeoutMs: 5000, again: true })).some((c) => c.older || c.runtimes?.some((r) => r.available))

let addingTv = false
async function handleTv (action, { space, ...args }) {
  if (action === 'page') return tv.page(args.dir)
  // Linked, but the Vault isn't open yet.
  if (action === 'linkCode') return vault || loadVaultKey() ? { linked: true } : tvLink.code(String(args.name || 'TV'))
  if (action === 'players') return guestPads.state()
  if (action === 'invitePlayers') return guestPads.start()
  if (action === 'stopPlayers') return guestPads.stop()
  if (!vault) return loadVaultKey() ? { opening: true } : { unlinked: true }
  // On a phone: the TV whose code was scanned or typed becomes one of the user's Devices.
  if (action === 'add') {
    if (addingTv) throw new Error('Already looking for a TV')
    addingTv = true
    try {
      return await addTv(args.code, { vault, swarm: manager.swarm, pairing: spaceLib.pairingFor(manager), lib: { Protomux, c, b4a, sodium } })
    } finally { addingTv = false }
  }
  if (action === 'canAsk') return canAskForTv()
  if (action === 'ask') return askForTv(args)
  if (action === 'home') return space ? tv.home(space, args.ns) : { opening: true }
  if (action === 'progress') return tv.progress(args.id)
  if (action === 'saveProgress') return tv.saveProgress(args.progress)
  if (action === 'forgetProgress') return tv.forgetProgress(args.id)
  if (action === 'cover') return tv.cover(args.key)
  throw new Error(`Unknown tv action: ${action}`)
}

// --- Reader, Notes and Names (ADR-0017, ADR-0018) ------------------------
// All live in the Vault, so they need this phone to be linked. Reading a Feed doesn't, but the
// Reader only reads the Feeds the Vault lists. Replies with one RPC_APPS_RESULT keyed by reqId.
async function handleApps ({ reqId, app, action, ...args }) {
  try {
    if (app === 'reader' && action === 'feed') {
      send(RPC_APPS_RESULT, { reqId, ok: true, value: await vaultApps.loadFeed(manager, args.url) })
      return
    }
    // The AI panel's saved chats live in the Space's Root Drive, as desktop's sidebar's do, so they
    // need no Vault (lib/ai-chats.mjs).
    if (app === 'aiChats') {
      send(RPC_APPS_RESULT, { reqId, ok: true, value: await aiChats.handle(action, args) })
      return
    }
    // The runtimes and models the user's computers can answer the AI panel with (#312).
    if (app === 'ai' && action === 'runtimes') {
      send(RPC_APPS_RESULT, { reqId, ok: true, value: await aiBridge.listRuntimes() })
      return
    }
    // Version history and search in the user's drives (shared/drive-history.mjs, drive-search.mjs).
    // They read the drives themselves, so they need no Vault. `drive` is { key, type, ns }.
    if (app === 'drives') {
      send(RPC_APPS_RESULT, { reqId, ok: true, value: await handleDrives(action, args) })
      return
    }
    if (app === 'tv') {
      send(RPC_APPS_RESULT, { reqId, ok: true, value: await handleTv(action, args) })
      return
    }
    // Whether the user is using this phone (the UI's pings), and whether a notification shows here
    // or on the Device they're using instead. Linked or not: with no Vault, nothing is connected.
    if (app === 'activity' && action === 'set') {
      setPhoneActive(!!args.active)
      send(RPC_APPS_RESULT, { reqId, ok: true, value: true })
      return
    }
    if (app === 'activity' && action === 'notifyHere') {
      const value = deviceActivity.notifyHere({ self: phoneLastActive(), others: [...presence.lastActive().values()], now: Date.now() })
      send(RPC_APPS_RESULT, { reqId, ok: true, value })
      return
    }
    // Saved passwords (lib/sealed-sync.mjs). The key, the switch and the list work linked or not.
    if (app === 'passwords') {
      send(RPC_APPS_RESULT, { reqId, ok: true, value: await handlePasswords(action, args) })
      return
    }
    if (!vault) {
      send(RPC_APPS_RESULT, { reqId, ok: false, noVault: true, message: app === 'names' ? 'Link this phone to use your names' : app === 'jobs' ? 'Link this phone to see your AI Jobs' : app === 'personas' ? 'Link this phone to see your Personas' : app === 'messages' ? 'Link this phone to your computer to use Messages' : app === 'chat' ? 'Link this phone to your computer to chat in your shared Spaces' : app === 'vouches' ? 'Link this phone to your computer to see your vouches' : app === 'updates' || app === 'peers' ? 'Link this phone to your computer first' : app === 'spaces' ? 'Link this phone to your computer first. A shared Space joins all your devices.' : app === 'calendar' ? 'Link this phone to your computer to use the calendar' : app === 'contacts' ? 'Link this phone to your computer to keep your household’s contacts' : app === 'assets' ? 'Link this phone to your computer to keep your files in Assets' : 'Link this phone to use Reader and Notes' })
      return
    }
    let value
    const { space } = args // the active Space (its Root Drive key)
    // Shared Spaces (ADR-0029): join one with a code, then mark the Space the UI made for it.
    if (app === 'spaces' && action === 'join') value = await spaceLib.join({ store, manager }, await invites.codeFor(args.code), { name: args.name }, rememberJoined)
    // Invite links (ADR-0040): make, list and revoke them for the active Space, answer joins, and
    // read one a friend sent.
    else if (app === 'invites' && action === 'link') value = await invites.link(args.rootDriveKey || space, args.role, args.days)
    else if (app === 'invites' && action === 'list') value = await invites.list(args.rootDriveKey || space)
    else if (app === 'invites' && action === 'revoke') value = await invites.revoke(args.rootDriveKey || space, args.id)
    else if (app === 'invites' && action === 'approve') value = await invites.approve(args.rootDriveKey || space, args.memberId)
    else if (app === 'invites' && action === 'deny') value = await invites.deny(args.rootDriveKey || space, args.memberId)
    else if (app === 'invites' && action === 'read') value = await invites.read(args.link)
    else if (app === 'invites' && action === 'pending') value = invites.pending()
    else if (app === 'spaces' && action === 'attach') {
      await spaceLib.attach({ vault }, args)
      value = await spaceLib.status({ vault, manager }, args.rootDriveKey)
      vaultChanged()
    } else if (app === 'spaces' && action === 'status') value = await spaceLib.status({ vault, manager }, space)
    // Rename, recolor, delete or leave one of the user's Spaces (its Root Drive key). The UI
    // removes it from the phone's list once this resolves.
    else if (app === 'spaces' && action === 'update') {
      value = await updateSpaceInVault(vault, { rootDriveKey: args.rootDriveKey, name: args.name, color: args.color })
      vaultChanged()
    } else if (app === 'spaces' && action === 'delete') {
      if (await spaceLib.shareOf(vault, args.rootDriveKey)) throw new Error('This Space is shared. Leave it instead')
      await deleteSpaceInVault(vault, args.rootDriveKey)
      value = true
      vaultChanged()
    } else if (app === 'spaces' && action === 'leave') {
      if (!vault.writable) throw new Error('This phone can’t write to your Vault yet. Keep your other device online until it syncs, then try again.')
      await spaceLib.leave({ vault, manager }, args.rootDriveKey)
      await deleteSpaceInVault(vault, args.rootDriveKey)
      value = true
      vaultChanged()
    }
    else if (app === 'reader' && action === 'state') value = await vaultApps.readerState(vault, space)
    else if (app === 'reader' && action === 'follow') value = await vaultApps.follow(vault, space, args.url)
    else if (app === 'reader' && action === 'unfollow') value = await vaultApps.unfollow(vault, space, args.url)
    else if (app === 'reader' && action === 'saveRead') value = await vaultApps.saveRead(vault, space, args.add, args.loaded)
    else if (app === 'reader' && action === 'parseFeed') value = vaultApps.parseFeed(args.url, args.text)
    else if (app === 'reader' && action === 'markArticle') value = await vaultApps.markArticle(vault, space, args.id, args.read !== false)
    else if (app === 'notes' && action === 'list') value = await vaultApps.listNotes(vault, space)
    else if (app === 'notes' && action === 'save') value = await vaultApps.saveNote(vault, { id: args.id, body: args.body, baseUpdatedAt: args.baseUpdatedAt, inSpace: !!args.inSpace, space })
    else if (app === 'notes' && action === 'delete') value = await vaultApps.deleteNote(vault, args.id, space)
    else if (app === 'notes' && action === 'move') value = await vaultApps.moveNote(vault, { id: args.id, inSpace: !!args.inSpace, space })
    else if (app === 'tabs' && action === 'publish') value = await vaultApps.publishTabs(vault, args.spaces, !!args.off)
    else if (app === 'tabs' && action === 'list') value = await vaultApps.listDeviceTabs(vault, space, presence.connectedDevices())
    else if (app === 'notes' && action === 'setTopics') value = await vaultApps.setNoteTopics(vault, { id: args.id, topics: Array.isArray(args.topics) ? args.topics : [], space })
    else if (app === 'notes' && action === 'setTick') value = await vaultApps.setNoteTick(vault, { id: args.id, text: args.text, checked: !!args.checked, space })
    else if (app === 'notes' && action === 'renameLinks') value = await vaultApps.renameNoteLinks(vault, { id: args.id, from: args.from, to: args.to, space })
    else if (app === 'contacts' && action === 'list') value = await householdContacts.listContacts(vault, space)
    else if (app === 'contacts' && action === 'save') value = await householdContacts.saveContact(vault, space, args.contact || {})
    else if (app === 'contacts' && action === 'delete') value = await householdContacts.deleteContact(vault, space, args.id)
    else if (app === 'calendar' && action === 'reminders') value = await calendar.reminders(vault, { from: args.from, to: args.to })
    else if (app === 'calendar' && action === 'list') value = await calendar.listCalendar(vault, space, { from: args.from, to: args.to })
    else if (app === 'calendar' && action === 'save') value = await calendar.saveEvent(vault, space, args.event || {})
    else if (app === 'calendar' && action === 'delete') value = await calendar.deleteEvent(vault, space, args.id)
    else if (app === 'calendar' && action === 'saveFeed') value = await calendar.saveFeed(vault, space, args.feed || {}, manager)
    else if (app === 'calendar' && action === 'fetchDrive') value = await calendar.fetchDrive(vault, manager, space, { id: args.id })
    else if (app === 'calendar' && action === 'drives') value = await calendar.calendarDrives(vault, manager, space, args.urls)
    else if (app === 'calendar' && action === 'deleteFeed') value = await calendar.deleteFeed(vault, space, args.id)
    else if (app === 'calendar' && action === 'feedFetched') value = await calendar.feedFetched(vault, space, { id: args.id, text: args.text, error: args.error })
    else if (app === 'home' && action === 'dashboard') value = await homeDashboard(space, args.now)
    else if (app === 'home' && action === 'widgets') value = space ? await homeWidgets.widgets(space) : []
    else if (app === 'home' && action === 'widgetVersions') value = await homeWidgets.versions(args.drives)
    else if (app === 'home' && action === 'widgetPlaces') value = await homeWidgets.places()
    else if (app === 'home' && action === 'dismiss') { value = await vaultApps.dismissHomeNotifications(vault, args.items); vaultChanged() }
    else if (app === 'assets' && action === 'list') value = await assets.list(space)
    else if (app === 'assets' && action === 'read') value = await assets.read(space, args.id, { thumb: !!args.thumb })
    else if (app === 'assets' && action === 'readTo') value = await assets.readTo(space, args.id, { to: args.to, thumb: !!args.thumb, wait: Math.min(Math.max(Number(args.wait) || 8000, 0), 10000) }) // the app asks again until `done`
    else if (app === 'assets' && action === 'cover') value = await assets.cover(space, args.id, args.to)
    else if (app === 'assets' && action === 'stream') value = await assets.stream(space, args.id)
    else if (app === 'assets' && action === 'endStream') value = assets.endStream(args.token) ?? null
    else if (app === 'assets' && action === 'add') value = await assets.add(space, args.asset || {})
    else if (app === 'assets' && action === 'setThumb') value = await assets.setThumb(space, args.id, args.thumb)
    else if (app === 'assets' && action === 'update') value = await assets.update(space, { id: args.id, name: args.name, caption: args.caption, tags: args.tags, folder: args.folder })
    else if (app === 'assets' && action === 'updateMany') value = await assets.updateMany(space, { ids: args.ids, folder: args.folder, addTags: args.addTags, removeTags: args.removeTags })
    else if (app === 'assets' && action === 'delete') value = await assets.remove(space, args.id)
    else if (app === 'assets' && action === 'deleteMany') value = await assets.removeMany(space, args.ids)
    else if (app === 'assets' && action === 'addFolder') value = await assets.addFolder(space, args.path)
    else if (app === 'assets' && action === 'moveFolder') value = await assets.moveFolder(space, { from: args.from, to: args.to })
    else if (app === 'assets' && action === 'deleteFolder') value = await assets.removeFolder(space, args.path)
    else if (app === 'names' && action === 'list') value = await vaultApps.listNames(vault, space)
    else if (app === 'names' && action === 'resolve') value = await vaultApps.resolveName(vault, args.input, space)
    else if (app === 'names' && action === 'forUrl') value = await vaultApps.namesForUrl(vault, args.url, args.title, space)
    else if (app === 'names' && action === 'match') value = await vaultApps.matchNames(vault, args.query, args.limit, space)
    else if (app === 'names' && action === 'set') value = await vaultApps.setName(vault, { name: args.name, url: args.url, title: args.title, previous: args.previous, inSpace: !!args.inSpace, previousInSpace: !!args.previousInSpace, space })
    else if (app === 'names' && action === 'remove') value = await vaultApps.removeName(vault, args.name, { inSpace: !!args.inSpace, space })
    else if (app === 'jobs' && action === 'list') value = await vaultApps.listJobs(vault)
    else if (app === 'jobs' && action === 'runs') value = await vaultApps.jobRuns(vault, args.id)
    else if (app === 'jobs' && action === 'setEnabled') value = await vaultApps.setJobEnabled(vault, args.id, args.enabled)
    else if (app === 'jobs' && action === 'run') value = await vaultApps.requestJobRun(vault, args.id)
    else if (app === 'jobs' && action === 'delete') value = await vaultApps.deleteJob(vault, args.id)
    else if (app === 'jobs' && action === 'clearRuns') value = await vaultApps.clearJobRuns(vault, args.id)
    else if (app === 'jobs' && action === 'notifications') value = await vaultApps.jobNotifications(vault, args.since, args.spaceSince)
    else if (app === 'personas' && action === 'list') value = await vaultApps.listPersonas(vault, space)
    else if (app === 'personas' && action === 'endSession') value = await vaultApps.endPersonaSession(vault, args.path)
    else if (app === 'personas' && action === 'setDefault') value = await vaultApps.setDefaultPersona(vault, args.id || null)
    else if (app === 'personas' && action === 'setSpace') value = await vaultApps.setSpacePersona(vault, space, args.id || null)
    // A page in a tab logging in with a Persona (nomad.session, lib/sessions.mjs). `url` is the tab's
    // own address, from the UI, never one the page sent.
    else if (app === 'personas' && action === 'session') value = await sessions.session({ space, url: args.url })
    else if (app === 'personas' && action === 'loginStart') value = await sessions.loginStart({ space, url: args.url, perms: args.perms, maxAge: args.maxAge })
    else if (app === 'personas' && action === 'login') value = await sessions.login({ space, url: args.url, perms: args.perms, maxAge: args.maxAge, answer: args.answer })
    else if (app === 'personas' && action === 'logout') value = await sessions.logout({ space, url: args.url })
    else if (app === 'personas' && action === 'create') value = await createPersona(args)
    else if (app === 'personas' && action === 'get') value = await getPersona(args)
    else if (app === 'personas' && action === 'update') value = await updatePersona(args)
    else if (app === 'personas' && action === 'remove') {
      // Its Inbox goes with it: the seed, Contacts and Messages (ADR-0036 §7.4). So do its Vouches:
      // the ones it gave are withdrawn and the ones it held deleted (ADR-0045 §7).
      await vouches.handle('forgetPersona', { personaId: args.id }).catch(() => {})
      await inbox.handle('forget', { personaId: args.id }).catch(() => {})
      value = await vaultApps.removePersona(vault, args.id)
    } else if (app === 'messages') value = await inbox.handle(action, args)
    // Chat in a shared Space (ADR-0051 §9, lib/space-chat.mjs). `space` is the Space it's in.
    else if (app === 'chat') value = await phoneChat.handle(action, args)
    else if (app === 'vouches') value = await vouches.handle(action, args)
    else if (app === 'peers' && action === 'setSpace') value = await setPeerSpace(vault, args)
    else if (app === 'peers' && action === 'remove') value = await removePeer(vault, args)
    else if (app === 'peers' && action === 'forDrive') value = await peersForDrive(vault, args, { connected: presence.connectedDevices(), statuses: presence.statuses() })
    else if (app === 'peers' && action === 'setDrive') value = await setPeerDrive(vault, args)
    // Family only (ADR-0054): `space` is { rootDriveKey, name } of the Space whose library has the drive.
    else if (app === 'family' && action === 'status') value = await familyStatus(familyCtx, args.driveKey, args.space || null, { autobase: args.autobase !== false })
    else if (app === 'family' && action === 'set') value = await setFamilyDrive(familyCtx, args.driveKey, args.space || null, !!args.on, { autobase: args.autobase !== false })
    else if (app === 'updates' && action === 'list') value = await vaultApps.deviceUpdates(vault, args.version)
    else if (app === 'updates' && action === 'request') value = await vaultApps.requestDeviceUpdate(vault, { device: args.device, version: args.version, prerelease: !!args.prerelease })
    else throw new Error(`Unknown ${app} action: ${action}`)
    send(RPC_APPS_RESULT, { reqId, ok: true, value })
  } catch (err) {
    send(RPC_APPS_RESULT, { reqId, ok: false, message: err.message || String(err) })
  }
}

// Make a Persona on this phone (ADR-0031 amendment): a new profile drive this phone writes, with its
// /index.json (and picture), hosted so the user's other devices can fetch it, then the Vault record.
// Everything that can be refused is checked before the drive is made.
async function createPersona ({ label, title, description, thumb, email }) {
  const name = pe.normalizeLabel(label || title)
  const mail = pe.normalizeEmail(email)
  const shown = String(title || '').trim() || name
  const pic = thumb ? pe.parseThumb(thumb) : null
  pe.profileManifest({ title: shown })
  if (!vaultApps.vaultWritable(vault)) throw new Error('This phone can’t write to your Vault yet. Keep your other device online until it syncs, then try again.')

  const { key, ns } = await manager.createDrive(DRIVE_AUTOBASE, { title: shown })
  drivesNs[key] = ns
  saveDrivesNs()
  const kb = keyBuf(key)
  // A profile drive holds only its manifest and picture: drop the welcome page createDrive seeds.
  await manager.deletePath(DRIVE_AUTOBASE, kb, ns, '/index.html', false).catch(() => {})
  if (pic) await manager.writeFile(DRIVE_AUTOBASE, kb, ns, pic.path, b4a.from(pic.base64, 'base64'))
  const manifest = pe.profileManifest({ title: shown, description, thumb: pic?.path })
  await manager.writeFile(DRIVE_AUTOBASE, kb, ns, '/index.json', b4a.from(JSON.stringify(manifest, null, 2)))

  // Seed it from now on, so a computer can check it and show its name and picture.
  const ck = `${DRIVE_AUTOBASE}:${key}`
  hostedDrives[ck] = { key, type: DRIVE_AUTOBASE }
  saveHostedDrives()
  if (!hostingPaused) await manager.setHosting(DRIVE_AUTOBASE, kb, true).catch(() => {})

  const id = pe.newPersonaId(hcrypto.randomBytes(10))
  return vaultApps.savePersona(vault, { id, label: name, profileUrl: `hyper://${key}/`, email: mail })
}

// Every Device writes every Profile Drive (ADR-0031 amendment, shared/personas.mjs writer asks), so a
// Persona is edited the same on the phone and on a computer, whichever made it.

const withTimeout = (p, ms) => Promise.race([p, new Promise((resolve) => setTimeout(() => resolve(null), ms))])

// A Persona's Profile Drive, opened where this phone writes it: its own namespace for a drive this
// phone made, otherwise by key (where its writer key for that drive lives). null when it can't load.
async function openProfile (profileUrl, ms = 8000) {
  const key = pe.driveKeyOf(profileUrl)
  if (!key) return null
  return withTimeout(manager.open(DRIVE_AUTOBASE, keyBuf(key), () => {}, drivesNs[key] || null).catch(() => null), ms)
}

async function profileWriters (base) {
  const out = []
  for await (const node of base.view.createReadStream({ gte: DRIVE_WRITERS, lt: DRIVE_WRITERS + '\xff' })) {
    const rec = decodeInlineJson(node.value, b4a)
    if (rec?.writerKey) out.push(rec.writerKey)
  }
  return out
}

function personaWritersSoon () {
  clearTimeout(personaWritersTimer)
  personaWritersTimer = setTimeout(() => { syncPersonaWriters().catch((e) => console.log('[personas] writers', e?.message || e)) }, 1500)
}

// Ask to write each Profile Drive this phone can't write yet; on one it writes, add the Devices that
// asked and take off the ones that left the Vault. Desktop does the same (bg/ui/personas.js).
async function syncPersonaWriters () {
  if (personaWritersRun) return personaWritersRun
  personaWritersRun = (async () => {
    if (!vault?.writable) return
    const { personas, asks, deviceKeys, device } = await vaultApps.personaWriterState(vault)
    if (!device) return
    for (const p of personas) {
      const driveKey = pe.driveKeyOf(p.profileUrl)
      if (!driveKey || p.creator !== driveKey) continue
      const entry = await openProfile(p.profileUrl, 15000)
      const base = entry?.drive
      if (!base) continue
      const mine = asks.filter((a) => a.drive === driveKey)
      if (!base.writable) {
        const writerKey = base.local?.key ? b4a.toString(base.local.key, 'hex') : null
        if (writerKey && !mine.some((a) => a.writerKey === writerKey)) {
          await vaultApps.askToWritePersona(vault, { drive: driveKey, writerKey })
          console.log('[personas] asked to write', driveKey.slice(0, 8))
        }
        continue
      }
      const writers = await profileWriters(base)
      let changed = false
      for (const ask of pe.writerAsksToGrant(mine, { driveKey, deviceKeys, writers })) {
        if (!writers.includes(ask.writerKey)) { await base.append({ addWriter: ask.writerKey }); changed = true }
        await vaultApps.markPersonaWriterGranted(vault, ask)
        console.log('[personas] added a device to', driveKey.slice(0, 8))
      }
      for (const ask of pe.writerAsksToRevoke(mine, { driveKey, deviceKeys })) {
        if (writers.includes(ask.writerKey)) { await base.append({ removeWriter: ask.writerKey }); changed = true }
        await vaultApps.dropPersonaWriterAsk(vault, ask)
      }
      if (changed) await base.update().catch(() => {})
    }
  })().finally(() => { personaWritersRun = null })
  return personaWritersRun
}

const THUMB_MIME = Object.fromEntries(Object.entries(pe.THUMB_TYPES).map(([m, ext]) => [ext, m]))

// One Persona for the edit form: its record, and its profile as the drive has it now.
async function getPersona ({ id }) {
  const rec = (await vaultApps.personaWriterState(vault)).personas.find((p) => p.id === id)
  if (!rec) throw new Error('That Persona is gone')
  const entry = await openProfile(rec.profileUrl)
  let manifest = null
  let thumb = null
  if (entry) {
    const buf = await entry.reader.read('/index.json').catch(() => null)
    try { manifest = buf ? JSON.parse(b4a.toString(buf)) : null } catch {}
    const ext = typeof manifest?.thumb === 'string' ? manifest.thumb.split('.').pop().toLowerCase() : ''
    if (THUMB_MIME[ext]) {
      const pic = await entry.reader.read(manifest.thumb).catch(() => null)
      if (pic) thumb = `data:${THUMB_MIME[ext]};base64,${b4a.toString(pic, 'base64')}`
    }
  }
  if (entry && !entry.drive.writable) personaWritersSoon()
  return {
    id: rec.id,
    label: rec.label,
    email: rec.email || '',
    title: String(manifest?.title || ''),
    description: String(manifest?.description || ''),
    thumb,
    loaded: !!entry,
    writable: !!entry?.drive?.writable
  }
}

// Edit a Persona: its label and email (Vault), and its name, words and picture (Profile Drive) when
// this phone writes the drive. `thumb` is a data: URL for a new picture, null to remove it, or left
// out to keep it.
async function updatePersona ({ id, label, email, title, description, thumb }) {
  const rec = (await vaultApps.personaWriterState(vault)).personas.find((p) => p.id === id)
  if (!rec) throw new Error('That Persona is gone')
  const profile = title !== undefined || description !== undefined || thumb !== undefined
  const pic = thumb ? pe.parseThumb(thumb) : null
  let entry = null
  if (profile) {
    if (title !== undefined) pe.profileManifest({ title }) // check the name before writing anything
    entry = await openProfile(rec.profileUrl)
    if (!entry?.drive?.writable) {
      personaWritersSoon()
      throw new Error('This phone can’t change that profile yet. Keep the device that made it online for a minute so it can add this phone, then try again.')
    }
  }
  await vaultApps.updatePersona(vault, id, { label, email })
  if (profile) {
    const key = pe.driveKeyOf(rec.profileUrl)
    const kb = keyBuf(key)
    const ns = drivesNs[key] || null
    const buf = await entry.reader.read('/index.json').catch(() => null)
    let prev = {}
    try { prev = buf ? JSON.parse(b4a.toString(buf)) : {} } catch {}
    let thumbPath = typeof prev.thumb === 'string' ? prev.thumb : undefined
    if (pic) {
      await manager.writeFile(DRIVE_AUTOBASE, kb, ns, pic.path, b4a.from(pic.base64, 'base64'))
      if (thumbPath && thumbPath !== pic.path) await manager.deletePath(DRIVE_AUTOBASE, kb, ns, thumbPath, false).catch(() => {})
      thumbPath = pic.path
    } else if (thumb === null && thumbPath) {
      await manager.deletePath(DRIVE_AUTOBASE, kb, ns, thumbPath, false).catch(() => {})
      thumbPath = undefined
    }
    // Keep any other fields the drive's manifest has; these four come from the form.
    const { type: _t, title: _n, description: _d, thumb: _p, ...rest } = prev
    const manifest = {
      ...rest,
      ...pe.profileManifest({
        title: title !== undefined ? title : prev.title,
        description: description !== undefined ? description : prev.description,
        thumb: thumbPath
      })
    }
    await manager.writeFile(DRIVE_AUTOBASE, kb, ns, '/index.json', b4a.from(JSON.stringify(manifest, null, 2)))
  }
  return { id, label: label !== undefined ? pe.normalizeLabel(label) : rec.label }
}

// Minimal stand-in for nomad.schemas.validate on mobile (the full Zod schemas
// live in the desktop app). Enough for read-time use; real validation happens on
// the writing device.
function validateRecord (type, data) {
  if (!data || typeof data !== 'object') return { success: false, error: 'data must be an object' }
  if (type && data.type && data.type !== type) return { success: false, error: `expected type ${type}` }
  return { success: true, data }
}

async function handleRenameDevice ({ reqId, deviceKey, name }) {
  try {
    if (vault) await renameDevice(vault, deviceKey, name)
    await handleVaultStatus({ reqId })
  } catch (err) {
    send(RPC_VAULT, { reqId, hasVault: !!vault, message: err.message || String(err) })
  }
}

// Remove a device from the Vault. `self` => unlink THIS phone: revoke its writer (best-effort) and
// then forget the Vault locally (drop the persisted key + close the base), so the phone reverts to
// local-only spaces. Removing another device just revokes it and drops its record.
async function handleRemoveDevice ({ reqId, deviceKey, self = false }) {
  console.log('[vault] handleRemoveDevice', deviceKey && deviceKey.slice(0, 8), 'self', self, 'hasVault', !!vault, 'peers', manager.peers)
  try {
    if (self) {
      // Unlink THIS phone. Forgetting the Vault locally is the part that must always succeed, so do
      // it FIRST, then best-effort revoke our writer in the BACKGROUND without awaiting it. Awaiting
      // removeWriter on our own key previously stalled, so the forget never ran — the device blinked
      // out (UI timeout) and then reappeared on the next status read.
      const base = vault
      setVault(null)
      ownDeviceSeen = false
      presence.reset()
      liveNotes.reset()
      remotePad.reset()
      sealedSync.wipe()
      try { if (fs.existsSync(vaultKeyPath)) fs.unlinkSync(vaultKeyPath) } catch {}
      if (base) {
        removeDevice(base, deviceKey).catch(() => {}).then(() => base.close().catch(() => {}))
      }
      await handleVaultStatus({ reqId })
      return
    }
    if (vault && deviceKey) await removeDevice(vault, deviceKey)
    await handleVaultStatus({ reqId })
  } catch (err) {
    send(RPC_VAULT, { reqId, hasVault: !!vault, message: err.message || String(err) })
  }
}

async function handleAddVaultSpace ({ reqId, rootDriveKey, name, icon, color }) {
  try {
    if (vault) await addSpaceToVault(vault, { rootDriveKey, name, icon, color })
    await handleVaultStatus({ reqId })
  } catch (err) {
    send(RPC_VAULT, { reqId, hasVault: !!vault, message: err.message || String(err) })
  }
}

// A Space's Root Drive holds its bookmarks, pins and drive list, so each of the user's Devices
// should write it. Desktop's pairing fan-out adds this phone's Vault key, but the phone opens a Root
// Drive it didn't create in that drive's own namespace (ADR-0026 §1), whose key nobody added, so a
// Space synced from desktop stayed read-only here. Ask the user's Devices for that key, as desktop
// does for its own (askForSpaceRoots in app/bg/hyper/drive-writers.ts); a computer that writes the
// drive adds it. `ns` set means this phone created the Space and already writes it.
const ROOT_ASK_EVERY = 60000
const ROOT_GRANT_WAIT = 6000 // under the UI's 12 s request timeout
const rootAskedAt = new Map() // rootDriveKey -> last time we checked for a request
function askForRoot (rootDriveKey, base) {
  rootAskedAt.set(rootDriveKey, Date.now())
  return spaceLib.askToEdit({ vault }, rootDriveKey, base)
    .catch((err) => { console.log('[drive-writers] ask failed', err && err.message); return false })
}

// The AI panel's chats, in the active Space's Root Drive (`ns` when this phone made the Space).
const aiChats = createAiChats({
  open: openRoot,
  openWritable: writableRoot,
  put: (entry, path, buf) => manager._put(DRIVE_AUTOBASE, entry.drive, path, buf),
  del: (entry, path) => manager._del(DRIVE_AUTOBASE, entry.drive, path),
  // For what an item the AI made links back to (ADR-0047).
  spaces: async () => (vault ? (await readVaultIndex(vault)).spaces : []),
  jobOf: async (id) => {
    const node = vault ? await vault.view.get(jobPath(id)).catch(() => null) : null
    return node ? decodeInlineJson(node.value, b4a) : null
  }
})

// Open a Space's Root Drive to read it, and ask for this phone's writer key when it can't write it.
async function openRoot (rootDriveKey, ns) {
  const entry = await manager.open(DRIVE_AUTOBASE, b4a.from(rootDriveKey, 'hex'), () => {}, ns)
  if (!ns && vault && !entry.drive.writable && Date.now() - (rootAskedAt.get(rootDriveKey) || 0) > ROOT_ASK_EVERY) {
    askForRoot(rootDriveKey, entry.drive)
  }
  return entry
}

// Before a change to a Space's Root Drive. When this phone can't write it yet, ask, and wait a few
// seconds: with a computer online the grant usually lands in that time and the change goes through.
async function writableRoot (rootDriveKey, ns) {
  const entry = await manager.open(DRIVE_AUTOBASE, b4a.from(rootDriveKey, 'hex'), () => {}, ns)
  const base = entry.drive
  if (base.writable || ns || !vault) return entry // the manager reports a read-only drive itself
  await askForRoot(rootDriveKey, base)
  for (const end = Date.now() + ROOT_GRANT_WAIT; !base.writable && Date.now() < end;) {
    await Promise.race([base.update().catch(() => {}), new Promise((resolve) => setTimeout(resolve, 1000))])
    if (!base.writable) await new Promise((resolve) => setTimeout(resolve, 500))
  }
  if (!base.writable) {
    throw new Error('This phone asked your computer for permission to change this space. Open Nomad on your computer, then try again.')
  }
  return entry
}

// Bookmarks and pinned shortcuts in a space's Root Drive. Every reply carries both lists, so the UI
// stays in step from any call. 'pin' with `addBookmark` also writes the bookmark, because desktop
// only shows a pin that has one; the UI decides, since it knows the bookmark hrefs.
async function handleBookmarks ({ reqId, action, rootDriveKey, ns = null, href, title, addBookmark = false }) {
  try {
    // A shared Space keeps its bookmarks in its Space Library (ADR-0029).
    const lib = await libraryOf(rootDriveKey).catch(() => null)
    if (lib && action !== 'list' && !lib.writable) throw new Error('You can view this Space, but not change it')
    if (lib) ns = null
    else if (action === 'list') await openRoot(rootDriveKey, ns)
    else await writableRoot(rootDriveKey, ns)
    const key = lib ? spaceLib.registryKey(lib) : b4a.from(rootDriveKey, 'hex')
    if (action === 'add') await manager.addBookmark(key, ns, { href, title })
    else if (action === 'remove') await manager.removeBookmark(key, ns, href)
    else if (action === 'pin') {
      if (addBookmark) await manager.addBookmark(key, ns, { href, title })
      await manager.setPinned(key, ns, href, true)
    } else if (action === 'unpin') await manager.setPinned(key, ns, href, false)
    const [bookmarks, pins] = await Promise.all([manager.listBookmarks(key, ns), manager.listPins(key, ns)])
    send(RPC_BOOKMARKS_RESULT, { reqId, ok: true, bookmarks, pins })
  } catch (err) {
    send(RPC_BOOKMARKS_RESULT, { reqId, ok: false, bookmarks: [], pins: [], message: err.message || String(err) })
  }
}

async function registryOf (rootDriveKey, ns = null) {
  // A shared Space lists its drives in its Space Library (ADR-0029).
  const lib = await libraryOf(rootDriveKey).catch(() => null)
  if (lib) return manager.readDriveRegistry(spaceLib.registryKey(lib), null)
  await openRoot(rootDriveKey, ns)
  return manager.readDriveRegistry(b4a.from(rootDriveKey, 'hex'), ns)
}

async function handleSpaceDrives ({ reqId, rootDriveKey, ns = null }) {
  console.log('[registry] handleSpaceDrives', rootDriveKey && rootDriveKey.slice(0, 8), 'ns', !!ns)
  try {
    const drives = await registryOf(rootDriveKey, ns)
    send(RPC_SPACE_DRIVES_RESULT, { reqId, ok: true, drives })
  } catch (err) {
    console.log('[registry] handleSpaceDrives error', err && err.message)
    send(RPC_SPACE_DRIVES_RESULT, { reqId, ok: false, drives: [], message: err.message || String(err) })
  }
}

async function handleSpaceAddDrive ({ reqId, rootDriveKey, ns = null, key, type }) {
  try {
    const lib = await libraryOf(rootDriveKey).catch(() => null)
    if (lib && !lib.writable) throw new Error('You can view this Space, but not change it')
    if (!lib) await writableRoot(rootDriveKey, ns)
    const drives = lib
      ? await manager.addDriveToRegistry(spaceLib.registryKey(lib), null, { key, type })
      : await manager.addDriveToRegistry(b4a.from(rootDriveKey, 'hex'), ns, { key, type })
    send(RPC_SPACE_DRIVES_RESULT, { reqId, ok: true, drives })
  } catch (err) {
    send(RPC_SPACE_DRIVES_RESULT, { reqId, ok: false, drives: [], message: err.message || String(err) })
  }
}

// Query/toggle hosting (seeding) for a drive — desktop's "Host This Hyperdrive" toggle in the
// peers menu. Actions: 'set' flips one drive's hosting and persists it; 'get' reports one
// drive's persisted state; 'count' reports the hosted total (drives the Android foreground
// service); 'settings' reads — or, with a numeric dailyLimitMB, writes — the daily budget, and with
// a boolean pauseInBatterySaver, whether Battery Saver pauses hosting;
// 'list' answers every hosted drive as `drives` ([{ key, type, title, synced, peers }], for the
// Hosting screen the notification opens, mobile/lib/hosting.ts); 'stopAll' stops hosting every
// drive (the notification's Stop hosting); 'power' takes whether Battery Saver is on
// (`batterySaver`), which pauses hosting while it is.
// Every reply carries count/paused/pausedFor/usage so the UI can stay in sync from any call.
async function handleHosting ({ reqId, action, driveType, key, on = false, dailyLimitMB, pauseInBatterySaver, batterySaver: saver }) {
  const ck = `${driveType}:${key}`
  const status = (ok, message) => ({
    reqId,
    ok,
    hosted: !!hostedDrives[ck],
    count: Object.keys(hostedDrives).length,
    paused: hostingPaused,
    pausedFor: hostingPaused ? hostingPauseReason() : null,
    usageBytes: hostingUsage.day === hostingToday() ? hostingUsage.bytes : 0,
    dailyLimitMB: hostingSettings.dailyLimitMB,
    pauseInBatterySaver: hostingSettings.pauseInBatterySaver !== false,
    ...(message ? { message } : {})
  })
  try {
    reconcileHostingBudget()
    if (action === 'settings' && typeof pauseInBatterySaver === 'boolean') {
      hostingSettings.pauseInBatterySaver = pauseInBatterySaver
      saveHostingSettings()
      reconcileHostingBudget() // in Battery Saver now, this pauses or resumes at once
    } else if (action === 'settings' && typeof dailyLimitMB === 'number' && dailyLimitMB >= 0) {
      hostingSettings.dailyLimitMB = Math.floor(dailyLimitMB)
      saveHostingSettings()
      reconcileHostingBudget() // a lower cap may pause immediately; a higher one may resume
    } else if (action === 'power' && typeof saver === 'boolean') {
      if (saver !== batterySaver) console.log('[hosting] Battery Saver', saver ? 'on: pausing hosting' : 'off')
      batterySaver = saver
      reconcileHostingBudget()
    } else if (action === 'set') {
      // While paused, only the persisted list changes — the swarm join stays lookup-only
      // and reconcile announces everything once the budget allows again.
      if (!hostingPaused) await manager.setHosting(driveType, b4a.from(key, 'hex'), on)
      if (on) hostedDrives[ck] = { ...hostedDrives[ck], key, type: driveType }
      else delete hostedDrives[ck]
      saveHostedDrives()
    } else if (action === 'stopAll') {
      const all = Object.values(hostedDrives)
      hostedDrives = {}
      saveHostedDrives()
      for (const d of all) {
        if (!hostingPaused) await manager.setHosting(d.type, b4a.from(d.key, 'hex'), false).catch(() => {})
      }
    } else if (action === 'list') {
      // Each drive's title as it was last read is kept with it, so one whose title doesn't come
      // in time (the drive is still opening) shows its name anyway.
      let changed = false
      const drives = await Promise.all(Object.values(hostedDrives).map(async (d) => {
        const info = await manager.hostedInfo(d.type, d.key).catch(() => ({ title: null, synced: false, peers: null }))
        if (info.title && info.title !== d.title) { d.title = info.title; changed = true }
        return { key: d.key, type: d.type, title: info.title || d.title || '', synced: info.synced, ...(typeof info.peers === 'number' ? { peers: info.peers } : {}) }
      }))
      if (changed) saveHostedDrives()
      send(RPC_HOSTING_RESULT, { ...status(true), drives })
      return
    }
    send(RPC_HOSTING_RESULT, status(true))
  } catch (err) {
    send(RPC_HOSTING_RESULT, status(false, err.message || String(err)))
  }
}

async function pairWith (code, name) {
  const { vaultKey, deviceKey } = await pairDevice({ store, swarm: manager.swarm, code, name, platform: onTv ? 'tv' : 'mobile' })
  console.log('[pairing] paired, vaultKey', vaultKey)
  saveVaultKey(vaultKey)
  openVault(store, manager.swarm, vaultKey).then((b) => { setVault(b); aiBridge.install(); presence.install(); liveNotes.install(); remotePad.install() }).catch(() => {})
  return { vaultKey, deviceKey }
}

async function handlePairSubmit ({ reqId, code, name = 'Mobile device' }) {
  console.log('[pairing] handlePairSubmit start, code len', code && code.length)
  try {
    const { vaultKey, deviceKey } = await pairWith(code, name)
    // Report success as soon as pairing is accepted. Opening/replicating the Vault can take a
    // while (swarm join + base.update waiting on the writer add to linearise) and must NOT block
    // the UI — it only needs to know pairing succeeded. The Vault opens in the background;
    // vaultStatus() reflects it once ready.
    send(RPC_PAIRED, { reqId, ok: true, vaultKey, deviceKey })
  } catch (err) {
    send(RPC_PAIRED, { reqId, ok: false, message: err.message || String(err) })
  }
}

// `ownSpaces` ({ rootDriveKey, name }[]) is this phone's Space list. When it's sent, the phone's own
// Device record is brought up to date with it, so the user's other Devices see what the phone has.
// `ownVersion` is the app version the phone runs, recorded the same way.
async function handleVaultStatus ({ reqId, spaceKeys = [], ownSpaces = null, ownVersion = null }) {
  try {
    if (!vault) {
      // Paired but the base hasn't finished opening yet (right after pairing, or during startup):
      // report paired + opening so the UI shows the linked state and keeps polling, instead of
      // snapping back to the invite form. No key => genuinely unpaired.
      const key = loadVaultKey()
      send(RPC_VAULT, { reqId, hasVault: !!key, opening: !!key })
      return
    }
    const index = await readVaultIndex(vault)
    // This device's own writer key, so the UI can tag "This device" and offer "Unlink this phone".
    // `vault` is the Autobase itself here (openVault returns the base), so the local writer is
    // vault.local — not vault.base.local as on desktop, where the base is wrapped in a session.
    const thisDeviceKey = vault.local?.key ? b4a.toString(vault.local.key, 'hex') : null
    const devices = index.devices || []
    const present = !!thisDeviceKey && devices.some((d) => d.key === thisDeviceKey)
    if (present) ownDeviceSeen = true
    // Removed remotely: our own record was deleted from a Vault we were registered in THIS session
    // (ownDeviceSeen guards against a not-yet-synced blank read at startup). Confirm it's real with a
    // second signal — another device record still present, or our writer revoked (writable false).
    // Leave the Vault — same end state as a local unlink.
    if (ownDeviceSeen && !present && (devices.length > 0 || index.writable === false)) {
      console.log('[vault] this device was removed remotely — unlinking')
      const base = vault
      setVault(null)
      ownDeviceSeen = false
      presence.reset()
      liveNotes.reset()
      remotePad.reset()
      sealedSync.wipe()
      try { if (fs.existsSync(vaultKeyPath)) fs.unlinkSync(vaultKeyPath) } catch {}
      if (base) base.close().catch(() => {})
      send(RPC_VAULT, { reqId, hasVault: false, removed: true })
      return
    }
    warmLibraries(index.spaces)
    console.log('[vault] status devices', devices.length, 'spaces', (index.spaces || []).length,
      'writable', index.writable, 'ownPresent', present,
      'thisKey', thisDeviceKey ? thisDeviceKey.slice(0, 8) : null,
      'localExists', !!vault.local,
      'deviceKeys', devices.map((d) => (d.key || '').slice(0, 8)).join(','),
      'peers', manager.peers)
    if (present && Array.isArray(ownSpaces) && index.writable) {
      try {
        if (await publishOwnSpaces(vault, thisDeviceKey, ownSpaces)) Object.assign(index, await readVaultIndex(vault))
      } catch (err) {
        console.log('[vault] publishOwnSpaces failed', err && err.message)
      }
    }
    if (present && ownVersion && index.writable) {
      try {
        if (await publishOwnVersion(vault, thisDeviceKey, ownVersion)) Object.assign(index, await readVaultIndex(vault))
      } catch (err) {
        console.log('[vault] publishOwnVersion failed', err && err.message)
      }
    }
    // Make sure the presence and live-note channels are up on live connections (cheap re-scan;
    // no-op when they are).
    presence.install()
    liveNotes.install(); remotePad.install()
    send(RPC_VAULT, {
      reqId,
      hasVault: true,
      vaultKey: loadVaultKey(),
      thisDeviceKey,
      ...index,
      connectedDevices: [...presence.connectedDevices()],
      // Always-on Peers (ADR-0038), with the status each connected one last sent.
      peers: await listPeers(vault, { connected: presence.connectedDevices(), statuses: presence.statuses() }).catch(() => []),
      sync: await syncStatus(index, spaceKeys)
    })
  } catch (err) {
    send(RPC_VAULT, { reqId, hasVault: false, message: err.message || String(err) })
  }
}

// Sync status for the Devices screen: the Vault and every Space this phone has OR the Vault lists.
// `spaceKeys` are the phone's own Space Root Drive keys (the UI keeps the Space list).
async function syncStatus (index, spaceKeys) {
  const keys = new Set([...(spaceKeys || []), ...(index.spaces || []).map((s) => s.rootDriveKey)].filter(Boolean))
  const spaces = []
  for (const key of keys) spaces.push(await manager.autobaseStatus(key))
  const vaultKeyHex = vault.key ? b4a.toString(vault.key, 'hex') : ''
  return { connections: manager.peers, vault: await manager.autobaseStatus(vaultKeyHex, vault), spaces }
}

async function handleOpen ({ tabId, url, driveType = DRIVE_HYPERDRIVE, ns = null, detect = true }) {
  const onStatus = (phase, message, peers) =>
    send(RPC_STATUS, { tabId, phase, message, peers: peers ?? manager.peers })

  try {
    const { key, keyHex, path } = parseHyperUrl(url)
    // Try both drive types (hinted first) only when the type is unknown.
    const { result, driveType: detected, title, cached } = await manager.resolveAuto(key, path, driveType, onStatus, ns, detect)
    await sendContent(tabId, url, keyHex, detected, path, title, result)

    // Instant-cache: we just served a locally-cached view. Replicate the latest in the background and,
    // if the Drive brought newer content, tell the tab to reload (the WebView re-fetches from the
    // gateway, which reads the now-fresher drive).
    if (cached) {
      ;(async () => {
        try {
          await manager.sync(detected, key)
          const fresh = await manager.resolveAuto(key, path, detected, () => {}, ns, false)
          if (fresh && contentChanged(result, fresh.result)) {
            await sendContent(tabId, url, keyHex, fresh.driveType, path, fresh.title, fresh.result, true)
          }
        } catch {}
      })()
    }
  } catch (err) {
    send(RPC_ERROR, { tabId, url, message: err.message || String(err) })
  }
}

async function sendContent (tabId, url, keyHex, detected, path, title, result, updated = false) {
  if (result.kind === 'file') {
    // Files are served to the WebView over the loopback gateway (per-drive port), not as inline
    // bytes: the page then loads at a REAL http origin — location.pathname is the drive route, and
    // links / sub-resources / history are native browser behavior, matching desktop.
    const http = await gateway.urlFor(detected, keyHex, path)
    send(RPC_CONTENT, {
      tabId, url, ok: true, key: keyHex, driveType: detected, title, isDir: false,
      mime: result.mime, http, port: gateway.portFor(keyHex), path, updated
    })
  } else {
    send(RPC_CONTENT, {
      tabId, url, ok: true, key: keyHex, driveType: detected, title, isDir: true,
      mime: 'application/x-directory', path, entries: result.entries, updated
    })
  }
}

// True when a background refresh produced different content than what we served from cache.
function contentChanged (a, b) {
  if (!a || !b || a.kind !== b.kind) return true
  if (a.kind === 'file') return !b4a.equals(a.buffer || b4a.alloc(0), b.buffer || b4a.alloc(0))
  return JSON.stringify(a.entries) !== JSON.stringify(b.entries)
}

function handleClose ({ driveType = DRIVE_HYPERDRIVE, key }) {
  if (!key) return
  manager.release(driveType, key)
  // The gateway server is per-drive and release is ref-counted — only stop serving once no tab
  // holds the drive under either backend type.
  const stillOpen =
    manager.drives.has(manager.cacheKey(DRIVE_AUTOBASE, key)) ||
    manager.drives.has(manager.cacheKey(DRIVE_HYPERDRIVE, key))
  if (!stillOpen) gateway.closeFor(key)
}

async function handleCreate ({ reqId, type = DRIVE_HYPERDRIVE, title, description, manifest, files }) {
  try {
    const { key, ns, title: t } = await manager.createDrive(type, { title, description, manifest, files })
    if (ns) { drivesNs[key] = ns; saveDrivesNs() }
    send(RPC_CREATED, { reqId, ok: true, url: `hyper://${key}/`, key, type, ns, title: t })
  } catch (err) {
    send(RPC_CREATED, { reqId, ok: false, message: err.message || String(err) })
  }
}

function send (command, payload) {
  const req = rpc.request(command)
  req.send(b4a.from(JSON.stringify(payload)))
}

function decode (data) {
  try { return JSON.parse(b4a.toString(data)) } catch { return {} }
}
