import emitStream from 'emit-stream';
import EventEmitter from 'events';
import b4a from 'b4a';
import { parseDriveUrl } from '../../lib/urls';
import { wait } from '../../lib/functions';
import * as logLib from '../logger';
const baseLogger = logLib.get();
const logger = baseLogger.child({ category: 'hyper', subcategory: 'drives' });

// dbs
import * as archivesDb from '../dbs/archives';
import type { LibraryArchiveMeta } from '../dbs/archives';
import * as hyperDnsDb from '../dbs/dat-dns';

// hyperdrive modules
import * as daemon from './daemon';
import type { DriveSession } from './daemon';
import * as driveAssets from './assets';
import * as hyperDns from './dns';
import * as autobases from './autobases';

// fs modules
import * as filesystem from '../filesystem/index';

// constants
import { HYPERDRIVE_HASH_REGEX } from '../../lib/const';
import { InvalidURLError, TimeoutError } from 'beaker-error-constants';

export type { DriveSession };

/** What `getDriveInfo` gives: the cached metadata plus what the live drive says. */
export interface DriveInfo extends Partial<LibraryArchiveMeta> {
  key: string;
  url: string;
  title: string;
  description: string;
  discoveryKey?: Buffer;
  links?: Record<string, any>;
  manifest?: Record<string, any>;
  version?: number;
  peers?: number;
}

export interface DriveMetaUpdate {
  updateMTime?: boolean;
  /** Wait for the favicon and other assets instead of refreshing them in the background. */
  updateAssets?: boolean;
}

// globals
var driveLoadPromises: Record<string, Promise<DriveSession>> = {}; // key -> promise
var drivesEvents = new EventEmitter();

// exported API
export const on = drivesEvents.on.bind(drivesEvents);
export const addListener = drivesEvents.addListener.bind(drivesEvents);
export const removeListener = drivesEvents.removeListener.bind(drivesEvents);

export async function setup(opts?: unknown) {
  await daemon.setup();
  logger.info('Initialized hyper stack');
}

/**
 * Ensure the given drive keys are being announced on the swarm AND fully mirrored.
 * Announce-only hosting is superficial: replication is sparse, so this node would
 * serve peers only the blocks it happened to browse — a fresh peer syncing from an
 * announce-only "host" sees an effectively empty drive. Hosting = announce + mirror.
 * (Mobile counterpart: mobile/backend/lib/drive-manager.mjs setHosting/_mirror.)
 */
export async function ensureHosting(keys: string[]) {
  for (const key of keys) {
    try {
      await mirrorDrive(key);
    } catch (e) {
      logger.debug(`Failed to host drive ${key}`, { error: e });
    }
  }
}

// keyHex -> { core, onAppend } for hosted drives being actively mirrored.
const activeMirrors = new Map<string, { core: any; onAppend: () => void }>();
// While hosting is paused (battery saver, hosting-pause.ts): the hosted drives waiting to mirror again.
const pausedMirrors = new Set<string>();
let mirrorsPaused = false;

/**
 * Download a hosted drive's full content and keep downloading as it updates:
 * one full-drive download pass now, re-run whenever the metadata core appends
 * (a peer pushed a new version). Passes are idempotent — local blocks no-op.
 */
export async function mirrorDrive(key: string) {
  const keyStr = fromURLToKey(key);
  if (activeMirrors.has(keyStr)) return;
  if (mirrorsPaused) {
    pausedMirrors.add(keyStr); // starts when hosting resumes (setMirrorsPaused)
    return;
  }
  const drive = await getOrLoadDrive(keyStr, { persistSession: true });
  if (!drive) return;
  await daemon
    .configureNetwork(drive.discoveryKey, { announce: true, lookup: true })
    .catch(() => {});
  const pass = () =>
    drive.drive.download('/').catch((e) => {
      // DECODING_ERROR = this key is really an Autobase mis-registered as a Hyperdrive
      // (typeless /drives.json entry). Stop mirroring instead of erroring on every append.
      if (/DECODING_ERROR/.test(String(e?.message || e))) {
        logger.info(`Hosted drive ${keyStr} is not a Hyperdrive (decode error) — unmirroring`);
        unmirrorDrive(keyStr);
      }
    });
  const core = drive.drive.core;
  const onAppend = () => pass();
  core.on('append', onAppend);
  activeMirrors.set(keyStr, { core, onAppend });
  logger.silly(`Mirroring hosted drive ${keyStr}`);
  pass();
}

/**
 * Stop mirroring a drive (hosting toggled off). The drive itself stays loaded;
 * the caller handles un-announcing (see filesystem removeDrive).
 */
export function unmirrorDrive(key: string) {
  const keyStr = fromURLToKey(key);
  pausedMirrors.delete(keyStr);
  const m = activeMirrors.get(keyStr);
  if (!m) return;
  activeMirrors.delete(keyStr);
  try {
    m.core.off('append', m.onAppend);
  } catch {}
}

/**
 * Pause or resume hosting the mirrored Hyperdrives (battery saver, see hosting-pause.ts). Paused,
 * a drive stops downloading, and one this computer can't write stops announcing (peers already
 * connected keep what they have); the user's own drives stay announced, so their Devices still
 * sync. Resuming mirrors and announces them all again.
 */
export async function setMirrorsPaused(paused: boolean) {
  if (paused === mirrorsPaused) return;
  mirrorsPaused = paused;
  if (paused) {
    for (const keyStr of activeMirrors.keys()) {
      unmirrorDrive(keyStr);
      pausedMirrors.add(keyStr);
      const sess = daemon.getHyperdriveSession(keyStr);
      if (sess && !sess.writable) {
        await daemon
          .configureNetwork(sess.discoveryKey, { announce: false, lookup: true })
          .catch(() => {});
      }
    }
    return;
  }
  const waiting = [...pausedMirrors];
  pausedMirrors.clear();
  for (const keyStr of waiting) {
    if (mirrorsPaused) return; // paused again meanwhile
    await mirrorDrive(keyStr).catch((e) =>
      logger.debug(`Failed to host drive ${keyStr}`, { error: e })
    );
  }
}

/** The hosted drives being mirrored now, and those waiting while hosting is paused. */
export function mirrorState() {
  return { paused: mirrorsPaused, mirroring: activeMirrors.size, waiting: pausedMirrors.size };
}

export function createEventStream() {
  return emitStream.toStream(drivesEvents);
}

export function getDebugLog(key: string): string {
  return '';
}

/**
 * Read drive metadata and persist it to the archives DB.
 */
export async function pullLatestDriveMeta(
  drive: DriveSession,
  { updateAssets }: DriveMetaUpdate = {}
): Promise<(Partial<LibraryArchiveMeta> & { url?: string }) | undefined> {
  try {
    const key = b4a.toString(drive.key, 'hex');
    const version = drive.drive.version;
    if (version === drive.lastMetaPullVersion) return;
    const lastMetaPullVersion = drive.lastMetaPullVersion;
    drive.lastMetaPullVersion = version;

    if (lastMetaPullVersion) {
      if (updateAssets) {
        const hasAssetUpdates = await driveAssets.hasUpdates(drive, lastMetaPullVersion);
        if (hasAssetUpdates) await driveAssets.update(drive);
      } else {
        driveAssets.hasUpdates(drive, lastMetaPullVersion).then((hasAssetUpdates) => {
          if (hasAssetUpdates) driveAssets.update(drive);
        });
      }
    } else {
      await driveAssets.update(drive);
    }

    const [meta, oldMeta] = await Promise.all([
      _readIndexJson(drive).catch((): Record<string, any> => ({})),
      archivesDb.getMeta(key),
    ]);
    const { title, description, type, author, forkOf } = meta || {};
    const writable = drive.writable;
    const mtime = Date.now();
    const details: Partial<LibraryArchiveMeta> & { url?: string } = {
      title,
      description,
      type,
      forkOf,
      mtime,
      size: 0,
      author,
      writable,
    };

    if (!hasMetaChanged(details, oldMeta)) return;

    await archivesDb.setMeta(key, details);
    details.url = 'hyper://' + key + '/';
    drivesEvents.emit('updated', { key, details, oldMeta });
    logger.info('Updated drive metadata', { key, details });
    return details;
  } catch (e) {
    console.error('Error pulling drive meta', e);
  }
}

// drive creation
// =

export async function createNewRootDrive(): Promise<DriveSession> {
  const drive = await loadDrive(null, { visibility: 'private' });
  await pullLatestDriveMeta(drive);
  return drive;
}

/** A new drive, with an index.json holding `meta` when there is any. */
export async function createNewDrive(meta: Record<string, any> = {}): Promise<DriveSession> {
  const drive = await loadDrive(null);
  // Write index.json if any metadata was supplied
  if (meta && Object.keys(meta).length > 0) {
    await drive.drive.put('/index.json', b4a.from(JSON.stringify(meta, null, 2)));
  }
  await pullLatestDriveMeta(drive);
  return drive;
}

/** A new drive with a copy of every file of `srcDriveUrl` (its index.json says `forkOf`). */
export async function forkDrive(
  srcDriveUrl: string,
  opts: { title?: string; description?: string; detached?: boolean } = {}
): Promise<DriveSession> {
  srcDriveUrl = fromKeyToURL(srcDriveUrl);

  let srcDrive: DriveSession;
  const downloadRes = await Promise.race([
    (async () => {
      srcDrive = await getOrLoadDrive(srcDriveUrl);
      if (!srcDrive) throw new Error('Invalid drive key');
    })(),
    new Promise((r) => setTimeout(() => r('timeout'), 60e3)),
  ]);
  if (downloadRes === 'timeout') throw new TimeoutError('Timed out while downloading source drive');

  const srcMeta = await _readIndexJson(srcDrive).catch((): Record<string, any> => ({}));
  const dstMeta: Record<string, any> = {
    title: opts.title || srcMeta.title,
    description: opts.description || srcMeta.description,
    forkOf: opts.detached ? undefined : fromKeyToURL(srcDriveUrl),
  };
  for (const k in srcMeta) {
    if (k === 'author') continue;
    if (!dstMeta[k]) dstMeta[k] = srcMeta[k];
  }

  const dstDrive = await createNewDrive(dstMeta);

  // Copy all files from src to dst
  const ignore = new Set(['/.dat', '/.git', '/index.json']);
  for await (const entry of srcDrive.drive.list('/')) {
    if (ignore.has(entry.key)) continue;
    const buf = await srcDrive.drive.get(entry.key);
    if (buf) {
      await dstDrive.drive.put(entry.key, buf, { metadata: entry.value?.metadata });
    }
  }

  return dstDrive;
}

// drive management
// =

export interface LoadDriveOpts {
  /** Keep the session open past the idle garbage collector (a hosted drive). */
  persistSession?: boolean;
  /** Unused: the session decides. */
  visibility?: string;
}

/** Open a drive by key or URL, or make a new one with `key` null. */
export async function loadDrive(
  keyOrUrl: Buffer | string | null,
  opts?: LoadDriveOpts
): Promise<DriveSession> {
  let key: Buffer | null = null;
  if (keyOrUrl) {
    if (Buffer.isBuffer(keyOrUrl)) {
      key = keyOrUrl;
    } else {
      const keyHex = await fromURLToKey(keyOrUrl, true);
      if (!HYPERDRIVE_HASH_REGEX.test(keyHex)) throw new InvalidURLError();
      key = b4a.from(keyHex, 'hex');
    }
  }

  const keyStr = key ? b4a.toString(key, 'hex') : null;
  if (keyStr && keyStr in driveLoadPromises) return driveLoadPromises[keyStr];

  const p = _loadDriveInner(key, opts);
  if (key) driveLoadPromises[keyStr] = p;
  p.catch((err) => console.error('Failed to load drive', keyStr, err.toString()));

  if (key) {
    const clear = () => delete driveLoadPromises[keyStr];
    p.then(clear, clear);
  }

  return p;
}

async function _loadDriveInner(key: Buffer | null, opts?: LoadDriveOpts): Promise<DriveSession> {
  try {
    const domain = await hyperDns.reverseResolve(key);
    const drive = await daemon.createHyperdriveSession({ key, domain });
    drive.pullLatestDriveMeta = (o) => pullLatestDriveMeta(drive, o);
    key = drive.key;

    if (opts?.persistSession) drive.persistSession = true;

    archivesDb
      .touch(drive.key)
      .catch((err) => console.error('Failed to update lastAccessTime', drive.key, err));

    if (!drive.writable) {
      // Trigger a get of index.json to warm up sparse replication — 5s timeout so we don't hang on unreachable drives
      await Promise.race([
        drive.drive.get('/index.json').catch(() => {}),
        new Promise((r) => setTimeout(r, 5000)),
      ]);
    }
    await drive.pullLatestDriveMeta();
    driveAssets.update(drive);
    return drive;
  } catch (e) {
    if (
      e.toString().includes('daemon has shut down') ||
      e.toString().includes('RPC stream destroyed')
    ) {
      // suppress, app is shutting down
    } else {
      throw e;
    }
  }
}

/** The open session of a drive, or undefined. Never loads one. */
export function getDrive(key: string | Buffer): DriveSession | undefined {
  return daemon.getHyperdriveSession({ key: fromURLToKey(key) });
}

export async function getDriveCheckout(
  drive: DriveSession,
  version?: number | string | null
): Promise<{ isHistoric: boolean; checkoutFS: DriveSession }> {
  // ADR-0010: Autobase drives have no point-in-time checkout (Q5) — always serve the live view.
  // Prevents callers from opening an autobase core as a versioned Hyperdrive (which hangs).
  if (drive && drive.base) return { isHistoric: false, checkoutFS: drive };
  let isHistoric = false;
  let checkoutFS = drive;
  if (typeof version !== 'undefined' && version !== null) {
    const seq = parseInt(String(version));
    if (Number.isNaN(seq)) {
      if (version !== 'latest') throw new Error('Invalid version identifier: ' + version);
    } else {
      const latestVersion = drive.drive.version;
      if (seq <= latestVersion) {
        checkoutFS = await daemon.createHyperdriveSession({
          key: drive.key,
          version: seq,
          domain: drive.domain,
        });
        isHistoric = true;
      }
    }
  }
  return { isHistoric, checkoutFS };
}

/** The drive's open session (a collaborative one when it is an Autobase), loading it if needed. */
export async function getOrLoadDrive(
  keyOrUrl: string | Buffer,
  opts?: LoadDriveOpts
): Promise<DriveSession> {
  const key = await fromURLToKey(keyOrUrl, true);
  // ADR-0010: root/space/collaborative drives are Autobase — opening one as a Hyperdrive hangs.
  // A loaded collaborative session is the right handle; return it so downstream `.base`-aware
  // code paths (filesystem helpers, getDriveCheckout) work and Hyperdrive open is never attempted.
  if (autobases.isAutobase(String(key))) return autobases.getOrLoadCollaborativeDrive(key);
  const drive = getDrive(key);
  if (drive) return drive;
  return loadDrive(key, opts);
}

export async function unloadDrive(key: string | Buffer) {
  daemon.closeHyperdriveSession({ key: fromURLToKey(key, false) });
}

export function isDriveLoaded(key: string | Buffer): boolean {
  return !!daemon.getHyperdriveSession({ key: fromURLToKey(key) });
}

// drive fetch/query
// =

export async function getDriveInfo(
  key: string | Buffer,
  { ignoreCache, onlyCache }: { ignoreCache?: boolean; onlyCache?: boolean } = {}
): Promise<DriveInfo> {
  var meta: any;
  try {
    key = await fromURLToKey(key, true);
    var drive: DriveSession | undefined;
    if (!onlyCache) {
      drive = getDrive(key);
      if (!drive && ignoreCache) drive = await loadDrive(key);
    }

    const domain = drive ? drive.domain : await hyperDns.reverseResolve(key);
    const url = `hyper://${domain || key}/`;

    var indexMeta, driveInfo;
    if (drive) {
      await drive.pullLatestDriveMeta();
      [meta, indexMeta, driveInfo] = await Promise.all([
        archivesDb.getMeta(key),
        _readIndexJson(drive).catch((): Record<string, any> => ({})),
        drive.getInfo(),
      ]);
    } else {
      meta = await archivesDb.getMeta(key);
      driveInfo = { version: undefined };
      indexMeta = {};
    }

    if (filesystem.isRootUrl(url) && !meta.title) meta.title = 'My Private Drive';
    meta.key = key;
    meta.discoveryKey = drive ? drive.discoveryKey : undefined;
    meta.url = url;
    meta.links = indexMeta?.links || {};
    meta.manifest = indexMeta || {};
    meta.version = driveInfo.version;
    meta.peers = daemon.listPeerAddresses(key)?.length || 0;
  } catch (e) {
    meta = { key, url: `hyper://${key}/`, writable: false, version: 0, title: '', description: '' };
  }
  meta.title = meta.title || '';
  meta.description = meta.description || '';
  return meta;
}

export async function clearFileCache(key: string | Buffer) {
  return {};
}

export async function getPrimaryUrl(url: string): Promise<string> {
  const key = await fromURLToKey(url, true);
  const datDnsRecord = await hyperDnsDb.getCurrentByKey(key);
  if (!datDnsRecord) return `hyper://${key}/`;
  return `hyper://${datDnsRecord.name}/`;
}

export async function confirmDomain(key: string) {
  // DISABLED — hyper: does not currently use DNS
}

// helpers
// =

/**
 * A drive's hex key from its URL (or the key itself). A Buffer comes back as it is. With
 * `lookupDns`, a name is resolved, so the answer may be a promise: await it.
 */
export function fromURLToKey(url: string, lookupDns?: false): string;
export function fromURLToKey(url: string, lookupDns: boolean): string | Promise<string>;
export function fromURLToKey(url: Buffer, lookupDns?: boolean): Buffer;
export function fromURLToKey(url: string | Buffer, lookupDns?: false): string | Buffer;
export function fromURLToKey(
  url: string | Buffer,
  lookupDns?: boolean
): string | Buffer | Promise<string>;
export function fromURLToKey(
  url: string | Buffer,
  lookupDns = false
): string | Buffer | Promise<string> {
  if (Buffer.isBuffer(url)) return url;
  if (HYPERDRIVE_HASH_REGEX.test(url)) return url;

  const urlp = parseDriveUrl(url);
  if (urlp.protocol !== 'hyper:' && urlp.protocol !== 'dat:') {
    throw new InvalidURLError('URL must be a hyper: or dat: scheme');
  }
  if (!HYPERDRIVE_HASH_REGEX.test(urlp.host)) {
    if (!lookupDns) throw new InvalidURLError('Hostname is not a valid hash');
    return hyperDns.resolveName(urlp.host);
  }
  return urlp.host;
}

export function fromKeyToURL(key: string | Buffer): string {
  const str = typeof key === 'string' ? key : b4a.toString(key, 'hex');
  if (!str.startsWith('hyper://')) return `hyper://${str}/`;
  return str;
}

// internal helpers
// =

/**
 * Read /index.json from a drive session (replaces readManifest).
 */
async function _readIndexJson(drive: DriveSession): Promise<Record<string, any>> {
  const buf = await drive.drive.get('/index.json');
  if (!buf) return {};
  return JSON.parse(b4a.toString(buf));
}

function hasMetaChanged(m1: Record<string, any>, m2: Record<string, any>): boolean {
  for (const k of ['title', 'description', 'forkOf', 'size', 'author', 'writable', 'mtime']) {
    if (!m1[k]) m1[k] = undefined;
    if (!m2[k]) m2[k] = undefined;
    if (k === 'forkOf') {
      if (!_urlsEq(m1[k], m2[k])) return true;
    } else {
      if (m1[k] !== m2[k]) return true;
    }
  }
  return false;
}

const _urlsEqRe = /([0-9a-f]{64})/i;
function _urlsEq(a: string | undefined, b: string | undefined): boolean {
  if (!a && !b) return true;
  if (typeof a !== typeof b) return false;
  const ma = _urlsEqRe.exec(a);
  const mb = _urlsEqRe.exec(b);
  return ma && mb && ma[1] === mb[1];
}
