import * as base32 from 'base32.js';
import * as crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { EventEmitter } from 'events';
import { app } from 'electron';
import { PermissionsError } from 'beaker-error-constants';
import { parseDriveUrl } from '../../lib/urls';
import { TOKEN_BYTES, capToken, keptPicked, MAX_PICKED_PER_ORIGIN } from './capability-rules.mjs';

// Capability URLs (nomad.capabilities): `hyper://<token>.cap/…` stands in for a drive, or for one
// file or folder in it, without naming the drive's key. The rules are capability-rules.mjs.
//
// Two kinds:
// - A page's own (`nomad.capabilities.create`): a whole drive, in memory, gone on restart.
// - Picked: the user chose a file or folder in the picker (`selectFileDialog({ capability: true })`).
//   It covers only that item, can reach the user's private drive, and is kept on this computer:
//
//   <userData>/capabilities.json   { version: 1, caps: [{ token, owningOrigin, target, title, … }] }
//
// Only the site that owns one can modify or delete it; the user removes picked ones in site-info.

// types
// =

export interface CapabilityTarget {
  /** The drive's hex key. */
  key: string;
  version: string | null;
  /** '/' for the whole drive, '/dir/' for a folder, '/file' for a file. */
  path: string;
}

export interface CapabilityMapping {
  owningOrigin: string;
  token: string;
  target: CapabilityTarget;
  /** Chosen by the user in the file picker. */
  picked?: boolean;
  /** The picked item's name. */
  title?: string;
  driveTitle?: string;
  createdAt?: number;
}

// globals
// =

const FILE = 'capabilities.json';

// Emits 'changed' when a picked capability is added or removed.
export const events = new EventEmitter();

var capabilities: CapabilityMapping[] = [];
var loaded = false;
var writes: Promise<void> = Promise.resolve();

function filePath(): string {
  return path.join(app.getPath('userData'), FILE);
}

// The picked ones come back from disk the first time anything looks a capability up.
function load() {
  if (loaded) return;
  loaded = true;
  try {
    const data = JSON.parse(fs.readFileSync(filePath(), 'utf8'));
    const known = new Set(capabilities.map((c) => c.token));
    for (const c of keptPicked(data?.caps)) if (!known.has(c.token)) capabilities.push(c);
  } catch {
    /* no file yet, or unreadable: start with none */
  }
}

function savePicked(): Promise<void> {
  events.emit('changed');
  const caps = capabilities.filter((c) => c.picked);
  const text = JSON.stringify({ version: 1, caps }, null, 2);
  writes = writes
    .catch(() => {})
    .then(() => fs.promises.writeFile(filePath(), text, { mode: 0o600 }));
  return writes;
}

// exported api
// =

/** The capability a `hyper://<token>.cap/` URL names, or undefined. */
export function lookupCap(capUrl: string): CapabilityMapping | undefined {
  load();
  var token = extractToken(capUrl);
  if (!token) throw new Error('Invalid capability URL');
  return capabilities.find((c) => c.token === token);
}

/** A page's own capability for a whole drive (`target` is its hyper:// URL). Gives its URL. */
export function createCap(origin: string, target: string): string {
  load();
  var token = generateToken();
  capabilities.push({
    owningOrigin: origin,
    token,
    target: parseTarget(target),
    createdAt: Date.now(),
  });
  return `hyper://${token}.cap/`;
}

/**
 * A capability for one file or folder the user picked. One per site and item: picking the same
 * item again gives the same capability back.
 * `target` is the drive's hex key and the item's scope.
 */
export async function createPickedCap(
  origin: string,
  target: { key: string; path: string },
  meta: { title?: string; driveTitle?: string } = {}
): Promise<CapabilityMapping> {
  load();
  const key = String(target.key).toLowerCase();
  const same = capabilities.find(
    (c) =>
      c.picked && c.owningOrigin === origin && c.target.key === key && c.target.path === target.path
  );
  if (same) return same;
  const cap: CapabilityMapping = {
    owningOrigin: origin,
    token: generateToken(),
    target: { key, version: null, path: target.path },
    picked: true,
    title: meta.title || '',
    driveTitle: meta.driveTitle || '',
    createdAt: Date.now(),
  };
  capabilities.push(cap);
  // Keep the newest MAX_PICKED_PER_ORIGIN for this site.
  const mine = capabilities.filter((c) => c.picked && c.owningOrigin === origin);
  if (mine.length > MAX_PICKED_PER_ORIGIN) {
    const drop = new Set(
      mine
        .sort((a, b) => a.createdAt - b.createdAt)
        .slice(0, mine.length - MAX_PICKED_PER_ORIGIN)
        .map((c) => c.token)
    );
    capabilities = capabilities.filter((c) => !drop.has(c.token));
  }
  await savePicked();
  return cap;
}

/** A site's capabilities. */
export function listCaps(origin: string): CapabilityMapping[] {
  load();
  return capabilities.filter((c) => c.owningOrigin === origin);
}

/** Point a page's own capability at another drive. Never a picked one. */
export function modifyCap(origin: string, capUrl: string, target: string): void {
  load();
  var token = extractToken(capUrl);
  if (!token) throw new Error('Invalid capability URL');
  var cap = capabilities.find((c) => c.token === token);
  if (!cap) throw new Error('Capability does not exist');

  if (cap.owningOrigin !== origin) {
    throw new PermissionsError('Cannot modify unowned capability');
  }
  if (cap.picked) {
    // The user chose what it covers; the site can't point it somewhere else.
    throw new PermissionsError('Cannot modify a capability the user picked');
  }

  cap.target = parseTarget(target);
}

/** `origin` is the owning site, or null for the user (site-info). */
export async function deleteCap(origin: string | null, capUrl: string): Promise<void> {
  load();
  var token = extractToken(capUrl);
  if (!token) throw new Error('Invalid capability URL');
  var capIndex = capabilities.findIndex((c) => c.token === token);
  if (capIndex === -1) throw new Error('Capability does not exist');

  if (origin !== null && capabilities[capIndex].owningOrigin !== origin) {
    throw new PermissionsError('Cannot modify unowned capability');
  }

  const [cap] = capabilities.splice(capIndex, 1);
  if (cap.picked) await savePicked();
}

// internal methods
// =

function generateToken(): string {
  var buf = crypto.randomBytes(TOKEN_BYTES);
  var encoder = new base32.Encoder({ type: 'rfc4648', lc: true });
  return encoder.write(buf).finalize();
}

function extractToken(capUrl: string): string | null {
  return capToken(capUrl);
}

function parseTarget(target: string): CapabilityTarget {
  try {
    var urlp = parseDriveUrl(target);
    if (urlp.protocol !== 'hyper:') throw new Error();
    return { key: urlp.hostname, version: urlp.version, path: '/' };
  } catch (e) {
    throw new Error('Invalid target hyper:// URL');
  }
}
