import { app } from 'electron';
import path from 'path';
import Corestore from 'corestore';
import Hyperswarm from 'hyperswarm';
import b4a from 'b4a';
import EventEmitter from 'events';
import * as logLib from '../logger';
import { openHyperdrive } from './open-hyperdrive';
import * as familyGate from './family-gate';

const baseLogger = logLib.get();
const logger = baseLogger.child({ category: 'hyper', subcategory: 'daemon' });

const GARBAGE_COLLECT_INTERVAL = 30e3;
const MAX_SESSION_AGE = 300e3; // 5 min

// types
// =

/**
 * An open Hyperdrive (v11) and what Nomad keeps about it. A versioned checkout is its own
 * session (`<key>+<version>`) that shares the base drive's swarm discovery.
 */
export interface DriveSession {
  key: Buffer;
  discoveryKey: Buffer;
  url: string;
  writable: boolean;
  domain?: string;
  /** Kept open by the garbage collector (a hosted, mirrored drive). */
  persistSession: boolean;
  /** The Hyperdrive itself. */
  drive: any;
  getInfo(): Promise<{ version: number }>;
  /** Set by hyper/drives.ts: reads index.json into the archives DB. */
  pullLatestDriveMeta?: (opts?: { updateMTime?: boolean; updateAssets?: boolean }) => Promise<any>;
  /** The drive version the archives DB was last refreshed from. */
  lastMetaPullVersion?: number;
  /** Present on a collaborative (Autobase) session, which hyper/autobases.ts makes. */
  base?: any;
  _lastUsed: number;
  _isCheckout: boolean;
  _close(): void;
}

/** The older name assets.js and others use in JSDoc. */
export type DaemonHyperdrive = DriveSession;

/** Which session: its hex key, or the key (and version for a checkout). */
export type SessionRef = string | { key?: Buffer | string; version?: number; domain?: string };

// globals
var store: any; // Corestore instance
var swarm: any; // Hyperswarm instance
var sessions: Record<string, DriveSession> = {}; // sessionKey -> DriveSession
var discoveries: Record<string, any> = {}; // discoveryKeyHex -> Hyperswarm Discovery
var events = new EventEmitter();

export const on = events.on.bind(events);

export function isActive(): boolean {
  return !!store;
}

export function requiresShutdown(): boolean {
  return !!store;
}

export function getCorestore() {
  return store;
}

export function getSwarm() {
  return swarm;
}

export async function getDaemonStatus() {
  if (!swarm) return { active: false };
  const conns = swarm.connections ? [...swarm.connections] : [];
  return {
    active: true,
    connections: conns.length,
    relayed: conns.some((c) => c.relayedThrough),
  };
}

export async function setup() {
  const storagePath = path.join(app.getPath('userData'), 'corestore');
  logger.info('Initializing Corestore', { path: storagePath });

  store = new Corestore(storagePath);
  await store.ready();
  // Before any core opens or any connection comes: Family-only drives (ADR-0054) replicate only to
  // connections that prove they're family.
  familyGate.install(store, app.getPath('userData'));

  swarm = new Hyperswarm();
  swarm.on('connection', (conn) => {
    logger.debug('Swarm connection', { remoteAddress: conn.rawStream?.remoteHost });
    store.replicate(conn);
  });

  const gc = setInterval(_garbageCollect, GARBAGE_COLLECT_INTERVAL);
  gc.unref();

  logger.info('Hyper stack ready');
  events.emit('ready');
}

export async function shutdown() {
  if (swarm) {
    await swarm.destroy();
    swarm = null;
  }
  if (store) {
    try {
      await store.close();
    } catch (e) {
      if (e.code !== 'REQUEST_CANCELLED') throw e;
    }
    store = null;
  }
}

export function getHyperdriveSession(opts: SessionRef): DriveSession | undefined {
  return sessions[_sessionKey(opts)];
}

/**
 * Open or create a Hyperdrive v11 session.
 */
export async function createHyperdriveSession(opts: {
  /** Hex key or Buffer; omit to create a new drive. */
  key?: Buffer | string;
  /** If set, a read-only checkout at that version. */
  version?: number;
  /** Unused: writable comes from key ownership. */
  writable?: boolean;
  /** DNS alias for the URL. */
  domain?: string;
}): Promise<DriveSession> {
  const sessKey = _sessionKey(opts);
  if (sessions[sessKey]) {
    sessions[sessKey]._lastUsed = Date.now();
    return sessions[sessKey];
  }

  const keyBuf = opts.key
    ? Buffer.isBuffer(opts.key)
      ? opts.key
      : b4a.from(opts.key, 'hex')
    : undefined;

  if (opts.version) {
    // Versioned checkout — ensure base session exists first
    const baseOpts = { key: keyBuf, domain: opts.domain };
    const baseKey = _sessionKey(baseOpts);
    if (!sessions[baseKey]) {
      await createHyperdriveSession(baseOpts);
    }
    const base = sessions[baseKey];
    const checkout = base.drive.checkout(opts.version);
    const sess = _makeSession(sessKey, base.key, base.discoveryKey, checkout, opts.domain, false);
    sess._isCheckout = true;
    sessions[sessKey] = sess;
    logger.debug(`Opened drive checkout ${sessKey}`);
    return sess;
  }

  // Base session. openHyperdrive gives the drive its own namespaced Corestore session:
  // Hyperdrive._close() calls corestore.close(), which would destroy the root store (and
  // every other drive's cores) if drives shared it. A namespaced session's close() only
  // affects this drive. Replication streams are inherited from the root store.
  // A failed open also closes that namespace — otherwise the core stays locked and a
  // later Autobase open of the same key never finishes.
  const drive = await openHyperdrive(store, keyBuf);

  const keyStr = b4a.toString(drive.key, 'hex');
  const discKeyStr = b4a.toString(drive.discoveryKey, 'hex');

  // Join swarm for this drive (idempotent per discovery key)
  if (!discoveries[discKeyStr]) {
    discoveries[discKeyStr] = swarm.join(drive.discoveryKey);
    logger.debug(`Joined swarm for drive ${keyStr}`);
  }

  const sess = _makeSession(
    keyStr,
    drive.key,
    drive.discoveryKey,
    drive,
    opts.domain,
    drive.writable
  );
  sessions[keyStr] = sess;
  logger.debug(`Opened drive session ${keyStr}`);
  return sess;
}

/**
 * Close a drive session. Safe to call if the session doesn't exist.
 */
export function closeHyperdriveSession(opts: SessionRef) {
  const key = _sessionKey(opts);
  if (!sessions[key]) return;
  logger.debug(`Closing drive session ${key}`);
  sessions[key]._close();
  delete sessions[key];
}

/**
 * Configure swarm announce/lookup for a drive.
 */
export async function configureNetwork(
  discoveryKey: Buffer | string,
  { announce, lookup }: { announce: boolean; lookup: boolean }
) {
  const keyBuf = Buffer.isBuffer(discoveryKey) ? discoveryKey : b4a.from(discoveryKey, 'hex');
  const discKeyStr = b4a.toString(keyBuf, 'hex');

  if (discoveries[discKeyStr]) {
    await discoveries[discKeyStr].destroy();
    delete discoveries[discKeyStr];
  }

  if (announce || lookup) {
    discoveries[discKeyStr] = swarm.join(keyBuf, { server: announce, client: lookup });
  }
}

/** Every swarm connection (not only this drive's: Hyperswarm doesn't say which topic one is for). */
export function listPeerAddresses(
  key?: Buffer | string
): Array<{ remoteAddress: string; type: 'relay' | 'direct' }> | undefined {
  if (!swarm) return undefined;
  return [...swarm.connections].map((c: any) => ({
    remoteAddress: c.rawStream?.remoteHost || 'unknown',
    type: c.relayedThrough ? 'relay' : 'direct',
  }));
}

// internal
// =

function _makeSession(
  sessKey: string,
  key: Buffer,
  discoveryKey: Buffer,
  drive: any,
  domain: string | undefined,
  writable: boolean
): DriveSession {
  const keyStr = b4a.toString(key, 'hex');
  const url = `hyper://${domain || keyStr}/`;
  return {
    key,
    discoveryKey,
    url,
    writable,
    domain,
    persistSession: false,
    drive,
    _lastUsed: Date.now(),
    _isCheckout: false,

    async getInfo() {
      this._lastUsed = Date.now();
      return { version: drive.version };
    },

    _close() {
      // Checkouts share the base drive's discovery; only the base session owns it
      if (!this._isCheckout) {
        const discKeyStr = b4a.toString(this.discoveryKey, 'hex');
        if (discoveries[discKeyStr]) {
          discoveries[discKeyStr].destroy().catch(() => {});
          delete discoveries[discKeyStr];
        }
      }
      drive.close().catch(() => {});
    },
  };
}

function _sessionKey(opts: SessionRef): string {
  if (typeof opts === 'string') return opts;
  const key = Buffer.isBuffer(opts.key) ? b4a.toString(opts.key, 'hex') : opts.key || '';
  let k = key;
  if (opts.version) k += `+${opts.version}`;
  return k;
}

function _garbageCollect() {
  const now = Date.now();
  let closed = 0;
  for (const key in sessions) {
    const sess = sessions[key];
    if (sess.persistSession) continue;
    if (now - sess._lastUsed < MAX_SESSION_AGE) continue;
    closeHyperdriveSession(key);
    closed++;
  }
  if (closed > 0) logger.debug(`GC closed ${closed} idle session(s)`);
}
