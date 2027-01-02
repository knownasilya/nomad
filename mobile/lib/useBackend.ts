import { useEffect, useRef } from 'react'
import { AppState, type AppStateStatus } from 'react-native'
import { Worklet } from 'react-native-bare-kit'
import { Paths } from 'expo-file-system'
import RPC from 'bare-rpc'
import b4a from 'b4a'

import bundle from '../app/app.bundle.mjs'
import { holdForAiTurn, holdForBackground, hostedCount, onServiceDeadline, onStopHostingRequest, syncHostingService, takeStopHosting } from './hostingService'
import { currentVersion } from './updater'
import { ON_TV } from './onTv'
import {
  RPC_OPEN,
  RPC_CLOSE,
  RPC_CREATE,
  RPC_PAIR_SUBMIT,
  RPC_VAULT_STATUS,
  RPC_RENAME_DEVICE,
  RPC_REMOVE_DEVICE,
  RPC_VAULT_ADD_SPACE,
  RPC_SPACE_ADD_DRIVE,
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
  RPC_SPACE_DRIVES,
  RPC_SPACE_DRIVES_RESULT,
  RPC_BOOKMARKS,
  RPC_BOOKMARKS_RESULT,
  RPC_HOSTING,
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
  RPC_CHAT_EVENT
} from '../rpc-commands.mjs'
import type { LogEntry } from './log'

export interface Bookmark { href: string; title: string; createdAt?: string; folder?: string }
// `pins`: the space's pinned-shortcut hrefs (/nomad/pins.json), sent with every bookmarks reply.
export interface BookmarksMsg { reqId?: string; ok: boolean; bookmarks: Bookmark[]; pins?: string[]; message?: string }
// `drives` answers 'list' (lib/hosting.ts hostedDrives reads it).
// `pausedFor`: why hosting is paused ('battery-saver' while Battery Saver is on, 'budget' once today's
// limit is used up), null while it runs.
export interface HostingMsg { reqId?: string; ok: boolean; hosted?: boolean; count?: number; paused?: boolean; pausedFor?: HostingPause | null; usageBytes?: number; dailyLimitMB?: number; pauseInBatterySaver?: boolean; drives?: unknown[]; message?: string }
export type HostingPause = 'battery-saver' | 'budget'
export type HostingAction = 'get' | 'set' | 'count' | 'settings' | 'list' | 'stopAll' | 'power'
import type { DriveType } from './hyperUrl'
import type { StatusMsg, ContentMsg, ErrorMsg, CreatedMsg, DirEntry } from './types'

export interface FsResult {
  reqId?: string
  ok: boolean
  entries?: DirEntry[]
  writable?: boolean
  base64?: string
  mime?: string
  exists?: boolean
  message?: string
}

export interface PairedMsg {
  reqId: string
  ok: boolean
  vaultKey?: string
  deviceKey?: string
  writable?: boolean
  message?: string
}

// spaces: the Spaces that Device says it has (it writes this itself); missing on an older Nomad.
export interface DeviceSpace { rootDriveKey: string; name: string }
// version: the Nomad version the Device runs, written by that Device (absent on older versions).
export interface VaultDevice { key: string; name: string; platform: string; addedAt?: string; spaces?: DeviceSpace[]; version?: string }
// movedTo: the Space's Root Drive got a new key; this record only points at it.
// library: a shared Space's Space Library (ADR-0029), with this person's role in it.
export interface VaultSpace { rootDriveKey: string; name: string; icon?: string; color?: string; movedTo?: string; deleted?: boolean; library?: string; role?: 'owner' | 'editor' | 'viewer'; memberId?: string; removed?: boolean }
// A shared Space as the phone sees it (spaces/status), and what joining one gives back.
export interface SpaceShare { shared: boolean; role?: 'owner' | 'editor' | 'viewer'; writable?: boolean; members?: Array<{ memberId: string; name: string; role: string; you: boolean }> }
export interface SpaceJoin { library: string; memberId: string; index: { name?: string; icon?: string; color?: string } }
// Replication state of one Autobase (the Vault, or a Space Root Drive). `loaded: false` means
// this phone hasn't opened it yet, so the rest is unknown.
export interface DriveSync {
  key: string
  loaded: boolean
  writable?: boolean
  peers?: number
  length?: number
  remoteLength?: number
  driveCount?: number | null
  error?: string // the drive's last error this session; it closed and is opened again on the next read
  errorAt?: number
}
export interface SyncStatus { connections: number; vault: DriveSync; spaces: DriveSync[] }
export interface VaultMsg {
  reqId: string
  hasVault: boolean
  opening?: boolean // paired, but the Vault base is still opening/replicating
  vaultKey?: string
  thisDeviceKey?: string | null
  removed?: boolean // this device was removed from the Vault on another device
  devices?: VaultDevice[]
  spaces?: VaultSpace[]
  writable?: boolean
  sync?: SyncStatus
  connectedDevices?: string[] // Vault writer keys of the Devices connected to this phone right now
  peers?: VaultPeer[] // always-on Peers (ADR-0038)
  message?: string
}

// An always-on Peer (ADR-0038, shared/peers.mjs): a machine that keeps a full copy online and never
// writes. `summary` is its row's status line ("Online · 12 kept in sync · 3.2 GB").
export interface VaultPeer {
  key: string
  name: string
  kind: 'own' | 'blind'
  addedAt: string
  online: boolean
  summary: string
  spaces: { rootDriveKey: string; name: string; kept: boolean }[]
}

// previous: the last session's lines, sent only when asked for.
export interface LogsMsg { reqId?: string; ok: boolean; entries: LogEntry[]; previous?: LogEntry[]; message?: string }

export interface BackendHandlers {
  onStatus: (msg: StatusMsg) => void
  onContent: (msg: ContentMsg) => void
  onError: (msg: ErrorMsg) => void
}

export interface Backend {
  open: (tabId: string, url: string, driveType: DriveType, ns?: string, detect?: boolean) => void
  close: (driveType: DriveType, key?: string) => void
  // `template`: a built-in template's manifest fields and files (lib/driveTemplates.ts templateDrive)
  create: (type: DriveType, title: string, description?: string, template?: { manifest?: Record<string, unknown>; files?: { path: string; text: string; inline?: boolean }[] }) => Promise<CreatedMsg>
  pair: (code: string, name?: string) => Promise<PairedMsg>
  // ownSpaces: this phone's Spaces, written to its own Device record when they changed.
  vaultStatus: (spaceKeys?: string[], ownSpaces?: DeviceSpace[]) => Promise<VaultMsg>
  renameDevice: (deviceKey: string, name: string) => Promise<VaultMsg>
  removeDevice: (deviceKey: string, self?: boolean) => Promise<VaultMsg>
  addVaultSpace: (space: { rootDriveKey: string; name: string; icon?: string; color?: string }) => Promise<VaultMsg>
  spaceDrives: (rootDriveKey: string, ns?: string) => Promise<{ ok: boolean; drives: Array<{ key: string; type?: DriveType; tags?: string[] }>; message?: string }>
  addSpaceDrive: (rootDriveKey: string, ns: string | undefined, key: string, type?: DriveType) => Promise<{ ok: boolean; drives: Array<{ key: string; type?: DriveType; tags?: string[] }>; message?: string }>
  bookmarksList: (rootDriveKey: string, ns?: string) => Promise<BookmarksMsg>
  bookmarkAdd: (rootDriveKey: string, ns: string | undefined, href: string, title: string) => Promise<BookmarksMsg>
  bookmarkRemove: (rootDriveKey: string, ns: string | undefined, href: string) => Promise<BookmarksMsg>
  // addBookmark: also write a bookmark for it — desktop only shows a pin that has one.
  bookmarkPin: (rootDriveKey: string, ns: string | undefined, href: string, title: string, addBookmark: boolean) => Promise<BookmarksMsg>
  bookmarkUnpin: (rootDriveKey: string, ns: string | undefined, href: string) => Promise<BookmarksMsg>
  hosting: (action: HostingAction, opts?: { driveType?: DriveType; key?: string; on?: boolean; dailyLimitMB?: number; pauseInBatterySaver?: boolean; batterySaver?: boolean }) => Promise<HostingMsg>
  // The backend's log lines with id > since (and the previous session's, with `previous`).
  logs: (since?: number, previous?: boolean) => Promise<LogsMsg>
  fsList: (driveType: DriveType, key: string, ns: string, path: string) => Promise<FsResult>
  fsRead: (driveType: DriveType, key: string, ns: string, path: string) => Promise<FsResult>
  fsWrite: (driveType: DriveType, key: string, ns: string, path: string, base64: string) => Promise<FsResult>
  // Write a file the app picked (a file: URI in its own folders); the backend reads it in pieces.
  fsWriteFrom: (driveType: DriveType, key: string, ns: string, path: string, fromPath: string) => Promise<FsResult>
  fsDelete: (driveType: DriveType, key: string, ns: string, path: string, isDir: boolean) => Promise<FsResult>
  fsRename: (driveType: DriveType, key: string, ns: string, from: string, to: string, isDir: boolean) => Promise<FsResult>
  fsMkdir: (driveType: DriveType, key: string, ns: string, path: string) => Promise<FsResult>
  nomad: (payload: NomadCall) => Promise<NomadResult>
  apps: <T = unknown>(app: AppName, action: string, args?: Record<string, unknown>) => Promise<AppsResult<T>>
  aiChat: (messages: unknown[], opts: Record<string, unknown>, handlers: AiChatHandlers) => AiChatHandle
  // Call `listener` whenever the Vault changes, here or on another Device (RPC_VAULT_CHANGED).
  // Returns the function that stops it. The same function on every render.
  onVaultChange: (listener: () => void) => () => void
  // Live editing of an open Note (ADR-0041, backend/lib/live-notes.mjs): 'open' joins its session
  // as `conn` and 'close' leaves it (both resolve); 'send' passes on one of the editor's messages.
  noteLive: <T = unknown>(action: 'open' | 'send' | 'close', args: { id: string; conn: string; data?: string; space?: string }) => Promise<AppsResult<T>>
  // Call `listener` with each RPC_NOTE_LIVE_EVENT. Returns the function that stops it.
  onNoteLive: (listener: (event: NoteLiveEvent) => void) => () => void
  // nomad.peersockets for a drive page (backend/lib/peersockets.mjs): every action but 'send'
  // resolves with the backend's answer.
  peersocket: <T = unknown>(action: PeersocketAction, args: Record<string, unknown>) => Promise<AppsResult<T>>
  // Call `listener` with each RPC_PEERSOCKET_EVENT. Returns the function that stops it.
  onPeersocket: (listener: (event: PeersocketEvent) => void) => () => void
  // nomad.objects for a drive page (backend/lib/objects.mjs): resolves with the backend's answer.
  // A relayed call waits for a computer that writes the drive, so it may take a while.
  object: <T = unknown>(op: ObjectOp, args: Record<string, unknown>) => Promise<AppsResult<T>>
  // Call `listener` with each RPC_OBJECT_EVENT. Returns the function that stops it.
  onObjectEvent: (listener: (event: ObjectEvent) => void) => () => void
  // This phone as a remote and a controller for a computer (ADR-0064, backend/lib/remote-pad.mjs):
  // every action but 'pad' resolves with the backend's answer.
  remote: <T = unknown>(action: RemoteAction, args?: Record<string, unknown>) => Promise<AppsResult<T>>
  // Call `listener` with each RPC_REMOTE_EVENT. Returns the function that stops it.
  onRemote: (listener: (event: RemoteEvent) => void) => () => void
  // Call `listener` with each RPC_CHAT_EVENT: a Space's chat changed, or who is typing in it.
  // Returns the function that stops it. The same function on every render.
  onChatEvent: (listener: (event: ChatEvent) => void) => () => void
}

export type RemoteAction = 'computers' | 'use' | 'leave' | 'pad' | 'text' | 'say' | 'volume' | 'tv'
  | 'screen' | 'again' | 'rumble' // on a TV, the other end (backend/lib/remote-screen.mjs)
// What a computer shows (shared/remote-pad.mjs screenFrame); null for one out of reach.
export interface RemoteScreen { on: boolean; screen: 'tv' | 'page' | 'none'; title: string; field: { label: string; text: string; secret: boolean } | null }
export interface RemoteComputer { key: string; name: string; screen: RemoteScreen | null }
export type RemoteEvent = { kind: 'computers'; computers: RemoteComputer[] } | { kind: 'rumble'; ms: number; strong: number }
  // On a TV: what the user's phones press and type.
  | { kind: 'phone'; name: string } | { kind: 'pad'; id: string; pad: unknown; pressed: string[] } | { kind: 'gone'; id: string }
  | { kind: 'text'; text: string; done: boolean } | { kind: 'volume'; by: number } | { kind: 'tv' } | { kind: 'say'; text: string }
  | { kind: 'guest'; id: string; name: string; pad: unknown } | { kind: 'guests' } // a guest's phone (ADR-0066)

// Chat in a shared Space (ADR-0051, backend/lib/space-chat.mjs over RPC_APPS `chat`; records and
// rules are shared/space-chat.mjs).
export interface ChatEvent { space: string; kind: 'changed' | 'typing' }
export interface ChatSpace { space: string; name: string; color: string | null; role: string; hasChat: boolean; unread: number }
export interface ChatChannel { type: 'nomad/chat-channel'; id: string; name: string; topic: string; createdBy?: string | null; createdAt: string; archived?: boolean; unread: number; read: string | null }
export interface ChatPerson { memberId: string; name: string; role: string | null; profileUrl: string | null; thumbUrl: string | null; messageLink: string | null; member: boolean; online: boolean; picture: string | null }
export interface ChatOverview {
  space: string; name: string; color: string | null; shared: boolean; role: string | null; memberId: string | null
  state: 'unshared' | 'none' | 'ready'
  chat?: string; canPost?: boolean; quickReactions?: string[]; channels?: ChatChannel[]; people?: ChatPerson[]
}
export type ChatRun = { text: string; mention?: string; link?: string }
export interface ChatReaction { emoji: string; count: number; mine: boolean; by: string[] }
export interface ChatMessage {
  type: 'nomad/chat-message'; id: string; channel: string; by: string; name?: string; text: string; thread: string | null
  mentions?: string[]; at: string; editedAt?: string; deleted?: boolean; ai?: 'ask' | 'answer' | 'job'; job?: { id: string; title: string }
  author: string; runs: ChatRun[]; reactions?: ChatReaction[]
  // On a channel's page (top-level messages): its thread's replies.
  replies?: number; lastReplyAt?: string | null; repliers?: string[]
}
export interface ChatPage { messages: ChatMessage[]; more: boolean; newest: string | null }
export interface ChatThread { root: ChatMessage; replies: ChatMessage[] }
export interface ChatTyping { names: string[]; line: string; online: string[] }
export interface ChatNotification { title: string; body: string; space: string; channel: string; thread: string | null; id: string }
export interface ChatNotifications { notify: ChatNotification[]; since: Record<string, string> }

// The session's side of a live Note, for the editor `conn`.
export type PeersocketAction = 'join' | 'send' | 'leave' | 'watch' | 'close' | 'closeTab'
export type ObjectOp = 'read' | 'call' | 'info' | 'watch'
export interface ObjectEvent { drive: string; name: string; version: number }
export interface PeersocketEvent { conn: string; kind: 'join' | 'leave' | 'writer' | 'message'; topic?: string; peerId: string; writerKey?: string | null; data?: string; watch?: boolean }
export interface NoteLiveEvent { id: string; conn: string; kind: 'message' | 'status'; data?: string; status?: Record<string, unknown> }

// The phone's Reader, Notes and Names (ADR-0017, ADR-0018), and open tabs (shared/open-tabs.mjs).
// `noVault`: this phone isn't linked, so there's no data.
export type AppName = 'aiChats' | 'ai' | 'activity' | 'reader' | 'notes' | 'names' | 'tabs' | 'spaces' | 'jobs' | 'updates' | 'personas' | 'messages' | 'vouches' | 'calendar' | 'assets' | 'peers' | 'invites' | 'contacts' | 'home' | 'drives' | 'chat' | 'family' | 'passwords' | 'tv'
export interface AppsResult<T = unknown> { ok: boolean; value?: T; noVault?: boolean; message?: string }
// Version history and search in drives (backend/lib/drive-history.mjs and drive-search.mjs over
// RPC_APPS `drives`; the rules are shared/drive-history.mjs and drive-search.mjs). A drive goes as
// { key, type, ns }. `restore` is the version a row's file is restored from; `before` pages back.
export interface HistoryDriveRef { key: string; type: 'hyperdrive' | 'autobase'; ns?: string }
export interface HistoryRow { seq: number; path: string; kind: 'added' | 'changed' | 'deleted'; at: number | null; approx?: boolean; size: number; restore: number }
export interface DriveHistory { title: string; writable: boolean; version: number; rows: HistoryRow[]; before: number | null }
export interface FileVersion { exists: boolean; size: number; text: string | null }
export interface RestoreSummary { total: number; changed: number; back: number; removed: number; paths: string[] }
export interface DriveSearchResult { driveKey: string; driveTitle: string; url: string; path: string; title: string; snippet: string; mtime: number }
export interface DriveSearch { results: DriveSearchResult[]; searched: number; partial: boolean }
// title and snippet are worked out by the backend (shared/vault-apps.mjs); they aren't stored.
// conflictOf: this Note is a conflict copy of that one (two Devices edited it at once).
// space: the Space's key when the note is kept only in that Space (ADR-0029), else null.
// topics: the Note's topics (ADR-0035), set by the user or a computer's AI (topicsBy).
// The AI chats that made or changed a Note or an Asset (shared/ai-origin.mjs, ADR-0047), as stored,
// and as the item shows them (backend/lib/ai-chats.mjs, RPC_APPS `aiChats`).
export interface AiOrigin { stage: 'sidebar' | 'job' | 'phone' | 'outside'; chat?: string; job?: string; space?: string; at: string; made?: true }
export interface AiOriginShown { kind: 'chat' | 'job' | 'none'; id?: string; space?: string | null; here?: boolean; title?: string; made: boolean; at: string; text: string; tip: string }
export interface Note { type: 'nomad/note'; id: string; body: string; createdAt: string; updatedAt: string; title: string; snippet: string; conflictOf?: string; space?: string | null; topics?: string[]; topicsBy?: 'ai' | 'user'; ticks?: Record<string, { by: string; at: string }>; ai?: AiOrigin[] }
// The calendar (shared/calendar.mjs, ADR-0042, backend/lib/calendar.mjs). Times are wall time:
// 'YYYY-MM-DD' for an all-day event, 'YYYY-MM-DDTHH:mm' otherwise. space: the Space's key for an
// event kept in that Space, else null. by: who added it, in a shared Space.
export interface CalendarRepeat { freq: 'daily' | 'weekly' | 'monthly' | 'yearly'; interval: number; until?: string; count?: number; byDay?: number[] }
export interface CalendarEvent { type: 'nomad/calendar-event'; id: string; title: string; start: string; end?: string; allDay: boolean; location?: string; notes?: string; repeat?: CalendarRepeat; by?: string; remind?: number; createdAt: string; updatedAt: string; space?: string | null }
// due: its copy is old and this phone can fetch a new one (calendar/feedFetched).
// kind 'drive': a calendar drive (walled.garden/calendar), whose `url` is the drive's root; else an iCal link.
export interface CalendarFeed { id: string; url: string; name: string; kind?: 'drive'; color?: string | null; by?: string; space?: string | null; fetchedAt: string | null; error: string; count: number; due: boolean }
// A calendar drive in the Space that the calendar doesn't follow yet (calendar/drives).
export interface CalendarDrive { url: string; name: string; color: string | null }
// One time an event happens: `id` is the event's, or '<feedId>:<uid>' for one from a feed (`feed`).
export interface CalendarOccurrence { id: string; title: string; start: string; end?: string; allDay: boolean; location: string; notes: string; by: string; repeats: boolean; feed: { id: string; name: string; color: string | null; kind?: 'ics' | 'drive'; url?: string } | null }
export interface CalendarList { space: string | null; shared: boolean; canWriteSpace: boolean; writable: boolean; from: string; to: string; events: CalendarEvent[]; feeds: CalendarFeed[]; occurrences: CalendarOccurrence[] }
// A Space's Assets (shared/assets.mjs, ADR-0044, backend/lib/assets.mjs): any file it keeps. by: who
// added it in a shared Space. canDelete: this person added it, owns the Space, or it isn't shared.
export interface AssetRecord { type: 'nomad/asset'; id: string; name: string; mime: string; kind: string; bytes: number; addedAt: string; takenAt: string; width?: number; height?: number; duration?: number; by: string; memberId: string | null; caption?: string; thumb?: boolean; source?: 'ai'; sourceUrl?: string; tags?: string[]; folder?: string; ai?: AiOrigin[]; updatedAt: string; canDelete: boolean }
// `folders`: every folder path there is (shared/assets.mjs allFolders), kept ones with no files too.
export interface AssetsList { shared: boolean; canAdd: boolean; role: string | null; maxBytes: number; assets: AssetRecord[]; folders: string[] }
// The user's AI Jobs (shared/jobs.mjs, ADR-0030). A desktop runs them; the phone lists them, pauses
// them, asks for a run, and notifies on a run that has a notification.
// What the phone shows is `when` (the schedule in words), so the shapes are loose here.
export type JobSchedule =
  | null
  | { kind: 'interval'; minutes: number; from?: string; to?: string; days?: number[] }
  | { kind: 'daily'; times?: string[]; time?: string; days?: number[] }
  | { kind: 'monthly'; dates: number[]; times: string[] }
  | { kind: 'once'; at: string }
  | { kind: 'cron'; expr: string }
export interface JobRun {
  type: 'nomad/job-run'; id: string; jobId: string; title: string; device: string | null
  trigger: 'schedule' | 'manual'; startedAt: string; finishedAt: string; status: 'ok' | 'error'
  output: string; error?: string; notification: { title: string; body: string } | null
  // What the run changed: a file it wrote in a drive (in its Draft or live), or a Note or Reader change.
  changes?: ({ drive: string; path: string; draft: boolean } | { tool: string; summary: string })[]
  // An older run keeps only the start of its answer (shared/jobs.mjs trimRun).
  summary?: string; trimmed?: boolean
  // The user stopped it on the computer: not a failure (status 'ok'), its answer is what it had by then.
  stopped?: boolean
  // From the backend's history (jobs/runs): who ran it, how long it took, a line to show folded, and
  // the text its search looks in.
  deviceName?: string; took?: string; preview?: string; searchText?: string
}
export interface Job {
  type: 'nomad/job'; id: string; title: string; prompt: string; schedule: JobSchedule
  // A Job from a drive: live runs the user's own drive's latest files, otherwise a copy; newer: the
  // drive has a version the user hasn't taken (on the computer, in My Library → Jobs).
  source: { url: string; live: boolean; copiedAt: string | null; newer: boolean } | null
  // What it may change with nobody watching (drives, live or in a Draft; Notes; Reader), and that in
  // words from the backend.
  writes?: { drives: { url: string; draft: boolean }[]; notes: boolean; reader: boolean } | null
  canChange: string[]
  notify: 'always' | 'auto' | 'never'; enabled: boolean; device: string | null; space: string | null
  createdAt: string; updatedAt: string
  // When its history was last cleared, and when its newest run then started.
  cleared?: { at: string; lastRunAt: string | null }
  // Worked out by the backend: the newest run, when it next runs, the schedule in words, the name of
  // the Device that runs it, and whether a "run now" from a phone is waiting for it.
  lastRun: JobRun | null; nextRunAt: string | null; when: string; deviceName: string; requested: boolean
}
export interface JobsList { jobs: Job[]; writable: boolean }
// Personas (ADR-0031): the user's identities and the sites logged in with them, for the active Space.
export interface PersonaSummary { id: string; label: string; email: string; profileUrl: string; isDefault: boolean; sessions: number }
export interface PersonaSession { path: string; origin: string; site: string; personaLabel: string; spaceName: string; thisSpace: boolean; perms: string[]; createdAt: string; expiresAt: string | null; expired: boolean }
export interface PersonasList { personas: PersonaSummary[]; defaultId: string | null; spacePersonaId: string | null; resolvedId: string | null; spaceKnown: boolean; sessions: PersonaSession[]; writable: boolean }
// The Persona Inbox (ADR-0036, backend/lib/inbox.mjs over RPC_APPS `messages`)
export interface InboxPersona { personaId: string; label: string; profileUrl: string; usable: boolean; enabled: boolean; mode: 'off' | 'link' | 'anyone'; sent: boolean; state: string; reason: string }
export interface InboxMessage { type: 'walled.garden/message'; id: string; from: string; to: string; createdAt: string; text: string; inReplyTo?: string; vouch?: Vouch }
export interface InboxRecord { personaId: string; direction: 'in' | 'out'; message: InboxMessage; status: 'queued' | 'delivered' | 'failed' | 'received'; request?: boolean; verified?: boolean; readAt?: string; attempts?: number }
export interface InboxConversation { personaId: string; other: string; title: string; last: InboxRecord; unread: number; request: boolean; count: number; contact: 'accepted' | 'blocked' | null }
export interface InboxSummary { vaultReady: boolean; personas: InboxPersona[]; conversations: InboxConversation[]; requests: InboxConversation[]; blocked: { personaId: string; profileUrl: string }[] }
export interface InboxThread { personaId: string; other: string; title: string; thumb: string; contact: 'accepted' | 'blocked' | null; reachable: boolean; records: InboxRecord[] }
export interface InboxLookup { profileUrl: string; title: string; thumb: string; isPerson: boolean; published: boolean }
// Vouches (ADR-0045, backend/lib/vouches.mjs over RPC_APPS `vouches`): "I've had this person over".
export interface Vouch { type: 'walled.garden/vouch'; v: 1; id: string; kind: 'hosted'; host: string; guest: string; note?: string; issuedAt: string; expiresAt: string }
export interface VouchPerson { url: string; title: string; thumb: string }
export type VouchCheck = 'valid' | 'withdrawn' | 'expired' | 'unreachable' | 'invalid' | null
export interface HeldVouch { personaId: string; id: string; vouch: Vouch; state: 'new' | 'accepted'; shown: 'me' | 'sites' | 'profile'; receivedAt: string; acceptedAt: string | null; host: VouchPerson; check: VouchCheck }
export interface GivenVouch { personaId: string; id: string; vouch: Vouch; createdAt: string; withdrawnAt: string | null; expired: boolean; renewDue: boolean; guest: VouchPerson }
export interface VouchesSummary { personas: { id: string; label: string; profileUrl: string; usable: boolean }[]; held: HeldVouch[]; given: GivenVouch[]; foreign: { personaId: string; label: string; hash: string; since: string }[] }
export interface MessageNotifications { notify: { id: string; personaId: string; from: string; title: string; body: string }[]; since: string }

// spaceNotify: other members' Jobs that notify a shared Space this person is in, newer than
// spaceSince (the newest notice id shown, per Space Library).
export interface JobNotifications { notify: { id: string; jobId: string; title: string; body: string }[]; since: string; spaceNotify?: { id: string; title: string; body: string; from: string }[]; spaceSince?: Record<string, string>; wants: boolean }
// shared: the Space is shared (ADR-0029); canFollow is false for someone who can only view it.
// webRead: RSS and Atom items read, per feed. postTopics: feed posts' topics, from a computer's AI.
export interface ReaderState { follows: string[]; read: string[]; webRead?: Record<string, string[]>; postTopics?: PostTopics[]; articles?: SavedArticle[]; writable: boolean; shared?: boolean; canFollow?: boolean }
export interface PostTopics { url: string; topics: string[]; topicsBy: 'ai' | 'user' }
// An RSS or Atom feed parsed by the backend (shared/web-feeds.mjs), or the feeds a web page links to.
export interface WebFeed { url: string; title: string; siteUrl: string | null; posts: FeedPost[]; feeds?: Array<{ url: string; title: string }> }
// A page saved to Reader on a computer (shared/reader-articles.mjs, ADR-0033). topicsBy: who set
// the topics ('ai' or 'user'), null until the AI has looked.
export interface SavedArticle { id: string; url: string; title: string; site: string; excerpt: string; words: number; savedAt: string; readAt: string | null; topics: string[]; topicsBy: 'ai' | 'user' | null; byline?: string }
export interface FeedPost { title: string; summary: string; tags: string[]; createdAt: string; url: string; feedUrl: string; feedTitle: string }
export interface Feed { url: string; title: string; posts: FeedPost[] }
// A short name the user gave a drive or URL (shared/names.mjs). auto: the AI gave it and the user
// hasn't kept it yet.
// space: the Space's key for a name kept only in that Space (ADR-0029), else null. hidden: a Space
// name the user's own name with the same word hides.
export interface NameRecord { name: string; url: string; title: string; auto?: boolean; createdAt: string; updatedAt: string; space?: string | null; hidden?: boolean }
// approved: the user's own name for the page, shown in the address bar. named: every name that
// points to it. suggested: a name to offer for its title.
export interface NamesForUrl { approved: NameRecord | null; named: NameRecord[]; suggested: string; writable: boolean }

// An in-page nomad.* call forwarded from a drive WebView (see NOMAD_SHIM).
export interface NomadCall { id?: string; api: string; method: string; url?: string | null; args?: unknown[] }
export interface NomadResult { ok: boolean; value?: unknown; error?: string }

// Streaming nomad.ai.chat() — runs on a remote AI Provider over the Bridge (ADR-0013). Unlike the
// single-reply calls above it delivers many events until onDone/onError; cancel() aborts the turn.
// The request an aiSendData prompt names (app/bg/ai/egress.mjs requestPreview), or, kind 'linux',
// the command an aiLinuxRun prompt shows (app/bg/ai/linux-run.ts linuxPromptOpts), or, kind
// 'linuxGrow', the sizes an aiLinuxGrow prompt asks for (growPromptOpts).
export interface AiPromptRequest {
  kind: 'fetch' | 'request' | 'tab' | 'linux' | 'linuxGrow' | 'assetsDelete'
  // kind 'assetsDelete': the files the AI wants to remove from Assets (Folder/name), and whether
  // they are in a shared Space (`space` names it).
  files?: string[]
  shared?: boolean
  space?: string
  // kind 'linuxGrow': what grows (Memory, Processors, Disk) from and to, why, and whether the disk
  // grows (it can't shrink again).
  changes?: { what: string; from: string; to: string }[]
  reason?: string
  disk?: boolean
  // kind 'linux': the shell line (cut, with its whole length), the drive it works in, whether it
  // can change files there, whether the machine reaches the internet, and whether this chat read
  // private data it could send.
  command?: string
  commandLength?: number
  drive?: string
  write?: boolean
  net?: boolean
  privateData?: boolean
  // kinds 'linux' and 'linuxGrow': the machine's name, when the computer has more than one.
  machine?: string
  url: string
  urlLength?: number
  // A request one of the user's packages made: its name.
  via?: string
  method: string
  headers: { name: string; value: string }[]
  body: string | null
  bodyType?: 'text' | 'json' | 'form'
  bodyLength?: number
  secrets: string[]
  secretDetails?: { name: string; hosts: string[]; sentAs: string }[]
}

// A relayed prompt's answer: 'similar' is a yes with the prompt's longer-yes box ticked, 'wider' a
// yes with its wider choice picked.
export type AiPromptAnswer = boolean | 'similar' | 'wider'
// `doing` is the assistant's few words on what it is doing (ADR-0055), shown first on the prompt.
export type AiPromptHandler = (permission: string, request?: AiPromptRequest | null, similar?: string | null, wider?: string | null, doing?: string | null) => AiPromptAnswer | Promise<AiPromptAnswer>

export interface AiChatHandlers {
  onChunk?: (text: string) => void
  onTool?: (event: unknown) => void
  onReasoning?: (text: string) => void // the model's reasoning, streamed (desktop Providers since this release)
  // Relayed consent. `request` is the request an aiSendData prompt names (its URL, method, body).
  // `similar` labels a box that makes the yes last longer (the 3-month send grant, a yes kept for
  // the site): answer 'similar' when the user ticked it. `wider` labels a second, wider choice
  // beside it (all Linux commands, where `similar` is commands like this one): answer 'wider'.
  onPrompt?: AiPromptHandler
  // The Provider's loop read these messages the user sent mid-turn (handle.steer).
  onSteer?: (event: { ids: string[]; texts: string[] }) => void
  onDone?: () => void
  onError?: (message: string) => void
}
// steer: a message the user sent while the turn runs; the AI reads it at its next step. A message
// that gets no onSteer before onDone (an older Provider, or the turn was ending) is the caller's to
// send as the next turn. unsteer takes one back, if the AI hasn't read it yet. steerNow sends a
// queued one now: the Provider stops the model call in flight and reads it at once.
export interface AiChatHandle {
  cancel: () => void
  steer: (id: string, text: string) => void
  unsteer: (id: string) => void
  steerNow: (id: string) => void
}

// Boots the Bare worklet (the P2P backend) once and wires up RPC. The returned
// `open`/`close` functions post commands to the backend; responses are routed
// back through the latest `handlers` via a ref so the worklet only starts once.
// How long the backend keeps running after the app leaves the screen (ADR-0036 spike S2: without
// it, bare-kit parks the worklet at once and the phone's mailbox and AI stop answering).
export const BACKGROUND_GRACE_MS = 5 * 60 * 1000

export function useBackend (handlers: BackendHandlers): Backend {
  const rpcRef = useRef<any>(null)
  const handlersRef = useRef(handlers)
  handlersRef.current = handlers
  // reqId -> resolver for in-flight create()/pair()/vaultStatus() calls
  const pending = useRef<Record<string, (msg: any) => void>>({})
  // reqId -> streaming AI event sink (many RPC_AI_EVENT frames per turn; see aiChat)
  const aiStreams = useRef<Record<string, (msg: any) => void>>({})
  // Keep-alive: how many things currently need the backend to go on running while the app is
  // backgrounded, and the worklet they need kept awake. Only AI turns take a hold today.
  const awakeHolds = useRef(0)
  const workletRef = useRef<any>(null)
  // The real suspend (bare-kit's update), so a hold's release can park the worklet without going
  // back through the grace below.
  const suspendRef = useRef<((state?: AppStateStatus) => void) | null>(null)
  // The grace after the app leaves the screen: the backend keeps running for BACKGROUND_GRACE_MS so
  // a message can still arrive at the Inbox's mailbox (ADR-0036) and the AI (its Bridge, a turn the
  // user starts and switches away from) keeps working. Spent until the app comes back.
  const grace = useRef<{ release: () => void, timer: ReturnType<typeof setTimeout> } | null>(null)
  const graceSpent = useRef(false)
  const vaultListeners = useRef(new Set<() => void>())
  const onVaultChange = useRef((listener: () => void) => {
    vaultListeners.current.add(listener)
    return () => { vaultListeners.current.delete(listener) }
  }).current
  const noteLiveListeners = useRef(new Set<(event: NoteLiveEvent) => void>())
  const onNoteLive = useRef((listener: (event: NoteLiveEvent) => void) => {
    noteLiveListeners.current.add(listener)
    return () => { noteLiveListeners.current.delete(listener) }
  }).current
  const peersocketListeners = useRef(new Set<(event: PeersocketEvent) => void>())
  const onPeersocket = useRef((listener: (event: PeersocketEvent) => void) => {
    peersocketListeners.current.add(listener)
    return () => { peersocketListeners.current.delete(listener) }
  }).current
  const remoteListeners = useRef(new Set<(event: RemoteEvent) => void>())
  const onRemote = useRef((listener: (event: RemoteEvent) => void) => {
    remoteListeners.current.add(listener)
    return () => { remoteListeners.current.delete(listener) }
  }).current
  const objectListeners = useRef(new Set<(event: ObjectEvent) => void>())
  const onObjectEvent = useRef((listener: (event: ObjectEvent) => void) => {
    objectListeners.current.add(listener)
    return () => { objectListeners.current.delete(listener) }
  }).current
  const chatListeners = useRef(new Set<(event: ChatEvent) => void>())
  const onChatEvent = useRef((listener: (event: ChatEvent) => void) => {
    chatListeners.current.add(listener)
    return () => { chatListeners.current.delete(listener) }
  }).current

  useEffect(() => {
    const worklet = new Worklet()
    const w = worklet as any
    workletRef.current = worklet
    // react-native-bare-kit registers its OWN AppState listener at import time, which suspends the
    // worklet on every 'background' transition. That parks the Bare event loop, so the Hyperswarm
    // connection to the AI Provider stalls and an in-flight turn dies the moment the user switches
    // away — the "AI disconnects in the background" symptom. That listener reaches the worklet
    // through its instance update(), so shadowing update() suppresses the suspend at the source
    // instead of racing to resume after it. With no holds the original behaviour runs untouched,
    // so an idle app still sleeps as it should.
    const suspendOnBackground = w.update.bind(worklet)
    suspendRef.current = suspendOnBackground
    w.update = (state?: AppStateStatus) => {
      if (state === 'active') endGrace()
      if (state === 'background') {
        startGrace()
        if (awakeHolds.current > 0) return
      }
      return suspendOnBackground(state)
    }
    // Belt and braces: if anything else suspends the worklet (a state we didn't see, a future
    // bare-kit change), a hold still gets it running again on the next AppState change.
    const appStateSub = AppState.addEventListener('change', () => {
      if (awakeHolds.current > 0 && w.suspended) {
        try { worklet.resume() } catch {}
      }
    })
    const deadlineSub = onServiceDeadline(expireGrace)
    // Pass the document directory so the backend has somewhere to store cores.
    // The app's documents (the backend's storage) and its cache: Assets' files move through both.
    worklet.start('/app.bundle', bundle, [Paths.document.uri, Paths.cache.uri, ON_TV ? 'tv' : 'phone'])

    const { IPC } = worklet
    const rpc = new RPC(IPC, (req: any) => {
      let msg: any
      try {
        msg = JSON.parse(b4a.toString(req.data))
      } catch {
        return
      }
      const h = handlersRef.current
      if (req.command === RPC_STATUS) h.onStatus(msg)
      else if (req.command === RPC_CONTENT) h.onContent(msg)
      else if (req.command === RPC_ERROR) h.onError(msg)
      else if (req.command === RPC_VAULT_CHANGED) {
        for (const listener of [...vaultListeners.current]) listener()
      }
      else if (req.command === RPC_NOTE_LIVE_EVENT) {
        for (const listener of [...noteLiveListeners.current]) listener(msg)
      }
      else if (req.command === RPC_PEERSOCKET_EVENT) {
        for (const listener of [...peersocketListeners.current]) listener(msg)
      }
      else if (req.command === RPC_OBJECT_EVENT) {
        for (const listener of [...objectListeners.current]) listener(msg)
      }
      else if (req.command === RPC_REMOTE_EVENT) {
        for (const listener of [...remoteListeners.current]) listener(msg)
      }
      else if (req.command === RPC_CHAT_EVENT) {
        for (const listener of [...chatListeners.current]) listener(msg)
      }
      else if (req.command === RPC_AI_EVENT) {
        // Streaming: many frames per reqId, so the sink stays registered until it sees done|error.
        aiStreams.current[msg.reqId]?.(msg)
      }
      else if (req.command === RPC_CREATED || req.command === RPC_PAIRED || req.command === RPC_VAULT || req.command === RPC_FS_RESULT || req.command === RPC_SPACE_DRIVES_RESULT || req.command === RPC_BOOKMARKS_RESULT || req.command === RPC_HOSTING_RESULT || req.command === RPC_NOMAD_RESULT || req.command === RPC_APPS_RESULT || req.command === RPC_LOGS_RESULT || req.command === RPC_NOTE_LIVE_RESULT || req.command === RPC_PEERSOCKET_RESULT || req.command === RPC_OBJECT_RESULT || req.command === RPC_REMOTE_RESULT) {
        pending.current[msg.reqId]?.(msg)
        delete pending.current[msg.reqId]
      }
    })
    rpcRef.current = rpc
    // The hosting notification's Stop hosting (lib/hostingService.ts): now, or one tapped while
    // this wasn't listening.
    const stopHostingSub = onStopHostingRequest(stopHostingFromNotification)
    if (takeStopHosting()) stopHostingFromNotification()

    return () => {
      appStateSub.remove()
      deadlineSub()
      stopHostingSub()
      if (typeof worklet.terminate === 'function') worklet.terminate()
    }
  }, [])

  // Shared request/response helper for the file-system ops: register a resolver
  // by reqId, send, and resolve when the matching RPC_FS_RESULT comes back.
  function fsCall (command: number, payload: Record<string, unknown>): Promise<FsResult> {
    return new Promise<FsResult>((resolve) => {
      const rpc = rpcRef.current
      if (!rpc) return resolve({ ok: false, message: 'backend not ready' })
      const reqId = `f_${Date.now()}_${Math.floor(Math.random() * 1e6)}`
      const timer = setTimeout(() => {
        if (pending.current[reqId]) {
          delete pending.current[reqId]
          resolve({ ok: false, message: 'Backend did not respond. Rebuild the app backend (npm run bundle) and restart.' })
        }
      }, 15000)
      pending.current[reqId] = (msg: FsResult) => { clearTimeout(timer); resolve(msg) }
      const req = rpc.request(command)
      req.send(b4a.from(JSON.stringify({ reqId, ...payload })))
    })
  }

  // The calls that copy a whole file into the drive, which a film makes slow.
  const NOMAD_COPIES = ['finishUpload', 'publishDraft']

  // An in-page nomad.* call from a drive WebView: forward to the backend and
  // resolve with its reply ({ ok, value | error }). Always resolves so the caller
  // can hand the result straight back into the WebView.
  function nomadCall (payload: NomadCall): Promise<NomadResult> {
    return new Promise<NomadResult>((resolve) => {
      const rpc = rpcRef.current
      if (!rpc) return resolve({ ok: false, error: 'backend not ready' })
      const reqId = `bk_${Date.now()}_${Math.floor(Math.random() * 1e6)}`
      const timer = setTimeout(() => {
        if (pending.current[reqId]) { delete pending.current[reqId]; resolve({ ok: false, error: 'backend did not respond' }) }
      }, NOMAD_COPIES.includes(payload.method) ? 10 * 60 * 1000 : 15000)
      pending.current[reqId] = (msg: NomadResult) => { clearTimeout(timer); resolve(msg) }
      const req = rpc.request(RPC_NOMAD)
      req.send(b4a.from(JSON.stringify({ reqId, ...payload })))
    })
  }

  // A Reader, Notes or Names call. Always resolves, so screens can show `message` instead of catching.
  // Opening a Feed may wait on the swarm (both drive types, ~15 s each), so it gets longer, and adding
  // a file to Assets copies all of it (up to 20 GB) into the drive, so that gets longer still.
  function appsCall<T> (app: AppName, action: string, args: Record<string, unknown> = {}): Promise<AppsResult<T>> {
    return new Promise<AppsResult<T>>((resolve) => {
      const rpc = rpcRef.current
      if (!rpc) return resolve({ ok: false, message: 'backend not ready' })
      const reqId = `ap_${Date.now()}_${Math.floor(Math.random() * 1e6)}`
      const timer = setTimeout(() => {
        if (pending.current[reqId]) { delete pending.current[reqId]; resolve({ ok: false, message: 'backend did not respond' }) }
      }, action === 'feed' ? 45000 : app === 'assets' && action === 'add' ? 600000 : app === 'drives' ? 40000 : app === 'ai' ? 30000 : 15000)
      pending.current[reqId] = (msg: AppsResult<T>) => { clearTimeout(timer); resolve(msg) }
      const req = rpc.request(RPC_APPS)
      req.send(b4a.from(JSON.stringify({ reqId, app, action, ...args })))
    })
  }

  // Take a keep-awake hold on the backend (and, on Android, on the foreground service that stops
  // the OS freezing the process). Returns the release; it is safe to call more than once. Releasing
  // the LAST hold while the app is already in the background suspends the worklet there and then —
  // without that, work started in the foreground would leave the backend running until the user
  // came back, since nothing else re-checks AppState in between.
  // The timer only fires once the app is back (Android pauses JavaScript timers off screen), so
  // the foreground service carries the same deadline and says when it is up (expireGrace).
  function startGrace (): void {
    if (grace.current || graceSpent.current) return
    const release = acquireAwake(() => holdForBackground(BACKGROUND_GRACE_MS))
    const timer = setTimeout(expireGrace, BACKGROUND_GRACE_MS)
    grace.current = { release, timer }
  }

  function expireGrace (): void {
    const g = grace.current
    if (!g) return
    grace.current = null
    graceSpent.current = true
    clearTimeout(g.timer)
    g.release()
  }

  function endGrace (): void {
    graceSpent.current = false
    const g = grace.current
    if (!g) return
    grace.current = null
    clearTimeout(g.timer)
    g.release()
  }

  // Stop hosting every drive, from the notification while the app is likely off screen: the
  // backend may be suspended there (hosting alone holds no keep-awake), so wake it for the call and
  // let it sleep again after. The notification then shows what is left, or goes.
  async function stopHostingFromNotification (): Promise<void> {
    const release = acquireAwake(() => () => {})
    const worklet = workletRef.current as any
    try { if (worklet?.suspended) worklet.resume() } catch {}
    try {
      const r = await callHosting('stopAll')
      await syncHostingService(r.ok ? (r.paused ? 0 : (r.count ?? 0)) : hostedCount())
    } finally {
      release()
    }
  }

  function acquireAwake (holdService: () => () => void = holdForAiTurn): () => void {
    awakeHolds.current++
    const releaseService = holdService()
    let released = false
    return () => {
      if (released) return
      released = true
      awakeHolds.current = Math.max(0, awakeHolds.current - 1)
      releaseService()
      const worklet = workletRef.current
      if (awakeHolds.current === 0 && worklet && !worklet.suspended && AppState.currentState !== 'active') {
        try { (suspendRef.current || worklet.update.bind(worklet))('background') } catch {}
      }
    }
  }

  // Streaming nomad.ai.chat(). Registers a sink by reqId, forwards each frame to the handlers, and
  // clears on done|error. Uses an IDLE (heartbeat) timeout — reset on every frame — not the fixed
  // 15s the request/response calls use, since a turn legitimately runs much longer than any single
  // gap between tokens (ADR-0013 §5d).
  function aiChat (messages: unknown[], opts: Record<string, unknown>, h: AiChatHandlers): AiChatHandle {
    const rpc = rpcRef.current
    const reqId = `ai_${Date.now()}_${Math.floor(Math.random() * 1e6)}`
    if (!rpc) { h.onError?.('backend not ready'); return { cancel () {}, steer () {}, unsteer () {}, steerNow () {} } }

    // A turn can legitimately run for minutes (model load, tool round-trips) and the user will
    // background the app mid-answer, so hold the backend awake until it settles.
    const releaseHold = acquireAwake()

    let idle: ReturnType<typeof setTimeout>
    const cleanup = () => { clearTimeout(idle); delete aiStreams.current[reqId]; releaseHold() }
    const armIdle = () => {
      clearTimeout(idle)
      idle = setTimeout(() => { cleanup(); h.onError?.('AI stream timed out') }, 60000)
    }

    aiStreams.current[reqId] = (msg: any) => {
      armIdle()
      if (msg.kind === 'chunk') h.onChunk?.(msg.text)
      else if (msg.kind === 'tool') h.onTool?.(msg.event)
      else if (msg.kind === 'reasoning') h.onReasoning?.(msg.text)
      else if (msg.kind === 'steer') h.onSteer?.({ ids: msg.ids || [], texts: msg.texts || [] })
      else if (msg.kind === 'prompt') {
        const similar = typeof msg.similar === 'string' && msg.similar ? msg.similar : null
        const wider = similar && typeof msg.wider === 'string' && msg.wider ? msg.wider : null
        const doing = typeof msg.doing === 'string' && msg.doing ? msg.doing.slice(0, 200) : null
        Promise.resolve(h.onPrompt ? h.onPrompt(msg.permission, msg.request || null, similar, wider, doing) : false).then((allow) => {
          const r = rpc.request(RPC_AI_PROMPT_RESULT)
          const answer = allow === 'similar' && similar ? 'similar' : allow === 'wider' && wider ? 'wider' : allow === true
          r.send(b4a.from(JSON.stringify({ reqId, allow: answer })))
        }, () => {
          const r = rpc.request(RPC_AI_PROMPT_RESULT)
          r.send(b4a.from(JSON.stringify({ reqId, allow: false })))
        })
      }
      else if (msg.kind === 'done') { cleanup(); h.onDone?.() }
      else if (msg.kind === 'error') { cleanup(); h.onError?.(msg.message || 'AI error') }
    }
    armIdle()
    const req = rpc.request(RPC_AI_CHAT)
    req.send(b4a.from(JSON.stringify({ reqId, messages, opts: opts || {} })))

    return {
      cancel () {
        const r = rpc.request(RPC_AI_CANCEL)
        r.send(b4a.from(JSON.stringify({ reqId })))
        cleanup()
      },
      steer (steerId: string, text: string) {
        const r = rpc.request(RPC_AI_STEER)
        r.send(b4a.from(JSON.stringify({ reqId, steerId, text })))
      },
      unsteer (steerId: string) {
        const r = rpc.request(RPC_AI_UNSTEER)
        r.send(b4a.from(JSON.stringify({ reqId, steerId })))
      },
      steerNow (steerId: string) {
        const r = rpc.request(RPC_AI_STEER_NOW)
        r.send(b4a.from(JSON.stringify({ reqId, steerId })))
      }
    }
  }

  return {
    nomad: (payload) => nomadCall(payload),
    logs (since = 0, previous = false) {
      return new Promise<LogsMsg>((resolve) => {
        const rpc = rpcRef.current
        if (!rpc) return resolve({ ok: false, entries: [], message: 'backend not ready' })
        const reqId = `lg_${Date.now()}_${Math.floor(Math.random() * 1e6)}`
        const timer = setTimeout(() => {
          if (pending.current[reqId]) { delete pending.current[reqId]; resolve({ ok: false, entries: [], message: 'backend did not respond' }) }
        }, 5000)
        pending.current[reqId] = (msg: LogsMsg) => { clearTimeout(timer); resolve(msg) }
        const req = rpc.request(RPC_LOGS)
        req.send(b4a.from(JSON.stringify({ reqId, since, previous })))
      })
    },
    apps: (app, action, args) => appsCall(app, action, args),
    onVaultChange,
    noteLive<T> (action: 'open' | 'send' | 'close', args: { id: string; conn: string; data?: string; space?: string }) {
      return new Promise<AppsResult<T>>((resolve) => {
        const rpc = rpcRef.current
        if (!rpc) return resolve({ ok: false, message: 'backend not ready' })
        if (action === 'send') {
          rpc.request(RPC_NOTE_LIVE).send(b4a.from(JSON.stringify({ action, ...args })))
          return resolve({ ok: true })
        }
        const reqId = `nl_${Date.now()}_${Math.floor(Math.random() * 1e6)}`
        // An older backend never answers: the editor then saves the note as before.
        const timer = setTimeout(() => {
          if (pending.current[reqId]) { delete pending.current[reqId]; resolve({ ok: false, message: 'backend did not respond' }) }
        }, 8000)
        pending.current[reqId] = (msg: AppsResult<T>) => { clearTimeout(timer); resolve(msg) }
        rpc.request(RPC_NOTE_LIVE).send(b4a.from(JSON.stringify({ reqId, action, ...args })))
      })
    },
    onNoteLive,
    remote<T> (action: RemoteAction, args: Record<string, unknown> = {}) {
      return new Promise<AppsResult<T>>((resolve) => {
        const rpc = rpcRef.current
        if (!rpc) return resolve({ ok: false, message: 'backend not ready' })
        if (action === 'pad') {
          rpc.request(RPC_REMOTE).send(b4a.from(JSON.stringify({ ...args, action })))
          return resolve({ ok: true })
        }
        const reqId = `rc_${Date.now()}_${Math.floor(Math.random() * 1e6)}`
        pending.current[reqId] = resolve as (r: unknown) => void
        rpc.request(RPC_REMOTE).send(b4a.from(JSON.stringify({ ...args, reqId, action })))
      })
    },
    onRemote,
    peersocket<T> (action: PeersocketAction, args: Record<string, unknown>) {
      return new Promise<AppsResult<T>>((resolve) => {
        const rpc = rpcRef.current
        if (!rpc) return resolve({ ok: false, message: 'backend not ready' })
        if (action === 'send') {
          rpc.request(RPC_PEERSOCKET).send(b4a.from(JSON.stringify({ ...args, action })))
          return resolve({ ok: true })
        }
        const reqId = `ps_${Date.now()}_${Math.floor(Math.random() * 1e6)}`
        const timer = setTimeout(() => {
          if (pending.current[reqId]) { delete pending.current[reqId]; resolve({ ok: false, message: 'backend did not respond' }) }
        }, 8000)
        pending.current[reqId] = (msg: AppsResult<T>) => { clearTimeout(timer); resolve(msg) }
        rpc.request(RPC_PEERSOCKET).send(b4a.from(JSON.stringify({ ...args, reqId, action })))
      })
    },
    onPeersocket,
    object<T> (op: ObjectOp, args: Record<string, unknown>) {
      return new Promise<AppsResult<T>>((resolve) => {
        const rpc = rpcRef.current
        if (!rpc) return resolve({ ok: false, message: 'backend not ready' })
        const reqId = `ob_${Date.now()}_${Math.floor(Math.random() * 1e6)}`
        const timer = setTimeout(() => {
          if (pending.current[reqId]) { delete pending.current[reqId]; resolve({ ok: false, message: 'The object didn’t answer in time' }) }
        }, 45000)
        pending.current[reqId] = (msg: AppsResult<T>) => { clearTimeout(timer); resolve(msg) }
        rpc.request(RPC_OBJECT).send(b4a.from(JSON.stringify({ ...args, reqId, op })))
      })
    },
    onObjectEvent,
    onChatEvent,
    aiChat: (messages, opts, handlers) => aiChat(messages, opts, handlers),
    fsList: (driveType, key, ns, path) => fsCall(RPC_FS_LIST, { driveType, key, ns, path }),
    fsRead: (driveType, key, ns, path) => fsCall(RPC_FS_READ, { driveType, key, ns, path }),
    fsWrite: (driveType, key, ns, path, base64) => fsCall(RPC_FS_WRITE, { driveType, key, ns, path, base64 }),
    fsWriteFrom: (driveType, key, ns, path, fromPath) => fsCall(RPC_FS_WRITE, { driveType, key, ns, path, fromPath }),
    fsDelete: (driveType, key, ns, path, isDir) => fsCall(RPC_FS_DELETE, { driveType, key, ns, path, isDir }),
    fsRename: (driveType, key, ns, from, to, isDir) => fsCall(RPC_FS_RENAME, { driveType, key, ns, from, to, isDir }),
    fsMkdir: (driveType, key, ns, path) => fsCall(RPC_FS_MKDIR, { driveType, key, ns, path }),
    spaceDrives (rootDriveKey, ns) {
      return new Promise<{ ok: boolean; drives: Array<{ key: string; type?: DriveType; tags?: string[] }>; message?: string }>((resolve) => {
        const rpc = rpcRef.current
        if (!rpc) return resolve({ ok: false, drives: [], message: 'backend not ready' })
        const reqId = `sd_${Date.now()}_${Math.floor(Math.random() * 1e6)}`
        // Don't hang if the backend predates RPC_SPACE_DRIVES (rebuild with npm run bundle). The
        // limit must outlast a cold open of a shared space's Root Drive: swarm join, up to 15 s of
        // replication (AUTOBASE_LOAD_TIMEOUT), then the registry's own retries. A shorter limit
        // drops the real answer and the Library stays empty.
        const timer = setTimeout(() => {
          if (pending.current[reqId]) {
            delete pending.current[reqId]
            resolve({ ok: false, drives: [], message: 'backend did not respond' })
          }
        }, 45000)
        pending.current[reqId] = (msg: any) => { clearTimeout(timer); resolve(msg) }
        const req = rpc.request(RPC_SPACE_DRIVES)
        req.send(b4a.from(JSON.stringify({ reqId, rootDriveKey, ns })))
      })
    },
    addSpaceDrive (rootDriveKey, ns, key, type) {
      return new Promise<{ ok: boolean; drives: Array<{ key: string; type?: DriveType; tags?: string[] }>; message?: string }>((resolve) => {
        const rpc = rpcRef.current
        if (!rpc) return resolve({ ok: false, drives: [], message: 'backend not ready' })
        const reqId = `ad_${Date.now()}_${Math.floor(Math.random() * 1e6)}`
        const timer = setTimeout(() => {
          if (pending.current[reqId]) {
            delete pending.current[reqId]
            resolve({ ok: false, drives: [], message: 'backend did not respond' })
          }
        }, 12000)
        pending.current[reqId] = (msg: any) => { clearTimeout(timer); resolve(msg) }
        const req = rpc.request(RPC_SPACE_ADD_DRIVE)
        req.send(b4a.from(JSON.stringify({ reqId, rootDriveKey, ns, key, type })))
      })
    },
    open (tabId, url, driveType, ns, detect = true) {
      const rpc = rpcRef.current
      if (!rpc) return
      const req = rpc.request(RPC_OPEN)
      req.send(b4a.from(JSON.stringify({ tabId, url, driveType, ns, detect })))
    },
    close (driveType, key) {
      const rpc = rpcRef.current
      if (!rpc || !key) return
      const req = rpc.request(RPC_CLOSE)
      req.send(b4a.from(JSON.stringify({ driveType, key })))
    },
    create (type, title, description = '', template) {
      return new Promise<CreatedMsg>((resolve) => {
        const rpc = rpcRef.current
        if (!rpc) return resolve({ reqId: '', ok: false, message: 'backend not ready' })
        const reqId = `c_${Date.now()}_${Math.floor(Math.random() * 1e6)}`
        pending.current[reqId] = resolve
        const req = rpc.request(RPC_CREATE)
        req.send(b4a.from(JSON.stringify({ reqId, type, title, description, manifest: template?.manifest, files: template?.files })))
      })
    },
    pair (code, name) {
      return new Promise<PairedMsg>((resolve) => {
        const rpc = rpcRef.current
        if (!rpc) return resolve({ reqId: '', ok: false, message: 'backend not ready' })
        const reqId = `p_${Date.now()}_${Math.floor(Math.random() * 1e6)}`
        // Pairing needs the other device to approve, so allow generous time — but don't spin
        // forever if approval/confirmation never arrives.
        const timer = setTimeout(() => {
          if (pending.current[reqId]) {
            delete pending.current[reqId]
            resolve({ reqId, ok: false, message: 'Timed out waiting for approval. Make sure both devices are online, then try again.' })
          }
        }, 120000)
        pending.current[reqId] = (msg: PairedMsg) => { clearTimeout(timer); resolve(msg) }
        const req = rpc.request(RPC_PAIR_SUBMIT)
        req.send(b4a.from(JSON.stringify({ reqId, code, name })))
      })
    },
    vaultStatus (spaceKeys = [], ownSpaces) {
      return new Promise<VaultMsg>((resolve) => {
        const rpc = rpcRef.current
        if (!rpc) return resolve({ reqId: '', hasVault: false, message: 'backend not ready' })
        const reqId = `v_${Date.now()}_${Math.floor(Math.random() * 1e6)}`
        // Don't hang forever if the backend doesn't reply (e.g. an old app.bundle.mjs that predates
        // RPC_VAULT_STATUS — rebuild with `npm run bundle`). Surface an error instead.
        const timer = setTimeout(() => {
          if (pending.current[reqId]) {
            delete pending.current[reqId]
            resolve({ reqId, hasVault: false, message: 'Backend did not respond. Rebuild the app backend (npm run bundle) and restart.' })
          }
        }, 10000)
        pending.current[reqId] = (msg: VaultMsg) => { clearTimeout(timer); resolve(msg) }
        const req = rpc.request(RPC_VAULT_STATUS)
        // ownVersion: what the phone runs, for its own Device record (null in Expo Go / iOS).
        req.send(b4a.from(JSON.stringify({ reqId, spaceKeys, ownSpaces, ownVersion: currentVersion() })))
      })
    },
    renameDevice (deviceKey, name) {
      return new Promise<VaultMsg>((resolve) => {
        const rpc = rpcRef.current
        if (!rpc) return resolve({ reqId: '', hasVault: false, message: 'backend not ready' })
        const reqId = `r_${Date.now()}_${Math.floor(Math.random() * 1e6)}`
        pending.current[reqId] = resolve
        const req = rpc.request(RPC_RENAME_DEVICE)
        req.send(b4a.from(JSON.stringify({ reqId, deviceKey, name })))
      })
    },
    removeDevice (deviceKey, self = false) {
      return new Promise<VaultMsg>((resolve) => {
        const rpc = rpcRef.current
        if (!rpc) return resolve({ reqId: '', hasVault: false, message: 'backend not ready' })
        const reqId = `rd_${Date.now()}_${Math.floor(Math.random() * 1e6)}`
        const timer = setTimeout(() => {
          if (pending.current[reqId]) {
            delete pending.current[reqId]
            resolve({ reqId, hasVault: !self, message: 'backend did not respond' })
          }
        }, 15000)
        pending.current[reqId] = (msg: VaultMsg) => { clearTimeout(timer); resolve(msg) }
        const req = rpc.request(RPC_REMOVE_DEVICE)
        req.send(b4a.from(JSON.stringify({ reqId, deviceKey, self })))
      })
    },
    addVaultSpace ({ rootDriveKey, name, icon, color }) {
      return new Promise<VaultMsg>((resolve) => {
        const rpc = rpcRef.current
        if (!rpc) return resolve({ reqId: '', hasVault: false, message: 'backend not ready' })
        const reqId = `as_${Date.now()}_${Math.floor(Math.random() * 1e6)}`
        pending.current[reqId] = resolve
        const req = rpc.request(RPC_VAULT_ADD_SPACE)
        req.send(b4a.from(JSON.stringify({ reqId, rootDriveKey, name, icon, color })))
      })
    },
    bookmarksList: (rootDriveKey, ns) => bmCall({ action: 'list', rootDriveKey, ns }),
    bookmarkAdd: (rootDriveKey, ns, href, title) => bmCall({ action: 'add', rootDriveKey, ns, href, title }),
    bookmarkRemove: (rootDriveKey, ns, href) => bmCall({ action: 'remove', rootDriveKey, ns, href }),
    bookmarkPin: (rootDriveKey, ns, href, title, addBookmark) => bmCall({ action: 'pin', rootDriveKey, ns, href, title, addBookmark }),
    bookmarkUnpin: (rootDriveKey, ns, href) => bmCall({ action: 'unpin', rootDriveKey, ns, href }),
    // Query/toggle hosting (seeding) a drive — desktop's "Host This Hyperdrive" — and
    // read/write the daily hosting budget ('settings' with dailyLimitMB, 0 = unlimited).
    hosting: callHosting
  }

  function callHosting (action: HostingAction, opts: { driveType?: DriveType; key?: string; on?: boolean; dailyLimitMB?: number; pauseInBatterySaver?: boolean; batterySaver?: boolean } = {}): Promise<HostingMsg> {
    return new Promise<HostingMsg>((resolve) => {
      const rpc = rpcRef.current
      if (!rpc) return resolve({ ok: false, message: 'backend not ready' })
      const reqId = `h_${Date.now()}_${Math.floor(Math.random() * 1e6)}`
      const timer = setTimeout(() => {
        if (pending.current[reqId]) { delete pending.current[reqId]; resolve({ ok: false, message: 'backend did not respond' }) }
      }, 12000)
      pending.current[reqId] = (msg: any) => { clearTimeout(timer); resolve(msg) }
      const req = rpc.request(RPC_HOSTING)
      req.send(b4a.from(JSON.stringify({ reqId, action, ...opts })))
    })
  }

  function bmCall (payload: { action: string; rootDriveKey: string; ns?: string; href?: string; title?: string; addBookmark?: boolean }) {
    return new Promise<BookmarksMsg>((resolve) => {
      const rpc = rpcRef.current
      if (!rpc) return resolve({ ok: false, bookmarks: [], message: 'backend not ready' })
      const reqId = `bm_${Date.now()}_${Math.floor(Math.random() * 1e6)}`
      const timer = setTimeout(() => {
        if (pending.current[reqId]) { delete pending.current[reqId]; resolve({ ok: false, bookmarks: [], message: 'backend did not respond' }) }
      }, 12000)
      pending.current[reqId] = (msg: any) => { clearTimeout(timer); resolve(msg) }
      const req = rpc.request(RPC_BOOKMARKS)
      req.send(b4a.from(JSON.stringify({ reqId, ...payload })))
    })
  }
}
