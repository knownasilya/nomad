import path from 'path';
import { URL } from 'url';
import mkdirp from 'mkdirp';
import Events from 'events';
import datEncoding from 'dat-encoding';
import jetpack from 'fs-jetpack';
import { InvalidArchiveKeyError } from 'beaker-error-constants';
import * as db from './profile-data-db';
import lock from '../../lib/lock';
import { HYPERDRIVE_HASH_REGEX } from '../../lib/const';
import * as hyperDns from '../hyper/dns';

// types
// =

/** A drive's cached metadata (archives_meta), as `getMeta` gives it. */
export interface LibraryArchiveMeta {
  key: string;
  url: string;
  title: string;
  description: string;
  type: string;
  memberOf: string;
  mtime: number;
  size: number;
  author: string;
  forkOf: string;
  writable: boolean;
  lastAccessTime: number;
  lastLibraryAccessTime: number;
  [extra: string]: any;
}

export interface MinimalLibraryArchiveRecord {
  key: string;
}

// globals
// =

/** Path to the dat folder. */
var datPath: string;
var events = new Events();

// exported methods
// =

export function setup(opts: { userDataPath: string }) {
  // make sure the folders exist
  datPath = path.join(opts.userDataPath, 'Dat');
  mkdirp.sync(path.join(datPath, 'Archives'));
}

export function getDatPath(): string {
  return datPath;
}

/**
 * Get the path to an archive's files.
 */
export function getArchiveMetaPath(archiveOrKey: string | Buffer | { key: Buffer }): string {
  var key: string;
  if (typeof archiveOrKey === 'string') {
    key = archiveOrKey;
  } else if (Buffer.isBuffer(archiveOrKey)) {
    key = datEncoding.toStr(archiveOrKey);
  } else {
    key = datEncoding.toStr(archiveOrKey.key);
  }
  return path.join(datPath, 'Archives', 'Meta', key.slice(0, 2), key.slice(2));
}

/**
 * Delete all db entries and files for an archive. Resolves with the bytes removed.
 */
export async function deleteArchive(key: string): Promise<number> {
  const path = getArchiveMetaPath(key);
  const info = await jetpack.inspectTreeAsync(path);
  await Promise.all([
    db.run(`DELETE FROM archives WHERE key=?`, key),
    db.run(`DELETE FROM archives_meta WHERE key=?`, key),
    jetpack.removeAsync(path),
  ]);
  return info ? info.size : 0;
}

export const on = events.on.bind(events);
export const addListener = events.addListener.bind(events);
export const removeListener = events.removeListener.bind(events);

/**
 * Upsert the last-access time.
 */
export async function touch(
  key: string | Buffer,
  timeVar: 'lastAccessTime' | 'lastLibraryAccessTime' = 'lastAccessTime',
  value = -1
): Promise<void> {
  var release = await lock('archives-db:meta');
  try {
    if (timeVar !== 'lastAccessTime' && timeVar !== 'lastLibraryAccessTime') {
      timeVar = 'lastAccessTime';
    }
    if (value === -1) value = Date.now();
    var keyStr = datEncoding.toStr(key);
    await db.run(`UPDATE archives_meta SET ${timeVar}=? WHERE key=?`, [value, keyStr]);
    await db.run(`INSERT OR IGNORE INTO archives_meta (key, ${timeVar}) VALUES (?, ?)`, [
      keyStr,
      value,
    ]);
  } finally {
    release();
  }
}

export async function hasMeta(key: string | Buffer): Promise<boolean> {
  // massage inputs
  var keyStr = typeof key !== 'string' ? datEncoding.toStr(key) : key;
  if (!HYPERDRIVE_HASH_REGEX.test(keyStr)) {
    try {
      keyStr = await hyperDns.resolveName(keyStr);
    } catch (e) {
      return false;
    }
  }

  // fetch
  var meta = await db.get(
    `
    SELECT
        archives_meta.key
      FROM archives_meta
      WHERE archives_meta.key = ?
  `,
    [keyStr]
  );
  return !!meta;
}

/**
 * Get a single archive's metadata.
 * Returns a default record on not-found, or undefined with `noDefault`.
 */
export async function getMeta(
  key: string | Buffer,
  { noDefault }: { noDefault?: boolean } = { noDefault: false }
): Promise<LibraryArchiveMeta> {
  // massage inputs
  var keyStr = typeof key !== 'string' ? datEncoding.toStr(key) : key;
  var origKeyStr = keyStr;

  // validate inputs
  if (!HYPERDRIVE_HASH_REGEX.test(keyStr)) {
    try {
      keyStr = await hyperDns.resolveName(keyStr);
    } catch (e) {
      return noDefault ? undefined : defaultMeta(keyStr, origKeyStr);
    }
  }

  // fetch
  var meta = await db.get<any>(
    `
    SELECT
        archives_meta.*,
        dat_dns.name as dnsName
      FROM archives_meta
      LEFT JOIN dat_dns ON dat_dns.key = archives_meta.key AND dat_dns.isCurrent = 1
      WHERE archives_meta.key = ?
      GROUP BY archives_meta.key
  `,
    [keyStr]
  );
  if (!meta) {
    return noDefault ? undefined : defaultMeta(keyStr, origKeyStr);
  }

  // massage some values
  meta.url = `hyper://${meta.dnsName || meta.key}/`;
  delete meta.dnsName;
  meta.writable = !!meta.isOwner;
  meta.memberOf = meta.memberOf || undefined;

  // remove old attrs
  delete meta.isOwner;
  delete meta.createdByTitle;
  delete meta.createdByUrl;
  delete meta.metaSize;
  delete meta.stagingSize;
  delete meta.stagingSizeLessIgnored;

  return meta;
}

/**
 * Write an archive's metadata.
 */
export async function setMeta(
  key: string | Buffer,
  value?: Partial<LibraryArchiveMeta>
): Promise<void> {
  // massage inputs
  var keyStr = datEncoding.toStr(key);

  // validate inputs
  if (!HYPERDRIVE_HASH_REGEX.test(keyStr)) {
    throw new InvalidArchiveKeyError();
  }
  if (!value || typeof value !== 'object') {
    return; // dont bother
  }

  // extract the desired values
  var { title, description, type, memberOf, size, author, forkOf, mtime, writable } = value;
  title = typeof title === 'string' ? title : '';
  description = typeof description === 'string' ? description : '';
  type = typeof type === 'string' ? type : '';
  memberOf = typeof memberOf === 'string' ? memberOf : '';
  var isOwnerFlag = flag(writable);
  if (typeof author === 'string') author = normalizeDriveUrl(author);
  if (typeof forkOf === 'string') forkOf = normalizeDriveUrl(forkOf);

  // write
  var release = await lock('archives-db:meta');
  var { lastAccessTime, lastLibraryAccessTime } = await getMeta(keyStr);
  try {
    await db.run(
      `
      INSERT OR REPLACE INTO
        archives_meta (key, title, description, type, memberOf, mtime, size, author, forkOf, isOwner, lastAccessTime, lastLibraryAccessTime)
        VALUES        (?,   ?,     ?,           ?,    ?,        ?,     ?,    ?,      ?,      ?,       ?,              ?)
    `,
      [
        keyStr,
        title,
        description,
        type,
        memberOf,
        mtime,
        size,
        author,
        forkOf,
        isOwnerFlag,
        lastAccessTime,
        lastLibraryAccessTime,
      ]
    );
  } finally {
    release();
  }
  events.emit('update:archive-meta', keyStr, value);
}

// internal methods
// =

function defaultMeta(key: string, name: string): LibraryArchiveMeta {
  return {
    key,
    url: `hyper://${name}/`,
    title: undefined,
    description: undefined,
    type: undefined,
    memberOf: undefined,
    author: undefined,
    forkOf: undefined,
    mtime: 0,
    writable: false,
    lastAccessTime: 0,
    lastLibraryAccessTime: 0,
    size: 0,
  };
}

function flag(b: unknown): number {
  return b ? 1 : 0;
}

/**
 * `protocol:host`, with no slashes: this once checked url.parse's `slashes`, which a WHATWG URL
 * doesn't have, so every stored author and forkOf that isn't a drive is in this form.
 */
export function extractOrigin(originURL: string): string | undefined {
  const urlp = new URL(originURL);
  if (!urlp || !urlp.host || !urlp.protocol) return;
  return urlp.protocol + urlp.host;
}

function normalizeDriveUrl(url: string): string | undefined {
  var match = url.match(HYPERDRIVE_HASH_REGEX);
  if (match) {
    return `hyper://${match[0]}/`;
  }
  return extractOrigin(url);
}
