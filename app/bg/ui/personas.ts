//
// Personas and Sessions (ADR-0031). A Persona is one of the user's identities: a private label that
// points at a Profile Drive (`walled.garden/person`). A Session is the login a site holds after the
// user said yes in the login prompt. Records live in the Vault (shared/personas.mjs), so the user's
// other Devices have them; this module keeps them in memory, as mods.js does, so the permission
// engine and the shell can ask without waiting.
//
// Who calls in:
//   - nomad.personas (web-apis/bg/personas.ts): My Library → Personas, site-info. nomad:// only.
//   - nomad.session (web-apis/bg/session.ts): a page's requestLogin/getCurrent/revoke.
//   - the permission engine (ui/permissions.ts): a live Session's tokens count as granted.
//   - the shell: the Persona on the Spaces button, the location-bar icon (tabs/manager.ts, pane.js).

import crypto from 'crypto';
import { dialog, BrowserWindow } from 'electron';
import { findWebContentsParentWindow } from '../lib/electron';
import { UserDeniedError } from 'beaker-error-constants';
import { EventEmitter } from 'events';
import b4a from 'b4a';
import * as vault from '../hyper/vault';
import * as autobases from '../hyper/autobases';
import * as filesystem from '../filesystem/index';
import * as spacesDb from '../dbs/spaces';
import * as archivesDb from '../dbs/archives';
import * as logLib from '../logger';
import * as P from '../../../shared/personas.mjs';
import { WRITERS_PREFIX } from '../../../shared/fs-core.mjs';
import { createProfileLoader } from './profile-loader.mjs';

const logger = logLib.get().child({ category: 'browser', subcategory: 'personas' });

const LOAD_TIMEOUT = 8000;
const THUMB_TYPES = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
};
const MAX_THUMB = 2 * 1024 * 1024;

// Emits 'changed' when a Persona, the default, a Space's Persona or a Session changes, here or on
// another Device, and when a Profile Drive's check finishes.
export const events = new EventEmitter();

let personas = new Map<string, any>(); // id -> record
let defaultId = null;
let overrides = new Map<string, string>(); // Space key -> Persona id
let sessions = new Map<string, any>(); // path -> record
let profiles = new Map<string, any>(); // Persona id -> { title, description, thumb, writable, state, reason, foreign? }
let hasVault = false;
let vaultReady = false;
let deviceKeys = [];
let ownDeviceKey = null;
let writerAsks = []; // Vault writer asks for Profile Drives (shared/personas.mjs)
let loaded = false; // refresh() has read the Vault once
const recheckTries = new Map(); // Persona id -> looks while a granted ask waits on its Drive
let watchedBase = null;
let timer = null;
let lastStamp = '';
/** @type {Promise<any>} */
let writes: Promise<unknown> = Promise.resolve();

// Read the Vault now if setup() hasn't yet: the onboarding window (userland/setup) runs before it.
export async function ensureLoaded() {
  if (!loaded) await refresh();
}

export function setup() {
  refresh();
  vault.events.on('changed', () => refresh());
  // Sessions the page asked to expire: drop them from the Vault once they have.
  setInterval(() => sweepExpired().catch(() => {}), 60 * 1000).unref?.();
}

function scheduleRefresh() {
  clearTimeout(timer);
  timer = setTimeout(refresh, 300);
}

export async function refresh() {
  let sess = null;
  try {
    sess = await vault.getVault();
  } catch {
    sess = null;
  }
  if (sess && sess.base !== watchedBase) {
    if (watchedBase) watchedBase.removeListener('update', scheduleRefresh);
    watchedBase = sess.base;
    watchedBase.on('update', scheduleRefresh);
  }
  loaded = true;
  hasVault = !!sess;
  vaultReady = !!sess?.writable;
  ownDeviceKey = sess?.base?.local?.key ? b4a.toString(sess.base.local.key, 'hex') : null;
  if (!sess) {
    apply([], null, [], [], [], []);
    return;
  }
  const [recs, def, spaces, sess2, devices, asks] = await Promise.all([
    vault.listAppRecords(P.PERSONAS_PREFIX),
    vault.readAppRecord(P.DEFAULT_PATH),
    vault.listSpaces(),
    vault.listAppRecords(P.SESSIONS_PREFIX),
    vault.listDevices(),
    vault.listAppRecords(P.WRITERS_PREFIX),
  ]).catch(() => [[], null, [], [], [], []]);
  apply(recs, def, spaces, sess2, devices, asks);
}

function apply(recs, def, spaces, sessRecs, devices, asks = []) {
  const nextPersonas = new Map<string, any>(recs.filter(P.isPersona).map((r) => [r.id, r]));
  const nextDefault = def && def.type === P.DEFAULT_TYPE ? def.personaId || null : null;
  const nextOverrides = new Map<string, string>(
    spaces
      .filter((s) => s && s.rootDriveKey && !s.movedTo && s.persona)
      .map((s) => [s.rootDriveKey, s.persona])
  );
  const nextSessions = new Map<string, any>(
    sessRecs
      .filter(P.isSession)
      .map((r) => [P.sessionPath(r.space, r.personaId, hashOrigin(r.origin)), r])
  );
  deviceKeys = devices.map((d) => d && d.key).filter(Boolean);
  writerAsks = asks.filter(P.isWriterAsk);
  const stamp = JSON.stringify([
    [...nextPersonas.values()].map((p) => [p.id, p.updatedAt]),
    nextDefault,
    [...nextOverrides],
    [...nextSessions.values()].map((s) => [
      s.space,
      s.personaId,
      s.origin,
      s.id,
      s.perms,
      s.vouches,
    ]),
    vaultReady,
    deviceKeys,
    writerAsks.map((a) => [a.drive, a.writerKey, a.device, !!a.grantedBy]),
  ]);
  if (stamp === lastStamp) return;
  lastStamp = stamp;
  personas = nextPersonas;
  defaultId = nextDefault;
  overrides = nextOverrides;
  sessions = nextSessions;
  for (const id of profiles.keys()) if (!personas.has(id)) profiles.delete(id);
  events.emit('changed');
  // Check each Profile Drive again: a writer may have been added since.
  checkAll().catch(() => {});
}

// The Profile Drive check (ADR-0031 §5)
// =

async function withTimeout(p, ms) {
  let t;
  try {
    return await Promise.race([
      p,
      new Promise((resolve) => (t = setTimeout(() => resolve(null), ms))),
    ]);
  } finally {
    clearTimeout(t);
  }
}

async function writerKeys(sess) {
  await sess.base.update().catch(() => {});
  const out = [];
  for await (const node of sess.drive.createReadStream({
    gte: WRITERS_PREFIX,
    lt: WRITERS_PREFIX + '\xff',
  })) {
    const rec = node.value;
    if (!rec || rec.value == null) continue;
    try {
      const w = JSON.parse(b4a.toString(b4a.from(rec.value, 'base64')));
      if (w?.writerKey) out.push(w.writerKey);
    } catch {}
  }
  return out;
}

async function openProfile(url) {
  const key = P.driveKeyOf(url);
  if (!key) return null;
  return withTimeout(
    autobases.getOrLoadCollaborativeDrive(key).catch(() => null),
    LOAD_TIMEOUT
  );
}

// The check's own open: a drive still opening when the time is up is checked again once it opens
// (see profile-loader.mjs), for every Persona on it.
const profileLoader = createProfileLoader({
  load: (key) => autobases.getOrLoadCollaborativeDrive(key),
  timeoutMs: LOAD_TIMEOUT,
  onLate: (key) => {
    for (const p of personas.values())
      if (P.driveKeyOf(p.profileUrl) === key) checkProfile(p).catch(() => {});
  },
});

// Read a Persona's Profile Drive and check its writers. Never throws.
export async function checkProfile(persona) {
  const prev = profiles.get(persona.id) || {};
  let info;
  try {
    const key = P.driveKeyOf(persona.profileUrl);
    const { sess, pending } = key ? await profileLoader.open(key) : { sess: null, pending: false };
    if (!sess) {
      info = { ...prev, ...P.profileState({ persona, vaultReady, loaded: false }) };
      // Still opening (a slow launch): say so, not that this Device hasn't got it.
      if (pending && info.state === 'not-ready' && vaultReady)
        info.reason = 'Opening the Persona’s profile drive…';
    } else {
      const manifest = await autobases.readJson(sess, '/index.json').catch(() => null);
      let writers = await writerKeys(sess).catch(() => null);
      if (writers && (await syncWriters(persona, sess, writers)))
        writers = await writerKeys(sess).catch(() => null);
      const driveKey = P.driveKeyOf(persona.profileUrl);
      const ownWriters = P.ownWriterKeys(writerAsks, { driveKey, deviceKeys });
      info = {
        title: String(manifest?.title || ''),
        description: String(manifest?.description || ''),
        thumb: typeof manifest?.thumb === 'string' ? manifest.thumb : '',
        writable: !!sess.writable,
        ...P.profileState({ persona, vaultReady, deviceKeys, writers, ownWriters }),
      };
    }
  } catch (e) {
    info = {
      ...prev,
      state: 'not-ready',
      reason: 'This device couldn’t read the Persona’s profile drive.',
    };
  }
  // Granted but not a writer here yet: the Drive hasn't caught up with the addWriter. Look again.
  const driveKey = P.driveKeyOf(persona.profileUrl);
  const waiting =
    info.writable === false &&
    writerAsks.some((a) => a.drive === driveKey && a.device === ownDeviceKey && a.grantedBy);
  const tries = recheckTries.get(persona.id) || 0;
  if (waiting && tries < 12) {
    recheckTries.set(persona.id, tries + 1);
    setTimeout(() => {
      const p = personas.get(persona.id);
      if (p) checkProfile(p).catch(() => {});
    }, 5000).unref?.();
  } else if (!waiting) recheckTries.delete(persona.id);
  const same = JSON.stringify(prev) === JSON.stringify(info);
  profiles.set(persona.id, info);
  if (!same) events.emit('changed');
  return info;
}

// Every Device writes every Profile Drive (ADR-0031 amendment). Only for a Drive one of the user's
// Devices made (`creator`): this Device asks to write it, or, when it writes it, adds the Devices
// that asked and takes off the ones that left the Vault. Returns true when it changed the writers.
async function syncWriters(persona, sess, writers) {
  const driveKey = P.driveKeyOf(persona.profileUrl);
  if (!vaultReady || !ownDeviceKey || !driveKey || persona.creator !== driveKey) return false;
  const asks = writerAsks.filter((a) => a.drive === driveKey);
  if (!sess.writable) {
    const writerKey = sess.base?.local?.key ? b4a.toString(sess.base.local.key, 'hex') : null;
    if (!writerKey || asks.some((a) => a.writerKey === writerKey)) return false;
    try {
      const ask = P.makeWriterAsk({ drive: driveKey, writerKey, device: ownDeviceKey });
      await vault.putAppRecord(P.writerAskPath(driveKey, writerKey), ask);
      logger.info('Asked to write a Profile Drive', { drive: driveKey.slice(0, 8) });
    } catch (e) {
      logger.warn('Could not ask to write a Profile Drive', { error: String(e) });
    }
    return false;
  }
  let changed = false;
  for (const ask of P.writerAsksToGrant(asks, { driveKey, deviceKeys, writers })) {
    try {
      if (!writers.includes(ask.writerKey)) {
        await sess.base.append({ addWriter: ask.writerKey });
        changed = true;
      }
      await vault.putAppRecord(
        P.writerAskPath(driveKey, ask.writerKey),
        P.markWriterAskGranted(ask, ownDeviceKey)
      );
      logger.info('Added a Device to a Profile Drive', { drive: driveKey.slice(0, 8) });
    } catch (e) {
      logger.warn('Could not add a Device to a Profile Drive', { error: String(e) });
    }
  }
  for (const ask of P.writerAsksToRevoke(asks, { driveKey, deviceKeys })) {
    try {
      if (writers.includes(ask.writerKey)) {
        await sess.base.append({ removeWriter: ask.writerKey });
        changed = true;
      }
      await vault.delAppRecord(P.writerAskPath(driveKey, ask.writerKey));
      logger.info('Took a Device that left off a Profile Drive', { drive: driveKey.slice(0, 8) });
    } catch (e) {
      logger.warn('Could not take a Device off a Profile Drive', { error: String(e) });
    }
  }
  if (changed) await sess.base.update().catch(() => {});
  return changed;
}

async function checkAll() {
  for (const p of personas.values()) await checkProfile(p);
}

function usable(p) {
  return profiles.get(p.id)?.state === 'usable';
}

// Spaces
// =

// A local Space id's Root Drive key, or null (a Space whose Root Drive isn't set up yet).
export function spaceKeyOf(spaceId) {
  const space = spacesDb.getCachedAll().find((s) => s.id === Number(spaceId));
  return space?.root_drive_url ? P.driveKeyOf(space.root_drive_url) : null;
}

function spaceIdOfKey(key) {
  const space = spacesDb
    .getCachedAll()
    .find((s) => s.root_drive_url && P.driveKeyOf(s.root_drive_url) === key);
  return space ? space.id : null;
}

// The Persona a Space uses now (§4), without the usable check: what the UI shows as picked, and whose
// Sessions a page in that Space sees.
export function personaForSpaceKey(key) {
  return P.resolvePersona({
    spaceOverride: key ? overrides.get(key) : null,
    defaultId,
    personas: [...personas.values()],
  });
}

export function personaForSpaceId(spaceId) {
  return personaForSpaceKey(spaceKeyOf(spaceId));
}

// For the Spaces button: the Space's Persona, with its picture, or null.
export function shellPersona(spaceId) {
  const key = spaceKeyOf(spaceId);
  const p = personaForSpaceKey(key);
  if (!p) return null;
  return { ...view(p), from: overrides.get(key) === p.id ? 'space' : 'default' };
}

// The Persona a Space uses, as the UI shows it (title, picture, profile), or null. The Space Chat
// shows members as this (ADR-0051).
export function viewForSpaceKey(key) {
  const p = personaForSpaceKey(key);
  return p ? view(p) : null;
}

// Records for the UI
// =

function thumbUrl(p, info) {
  if (!info?.thumb) return '';
  const path = info.thumb.startsWith('/') ? info.thumb : `/${info.thumb}`;
  return `${p.profileUrl.replace(/\/$/, '')}${path}`;
}

function view(p) {
  const info = profiles.get(p.id) || { state: 'not-ready', reason: 'Checking its profile drive…' };
  return {
    id: p.id,
    label: p.label,
    email: p.email || '',
    profileUrl: p.profileUrl,
    title: info.title || '',
    description: info.description || '',
    thumbUrl: thumbUrl(p, info),
    writable: !!info.writable,
    state: info.state,
    reason: info.reason || '',
    isDefault: p.id === defaultId,
    createdAt: p.createdAt,
  };
}

/** The Personas' own Profile Drives: they answer logins, messages and vouches, so they stay open. */
export function profileKeys(): string[] {
  return [...personas.values()].map((p) => P.driveKeyOf(p.profileUrl)).filter(Boolean);
}

export function get(id) {
  return personas.get(id) || null;
}

// Everything My Library → Personas shows.
export function state() {
  const spaces = spacesDb.getCachedAll().map((s) => {
    const key = s.root_drive_url ? P.driveKeyOf(s.root_drive_url) : null;
    const resolved = personaForSpaceKey(key);
    return {
      id: s.id,
      name: s.name,
      color: s.color,
      key,
      personaId: key ? overrides.get(key) || null : null,
      resolvedId: resolved?.id || null,
    };
  });
  return {
    hasVault,
    vaultReady,
    defaultId,
    personas: P.sortPersonas([...personas.values()]).map((p) => ({
      ...view(p),
      sessions: [...sessions.values()].filter((s) => s.personaId === p.id).length,
    })),
    spaces,
  };
}

export function listSessions() {
  const spaceName = (key) =>
    spacesDb.getCachedAll().find((s) => s.root_drive_url && P.driveKeyOf(s.root_drive_url) === key)
      ?.name || 'A space not on this device';
  return P.sortSessions([...sessions.values()]).map((s) => ({
    path: P.sessionPath(s.space, s.personaId, hashOrigin(s.origin)),
    id: s.id,
    origin: s.origin,
    site: P.shortOrigin(s.origin),
    personaId: s.personaId,
    personaLabel: personas.get(s.personaId)?.label || 'A deleted Persona',
    space: s.space,
    spaceName: spaceName(s.space),
    perms: s.perms,
    vouches: s.perms.includes('vouches') ? vouchesFor(s.personaId, s.vouches || []).length : 0,
    createdAt: s.createdAt,
    expiresAt: s.expiresAt || null,
    expired: P.isExpired(s),
  }));
}

// Writes
// =

function serial<T>(fn: () => Promise<T>): Promise<T> {
  const run = writes.then(fn);
  writes = run.catch(() => {});
  return run;
}

function hashOrigin(origin) {
  return crypto.createHash('sha256').update(P.originHashInput(origin)).digest('hex');
}

function parseThumb(dataUrl) {
  const m = /^data:([a-z/+-]+);base64,(.+)$/i.exec(String(dataUrl || ''));
  if (!m || !THUMB_TYPES[m[1].toLowerCase()])
    throw new Error('Pick a PNG, JPEG, WebP or GIF picture');
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > MAX_THUMB) throw new Error('Pick a picture under 2 MB');
  return { buf, ext: THUMB_TYPES[m[1].toLowerCase()] };
}

async function writeManifest(sess, patch) {
  const manifest = (await autobases.readJson(sess, '/index.json').catch(() => null)) || {};
  const next = { ...manifest, type: 'walled.garden/person', ...patch };
  for (const k of Object.keys(next)) if (next[k] === undefined) delete next[k];
  await autobases.putInline(sess, '/index.json', JSON.stringify(next, null, 2));
  return next;
}

async function writeThumb(sess, dataUrl) {
  const { buf, ext } = parseThumb(dataUrl);
  const path = `/thumb.${ext}`;
  await autobases.writeFile(sess, path, buf);
  return path;
}

// A new Profile Drive with only /index.json (and a picture, when one is given), in the user's
// Hyperdrives list.
async function makeProfileDrive({
  title,
  description,
  thumb,
}: {
  title: string;
  description?: string;
  thumb?: string;
}) {
  const meta: { type: string; title: string; description?: string } = {
    type: 'walled.garden/person',
    title: String(title || '').slice(0, 280),
  };
  if (description) meta.description = String(description).slice(0, 1000);
  const sess = await autobases.createCollaborativeDrive(meta);
  if (thumb) {
    const path = await writeThumb(sess, thumb);
    await writeManifest(sess, { thumb: path });
  }
  await filesystem.configAutobaseDrive(sess.url, { tags: ['profile'] }).catch(() => {});
  await archivesDb
    .setMeta(sess.keyStr, { title: meta.title, type: 'autobase', writable: true })
    .catch(() => {});
  return sess;
}

// Make a Persona: a new Profile Drive, or one of the user's own (this Device made it and it has no
// other writers). The first Persona becomes the default.
/** What the user gives for a Persona: `thumb` is a data: URL, `profileUrl` an existing Profile Drive. */
export interface PersonaInput {
  label?: string;
  title?: string;
  description?: string;
  thumb?: string;
  profileUrl?: string;
  email?: string;
}

export function create({ label, title, description, thumb, profileUrl, email }: PersonaInput = {}) {
  return serial(async () => {
    const name = P.normalizeLabel(label);
    const mail = P.normalizeEmail(email); // check it before making a drive
    let url;
    let creator = null;
    if (profileUrl) {
      url = P.normalizeProfileUrl(profileUrl);
      const sess = await openProfile(url);
      if (!sess) throw new Error('That drive couldn’t be opened on this device');
      const manifest = await autobases.readJson(sess, '/index.json').catch(() => null);
      if (manifest?.type !== 'walled.garden/person')
        throw new Error(
          'That drive isn’t a profile (its index.json type isn’t walled.garden/person)'
        );
      const own =
        sess.writable &&
        sess.base?.local?.key &&
        b4a.toString(sess.base.local.key, 'hex') === sess.keyStr;
      if (!own) throw new Error('Only a profile drive made on this device can be a Persona');
      creator = sess.keyStr;
      const devices = (await vault.listDevices()).map((d) => d.key);
      const st = P.profileState({
        persona: { profileUrl: url, creator },
        vaultReady: true,
        deviceKeys: devices,
        writers: await writerKeys(sess),
        ownWriters: P.ownWriterKeys(writerAsks, { driveKey: sess.keyStr, deviceKeys: devices }),
      });
      if (st.state !== 'usable') throw new Error(st.reason);
    } else {
      const sess = await makeProfileDrive({
        title: String(title || name).trim() || name,
        description,
        thumb,
      });
      url = sess.url;
      creator = sess.keyStr;
    }
    const existing = await vault.listAppRecords(P.PERSONAS_PREFIX);
    const id = P.newPersonaId(crypto.randomBytes(10));
    const rec = P.makePersona({ id, label: name, profileUrl: url, creator, email: mail });
    await vault.putAppRecord(P.personaPath(id), rec);
    if (
      !existing.filter(P.isPersona).length &&
      !(await vault.readAppRecord(P.DEFAULT_PATH))?.personaId
    ) {
      await vault.putAppRecord(P.DEFAULT_PATH, P.makeDefault(id));
    }
    logger.info('Made a Persona', { id });
    await refresh();
    await checkProfile(rec);
    return view(rec);
  });
}

// Rename a Persona or change its email (Vault record), and change its profile (name, description,
// picture) where this Device can write the Profile Drive.
export function update(
  id: string,
  { label, title, description, thumb, email }: Omit<PersonaInput, 'profileUrl'> = {}
) {
  return serial(async () => {
    const prev = await vault.readAppRecord(P.personaPath(id));
    if (!P.isPersona(prev)) throw new Error('That Persona is gone');
    let rec = prev;
    const relabel = label !== undefined && P.normalizeLabel(label) !== prev.label;
    const remail = email !== undefined && P.normalizeEmail(email) !== (prev.email || null);
    if (relabel || remail) {
      rec = P.makePersona({ ...(relabel ? { label } : {}), ...(remail ? { email } : {}) }, prev);
      await vault.putAppRecord(P.personaPath(id), rec);
    }
    if (title !== undefined || description !== undefined || thumb) {
      const sess = await openProfile(prev.profileUrl);
      if (!sess?.writable)
        throw new Error(
          'This device can’t change that profile yet. Keep the device that made it online for a minute so it can add this one, then try again.'
        );
      const patch: { title?: string; description?: string; thumb?: string } = {};
      if (title !== undefined) patch.title = String(title).trim().slice(0, 280) || rec.label;
      if (description !== undefined)
        patch.description = String(description).trim().slice(0, 1000) || undefined;
      if (thumb) patch.thumb = await writeThumb(sess, thumb);
      await writeManifest(sess, patch);
      if (patch.title)
        await archivesDb
          .setMeta(sess.keyStr, { title: patch.title, type: 'autobase', writable: true })
          .catch(() => {});
    }
    await refresh();
    await checkProfile(rec);
    return view(rec);
  });
}

// Work that goes with a Persona when it's deleted (the Inbox: its seed, Contacts and Messages,
// ADR-0036 §7.4). Registered by bg/hyper/inbox.js, which imports this module.
const removeHooks = [];
export function onRemove(fn) {
  removeHooks.push(fn);
}

// Delete a Persona and its Sessions (each open page gets `change`). Spaces that named it fall back to
// the default; if it was the default there is none until the user picks one. The Profile Drive stays.
export function remove(id) {
  return serial(async () => {
    for (const fn of removeHooks) {
      try {
        await fn(id);
      } catch (e) {
        logger.warn('Could not clean up after a Persona', { error: String(e) });
      }
    }
    for (const path of await vault.listAppRecordPaths(P.SESSIONS_PREFIX)) {
      if (P.parseSessionPath(path)?.personaId === id) await vault.delAppRecord(path);
    }
    for (const s of await vault.listSpaces()) {
      if (s?.persona === id && s.rootDriveKey && !s.movedTo)
        await vault.putSpaceShare(s.rootDriveKey, { persona: undefined });
    }
    const def = await vault.readAppRecord(P.DEFAULT_PATH);
    if (def?.personaId === id) await vault.putAppRecord(P.DEFAULT_PATH, P.makeDefault(null));
    const gone = await vault.readAppRecord(P.personaPath(id));
    await vault.delAppRecord(P.personaPath(id));
    // Its Profile Drive's writer asks, unless another Persona uses the same Drive.
    const driveKey = P.driveKeyOf(gone?.profileUrl);
    if (
      driveKey &&
      ![...personas.values()].some((p) => p.id !== id && P.driveKeyOf(p.profileUrl) === driveKey)
    ) {
      for (const path of await vault.listAppRecordPaths(P.writersPrefix(driveKey)))
        await vault.delAppRecord(path);
    }
    logger.info('Deleted a Persona', { id });
    await refresh();
  });
}

export function setDefault(id) {
  return serial(async () => {
    if (id && !P.isPersona(await vault.readAppRecord(P.personaPath(id))))
      throw new Error('That Persona is gone');
    await vault.putAppRecord(P.DEFAULT_PATH, P.makeDefault(id || null));
    await refresh();
  });
}

// Set a Space's own Persona, or clear it (null) so the Space uses the default. The Space's Vault
// record carries it, so it follows the user to their other Devices (and a Shared Space is bound per
// Member: the record is theirs, not the Space Library's).
export function setSpacePersona(spaceId, id) {
  return serial(async () => {
    const space = await spacesDb.get(Number(spaceId));
    if (!space) throw new Error('That Space is gone');
    if (!space.root_drive_url) await filesystem.getOrSetupSpaceDrive(space);
    const fresh = await spacesDb.get(Number(spaceId));
    const key = P.driveKeyOf(fresh.root_drive_url);
    if (!key) throw new Error('That Space isn’t ready yet');
    if (id && !P.isPersona(await vault.readAppRecord(P.personaPath(id))))
      throw new Error('That Persona is gone');
    // The record must exist: a Space made before the Vault isn't indexed yet.
    await vault.ensureVault();
    if (!(await vault.listSpaces()).some((s) => s.rootDriveKey === key && !s.movedTo))
      await vault.registerSpace(fresh, key);
    await vault.putSpaceShare(key, { persona: id || undefined });
    await refresh();
  });
}

// The Vault forgot a Space (the user left it): its Sessions go too. Its override went with its record.
export function forgetSpace(spaceKey) {
  return serial(async () => {
    for (const path of await vault.listAppRecordPaths(P.sessionsPrefix(spaceKey)))
      await vault.delAppRecord(path);
    await refresh();
  });
}

// Sessions
// =

// The live Session a page at `url` in Space `spaceId` has: the one for its Space's current Persona.
export function sessionFor(url, spaceId) {
  const origin = P.sessionOrigin(url);
  const key = spaceKeyOf(spaceId);
  if (!origin || !key) return null;
  const p = personaForSpaceKey(key);
  if (!p) return null;
  const s = sessions.get(P.sessionPath(key, p.id, hashOrigin(origin)));
  return s && !P.isExpired(s) ? s : null;
}

// Does the page's live Session grant this permission token? The permission engine's only question.
export function sessionGrants(url, spaceId, token) {
  return P.sessionGrants(sessionFor(url, spaceId), token);
}

// The Vouches a Session shows its site (ADR-0045 §5), from bg/ui/vouches.js, which imports this
// module and registers itself here.
let vouchesFor = (_personaId, _ids) => [];
export function onSessionVouches(fn) {
  vouchesFor = fn;
}

// What a page sees of its Session (null when it has none).
export function sessionViewFor(url, spaceId) {
  const s = sessionFor(url, spaceId);
  if (!s) return null;
  const p = personas.get(s.personaId);
  const info = p ? profiles.get(p.id) : null;
  const profile = p
    ? { url: p.profileUrl, title: info?.title || p.label, thumb: info?.thumb || '' }
    : null;
  const vouches = s.perms.includes('vouches') ? vouchesFor(s.personaId, s.vouches || []) : null;
  return P.sessionView(s, profile, p?.email || null, vouches);
}

// For site-info and the location bar: who you are on this site, and what the Session can do.
export function siteSession(url, spaceId) {
  const s = sessionFor(url, spaceId);
  if (!s) return null;
  const p = personas.get(s.personaId);
  return {
    path: P.sessionPath(s.space, s.personaId, hashOrigin(s.origin)),
    origin: s.origin,
    perms: s.perms,
    vouches: s.perms.includes('vouches') ? vouchesFor(s.personaId, s.vouches || []).length : 0,
    createdAt: s.createdAt,
    expiresAt: s.expiresAt || null,
    persona: p ? view(p) : null,
  };
}

// Make (or widen) the Session for this origin, Persona and Space. A Session already there keeps its id.
// `vouches`: the ids of the Vouches the user ticked (with the `vouches` permission).
export function grant({ origin, spaceKey, personaId, perms, vouches = [], maxAge }) {
  return serial(async () => {
    const path = P.sessionPath(spaceKey, personaId, hashOrigin(origin));
    const prev = await vault.readAppRecord(path);
    const id =
      P.isSession(prev) && !P.isExpired(prev) ? prev.id : P.newSessionId(crypto.randomBytes(16));
    const rec = P.makeSession({ id, origin, personaId, space: spaceKey, perms, vouches, maxAge });
    await vault.putAppRecord(path, rec);
    await refresh();
    return rec;
  });
}

// End a Session by its path (My Library, site-info) or for a page (its revoke()).
export function endSession(path) {
  return serial(async () => {
    if (!P.parseSessionPath(path)) throw new Error('That isn’t a Session');
    if (await vault.readAppRecord(path)) await vault.delAppRecord(path);
    await refresh();
  });
}

export async function endSessionFor(url, spaceId) {
  const s = sessionFor(url, spaceId);
  if (s) await endSession(P.sessionPath(s.space, s.personaId, hashOrigin(s.origin)));
}

async function sweepExpired() {
  if (!vaultReady) return;
  const expired = [...sessions.entries()].filter(([, s]) => P.isExpired(s));
  if (!expired.length) return;
  await serial(async () => {
    for (const [path] of expired)
      if (await vault.readAppRecord(path)) await vault.delAppRecord(path);
  });
  await refresh();
}

// For the login prompt
// =

// The Personas to offer, each checked now (the writer check runs on every requestLogin), and the
// one the Space resolves to among the usable ones.
export async function loginChoices(spaceId) {
  const key = spaceKeyOf(spaceId);
  const list = P.sortPersonas([...personas.values()]);
  await Promise.all(list.map((p) => checkProfile(p)));
  const picked = P.resolvePersona({
    spaceOverride: key ? overrides.get(key) : null,
    defaultId,
    personas: list,
    usable,
  });
  return {
    spaceKey: key,
    personas: list.map(view),
    pickedId: picked?.id || null,
    vaultReady,
    hasVault,
  };
}

export function isUsable(id) {
  const p = personas.get(id);
  return !!p && usable(p);
}

// Adding a writer to a Persona's Profile Drive warns first (ADR-0031 §5): a writer that isn't one
// of the user's Devices stops the Persona logging in. Resolves when the user goes ahead; throws
// UserDeniedError when they don't. Does nothing for any other drive, or for one of their Devices.
export async function confirmProfileWriter(sender, url, writerKey) {
  const key = P.driveKeyOf(url);
  const p = key ? [...personas.values()].find((x) => P.driveKeyOf(x.profileUrl) === key) : null;
  if (!p) return;
  if (writerKey && deviceKeys.includes(String(writerKey).toLowerCase())) return;
  let win = null;
  try {
    win = (sender && findWebContentsParentWindow(sender)) || BrowserWindow.getFocusedWindow();
  } catch {}
  const opts: Electron.MessageBoxOptions = {
    type: 'warning',
    buttons: ['Cancel', 'Add a writer anyway'],
    defaultId: 0,
    cancelId: 0,
    message: `This is the drive for your Persona “${p.label}”.`,
    detail: 'Adding another writer means you can’t log in with it.',
  };
  const { response } = win
    ? await dialog.showMessageBox(win, opts)
    : await dialog.showMessageBox(opts);
  if (response !== 1) throw new UserDeniedError();
}

// For the Persona Inbox (bg/hyper/inbox.js, ADR-0036)
// =

// Every Persona, with whether it passed the writer check (§7.3: an Inbox runs only on a usable one).
export function inboxPersonas() {
  return [...personas.values()].map((p) => ({
    id: p.id,
    label: p.label,
    profileUrl: p.profileUrl,
    usable: usable(p),
  }));
}

export function deviceInfo() {
  return { vaultReady, deviceKey: ownDeviceKey, deviceKeys: [...deviceKeys] };
}

// A Profile Drive's /index.json, or null when it can't be read in time. Only looks the drive up;
// this Device doesn't announce a stranger's profile (ADR-0036 §6.3).
export async function readProfileManifest(url) {
  const key = P.driveKeyOf(url);
  if (!key) return null;
  const own = [...personas.values()].some((p) => P.driveKeyOf(p.profileUrl) === key);
  const sess = await withTimeout(
    autobases.getOrLoadCollaborativeDrive(key, own ? {} : { lookupOnly: true }).catch(() => null),
    LOAD_TIMEOUT
  );
  if (!sess) return null;
  await withTimeout(
    sess.base.update().catch(() => {}),
    LOAD_TIMEOUT
  );
  return autobases.readJson(sess, '/index.json').catch(() => null);
}

// One JSON file from a Profile Drive (Vouches, ADR-0045): { value } with the file's JSON, or
// { value: null } when it has none; null when the drive couldn't be read in time or hasn't synced
// (no /index.json yet), so a reader says "Couldn't check" and never "withdrawn". Like
// readProfileManifest, a stranger's drive is only looked up.
export async function readProfileFile(url, path) {
  const key = P.driveKeyOf(url);
  if (!key) return null;
  const own = [...personas.values()].some((p) => P.driveKeyOf(p.profileUrl) === key);
  const sess = await withTimeout(
    autobases.getOrLoadCollaborativeDrive(key, own ? {} : { lookupOnly: true }).catch(() => null),
    LOAD_TIMEOUT
  );
  if (!sess) return null;
  await withTimeout(
    sess.base.update().catch(() => {}),
    LOAD_TIMEOUT
  );
  const manifest = await withTimeout(
    autobases.readJson(sess, '/index.json').catch(() => null),
    LOAD_TIMEOUT
  );
  if (!manifest) return null;
  if (path === '/index.json') return { value: manifest };
  const value = await withTimeout(
    autobases.readJson(sess, path).catch(() => null),
    LOAD_TIMEOUT
  );
  return { value: value ?? null };
}

// Write one JSON file into a Persona's own Profile Drive, or remove it (null). False when this
// Device can't write the drive yet; another of the user's Devices will.
export function writeProfileFile(id, path, obj) {
  return serial(async () => {
    const p = personas.get(id);
    if (!p) return false;
    const sess = await openProfile(p.profileUrl);
    if (!sess?.writable) return false;
    if (obj == null) {
      if (await autobases.readJson(sess, path).catch(() => null))
        await autobases.deletePath(sess, path);
    } else {
      await autobases.putInline(sess, path, JSON.stringify(obj, null, 2));
    }
    return true;
  });
}

// Write (or with null, remove) the `inbox` field of a Persona's Profile Drive. False when this
// Device can't write the drive yet; another of the user's Devices will.
export function writeProfileInbox(id, inbox) {
  return serial(async () => {
    const p = personas.get(id);
    if (!p) return false;
    const sess = await openProfile(p.profileUrl);
    if (!sess?.writable) return false;
    await writeManifest(sess, { inbox: inbox || undefined });
    return true;
  });
}

export { spaceIdOfKey };
