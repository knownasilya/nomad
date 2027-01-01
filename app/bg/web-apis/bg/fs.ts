// nomad.fs — a unified filesystem API over BOTH drive backends (ADR-0010 Phase 2).
//
// This is a FACADE: it detects whether a hyper:// URL resolves to a single-writer Hyperdrive or
// a multi-writer Autobase collaborative drive, and delegates to the matching implementation
// (bg/hyperdrive.js or bg/autobase.js). Userland finally gets ONE backend-agnostic file API —
// the thing that used to break (a helper that assumed one backend) now just works.
//
// Delegations use `.call(this, ...)` so the sender/permission context is preserved. Reads use a
// try-both fallback for drives whose backend can't be detected locally (a remote drive never
// loaded) — the exact "try Hyperdrive, fall back to Autobase" dance this API exists to remove
// from userland (reader/explorer/editor/webterm).
//
// Collapsing to Autobase-only (deleting the dispatch entirely) is ADR-0010 Phase 3.

import hyperdriveAPI from './hyperdrive';
import autobaseAPI from './autobase';
import * as filesystem from '../../filesystem/index';
import * as drives from '../../hyper/drives';
import * as drafts from '../../hyper/drafts';
import * as autobases from '../../hyper/autobases';
import { streamBlobBlocks } from '../../../../shared/fs-core.mjs';
import * as spaceApps from '../../hyper/space-apps';
import { skipsDraft } from '../../../../shared/draft-rules.mjs';
import * as capabilities from '../../hyper/capabilities';
import { capCovers, isScoped } from '../../hyper/capability-rules.mjs';
import { PermissionsError } from 'beaker-error-constants';
import { parseDriveUrl } from '../../../lib/urls';
import { createFsRouter } from './fs-router';
import { createFsWriteGuard } from './fs-write-guard';
import { privateDrive } from './private-drive-access';
import * as permissionsUI from '../../ui/permissions';
import * as wcTrust from '../../wc-trust';
import * as personas from '../../ui/personas';
import emitStream from 'emit-stream';
import { createReadStream } from 'fs';
import { createUploads } from '../../lib/staged-uploads';

// The backend-routing decisions (alias canonicalisation, autobase-vs-hyperdrive detection, the
// no-wrong-backend-fallback gate) live in a pure, testable module. Here we just wire in the real
// Electron-coupled collaborators. See fs-router.js + tests/unit/fs-router.test.js.
const router = createFsRouter({
  hyperdriveAPI,
  autobaseAPI,
  isCollaborativeDrive: (url) => autobaseAPI.isCollaborativeDrive(url),
  isRootUrl: filesystem.isRootUrl,
  getDriveConfig: filesystem.getDriveConfig,
  fromURLToKey: drives.fromURLToKey,
  // Per-space `private` resolution, mirroring the protocol handler (bg/protocols/hyper.ts).
  spaceRootKeyForSender: async (ctx) => {
    if (!ctx?.sender?.id) return null;
    const spaceId = filesystem.getSpaceIdForWebContents(ctx.sender.id);
    const spaceUrl = spaceId ? filesystem.getSpaceRootDriveUrl(spaceId) : null;
    return spaceUrl ? drives.fromURLToKey(spaceUrl, true) : null;
  },
  parseDriveUrl,
  lookupCap: (host) => {
    const cap = capabilities.lookupCap(host);
    return cap ? { ...cap.target, picked: !!cap.picked } : undefined;
  },
});
// A capability URL (nomad.capabilities) gives read access to what it covers and hides the drive's
// key. Writes, writer management, Drafts and other whole-drive calls through one are refused: they
// would act on a drive the holder was only meant to read. `capOk` says what the call is:
//   false       never through a capability
//   'read'      a read of the path in the URL, which the capability must cover
//   'unscoped'  a read of the whole drive (watch, diff), only through a whole-drive capability
// Returns the capability's target, or null for any other URL. A capability the user picked
// (`picked`) is their grant for that item, so it also reaches their private drive.
function _capCheck(url, capOk) {
  if (!router.isCapUrl(url)) return null;
  if (!capOk) throw new Error('A capability URL can only be read: ' + url);
  const target = router.capTarget(url);
  if (!target) throw new Error('Capability does not exist');
  if (capOk === 'unscoped' && isScoped(target)) {
    throw new PermissionsError('This capability covers only part of a drive: ' + url);
  }
  let path = '/';
  try {
    path = parseDriveUrl(url).pathname || '/';
  } catch {
    /* the router refuses an unparseable url */
  }
  if (!capCovers(target, path)) {
    throw new PermissionsError('Outside what this capability covers: ' + url);
  }
  return target;
}
// What getInfo shows through a capability: the capability, never the drive's key or this Device's
// writer key.
function _capInfo(capUrl, info: any = {}) {
  const host = parseDriveUrl(capUrl).hostname;
  return {
    key: host,
    url: `hyper://${host}/`,
    writable: false,
    version: info.version,
    peers: info.peers,
    title: info.title || '',
    description: info.description || '',
    type: info.type || '',
    isCollaborative: !!info.isCollaborative,
  };
}
// Every call that reaches a drive passes the private-drive guard (private-drive-guard.ts) on the
// canonical url, so a page can't reach any Space's `hyper://private/` through either backend.
// `access` is 'read', 'write', or 'drive' (a call on the whole drive, never granted to a page).
async function _assertPrivate(ctx, canonicalUrl, access) {
  let key = canonicalUrl;
  let path = '/';
  try {
    const p = parseDriveUrl(canonicalUrl);
    key = p.hostname;
    path = p.pathname || '/';
  } catch {
    /* an unparseable url is not a private drive */
  }
  await privateDrive.assert(ctx, key, path, access);
}
async function _dispatch(ctx, url, access = 'drive', capOk: any = access === 'read' && 'read') {
  const cap = _capCheck(url, capOk);
  const d = await router.dispatch(ctx, url);
  if (!cap?.picked) await _assertPrivate(ctx, d.url, access);
  return d;
}
async function _read(ctx, method, url, rest) {
  const cap = _capCheck(url, 'read');
  if (!cap?.picked) await _assertPrivate(ctx, await router.canonical(ctx, url), 'read');
  return router.read(ctx, method, url, rest);
}
// For the methods that hand a url straight to the Autobase backend.
async function _assertDrive(ctx, url) {
  _capCheck(url, false);
  await _assertPrivate(ctx, await router.canonical(ctx, url), 'drive');
}

// Cross-drive write / writer-management gate for Autobase drives (see fs-write-guard.ts). The
// Hyperdrive backend already self-gates in hyperdrive.ts's assertWritePermission, so these are a
// no-op whenever the target isn't an Autobase drive.
const writeGuard = createFsWriteGuard({
  isWcTrusted: (sender) => wcTrust.isWcTrusted(sender),
  senderDriveKey: async (sender) => {
    try {
      return await drives.fromURLToKey(sender.getURL(), true);
    } catch {
      return null;
    }
  },
  getTitle: async (baseKey) => {
    try {
      const info = await drives.getDriveInfo(baseKey);
      return info?.title || '';
    } catch {
      return '';
    }
  },
  requestPermission: (permId, sender, opts) => permissionsUI.requestPermission(permId, sender, opts),
  queryPermission: (permId, sender) => permissionsUI.queryPermission(permId, sender),
});

async function _assertWrite(ctx, url) {
  const { isAutobase, baseKey } = await _baseInfo(ctx, url, 'write');
  if (isAutobase) await writeGuard.assertWrite(ctx, baseKey);
}
async function _assertManage(ctx, url) {
  const { isAutobase, baseKey } = await _baseInfo(ctx, url);
  if (isAutobase) await writeGuard.assertManage(ctx, baseKey);
}

// --- Draft Mode routing (ADR-0012) ------------------------------------------
// Writes to an Autobase Drive stage into the Vault-hosted Draft while that Drive's Draft Mode is on
// (or `{ draft:true }` is passed). Content reads merge the Draft over the base ONLY when `{ draft:true }`
// (preview) — default reads stay published, so the serve path and peers never see staged content.

const _opts = (opts) => (typeof opts === 'string' ? { encoding: opts } : opts || {});

// Encode merged bytes to match the backend's get() contract (autobase.get).
function _encode(buf, opts: any) {
  if (buf == null) return null;
  if (opts.encoding === 'binary') return buf;
  if (opts.encoding === 'base64') return buf.toString('base64');
  if (opts.encoding === 'hex') return buf.toString('hex');
  if (opts.encoding === 'json') {
    try {
      return JSON.parse(buf.toString());
    } catch {
      return null;
    }
  }
  return buf.toString();
}

// Mirror autobase's _toBuffer so staged bytes match what put() would have written.
function _toBuffer(data, opts: any) {
  if (Buffer.isBuffer(data)) return data;
  if (typeof data === 'string') {
    if (opts.encoding === 'base64') return Buffer.from(data, 'base64');
    if (opts.encoding === 'hex') return Buffer.from(data, 'hex');
    if (opts.encoding === 'binary') return Buffer.from(data, 'binary');
    return Buffer.from(data, 'utf8');
  }
  if (data && typeof data === 'object') return Buffer.from(JSON.stringify(data), 'utf8');
  return Buffer.from(String(data), 'utf8');
}

// A 'readable' RPC sends a page only the 'data' chunks of a stream, as [event, payload]. A backend
// returns a plain EventEmitter, so wrap it: then its 'changed' events reach the page, and closing
// the page's stream stops the backend's listener.
function _toEventStream(emitter) {
  const stream: any = emitStream(emitter);
  stream.close = () => {
    emitter.close?.();
    stream.destroy?.();
  };
  return stream;
}

// Canonicalise the url and split it into { baseKey, path } for the drafts module.
async function _baseInfo(ctx, url, access = 'drive') {
  const { api, url: u, isAutobase } = await _dispatch(ctx, url, access);
  let baseKey = u;
  let path = '/';
  try {
    const p = parseDriveUrl(u);
    baseKey = p.hostname;
    // The file's own path, as the backend keeps it (autobase.ts _normalizeFilepath): `/a b.png`,
    // not `/a%20b.png`, so a staged file publishes under its real name.
    path = p.pathname || '/';
    try {
      path = decodeURIComponent(path);
    } catch {
      /* a stray % stays as it is */
    }
  } catch {
    /* keep fallbacks */
  }
  return { api, url: u, isAutobase, baseKey, path };
}

// Only an Autobase Drive has a Draft. `{ draft:false }` writes live; `{ draft:true }` stages; with
// neither, the Drive's own Draft Mode decides, except for the paths the user set to skip it (#292).
const _needsApproval = (baseKey) => spaceApps.needsApproval(baseKey).catch(() => false);

async function _wantsDraft(isAutobase, baseKey, o, path = '') {
  if (!isAutobase || o.draft === false) return false;
  if (o.draft === true) return true;
  if (!(await drafts.getMode(baseKey))) return false;
  return !(path && skipsDraft(path, await drafts.getLivePaths(baseKey)));
}

// Whether a write to `url` with these opts stages into the Draft rather than going live. The AI's
// drive tools ask this so they read back what they wrote (bg/ai.ts executeTool).
export async function writeStagesInDraft(ctx, url, opts = {}) {
  const { isAutobase, baseKey, path } = await _baseInfo(ctx, url, 'read');
  return _wantsDraft(isAutobase, baseKey, _opts(opts), path);
}

// Stage a write instead of dispatching, when the Drive is in Draft Mode. Returns { staged } and, when
// not staged, the resolved { api, u } so the caller can dispatch without re-canonicalising.
async function _stageWrite(ctx, url, kind, data, opts) {
  const o = _opts(opts);
  const { api, url: u, isAutobase, baseKey, path } = await _baseInfo(ctx, url, 'write');
  if (!(await _wantsDraft(isAutobase, baseKey, o, path))) return { staged: false, api, u };
  if (kind === 'del') await drafts.stageDel(baseKey, path);
  else await drafts.stagePut(baseKey, path, _toBuffer(data, o), { executable: o.executable });
  return { staged: true, api, u };
}

// Merge a content read over the base when `{ draft:true }` is passed OR the target Drive is being
// previewed (so a drive app rendered in a previewing tab reads its OWN merged content at runtime, not
// just the files the serve path hands it). `{ draft:false }` opts out explicitly — the editor/explorer
// pass it when their Draft Mode is off so a Drive's preview flag can't leak into their published view.
async function _readMerged(ctx, url, opts) {
  const o = _opts(opts);
  // A capability reads the published Drive only: the Draft is the user's own, unpublished.
  if (o.draft === false || router.isCapUrl(url)) return { handled: false, value: null };
  if (o.draft !== true && !drafts.anyPreview()) return { handled: false, value: null };
  const { isAutobase, baseKey, path } = await _baseInfo(ctx, url, 'read');
  if (!isAutobase) return { handled: false, value: null };
  if (o.draft !== true && !drafts.isPreview(baseKey)) return { handled: false, value: null };
  const buf = await drafts.readMerged(baseKey, path);
  return { handled: true, value: _encode(buf, o) };
}

// A File or Blob too big for one message, which a page's writeFile/put sends in pieces (fg/fs.ts). Each is
// checked as it begins, so a page doesn't send a film to a drive it can't write, and written as a
// stream when its last piece is in (ADR-0018).
const uploads = createUploads<{ url: string; opts: any }>('nomad-fs-uploads');

// For the hyper:// handler serving a capability URL: the published file as { size, stream(start, end) }
// (end inclusive), or null when there's none, or its drive's kind isn't known here yet.
export async function openPublished(ctx, url) {
  const { url: u, isAutobase } = await _dispatch(ctx, url, 'read');
  const { hostname, pathname, version } = parseDriveUrl(u);
  const path = decodeURIComponent(pathname || '/');
  const timeout = autobases.STREAM_BLOCK_TIMEOUT_MS;
  if (isAutobase) {
    const sess = await autobases.getOrLoadCollaborativeDrive(hostname);
    const record = sess && (await autobases.readRecord(sess, path));
    if (!record) return null;
    return {
      size: autobases.recordByteLength(record),
      stream: (start, end) => autobases.openRecordStream(record, { start, end }),
    };
  }
  if (!router.backendKnown(u, false)) return null;
  const { checkoutFS } = await drives.getDriveCheckout(await drives.getOrLoadDrive(hostname), version);
  const entry = await checkoutFS.drive.entry(path);
  const blob = entry?.value?.blob;
  if (!blob) return null;
  const blobs = await checkoutFS.drive.getBlobs();
  return {
    size: blob.byteLength,
    stream: async (start, end) => streamBlobBlocks(blobs.core.session(), blob, { start, end, timeout }),
  };
}

const fsAPI = {
  async getInfo(url, opts = {}) {
    const { api, url: u } = await _dispatch(this, url, 'drive', 'read');
    const info = await api.getInfo.call(this, u, opts);
    return router.isCapUrl(url) ? _capInfo(url, info) : info;
  },

  // --- Read ---
  async entry(url, opts = {}) {
    return _read(this, 'entry', url, [opts]);
  },
  async stat(url, opts = {}) {
    // `{ draft:true }` stats the Draft over the published drive, as readFile and readdir read it.
    const o = _opts(opts);
    if (o.draft !== true || router.isCapUrl(url)) return _read(this, 'stat', url, [opts]);
    const { isAutobase, baseKey, path } = await _baseInfo(this, url, 'read');
    if (!isAutobase) return _read(this, 'stat', url, [opts]);
    const staged = await drafts.statMerged(baseKey, path);
    if (staged === 'deleted') throw new Error('File not found: ' + url);
    if (staged) return staged;
    try {
      return await _read(this, 'stat', url, [opts]);
    } catch (err) {
      const dir = await drafts.statMerged(baseKey, path, { baseFound: false });
      if (dir && dir !== 'deleted') return dir;
      throw err;
    }
  },
  async get(url, opts = {}) {
    const m = await _readMerged(this, url, opts);
    if (m.handled) return m.value;
    return _read(this, 'get', url, [opts]);
  },
  async readFile(url, opts = {}) {
    const m = await _readMerged(this, url, opts);
    if (m.handled) return m.value;
    return _read(this, 'readFile', url, [opts]);
  },
  async list(url, opts = {}) {
    const base = await _read(this, 'list', url, [opts]);
    const o = _opts(opts);
    if (router.isCapUrl(url) || o.draft === false || (o.draft !== true && !drafts.anyPreview()))
      return base;
    const { isAutobase, baseKey, path } = await _baseInfo(this, url, 'read');
    if (!isAutobase || (o.draft !== true && !drafts.isPreview(baseKey))) return base;
    return drafts.mergeList(baseKey, path, base);
  },
  async readdir(url, opts = {}) {
    const base = await _read(this, 'readdir', url, [opts]);
    const o = _opts(opts);
    if (router.isCapUrl(url) || o.draft === false || (o.draft !== true && !drafts.anyPreview()))
      return base;
    const { isAutobase, baseKey, path } = await _baseInfo(this, url, 'read');
    if (!isAutobase || (o.draft !== true && !drafts.isPreview(baseKey))) return base;
    const { removed, put } = await drafts.dirOverlay(baseKey, path);
    if (!removed.size && !put.size) return base;
    const includeStats = !!o.includeStats;
    const seen = new Set();
    const out: any[] = [];
    for (const item of base) {
      const name = includeStats ? item.name : item;
      if (removed.has(name)) continue;
      seen.add(name);
      out.push(item);
    }
    for (const [name, meta] of put) {
      if (seen.has(name)) continue;
      out.push(includeStats ? { name, stat: (meta as any).stat } : name);
    }
    return out;
  },
  async diff(url, other, opts = {}) {
    const { api, url: u } = await _dispatch(this, url, 'drive', 'unscoped');
    return api.diff.call(this, u, other, opts);
  },

  // --- Write (require a writable drive; no fallback — the backend is known) ---
  // In Draft Mode these stage into the Vault-hosted Draft instead of appending to the base Drive.
  // Every method here starts by asserting cross-drive write permission (fs-write-guard.ts) — a
  // no-op for same-origin writes and for the Hyperdrive backend, which self-gates in hyperdrive.ts.
  async put(url, data, opts = {}) {
    await _assertWrite(this, url);
    const s = await _stageWrite(this, url, 'put', data, opts);
    if (s.staged) return undefined;
    return s.api.put.call(this, s.u, data, opts);
  },
  async writeFile(url, data, opts = {}) {
    await _assertWrite(this, url);
    const s = await _stageWrite(this, url, 'put', data, opts);
    if (s.staged) return undefined;
    return s.api.writeFile.call(this, s.u, data, opts);
  },
  async beginUpload(url, size, opts = {}) {
    await _assertWrite(this, url);
    const o = _opts(opts);
    const { api, url: u, isAutobase, baseKey, path } = await _baseInfo(this, url, 'write');
    if (o.inline) throw new Error('inline files are limited to 4 KB');
    if (!(await _wantsDraft(isAutobase, baseKey, o, path))) await api.checkPut.call(this, u, size);
    return uploads.begin(this, size, { url, opts: o });
  },
  async uploadPiece(id, start, data) {
    return uploads.piece(this, id, { start, data });
  },
  async finishUpload(id) {
    return uploads.finish(this, id, async ({ file, bytes, extra: { url, opts } }) => {
      await _assertWrite(this, url);
      const { api, url: u, isAutobase, baseKey, path } = await _baseInfo(this, url, 'write');
      const chunks = createReadStream(file, { highWaterMark: 1024 * 1024 });
      if (await _wantsDraft(isAutobase, baseKey, opts, path))
        await drafts.stagePutFrom(baseKey, path, chunks, bytes, { executable: opts.executable });
      else await api.putFrom.call(this, u, chunks, bytes, opts);
    });
  },
  async abortUpload(id) {
    return uploads.abort(this, id);
  },
  async del(url, opts = {}) {
    await _assertWrite(this, url);
    const s = await _stageWrite(this, url, 'del', null, opts);
    if (s.staged) return undefined;
    return s.api.del.call(this, s.u, opts);
  },
  async unlink(url, opts = {}) {
    await _assertWrite(this, url);
    const s = await _stageWrite(this, url, 'del', null, opts);
    if (s.staged) return undefined;
    return s.api.unlink.call(this, s.u, opts);
  },
  async mkdir(url, opts = {}) {
    await _assertWrite(this, url);
    const { api, url: u } = await _dispatch(this, url, 'write');
    return api.mkdir.call(this, u, opts);
  },
  async rmdir(url, opts = {}) {
    await _assertWrite(this, url);
    const { api, url: u } = await _dispatch(this, url, 'write');
    return api.rmdir.call(this, u, opts);
  },
  async updateMetadata(url, metadata, opts = {}) {
    await _assertWrite(this, url);
    const { api, url: u } = await _dispatch(this, url, 'write');
    return api.updateMetadata.call(this, u, metadata, opts);
  },
  async deleteMetadata(url, keys, opts = {}) {
    await _assertWrite(this, url);
    const { api, url: u } = await _dispatch(this, url, 'write');
    return api.deleteMetadata.call(this, u, keys, opts);
  },
  async symlink(url, target, opts = {}) {
    await _assertWrite(this, url);
    const { api, url: u } = await _dispatch(this, url, 'write');
    return api.symlink.call(this, u, target, opts);
  },

  // Bulk filesystem import/export. (Delegates to the Hyperdrive impl; Autobase-target import is a
  // known gap tracked for the backend-unification pass.)
  async importFromFilesystem(opts) {
    return hyperdriveAPI.importFromFilesystem.call(this, opts);
  },
  async exportToFilesystem(opts) {
    return hyperdriveAPI.exportToFilesystem.call(this, opts);
  },
  async exportToDrive(opts) {
    return hyperdriveAPI.exportToDrive.call(this, opts);
  },

  // copy/rename are implemented backend-agnostically (read + write) so they work within and
  // ACROSS backends and don't depend on each backend's differing copy() signature.
  // `{ draft }` passes through, so a copy or rename in a Draft reads and stages there.
  async copy(srcUrl, dstUrl, opts = {}) {
    const o = _opts(opts);
    const draft = typeof o.draft === 'boolean' ? { draft: o.draft } : {};
    const buf = await fsAPI.get.call(this, srcUrl, { ...draft, encoding: 'binary' });
    if (buf == null) throw new Error('Source not found: ' + srcUrl);
    return fsAPI.put.call(this, dstUrl, buf, { ...draft, encoding: 'binary' });
  },
  async rename(srcUrl, dstUrl, opts = {}) {
    await fsAPI.copy.call(this, srcUrl, dstUrl, opts);
    return fsAPI.del.call(this, srcUrl, opts);
  },

  // --- Change notifications ('readable' — return the backend's emitter) ---
  async watch(url, pathPattern) {
    const { api, url: u } = await _dispatch(this, url, 'drive', 'unscoped');
    return _toEventStream(await api.watch.call(this, u, pathPattern));
  },

  // --- Drive lifecycle ---
  // New drives are Autobase-from-birth (ADR-0010): a drive can gain writers without changing URL.
  async createDrive(opts = {}) {
    return autobaseAPI.createCollaborativeDrive.call(this, opts);
  },
  async createCollaborativeDrive(opts = {}) {
    return autobaseAPI.createCollaborativeDrive.call(this, opts);
  },
  async forkDrive(url, opts = {}) {
    const { api, url: u } = await _dispatch(this, url);
    return api.forkDrive.call(this, u, opts);
  },
  async loadDrive(url) {
    await _assertDrive(this, url);
    return autobaseAPI.loadDrive.call(this, url);
  },
  async configure(url, settings, opts = {}) {
    await _assertWrite(this, url);
    const { api, url: u } = await _dispatch(this, url);
    return api.configure.call(this, u, settings, opts);
  },
  async isCollaborativeDrive(url) {
    await _assertDrive(this, url);
    return autobaseAPI.isCollaborativeDrive.call(this, url);
  },

  // query accepts either a url-first form fs.query(url, opts) or the legacy hyperdrive object
  // form fs.query({ drive, path, ... }) so migrated call sites keep working.
  async query(urlOrOpts, opts = {}) {
    if (urlOrOpts && typeof urlOrOpts === 'object') {
      // A glob over a drive is a drive-wide read: check every drive before the backend opens it.
      const targets = [].concat(urlOrOpts.drive || []);
      for (const d of targets) if (typeof d === 'string') await _assertDrive(this, d);
      return hyperdriveAPI.query.call(this, urlOrOpts);
    }
    return _read(this, 'list', urlOrOpts, [opts]);
  },

  // --- Collaborative-drive writer management (Autobase only) ---
  // createInvite/approveRequest/denyRequest/removeWriter change who can write to the drive, so they
  // require the same cross-drive permission as a content write (fs-write-guard.ts). claimInvite and
  // requestAccess only enqueue a request the drive owner separately approves, so they stay ambient.
  async createInvite(url, opts = {}) {
    await _assertManage(this, url);
    await personas.confirmProfileWriter(this.sender, url, null);
    return autobaseAPI.createInvite.call(this, url, opts);
  },
  async claimInvite(inviteUrl, opts = {}) {
    return autobaseAPI.claimInvite.call(this, inviteUrl, opts);
  },
  async requestAccess(url, opts = {}) {
    await _assertDrive(this, url);
    return autobaseAPI.requestAccess.call(this, url, opts);
  },
  async listRequests(url) {
    await _assertDrive(this, url);
    return autobaseAPI.listRequests.call(this, url);
  },
  async watchRequests(url) {
    await _assertDrive(this, url);
    return _toEventStream(await autobaseAPI.watchRequests.call(this, url));
  },
  async approveRequest(url, writerKey, opts = {}) {
    await _assertManage(this, url);
    await personas.confirmProfileWriter(this.sender, url, writerKey);
    return autobaseAPI.approveRequest.call(this, url, writerKey, opts);
  },
  async denyRequest(url, writerKey) {
    await _assertManage(this, url);
    return autobaseAPI.denyRequest.call(this, url, writerKey);
  },
  async removeWriter(url, writerKey) {
    await _assertManage(this, url);
    return autobaseAPI.removeWriter.call(this, url, writerKey);
  },
  async listWriters(url) {
    await _assertDrive(this, url);
    return autobaseAPI.listWriters.call(this, url);
  },

  // --- Draft Mode (ADR-0012) — device-private staging hosted in the Vault ---
  async beginDraft(url) {
    const { baseKey } = await _baseInfo(this, url);
    return drafts.beginDraft(baseKey);
  },
  async endDraft(url) {
    const { baseKey } = await _baseInfo(this, url);
    return drafts.endDraft(baseKey);
  },
  // { mode, changes: [{ path, op, conflict }] } — drives the toggle state + "N unpublished" badge.
  async draftStatus(url) {
    const { baseKey, isAutobase } = await _baseInfo(this, url);
    if (!isAutobase) return { mode: false, changes: [] };
    const [mode, changes] = await Promise.all([
      drafts.getMode(baseKey),
      drafts.listDraft(baseKey),
    ]);
    // `approval`: this person's changes to this app of a shared Space are sent for approval rather
    // than published (#302); a trusted page's Publish then sends them.
    const approval = await _needsApproval(baseKey);
    return approval ? { mode, changes, approval } : { mode, changes };
  },
  // opts: { paths?: string[], force?: boolean } → { published, conflicts }. This is the point where
  // staged Draft content actually lands in the shared Autobase log, so it needs the same cross-drive
  // write permission as put/del — the other Draft lifecycle methods stay ambient (device-private).
  async publishDraft(url, opts: any = {}) {
    await _assertWrite(this, url);
    const { baseKey } = await _baseInfo(this, url);
    // An app whose owner wants this person's changes approved: Nomad's own pages (the editor, the
    // explorer, the location bar's Draft menu) send the Draft for approval instead (#302). A site
    // can't send one for the user.
    if (await _needsApproval(baseKey)) {
      if (!this?.sender || !wcTrust.isWcTrusted(this.sender))
        throw new Error('Changes to this drive need approval. Send them from the editor or the Draft menu');
      const proposal = await spaceApps.propose(baseKey, { note: opts?.note || '' });
      return { published: [], conflicts: [], proposal };
    }
    return drafts.publish(baseKey, opts);
  },
  // opts: { paths?: string[] } → { discarded }.
  async discardDraft(url, opts = {}) {
    const { baseKey } = await _baseInfo(this, url);
    return drafts.discard(baseKey, opts);
  },
  // Toggle rendering the merged Draft for a Drive (local preview only — never replicated). Keyed by
  // Drive key; the browser-chrome toggle goes through bg/ui/tabs, this is the url-first entry point.
  async setDraftPreview(url, on) {
    const { baseKey } = await _baseInfo(this, url);
    drafts.setPreview(baseKey, !!on);
    return { on: !!on };
  },
  // 'readable' — emits 'changed' when this Drive's Draft mutates (stage/publish/discard/mode).
  async watchDraft(url) {
    const { EventEmitter } = await import('events');
    const emitter: any = new EventEmitter();
    const { baseKey } = await _baseInfo(this, url);
    const onChanged = (e) => {
      if (e && e.baseKey === baseKey) emitter.emit('changed', {});
    };
    drafts.events.on('changed', onChanged);
    emitter.close = () => drafts.events.removeListener('changed', onChanged);
    return _toEventStream(emitter);
  },
};

export default fsAPI;
