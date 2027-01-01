import Autobase from 'autobase';
import Hyperbee from 'hyperbee';
import Protomux from 'protomux';
import c from 'compact-encoding';
import b4a from 'b4a';
import Hyperblobs from 'hyperblobs';
import { randomBytes, createHash } from 'crypto';
import { EventEmitter } from 'events';
import { createReadStream, promises as nodefs } from 'fs';
import path from 'path';
import {
  createFsCore,
  createBlobStore,
  createContentReader,
  makeMetadata,
  AUTOBASE_OPTS,
  BLOBS_CORE_NAME,
  viewDirHasChildren,
} from '../../../shared/fs-core.mjs';
import type { ContentRange } from '../../../shared/fs-core.mjs';
import {
  INVITES_PREFIX,
  invitePath,
  isInviteToken,
  makeInvite,
  inviteUsable,
  openInvites,
} from '../../../shared/drive-invites.mjs';
import * as logLib from '../logger';
import * as daemon from './daemon';
import * as familyGate from './family-gate';
import { syncYield } from './sync-yield';
import * as archivesDb from '../dbs/archives';

// The canonical view-open + pure reducer + blob helpers, shared byte-for-byte with the mobile
// backend (see nomad/shared/fs-core.mjs). Deps are injected because the shared module has no
// bare P2P imports (root node_modules is empty; see that file's header).
const { open: _openFn, apply: _applyFn } = createFsCore({ Hyperbee, b4a });

// The drive's apply, noting the blobs cores its ops name for the family gate (ADR-0054 §3). The
// note is outside the view, so apply stays deterministic.
function _applyFor(keyOf: () => string | null) {
  return (nodes, view, host) => {
    try {
      familyGate.noteBlobs(keyOf(), nodes);
    } catch {}
    return _applyFn(nodes, view, host);
  };
}
const _blobStore = createBlobStore({ Hyperblobs, b4a });
const _content = createContentReader({ Hyperblobs, b4a });

const baseLogger = logLib.get();
const logger = baseLogger.child({ category: 'hyper', subcategory: 'autobases' });

// Module events. 'request' fires when a writer-access request arrives over the network for
// a drive we have loaded — { key, writerKey, profileUrl } — so the UI can refresh live.
export const events = new EventEmitter();

// bootstrapKey (hex) → AutobaseSession
var sessions = {};

// bootstrapKey (hex) → in-flight load Promise (dedupes concurrent loads of the same
// drive — e.g. the document request plus its subresources — so we never open two
// Autobase instances on the same key and deadlock on the shared 'local' core).
var loadPromises = {};

/** How a drive is opened: `root`/`ns` pick its store, `lookupOnly` finds peers without announcing. */
export interface LoadOpts {
  root?: boolean;
  ns?: string | null;
  lookupOnly?: boolean;
}

export interface PendingRequest {
  writerKey: string;
  profileUrl?: string;
  requestedAt: string;
  token?: string;
}

// pending writer requests: bootstrapKey → [{ writerKey, profileUrl, requestedAt, token }]
var pendingRequests: Record<string, PendingRequest[]> = {};

// pending invites: token → { bootstrapKey, multiUse, expiresAt }

export async function createCollaborativeDrive(
  meta: { collaborative?: boolean; [field: string]: any } = {}
) {
  const store = daemon.getCorestore();
  // Autobase.boot() uses store.get({ name: 'local' }) to create the writer core.
  // Without a unique namespace, concurrent creates conflict on the 'local' named
  // core (exclusive lock) and hang. Each drive gets its own namespace; loading
  // still works because Corestore finds private keys by public key across namespaces.
  // Tracked, so the family gate knows every core of the drive (ADR-0054 §3).
  let made: string | null = null;
  const namespacedStore = familyGate.track(() => made, store.namespace(randomBytes(32)));
  const base = new Autobase(namespacedStore, null, {
    apply: _applyFor(() => made),
    open: _openFn,
    ...AUTOBASE_OPTS,
    backoff: syncYield,
  });
  await base.ready();

  const keyStr = b4a.toString(base.key, 'hex');
  made = keyStr;
  (namespacedStore as any).flushFamilyCores?.();
  const sess = _makeSession(keyStr, base);
  // Whether this drive accepts writer-access requests (locked by default). Persisted in index.json.
  sess.collaborative = !!meta.collaborative;
  sessions[keyStr] = sess;

  // Write index.json if metadata supplied — an inline control record (small JSON, kept in the
  // view so a peer can read the manifest without resolving a blob core).
  if (meta && Object.keys(meta).length > 0) {
    await putInline(sess, '/index.json', JSON.stringify(meta, null, 2));
  }

  sess.topic = _joinSwarm(base); // opens the writer-request channel only if sess.collaborative (see _openControlChannel)
  knownKeys.add(keyStr);
  logger.info('Created collaborative drive', { key: keyStr });
  return sess;
}

// How long to wait for a remote base's bootstrap to replicate before serving.
const LOAD_REPLICATION_TIMEOUT = 15000;

// opts.root: open on the root store, for the Vault a Device joined by pairing, whose approved writer
// key is the root `local` core. opts.ns: open in this namespace, for a Drive whose writer key was
// minted there before its key was known (a Space Library joined by invite, ADR-0029 §4).
export async function loadCollaborativeDrive(key, opts: LoadOpts = {}) {
  const keyStr = typeof key === 'string' ? key : b4a.toString(key, 'hex');
  if (sessions[keyStr]) {
    sessions[keyStr]._lastUsed = Date.now();
    return sessions[keyStr];
  }
  if (loadPromises[keyStr]) return loadPromises[keyStr];

  const p = _loadCollaborativeDriveInner(keyStr, opts);
  loadPromises[keyStr] = p;
  const clear = () => {
    delete loadPromises[keyStr];
  };
  p.then(clear, clear);
  return p;
}

// The store a Drive opens on (ADR-0029, spike S1). A Drive's bootstrap core remembers the writer key
// of its first open here (`autobase/local`), and every later open uses it, in any namespace. So a
// Drive this Device created, or opened before, opens on the root store as it always has. A Drive it
// has never opened gets its own namespace, `autobase:<key>`, whose `local` core is this Device's
// writer key for that Drive alone (the rule ADR-0026 §1 sets for the phone). It can't be the root
// `local` core: a Device that joined a Vault by pairing holds that one for the Vault, exclusively,
// and a second base on it waits forever. A session, so closing the base doesn't close the store.
async function _storeFor(keyStr, { root = false, ns = null } = {}) {
  const store = daemon.getCorestore();
  if (ns) return store.namespace(ns);
  if (root) return store.session();
  const boot = store.get({ key: b4a.from(keyStr, 'hex'), active: false });
  try {
    await boot.ready();
    if (boot.writable || (await boot.getUserData('autobase/local'))) return store.session();
  } catch (e) {
    logger.warn('Could not read a drive’s bootstrap core, opening it as before', {
      key: keyStr,
      error: e.toString(),
    });
    return store.session();
  } finally {
    await boot.close().catch(() => {});
  }
  return store.namespace('autobase:' + keyStr);
}

async function _loadCollaborativeDriveInner(keyStr: string, opts: LoadOpts = {}) {
  const store = familyGate.track(keyStr, await _storeFor(keyStr, opts));
  const keyBuf = b4a.from(keyStr, 'hex');
  const base = new Autobase(store, keyBuf, {
    apply: _applyFor(() => keyStr),
    open: _openFn,
    ...AUTOBASE_OPTS,
    backoff: syncYield,
  });
  await base.ready();

  // Join the swarm BEFORE updating. A remote collaborative drive must replicate its
  // bootstrap from peers, so a connection has to be in place first — createHyperdriveSession
  // joins during setup for the same reason. `lookupOnly` (a stranger's Profile Drive the Inbox
  // reads to check a sender, ADR-0036 §6.3) finds peers without announcing that this Device has it.
  const topic = _joinSwarm(base, { lookupOnly: !!opts.lookupOnly });

  const sess = _makeSession(keyStr, base, topic);
  if (opts.lookupOnly) sess.lookupOnly = true; // never announced, paused hosting or not
  sessions[keyStr] = sess;

  // base.update() returns immediately with an EMPTY view if no peer has delivered the
  // bootstrap yet — and a peer typically connects a beat after we join. So poll update()
  // until the view has content or the deadline passes (mirrors the hyperdrive warm-up).
  // A reachable drive serves as soon as it syncs; an unreachable one fails fast and stays
  // reloadable instead of hanging or returning a premature "not found".
  const deadline = Date.now() + LOAD_REPLICATION_TIMEOUT;
  await base.update();
  while (_viewEmpty(base) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    await base.update();
  }

  // Read the accepts-writers flag from index.json now the view has synced. If collaborative, open
  // the writer-request channels (they were skipped during _joinSwarm since the flag wasn't known yet).
  sess.collaborative = await _readCollaborativeFlag(sess);
  if (sess.collaborative) _enableWriterRequests(keyStr);
  logger.info('Loaded collaborative drive', {
    key: keyStr,
    writable: base.writable,
    synced: !_viewEmpty(base),
    collaborative: sess.collaborative,
  });
  sess._lastUsed = Date.now();
  if (!_viewEmpty(base)) knownKeys.add(keyStr);
  events.emit('loaded', sess);
  events.emit('noted', keyStr);
  return sess;
}

// True until the linearised view has at least one block (i.e. some content replicated).
// Hyperbee.version is Math.max(1, length) so it can't be used here — read the core length.
function _viewEmpty(base) {
  try {
    return !base.view || !base.view.core || base.view.core.length === 0;
  } catch {
    return true;
  }
}

export function getCollaborativeDrive(key) {
  const keyStr = typeof key === 'string' ? key : b4a.toString(key, 'hex');
  return sessions[keyStr];
}

// Keys known to be Autobases: every one opened here, and what drive-keep.ts remembers from earlier
// runs and the Spaces' lists. Not every drive is open, so "is it open?" can't tell the backend.
const knownKeys = new Set<string>();
export function noteAutobases(keys: Iterable<string>) {
  for (const k of keys) knownKeys.add(k);
}
export function isAutobase(keyStr: string): boolean {
  return !!sessions[keyStr] || knownKeys.has(keyStr);
}

/** The drive, opened if need be; null when it can't be opened within `ms`. */
export function openWithin(key: string, ms = 4000): Promise<any> {
  if (sessions[key]) return getOrLoadCollaborativeDrive(key);
  return Promise.race([
    getOrLoadCollaborativeDrive(key).catch(() => null),
    new Promise((r) => setTimeout(() => r(null), ms)),
  ]);
}

// True when this key is already open, or archives metadata recorded it as an Autobase
// at create time. The drive registry (/drives.json) can lose its type marker; this is
// the other local signal, and it does not open the core.
export async function isKnownAutobase(key) {
  const keyStr = typeof key === 'string' ? key : b4a.toString(key, 'hex');
  if (isAutobase(keyStr)) return true;
  try {
    const meta = await archivesDb.getMeta(keyStr, { noDefault: true });
    return !!(meta && meta.type === 'autobase');
  } catch {
    return false;
  }
}

export async function getOrLoadCollaborativeDrive(key, opts: LoadOpts = {}) {
  const sess = getCollaborativeDrive(key);
  if (sess) {
    sess._lastUsed = Date.now();
    return sess;
  }
  return loadCollaborativeDrive(key, opts);
}

/** The sessions of every open drive. */
export function openDrives(): any[] {
  return Object.values(sessions);
}

// Close a drive nothing uses (drive-keep.ts). It can be opened again at once: Autobase opens its own
// sessions on the cores. Its files are still served to peers from disk.
export function closeIdle(sess) {
  if (sessions[sess.keyStr] !== sess) return;
  delete sessions[sess.keyStr];
  for (const { channel } of controlChannels[sess.keyStr]?.values() || []) {
    try {
      channel.close();
    } catch {}
  }
  delete controlChannels[sess.keyStr];
  sess.topic?.destroy().catch(() => {});
  sess.base
    .close()
    .catch((e) => logger.warn('Could not close an idle drive', { key: sess.keyStr, error: String(e) }));
  logger.debug('Closed an idle drive', { key: sess.keyStr });
}

export function unloadCollaborativeDrive(key) {
  const keyStr = typeof key === 'string' ? key : b4a.toString(key, 'hex');
  if (!sessions[keyStr]) return;
  sessions[keyStr].base.close().catch(() => {});
  delete sessions[keyStr];
  logger.debug('Unloaded collaborative drive', { key: keyStr });
}

// File content read/write (FS_FORMAT_VERSION 1 — hybrid {metadata, blob, value} records)
// =
// These centralise the wire format so every consumer (nomad.autobase, nomad.fs, the vault,
// the protocol serve path) reads/writes it identically. File BYTES go into this device's own
// Hyperblobs core OUTSIDE apply (only a pointer travels through the oplog); small control
// records go inline. See shared/fs-core.mjs.

// This device's writable blobs core for a drive. Namespaced by the base's local writer key so
// it reopens to the SAME core key across restarts (the pointer we stamp must stay resolvable).
function _blobsFor(sess) {
  if (!sess.blobs) {
    const store = familyGate.track(sess.keyStr, daemon.getCorestore());
    const nsName = b4a.toString(sess.base.local.key, 'hex');
    sess.blobs = new Hyperblobs(store.namespace(nsName).get({ name: BLOBS_CORE_NAME }));
  }
  return sess.blobs;
}

// Build metadata for a write: mtime=now, ctime preserved from any existing entry (real ctime
// ordering — the capability Phase 1 restores). Runs OUTSIDE apply, so a clock is fine here.
async function _writeMeta(sess, path, { executable = false } = {}) {
  const now = Date.now();
  let ctime = now;
  try {
    const cur = await sess.drive.get(path);
    if (cur && cur.value && cur.value.metadata && cur.value.metadata.ctime)
      ctime = cur.value.metadata.ctime;
  } catch {}
  return makeMetadata({ mtime: now, ctime, executable });
}

// Build a put op storing CONTENT as a blob (bytes kept out of the oplog). Writes the blob as a
// side effect and returns the op so callers can batch multiple appends before one update().
export async function buildPutBlobOp(sess, path, buf, opts = {}) {
  const bytes = b4a.isBuffer(buf) ? buf : b4a.from(buf);
  const blob = bytes.length ? await _blobStore.putBlob(_blobsFor(sess), bytes) : null;
  return { op: 'put', path, metadata: await _writeMeta(sess, path, opts), blob };
}

// The same for a big file, from an (async) iterable of chunks (fs-core putBlobFrom). Feed it from
// local storage: the writer's blob core is locked until the last chunk is in.
export async function buildPutBlobOpFrom(sess, path, chunks, opts = {}) {
  const blob = await _blobStore.putBlobFrom(_blobsFor(sess), chunks);
  return { op: 'put', path, metadata: await _writeMeta(sess, path, opts), blob };
}

// Copy a record's content into `sess`'s own blob core as a stream (fs-core putBlobFrom). Returns the
// new pointer, or null for an empty file. What isn't on this Device yet is fetched first, so the
// core is never locked while the swarm answers.
export async function copyBlob(sess, record) {
  if (!(await _hasBlob(record))) for await (const _ of await openRecordStream(record)) void _;
  return _blobStore.putBlobFrom(_blobsFor(sess), await openRecordStream(record));
}
async function _hasBlob(record) {
  const p = record?.blob;
  if (!p) return true;
  const core = daemon.getCorestore().get({ key: b4a.from(p.core, 'hex') });
  try {
    await core.ready();
    return await core.has(p.blockOffset, p.blockOffset + p.blockLength);
  } finally {
    await core.close();
  }
}

// A put op with a copy of `record`'s content.
export async function buildCopyOp(sess, path, record, opts = {}) {
  const blob = await copyBlob(sess, record);
  return { op: 'put', path, metadata: await _writeMeta(sess, path, opts), blob };
}

// Free the disk a blob took, when this Device wrote it (`pointer` is in `sess`'s own blob core). For
// bytes nothing points at any more, such as a published Draft's.
export async function clearBlob(sess, pointer) {
  const blobs = _blobsFor(sess);
  await blobs.core.ready();
  if (!pointer || pointer.core !== b4a.toString(blobs.core.key, 'hex')) return;
  await blobs.clear(pointer).catch(() => {});
}

// Build a put op storing small CONTENT inline (value) — control records (index.json, /.vault/*,
// bookmarks, drives.json). data may be a string, Buffer, or JSON-serialisable object.
export async function buildPutInlineOp(sess, path, data, opts = {}) {
  const bytes = b4a.isBuffer(data)
    ? data
    : b4a.from(typeof data === 'string' ? data : JSON.stringify(data));
  return {
    op: 'put',
    path,
    metadata: await _writeMeta(sess, path, opts),
    value: b4a.toString(bytes, 'base64'),
  };
}

// Convenience write+flush helpers.
export async function writeFile(sess, path, buf, opts = {}) {
  await sess.base.append(await buildPutBlobOp(sess, path, buf, opts));
  await sess.base.update();
}
export async function putInline(sess, path, data, opts = {}) {
  await sess.base.append(await buildPutInlineOp(sess, path, data, opts));
  await sess.base.update();
  // drive-keep.ts remembers what these say.
  if (path === '/index.json' || path.startsWith(INVITES_PREFIX)) events.emit('noted', sess.keyStr);
}
export async function deletePath(sess, path) {
  await sess.base.append({ op: 'del', path });
  await sess.base.update();
}

// Copy a local directory into the drive as blob puts, then one view update.
// `ignore` matches entry names at any depth ('.git', 'index.json'). Drive paths stay
// slash-separated; index.json is typically ignored so the create-time manifest is kept.
export async function importDirectory(sess, srcPath, { ignore = [], dstPath = '/' } = {}) {
  const ignoreSet = new Set(ignore);
  const ops = [];

  async function walk(absDir, destDir) {
    const entries = await nodefs.readdir(absDir, { withFileTypes: true });
    for (const entry of entries) {
      if (ignoreSet.has(entry.name)) continue;
      const fullSrc = path.join(absDir, entry.name);
      const fullDst = (destDir.endsWith('/') ? destDir : destDir + '/') + entry.name;
      if (entry.isDirectory()) {
        await walk(fullSrc, fullDst);
      } else if (entry.isFile()) {
        // Streamed from disk: a folder of films never fits in memory (ADR-0018).
        ops.push(await buildPutBlobOpFrom(sess, fullDst, createReadStream(fullSrc, { highWaterMark: 1024 * 1024 })));
      }
    }
  }

  await walk(srcPath, dstPath);
  for (const op of ops) await sess.base.append(op);
  if (ops.length) await sess.base.update();
  return ops.length;
}

// Copy every file under `fromPrefix` in one session to `toPrefix` in another (or the same one), as
// it is: an inline record stays inline, a blob's bytes are written again into `to`'s own blob core,
// so `to`'s readers never need the old core. Assets move this way when a Space is shared, or the
// Vault changes (shared/assets.mjs). `only(path)` picks some. Returns the paths copied, in `from`.
export async function copyFiles(from, fromPrefix, to, toPrefix, only = null) {
  const copied = [];
  for (const { path, record } of await listRecords(from, fromPrefix)) {
    if (!record || (only && !only(path))) continue;
    const dest = toPrefix + path.slice(fromPrefix.length);
    if (record.blob) {
      await to.base.append(await buildCopyOp(to, dest, record));
    } else {
      await to.base.append({
        op: 'put',
        path: dest,
        metadata: await _writeMeta(to, dest),
        blob: null,
        value: record.value || null,
      });
    }
    copied.push(path);
  }
  if (copied.length) await to.base.update();
  return copied;
}

// Read a path's raw content bytes (resolves inline value OR blob pointer). null if missing.
// `range` = { start, length } for partial reads (e.g. HTTP Range).
export async function readContent(sess, path: string, range?: ContentRange) {
  const node = await sess.drive.get(path);
  if (!node || !node.value) return null;
  return _content.readContent(node.value, { store: daemon.getCorestore(), range });
}

// Read + JSON.parse a control record. null if missing/invalid.
export async function readJson(sess, path) {
  const buf = await readContent(sess, path);
  if (!buf) return null;
  try {
    return JSON.parse(b4a.toString(buf));
  } catch {
    return null;
  }
}

// List records whose key is under `prefix` (recursive key-range scan of the Hyperbee view).
// Returns [{ path, record }] — resolve each record's bytes with resolveRecordContent(record).
export async function listRecords(sess, prefix) {
  const out = [];
  const opts = prefix === '/' ? {} : { gte: prefix, lt: prefix + '\xff' };
  for await (const node of sess.drive.createReadStream(opts)) {
    out.push({
      path: typeof node.key === 'string' ? node.key : b4a.toString(node.key),
      record: node.value,
    });
  }
  return out;
}

// The raw view record ({metadata, blob, value}) for stat/entry. null if missing.
export async function readRecord(sess, path) {
  const node = await sess.drive.get(path);
  return node ? node.value : null;
}

// On-disk byte length of a record's content without fetching blob bytes.
export function recordByteLength(record) {
  return _content.contentLength(record);
}

// True when the session's linearised view has no content yet (core length 0). Used to detect a
// stale/incompatible root drive (e.g. a pre-re-home Hyperdrive key opened as an Autobase).
export function viewEmpty(sess) {
  try {
    return (
      !sess ||
      !sess.base ||
      !sess.base.view ||
      !sess.base.view.core ||
      sess.base.view.core.length === 0
    );
  } catch {
    return true;
  }
}

// Resolve a record's content bytes (used when you already hold the record). `range` optional.
export function resolveRecordContent(record, range?: ContentRange) {
  return _content.readContent(record, { store: daemon.getCorestore(), range });
}

// How long a streamed read waits for one missing block from the swarm before it gives up.
export const STREAM_BLOCK_TIMEOUT_MS = 30_000;

// A record's content as a stream, `start`/`end` byte offsets (end inclusive), for serving a file
// without holding it in memory (fs-core openContentStream). Break out of it or destroy() it to stop.
export function openRecordStream(record, range: { start?: number; end?: number } = {}) {
  return _content.openContentStream(record, {
    store: daemon.getCorestore(),
    start: range.start,
    end: range.end,
    timeout: STREAM_BLOCK_TIMEOUT_MS,
  });
}

// True when `dirPath` has children in the linearized view (i.e. it is a directory). See fs-core.
export function dirHasChildren(sess, dirPath) {
  return viewDirHasChildren(sess.drive, dirPath);
}

// Invite management
// =
// An invite link names one drive and a random token (shared/drive-invites.mjs). The drive keeps the
// token's SHA-256 as an inline record, so every Device that writes the drive can check it, it
// survives a restart, and the owner can cancel it.

export const inviteIdFor = (token) => createHash('sha256').update(String(token)).digest('hex');

// A new link's token for `sess` (which this Device must write). The record syncs to the drive's peers.
export async function createInvite(
  sess,
  { multiUse = false, days, note }: { multiUse?: boolean; days?: number; note?: string } = {}
) {
  // A Family-only drive syncs with no one outside its family, so a link would let no one in
  // (ADR-0054 §2). Add them to the Space instead.
  if (familyGate.gate.isFamily(sess.keyStr))
    throw new Error('This drive is family only. Add them to the Space to let them in');
  const token = randomBytes(16).toString('hex');
  const rec = makeInvite({ multiUse, days, note, by: b4a.toString(sess.base.local.key, 'hex') });
  await putInline(sess, invitePath(inviteIdFor(token)), b4a.from(JSON.stringify(rec)));
  return token;
}

// The drive's open links: [{ id, createdAt, expiresAt, multiUse, note? }].
export async function listInvites(sess) {
  const out = [];
  for (const { path: p } of await listRecords(sess, INVITES_PREFIX)) {
    out.push({ path: p, value: await readJson(sess, p) });
  }
  return openInvites(out);
}

export async function cancelInvite(sess, id) {
  await deletePath(sess, invitePath(id));
}

// A writer request that came with a token: add the writer when the token is one of the drive's open
// links and this Device can write the drive. Returns true when it did.
async function _redeemInvite(keyStr, { writerKey, profileUrl, invite }) {
  const sess = sessions[keyStr];
  if (!sess?.writable || !isInviteToken(invite) || !/^[0-9a-f]{64}$/.test(String(writerKey)))
    return false;
  const p = invitePath(inviteIdFor(invite));
  const rec = await readJson(sess, p).catch(() => null);
  if (!inviteUsable(rec)) return false;
  await sess.base.append({ addWriter: writerKey, profileUrl: profileUrl || null });
  if (!rec.multiUse) await sess.base.append({ op: 'del', path: p });
  await sess.base.update();
  await setCollaborative(sess, true).catch(() => {});
  removePendingRequest(keyStr, writerKey);
  logger.info('Added a writer from an invite link', { key: keyStr, writerKey });
  events.emit('writer-added', { key: keyStr, writerKey, profileUrl: profileUrl || null });
  return true;
}

// Request management
// =

export function addPendingRequest(bootstrapKey, { writerKey, profileUrl }) {
  if (!pendingRequests[bootstrapKey]) pendingRequests[bootstrapKey] = [];
  const existing = pendingRequests[bootstrapKey].find((r) => r.writerKey === writerKey);
  if (existing) return;
  pendingRequests[bootstrapKey].push({
    writerKey,
    profileUrl,
    requestedAt: new Date().toISOString(),
  });
  logger.debug('Pending writer request', { bootstrapKey, writerKey });
}

export function listPendingRequests(bootstrapKey) {
  return pendingRequests[bootstrapKey] || [];
}

// Every drive's waiting requests that this Device can answer (it writes the drive), for the home
// page: [{ drive, writerKey, profileUrl, requestedAt }].
export function allPendingRequests() {
  const out = [];
  for (const [drive, list] of Object.entries(pendingRequests)) {
    if (!list?.length || !sessions[drive]?.writable) continue;
    for (const r of list) out.push({ drive, ...r });
  }
  return out;
}

export function removePendingRequest(bootstrapKey, writerKey) {
  if (!pendingRequests[bootstrapKey]) return;
  pendingRequests[bootstrapKey] = pendingRequests[bootstrapKey].filter(
    (r) => r.writerKey !== writerKey
  );
  events.emit('request-resolved', { key: bootstrapKey, writerKey });
}

// Send a writer-access request to the drive's peers (owner + existing writers) over the
// swarm. pendingRequests is per-process, so without this the owner never learns a remote
// peer wants access. The request is remembered and re-sent to any peer that connects until
// we actually become a writer, so it survives a not-yet-connected owner.
/**
 * @param {string} bootstrapKey
 * @param {{ writerKey: string, profileUrl?: string | null, invite?: string | null }} req
 */
export function requestWriterAccess(bootstrapKey, { writerKey, profileUrl, invite = null }) {
  outgoingRequests[bootstrapKey] = {
    writerKey,
    profileUrl: profileUrl || null,
    ...(isInviteToken(invite) ? { invite } : {}),
  };
  const peers = controlChannels[bootstrapKey];
  if (peers) for (const peerId of peers.keys()) _sendOutgoingTo(bootstrapKey, peerId);
}

// internal
// =

function _makeSession(keyStr, base, topic = null) {
  return {
    topic, // its swarm topic (a PeerDiscoverySession), given back when an idle drive closes
    lookupOnly: false, // joined without announcing, for good (a stranger's Profile Drive)
    key: base.key,
    keyStr,
    discoveryKey: base.discoveryKey,
    url: `hyper://${keyStr}/`,
    // Live, not a copy: a Device added as a writer after the load (a Device that just paired into
    // the Vault) turns writable without reloading the drive.
    get writable() {
      return !!base.writable;
    },
    base,
    // Locked by default: a drive does NOT accept writer-access requests unless `collaborative`
    // is true (from its index.json). A drive can be unlocked later without changing its URL —
    // the ADR-0010 property. This is a POLICY lock (the owner is always the gate on addWriter),
    // not a cryptographic one. Set on create/load; toggled via setCollaborative().
    collaborative: false,
    _lastUsed: Date.now(),

    get drive() {
      return base.view;
    },
  };
}

// While hosting is paused (battery saver, hosting-pause.ts), an open drive this computer can't write
// stays joined as a client only: it keeps in step with the drive but stops hosting it for peers.
let hostingPaused = false;

export async function setHostingPaused(paused: boolean) {
  if (paused === hostingPaused) return;
  hostingPaused = paused;
  for (const sess of Object.values(sessions) as any[]) {
    if (sess.lookupOnly || sess.writable || typeof sess.topic?.refresh !== 'function') continue;
    await sess.topic.refresh({ client: true, server: !paused }).catch(() => {});
  }
}

function _joinSwarm(base, { lookupOnly = false } = {}) {
  const swarm = daemon.getSwarm();
  if (!swarm) return null;
  const discKeyStr = b4a.toString(base.discoveryKey, 'hex');
  // Use store-level replication — swarm connection handler in daemon.js already calls store.replicate(conn)
  // so just join the discovery key for the autobase
  // Paused hosting (battery saver) joins a drive this computer can't write without announcing it.
  const serve = !lookupOnly && !(hostingPaused && !base.writable);
  const topic = swarm.join(base.discoveryKey, serve ? undefined : { server: false, client: true });

  // Open the writer-request control channel on this base's peers (existing + future).
  const keyStr = b4a.toString(base.key, 'hex');
  _ensureControlSwarmListener();
  for (const conn of swarm.connections) _openControlChannel(conn, keyStr);

  logger.debug('Joined swarm for collaborative drive', { discoveryKey: discKeyStr });
  return topic;
}

// Start receiving writer-requests for a (now-collaborative) drive: open the control channel on
// existing connections. Future connections are handled by the swarm 'connection' listener, which
// re-checks sess.collaborative via _openControlChannel's guard.
function _enableWriterRequests(keyStr) {
  const swarm = daemon.getSwarm();
  if (!swarm) return;
  _ensureControlSwarmListener();
  for (const conn of swarm.connections) _openControlChannel(conn, keyStr);
}

// The accepts-writers flag from a drive's index.json (default false = locked / single-writer).
async function _readCollaborativeFlag(sess) {
  const manifest = await readJson(sess, '/index.json');
  return !!(manifest && manifest.collaborative);
}

// Lock/unlock a drive for collaboration (persists `collaborative` into index.json). Unlocking
// starts accepting writer-requests immediately; the URL never changes (ADR-0010). Requires a
// writable session. Returns the new flag.
export async function setCollaborative(sess, collaborative) {
  collaborative = !!collaborative;
  sess.collaborative = collaborative;
  const manifest = (await readJson(sess, '/index.json')) || {};
  if (!!manifest.collaborative !== collaborative) {
    manifest.collaborative = collaborative;
    await putInline(sess, '/index.json', JSON.stringify(manifest, null, 2));
  }
  if (collaborative) _enableWriterRequests(sess.keyStr);
  logger.info('Set drive collaborative flag', { key: sess.keyStr, collaborative });
  return collaborative;
}

// Writer-request control channel
// =
// A lightweight Protomux channel layered onto the same swarm connections used for
// replication (the corestore replication mux — same pattern as peersockets). It carries
// out-of-band control messages that can't go through the autobase oplog because the
// requester isn't a writer yet. Today: 'writer-request'. Approval flows back through the
// oplog (addWriter) and replicates normally, so only the request direction needs this.

const CONTROL_PROTOCOL = 'nomad/autobase-control';

// bootstrapKey (hex) -> Map(peerId hex -> { channel, msg })
const controlChannels = {};
// bootstrapKey (hex) -> outgoing writer request to (re)send until we become a writer
const outgoingRequests = {};
let controlSwarmListenerInstalled = false;

function _ensureControlSwarmListener() {
  if (controlSwarmListenerInstalled) return;
  const swarm = daemon.getSwarm();
  if (!swarm) return;
  controlSwarmListenerInstalled = true;
  swarm.on('connection', (conn) => {
    // Open a control channel for every collaborative drive we currently have loaded.
    for (const keyStr of Object.keys(sessions)) _openControlChannel(conn, keyStr);
  });
}

function _openControlChannel(conn, keyStr) {
  // A locked (non-collaborative) drive never opens the writer-request channel, so it neither
  // receives nor surfaces "request access" from peers. Gating here covers both call paths
  // (the per-drive join loop and the swarm 'connection' handler).
  if (!sessions[keyStr] || !sessions[keyStr].collaborative) return;
  const peerId = conn.remotePublicKey ? b4a.toString(conn.remotePublicKey, 'hex') : null;
  if (!peerId) return;
  if (!controlChannels[keyStr]) controlChannels[keyStr] = new Map();
  if (controlChannels[keyStr].has(peerId)) return;

  let mux;
  try {
    mux = Protomux.from(conn);
  } catch {
    return;
  }

  const channel = mux.createChannel({
    protocol: CONTROL_PROTOCOL,
    id: b4a.from(keyStr, 'hex'),
    messages: [
      {
        encoding: c.buffer,
        onmessage(data) {
          let msg;
          try {
            msg = JSON.parse(b4a.toString(data));
          } catch {
            return;
          }
          if (msg && msg.type === 'writer-request' && msg.writerKey && isInviteToken(msg.invite)) {
            // With an invite link's token: add them at once when the link is open, else ask as usual.
            _redeemInvite(keyStr, msg)
              .catch(() => false)
              .then((done) => {
                if (done) return;
                addPendingRequest(keyStr, {
                  writerKey: msg.writerKey,
                  profileUrl: msg.profileUrl || null,
                });
                events.emit('request', {
                  key: keyStr,
                  writerKey: msg.writerKey,
                  profileUrl: msg.profileUrl || null,
                });
              });
          } else if (msg && msg.type === 'writer-request' && msg.writerKey) {
            addPendingRequest(keyStr, {
              writerKey: msg.writerKey,
              profileUrl: msg.profileUrl || null,
            });
            logger.info('Received writer request over network', {
              key: keyStr,
              writerKey: msg.writerKey,
            });
            events.emit('request', {
              key: keyStr,
              writerKey: msg.writerKey,
              profileUrl: msg.profileUrl || null,
            });
          }
        },
      },
    ],
    onopen() {
      _sendOutgoingTo(keyStr, peerId);
    },
    onclose() {
      const peers = controlChannels[keyStr];
      if (peers) peers.delete(peerId);
    },
  });
  if (!channel) return; // a channel for this {protocol,id} already exists on the mux

  controlChannels[keyStr].set(peerId, { channel, msg: channel.messages[0] });
  channel.open();
}

function _sendOutgoingTo(keyStr, peerId) {
  // Stop pestering peers once we're an actual writer (the approval already replicated).
  const sess = sessions[keyStr];
  if (sess?.base?.writable) {
    delete outgoingRequests[keyStr];
    return;
  }

  const req = outgoingRequests[keyStr];
  const entry = controlChannels[keyStr]?.get(peerId);
  if (!req || !entry?.msg) return;
  try {
    entry.msg.send(
      b4a.from(
        JSON.stringify({
          type: 'writer-request',
          writerKey: req.writerKey,
          profileUrl: req.profileUrl || null,
          ...(req.invite ? { invite: req.invite } : {}),
        })
      )
    );
  } catch {}
}
