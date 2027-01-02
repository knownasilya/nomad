// Shared RPC command IDs for UI <-> Bare backend communication.
// Both `app/index.tsx` (React Native side) and `backend/backend.mjs`
// (Bare worklet side) import this file so the two ends agree on the wire
// protocol. Every payload is JSON, encoded/decoded with b4a.

// UI -> backend
export const RPC_OPEN = 1 // { tabId, url, driveType, ns? } navigate a tab to a hyper:// url
export const RPC_CLOSE = 2 // { tabId } tab closed, release its drive
export const RPC_STOP = 3 // { tabId } cancel an in-flight load
export const RPC_CREATE = 4 // { reqId, type, title, description } create a new writable drive
export const RPC_PAIR_SUBMIT = 5 // { reqId, code, name } join an identity's Vault via invite code
export const RPC_VAULT_STATUS = 6 // { reqId } request current Vault status (devices + spaces)
export const RPC_RENAME_DEVICE = 7 // { reqId, deviceKey, name } rename a device in the Vault
export const RPC_VAULT_ADD_SPACE = 8 // { reqId, rootDriveKey, name, icon, color } register a space in the Vault
export const RPC_SPACE_DRIVES = 9 // { reqId, rootDriveKey, ns? } read a space's drive registry (/drives.json)
export const RPC_REMOVE_DEVICE = 16 // { reqId, deviceKey, self } removeWriter + drop record; self => also forget the Vault on this device
export const RPC_SPACE_ADD_DRIVE = 17 // { reqId, rootDriveKey, ns?, key, type? } add a drive to a space's /drives.json registry
export const RPC_HOSTING = 18 // { reqId, action:'get'|'set'|'count'|'settings', driveType?, key?, on?, dailyLimitMB? } query/toggle hosting (seeding) a drive, or read/write the daily budget
export const RPC_BOOKMARKS = 26 // { reqId, action:'list'|'add'|'remove', rootDriveKey, ns?, href?, title? }
export const RPC_NOMAD = 40 // { reqId, api, method, url?, args } an in-page nomad.* call from a drive WebView
// The phone's Reader and Notes (ADR-0017), over the Vault. Never reachable from a drive WebView.
//   reader: 'state' | 'follow' {url} | 'unfollow' {url} | 'saveRead' {add, loaded} — each with {space}
//           'feed' {url}
//   notes:  'list' | 'save' {id?, body, baseUpdatedAt?} | 'delete' {id} | 'renameLinks' {id, from, to}
//   tabs:   'publish' {spaces, off?} | 'list' {space} — open tabs on the user's Devices (shared/open-tabs.mjs)
//   jobs:   'list' | 'runs' {id} | 'setEnabled' {id, enabled} | 'run' {id} | 'delete' {id}
//           | 'notifications' {since} — the user's AI Jobs (shared/jobs.mjs)
//   chat:   Chat in a shared Space (ADR-0051, backend/lib/space-chat.mjs) — 'spaces' | 'overview'
//           | 'messages' | 'thread' | 'post' | 'edit' | 'remove' | 'react' | 'markRead' | 'typing'
//           | 'typingNow' | 'notifications' {since}
export const RPC_APPS = 46 // { reqId, app: 'reader'|'notes'|'names'|'tabs'|'jobs'|'updates'|'chat'|…, action, ...args }
// Live editing of the Note open in the editor (ADR-0041, backend/lib/live-notes.mjs). The editor's
// y-protocols messages go to the Note's session in the backend, which joins the same Note open on
// the user's computers. 'open' and 'close' reply with one RPC_NOTE_LIVE_RESULT; 'send' doesn't.
//   { reqId?, action: 'open' | 'send' | 'close', id, conn, data? (base64), space? }
export const RPC_NOTE_LIVE = 54
export const RPC_NOTE_LIVE_RESULT = 55 // { reqId, ok, value?: { status, me } | true, message? }
// The session's side, for one editor: a y-protocols message or the session's status.
export const RPC_NOTE_LIVE_EVENT = 56 // { id, conn, kind: 'message' | 'status', data?, status? }
// nomad.peersockets for a drive page (backend/lib/peersockets.mjs), on desktop's wire. `conn` is
// the app's id for one page (`<tabId>:<n>`); the app adds the tab's `driveKey`, never the page.
//   { reqId?, action: 'join' | 'send' | 'leave' | 'watch' | 'close' | 'closeTab', conn?, prefix?,
//     driveKey?, topic?, peerId?, data? (base64) }   'send' gets no reply.
export const RPC_PEERSOCKET = 58
export const RPC_PEERSOCKET_RESULT = 59 // { reqId, ok, value?, message? }
// A room's or watch()'s event, for one page.
export const RPC_PEERSOCKET_EVENT = 60 // { conn, kind: 'join' | 'leave' | 'writer' | 'message', topic?, peerId, writerKey?, data?, watch? }
// nomad.objects for a drive page (backend/lib/objects.mjs, ADR-0052 amendment 2). The app adds the
// tab's `driveKey`, never the page's. `action` and `args` are a 'call' op's.
export const RPC_OBJECT = 61 // { reqId, op: 'read' | 'call' | 'info' | 'watch', driveKey, name, action?, args? }
export const RPC_OBJECT_RESULT = 62 // { reqId, ok, value?, message? }
// An object's state or info changed, here, replicated in, or an alarm fired. Not a reply.
export const RPC_OBJECT_EVENT = 63 // { drive, name, version }

// This phone as a remote and a controller for a computer (ADR-0064, backend/lib/remote-pad.mjs).
// 'pad' is every button press, so it gets no reply.
export const RPC_REMOTE = 64 // { reqId, action: 'computers' | 'use' | 'leave' | 'pad' | 'text' | 'volume' | 'tv', key?, pad?, text?, done?, by? }
export const RPC_REMOTE_RESULT = 65 // { reqId, ok, value?, message? }
export const RPC_REMOTE_EVENT = 66 // { kind: 'computers', computers } | { kind: 'rumble', ms, strong }
// The Logs page (Settings → Logs): the backend's console lines with id > since, plus the previous
// session's when `previous` (to read what led up to a crash).
export const RPC_LOGS = 48 // { reqId, since?, previous? }

// UI -> backend: AI chat is STREAMING (nomad.ai.chat is a readable), so unlike RPC_NOMAD it can't
// use the single-reply RPC_*_RESULT pattern. One RPC_AI_CHAT fans out many RPC_AI_EVENT frames
// (chunk/tool/prompt/done/error) keyed by reqId until a terminal done|error. The turn runs on a
// remote AI Provider over the AI Bridge (ADR-0013); this device is the AI Client.
export const RPC_AI_CHAT = 42 // { reqId, messages, opts } start a remote chat turn
export const RPC_AI_CANCEL = 43 // { reqId } abort an in-flight turn (-> CANCEL frame on the Bridge)
export const RPC_AI_PROMPT_RESULT = 44 // { reqId, allow } answer a relayed modifyDrive consent prompt
// A message the user sent while turn reqId runs (-> STEER frame), and taking it back (-> UNSTEER).
// RPC_AI_EVENT kind 'steer' says when the Provider's loop read it.
export const RPC_AI_STEER = 51 // { reqId, steerId, text }
export const RPC_AI_UNSTEER = 52 // { reqId, steerId }
export const RPC_AI_STEER_NOW = 53 // { reqId, steerId } send a queued message now (-> STEER_NOW)

// UI -> backend: file-system ops on a writable drive you own (identified by ns).
// `key` is the drive key hex; `path` is a drive-absolute path ('/a/b.txt').
export const RPC_FS_LIST = 20 // { reqId, driveType, key, ns, path } list a folder's children
export const RPC_FS_READ = 21 // { reqId, driveType, key, ns, path } read raw file bytes
export const RPC_FS_WRITE = 22 // { reqId, driveType, key, ns, path, base64 } write/replace a file
export const RPC_FS_DELETE = 23 // { reqId, driveType, key, ns, path, isDir } delete a file/folder
export const RPC_FS_RENAME = 24 // { reqId, driveType, key, ns, from, to, isDir } move a file/folder
export const RPC_FS_MKDIR = 25 // { reqId, driveType, key, ns, path } create an empty folder

// backend -> UI
export const RPC_STATUS = 10 // { tabId, phase, message, peers } progress updates
export const RPC_CONTENT = 11 // { tabId, url, ok, mime, isDir, entries?, bodyBase64?, key }
export const RPC_ERROR = 12 // { tabId, url, message }
export const RPC_CREATED = 13 // { reqId, ok, url, key, type, ns, title, message? }
export const RPC_PAIRED = 14 // { reqId, ok, vaultKey?, deviceKey?, writable?, message? }
export const RPC_VAULT = 15 // { reqId, hasVault, vaultKey?, devices?, spaces?, writable? }
export const RPC_FS_RESULT = 30 // { reqId, ok, entries?, writable?, base64?, mime?, exists?, message? } reply to any RPC_FS_*
export const RPC_SPACE_DRIVES_RESULT = 31 // { reqId, ok, drives?, message? } reply to RPC_SPACE_DRIVES
export const RPC_BOOKMARKS_RESULT = 32 // { reqId, ok, bookmarks?, message? } reply to RPC_BOOKMARKS
export const RPC_HOSTING_RESULT = 33 // { reqId, ok, hosted?, count?, paused?, usageBytes?, dailyLimitMB?, message? } reply to RPC_HOSTING
export const RPC_NOMAD_RESULT = 41 // { reqId, ok, value?, error? } reply to RPC_NOMAD
export const RPC_APPS_RESULT = 47 // { reqId, ok, value?, noVault?, message? } reply to RPC_APPS
export const RPC_LOGS_RESULT = 49 // { reqId, ok, entries: [{ id, t, level, msg }], previous?, message? } reply to RPC_LOGS
export const RPC_AI_EVENT = 45 // { reqId, kind:'chunk'|'tool'|'reasoning'|'steer'|'prompt'|'heartbeat'|'done'|'error', text?, event?, ids?, texts?, permission?, message? } one streamed AI frame
// The Vault changed, on this phone or another Device, or this phone linked or unlinked one. Not a
// reply: an open Reader or Notes screen reloads on it, like desktop's nomad.vault.watchAppData().
export const RPC_VAULT_CHANGED = 50 // {}
// A Space's chat changed, here or replicated in ('changed'), or who is typing or online in it
// changed ('typing') (ADR-0051, backend/lib/space-chat.mjs). Not a reply: an open Chat screen
// reloads on it, and the phone checks for mentions to notify.
export const RPC_CHAT_EVENT = 57 // { space, kind: 'changed' | 'typing' }

// Drive types understood by the backend resolver.
export const DRIVE_HYPERDRIVE = 'hyperdrive'
export const DRIVE_AUTOBASE = 'autobase'
