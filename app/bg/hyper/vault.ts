//
// The Vault: a single user's identity-level Collaborative Drive (Autobase) that indexes
// their Spaces (by Root Drive key) and trusted Devices (by writer key). It is the root of
// trust for multi-device sync — every Device the user owns is a Writer of the Vault.
//
// See docs/multi-device-protocol.md and ADR-0006 (the Vault).
//
// The Vault reuses the exact Autobase shape of every Collaborative Drive (autobases.js
// _openFn/_applyFn): a single Hyperbee view, ops { op:'put'|'del', path, data, encoding? },
// { addWriter, profileUrl? } and { removeWriter }. Vault index records are ordinary put-ops
// at /.vault/* paths so both nomad and mobile persist them with the shared apply function.

import b4a from 'b4a';
import { EventEmitter } from 'events';
import * as logLib from '../logger';
import * as autobases from './autobases';
import * as daemon from './daemon';
import * as drives from './drives';
import * as settingsDb from '../dbs/settings';
import * as spacesDb from '../dbs/spaces';
import * as pdb from '../dbs/profile-data-db';
import * as peerRules from '../../../shared/peers.mjs';
import { deletedSpace, isDeletedSpace, personalTaken } from '../../../shared/space-records.mjs';
import { HOME_SPACES_PREFIX } from '../../../shared/home-layout.mjs';
import { SPACE_KEYED_PREFIXES, staleMovedCopies } from '../../lib/personal-merge';

const logger = logLib.get().child({ category: 'hyper', subcategory: 'vault' });

const VAULT_KEY_SETTING = 'vault_key';
const PENDING_ROOT_MOVE_SETTING = 'vault_pending_root_move';
// The solo Vault this Device left to join another one, until its data is copied across.
const CARRY_FROM_SETTING = 'vault_carry_from';
const VAULT_VERSION = 1;
// The Vault opens on the root store: a Device that joined by pairing was approved with its root
// `local` core as its writer key (device-pairing.js submitInvite), and the first open must use it.
const VAULT_OPEN = { root: true };

const META_PATH = '/.vault/meta.json';
const SPACES_PREFIX = '/.vault/spaces/';
const DEVICES_PREFIX = '/.vault/devices/';
// Settings that follow the user to every Device (bg/hyper/synced-settings.js): one record per key,
// { key, value, updatedAt }, so two Devices changing different settings never overwrite each other.
const SETTINGS_PREFIX = '/.vault/settings/';
// The user's own data a solo Vault brings along when this Device joins another Vault: Reader
// subscriptions, Notes (ADR-0017), names (shared/names.mjs), Highlights (ADR-0020), Mods
// (ADR-0023), AI memory (ADR-0032), AI skills (ADR-0034), each Space's own Notes and Names (ADR-0029), Drafts (ADR-0012), and Personas and Sessions (ADR-0031). The rest (meta, Spaces, Devices, settings) belongs to the Vault being joined.
const READER_PREFIX = '/.vault/reader/';
const NOTES_PREFIX = '/.vault/notes/';
const NAMES_PREFIX = '/.vault/names/';
const HIGHLIGHTS_PREFIX = '/.vault/highlights/';
const MODS_PREFIX = '/.vault/mods/';
// What the user's assistant remembers about them (shared/ai-memory.mjs, ADR-0032).
const AI_MEMORY_PREFIX = '/.vault/ai-memory/';
// The instructions the user gives their assistant for kinds of tasks (shared/ai-skills.mjs, ADR-0034).
const AI_SKILLS_PREFIX = '/.vault/ai-skills/';
// Each Space's own Notes and Names (ADR-0029), keyed by its Root Drive key like the Reader's.
const SPACE_LIB_PREFIX = '/.vault/space-lib/';
const DRAFTS_PREFIX = '/.drafts/';
// The user's Personas, their default and the Sessions sites hold (shared/personas.mjs, ADR-0031). A
// default already in the joined Vault wins, like any record already there.
const PERSONAS_PREFIX = '/.vault/personas/';
const PERSONA_DEFAULT_PREFIX = '/.vault/persona-default.json';
const SESSIONS_PREFIX = '/.vault/sessions/';
// Each Persona's Inbox seed, its Contacts and its Messages (shared/inbox.mjs, ADR-0036).
const INBOX_PREFIX = '/.vault/inbox/';
const CONTACTS_PREFIX = '/.vault/contacts/';
const MESSAGES_PREFIX = '/.vault/messages/';
// Each Device's open tabs (shared/open-tabs.mjs). Not carried: they belong to the Device.
const OPEN_TABS_PREFIX = '/.vault/tabs/';
const CARRY_PREFIXES = [
  READER_PREFIX,
  NOTES_PREFIX,
  NAMES_PREFIX,
  HIGHLIGHTS_PREFIX,
  MODS_PREFIX,
  AI_MEMORY_PREFIX,
  AI_SKILLS_PREFIX,
  SPACE_LIB_PREFIX,
  DRAFTS_PREFIX,
  PERSONAS_PREFIX,
  PERSONA_DEFAULT_PREFIX,
  SESSIONS_PREFIX,
  INBOX_PREFIX,
  CONTACTS_PREFIX,
  MESSAGES_PREFIX,
];

// Emits 'changed' when this Device switches to another Vault, so code that follows the Vault's
// updates (bg/web-apis/bg/vault-apps.ts watch) can follow the new one.
export const events = new EventEmitter();

// Identity & lifecycle
// =

export async function getVaultKey() {
  const key = await settingsDb.get(VAULT_KEY_SETTING);
  return key || null;
}

export function hasVault() {
  return getVaultKey().then((k) => !!k);
}

// Returns the writable Vault session, creating + persisting it if this Device has none yet.
// Idempotent: a second caller during creation reuses the persisted key.
// Two first writes at once (a Note and an Asset saved together on a new computer) must make one
// Vault, not two: the second would replace the first as `vault_key`, and whatever was written to the
// first would be lost.
let _creating: Promise<any> | null = null;
export async function ensureVault({ profileUrl }: { profileUrl?: string } = {}) {
  if (_creating) await _creating.catch(() => {});
  const existing = await getVaultKey();
  if (existing) return autobases.getOrLoadCollaborativeDrive(existing, VAULT_OPEN);
  if (!_creating) _creating = createVault({ profileUrl }).finally(() => (_creating = null));
  return _creating;
}

let _carryWatched = false;

export async function getVault() {
  const key = await getVaultKey();
  if (!key) return null;
  const sess = await autobases.getOrLoadCollaborativeDrive(key, VAULT_OPEN);
  // A copy from a left Vault that a restart cut short: finish it once the Vault is writable.
  if (!_carryWatched && sess) {
    _carryWatched = true;
    _watchCarry(sess);
  }
  // Follow the Vault this Device is in now: after it leaves a solo Vault to join another, the old
  // one's updates no longer say anything about the user's Spaces.
  if (sess?.base && sess.base !== _spacesBase) _watchVaultSpaces(sess);
  return sess;
}

// Spaces are shared: one made on another Device (the phone, say) shows up here while this Device
// runs, not only when it pairs. Debounced, because a sync brings many updates in a row. Emits
// 'spaces-synced' when it added or removed any, so the shell can redraw its Space list.
let _spacesBase = null;
let _spacesRun = null;
let _spacesTimer = null;
function _watchVaultSpaces(sess) {
  if (_spacesBase && _spacesRun) _spacesBase.removeListener('update', _spacesRun);
  _spacesBase = sess.base;
  const run = (_spacesRun = () => {
    clearTimeout(_spacesTimer);
    _spacesTimer = setTimeout(() => {
      syncSpacesFromVault()
        .then((res) => {
          if (res.created || res.deleted?.length) events.emit('spaces-synced', res);
        })
        .catch((e) => logger.warn('Could not sync spaces from the vault', { error: e.toString() }));
    }, 2000);
  });
  sess.base.on('update', run);
  run();
}

// A Vault that this Device created and no other Device has joined. A Device can leave such a Vault
// to join another one (adoptVault); one that has its own Vault otherwise can't. A Vault this Device
// joined is never solo, even with every other Device removed: its writer core is the Device's root
// writer core, which the Vault being joined needs too (multi-device-protocol §3).
export async function isSolo(sess = null) {
  sess = sess || (await getVault());
  if (!sess) return true;
  const base = sess.base;
  if (!base?.local?.key || !b4a.equals(base.local.key, base.key)) return false;
  const own = b4a.toString(base.local.key, 'hex');
  const devices = await _readPrefix(sess, DEVICES_PREFIX);
  return devices.every((d) => d.key === own);
}

// Candidate side: this Device just paired into an existing Vault. Persist the received key and
// load the base (writable once the member's addWriter has linearised). Callers then sync Spaces
// from the Vault index. A Device with its own solo Vault leaves it and brings its data along
// (CARRY_PREFIXES); any other existing Vault is refused.
export async function adoptVault(vaultKey) {
  const existing = await getVaultKey();
  const leaving = existing && existing !== vaultKey;
  if (leaving) {
    if (!(await isSolo())) throw new Error('This Device already belongs to a Vault');
    await settingsDb.set(CARRY_FROM_SETTING, existing);
    logger.info('Leaving a solo vault to join another', { from: existing, to: vaultKey });
  }
  await settingsDb.set(VAULT_KEY_SETTING, vaultKey);
  const sess = await autobases.loadCollaborativeDrive(vaultKey, VAULT_OPEN);
  logger.info('Adopted vault', { key: vaultKey, writable: sess?.writable });
  if (leaving) {
    events.emit('changed', { key: vaultKey });
    _watchCarry(sess);
  }
  return sess;
}

// Copy the data of the solo Vault this Device left (CARRY_FROM_SETTING) into the current Vault.
// The new Vault turns writable only after the inviting Device's addWriter linearises, so try now
// and again on each update until the copy is done. The old Vault stays on disk, unused.
function _watchCarry(sess) {
  const base = sess?.base;
  const tryCarry = () =>
    runPendingCarry()
      .then((done) => {
        if (done && base) base.removeListener('update', tryCarry);
      })
      .catch((e) =>
        logger.warn('Could not copy data from the old vault yet', { error: e.toString() })
      );
  if (base) base.on('update', tryCarry);
  tryCarry();
}

let _carrying = null;

// Resolves true when there is nothing (left) to copy.
export function runPendingCarry() {
  if (!_carrying) _carrying = _carry().finally(() => (_carrying = null));
  return _carrying;
}

async function _carry() {
  const from = await settingsDb.get(CARRY_FROM_SETTING);
  if (!from) return true;
  const to = await getVault();
  if (!to || !to.writable) return false;
  const old = await autobases.getOrLoadCollaborativeDrive(from);
  let copied = 0;
  for (const prefix of CARRY_PREFIXES) {
    for (const { path, value } of await _readPrefixEntries(old, prefix)) {
      if (_isAssetPath(path)) continue;
      if (await _carryRecord(to, path, value)) copied++;
    }
  }
  // A Space's Assets are files, not records: copied as they are, the new Vault's blob core holding
  // the bytes. One the new Vault has already stays.
  const have = new Set((await autobases.listRecords(to, SPACE_LIB_PREFIX)).map((r) => r.path));
  copied += (
    await autobases.copyFiles(
      old,
      SPACE_LIB_PREFIX,
      to,
      SPACE_LIB_PREFIX,
      (p) => _isAssetPath(p) && !have.has(p)
    )
  ).length;
  await settingsDb.set(CARRY_FROM_SETTING, '');
  autobases.unloadCollaborativeDrive(from);
  logger.info('Copied data from the old vault', { from, copied });
  return true;
}

// Put one record from the old Vault, unless the new Vault already has a better one: a Note keeps
// the newer edit, read marks are merged, and anything else already there wins.
async function _carryRecord(sess, path, value) {
  const have = await autobases.readJson(sess, path);
  if (have) {
    const isNote =
      path.startsWith(NOTES_PREFIX) ||
      (path.startsWith(SPACE_LIB_PREFIX) && path.includes('/notes/'));
    if (isNote && value?.updatedAt > have.updatedAt) {
      await _putRecord(sess, path, value);
      return true;
    }
    if (path.startsWith(READER_PREFIX) && path.endsWith('/read.json')) {
      const read = [...new Set([...(have.read || []), ...(value?.read || [])])].sort();
      if (read.length === (have.read || []).length) return false;
      await _putRecord(sess, path, { read });
      return true;
    }
    return false;
  }
  await _putRecord(sess, path, value);
  return true;
}

async function createVault({ profileUrl }: { profileUrl?: string } = {}) {
  const sess = await autobases.createCollaborativeDrive({
    type: 'nomad/vault',
    version: VAULT_VERSION,
  });
  await settingsDb.set(VAULT_KEY_SETTING, sess.keyStr);
  await _putRecord(sess, META_PATH, {
    version: VAULT_VERSION,
    createdAt: new Date().toISOString(),
    profileUrl: profileUrl || null,
  });
  logger.info('Created vault', { key: sess.keyStr });
  events.emit('changed', { key: sess.keyStr });
  return sess;
}

// Index reads
// =

export async function getMeta() {
  const sess = await getVault();
  if (!sess) return null;
  return _readRecord(sess, META_PATH);
}

// The Vault's Space records, `movedTo` pointers included. A deleted Space's tombstone
// (shared/space-records.mjs) is left out: only the sync below needs those.
export async function listSpaces() {
  return (await _listSpaceRecords()).filter((s) => !isDeletedSpace(s));
}

async function _listSpaceRecords() {
  const sess = await getVault();
  if (!sess) return [];
  return _readPrefix(sess, SPACES_PREFIX);
}

export async function listDevices() {
  const sess = await getVault();
  if (!sess) return [];
  return _readPrefix(sess, DEVICES_PREFIX);
}

// How many Devices other than this one are in the Vault.
export async function otherDeviceCount() {
  const sess = await getVault();
  if (!sess) return 0;
  const own = sess.base?.local?.key ? b4a.toString(sess.base.local.key, 'hex') : null;
  return (await _readPrefix(sess, DEVICES_PREFIX)).filter((d) => d.key !== own).length;
}

// The synced settings as { key: value }. Empty with no Vault.
export async function listSyncedSettings() {
  const sess = await getVault();
  if (!sess) return {};
  const out = {};
  for (const rec of await _readPrefix(sess, SETTINGS_PREFIX)) {
    if (rec && typeof rec.key === 'string') out[rec.key] = rec.value;
  }
  return out;
}

// App records: the Reader's and Notes' data (shared/vault-apps.mjs, ADR-0017), and Highlights. Reads give null / []
// with no Vault. Callers create the Vault on first use (ensureVault): this Device can still join
// another Vault later, since a solo Vault comes along (adoptVault).

export async function readAppRecord(path) {
  const sess = await getVault();
  if (!sess) return null;
  return _readRecord(sess, path);
}

export async function listAppRecords(prefix) {
  const sess = await getVault();
  if (!sess) return [];
  return _readPrefix(sess, prefix);
}

export async function putAppRecord(path, obj) {
  await _putRecord(await _writableVault(), path, obj);
}

export async function delAppRecord(path) {
  await _delRecord(await _writableVault(), path);
}

// The paths of the records under `prefix`, for deleting them.
export async function listAppRecordPaths(prefix) {
  const sess = await getVault();
  if (!sess) return [];
  return (await _readPrefixEntries(sess, prefix)).map((r) => r.path);
}

// The records under `prefix` with their paths: [{ path, value }].
export async function listAppRecordEntries(prefix: string): Promise<Array<{ path: string; value: any }>> {
  const sess = await getVault();
  if (!sess) return [];
  return _readPrefixEntries(sess, prefix);
}

// This Device's key in the Vault (its writer core), when the Vault is open and writable here.
export async function writableDeviceKey(): Promise<string | null> {
  const sess = await getVault();
  const localKey = sess?.base?.local?.key;
  if (!sess || !sess.writable || !localKey) return null;
  return b4a.toString(localKey, 'hex');
}

// Set a Space's sharing fields on its Vault record (ADR-0029): `library`, `role`, `memberId`,
// `confirmed`, `removed`. The user's other Devices read the Space's library from there.
export async function putSpaceShare(rootDriveKey, fields) {
  const sess = await _writableVault();
  const path = `${SPACES_PREFIX}${rootDriveKey}.json`;
  const existing = await _readRecord(sess, path);
  if (!existing || existing.movedTo) throw new Error('This Space isn’t in your Vault');
  await _putRecord(sess, path, { ...existing, ...fields });
}

// Forget a Space the user deleted or left: its record becomes a tombstone, so their other Devices
// drop their copy (syncSpacesFromVault, the phone's spacesMerge.ts) and none publishes it again.
// Does nothing without a Vault: the Space was only ever on this Device.
export async function removeSpace(rootDriveKey) {
  if (!(await getVault())) return false;
  const sess = await _writableVault();
  await _putRecord(sess, `${SPACES_PREFIX}${rootDriveKey}.json`, deletedSpace(rootDriveKey));
  logger.info('Removed space from vault', { rootDriveKey });
  return true;
}

async function _writableVault() {
  const sess = await ensureVault();
  if (!sess.writable) {
    throw new Error(
      'This device can’t write to your Vault yet. Keep your other device online until it syncs, then try again.'
    );
  }
  return sess;
}

// Index writes
// =

// Store a synced setting for the user's other Devices. Returns false with no Vault (nothing to
// sync with yet). Never creates a Vault just for this.
export async function putSyncedSetting(key, value) {
  const sess = await getVault();
  if (!sess) return false;
  await _putRecord(sess, `${SETTINGS_PREFIX}${key}.json`, {
    key,
    value,
    updatedAt: new Date().toISOString(),
  });
  return true;
}

// Record a Space in the Vault so other Devices can discover and replicate its Root Drive.
// Keyed by rootDriveKey (globally stable) — NOT space.id, which is a device-local autoincrement
// and would collide/diverge across Devices. originId is a non-authoritative hint only.
// Returns false (wrote nothing) for a Device that joined someone else's Vault: the Vault's
// Personal belongs to the Device that published it first, and indexing this Device's default
// Space (id 1) under its own key would leave two Personals in the Vault — then the phone picks
// between them and can move the user's tabs and recent sites to the newcomer's (#349).
export async function registerSpace(space, rootDriveKey) {
  const sess = await ensureVault();
  if (space.id === 1 && personalTaken(await _listSpaceRecords(), rootDriveKey)) {
    logger.info('Kept this Device\'s default Space out of the Vault: another Device already published the Personal one', {
      rootDriveKey,
    });
    return false;
  }
  await _putRecord(sess, `${SPACES_PREFIX}${rootDriveKey}.json`, {
    rootDriveKey,
    name: space.name,
    icon: space.icon,
    color: space.color,
    sortOrder: space.sort_order ?? 0,
    originId: space.id,
    // The default Personal Space. A paired phone shows this one as its own Personal.
    ...(space.id === 1 ? { personal: true } : {}),
    createdAt: space.created_at || new Date().toISOString(),
  });
  logger.info('Registered space in vault', { spaceId: space.id, rootDriveKey });
  return true;
}

// Publish one local Space to the Vault index, so the user's other Devices pick it up. Each of them
// then asks to write the Space's Root Drive with its own key for it (bg/hyper/drive-writers.ts,
// ADR-0026 amendment), never with its Vault key (see _neverAddVaultKeys). An existing record gets
// the Space's current name, icon and color. Does nothing without a writable Vault: an unpaired
// Device keeps its Spaces local, and making a Space must not make a Vault. Returns true when it
// wrote to the Vault.
export async function publishSpace(space) {
  if (!space?.root_drive_url) return false;
  const sess = await getVault();
  if (!sess || !sess.writable) return false;
  const rootDriveKey = drives.fromURLToKey(space.root_drive_url);
  if (!rootDriveKey) return false;
  const path = `${SPACES_PREFIX}${rootDriveKey}.json`;
  const existing = await _readRecord(sess, path);
  if (existing?.movedTo || isDeletedSpace(existing)) return false;
  if (existing) {
    if (
      existing.name === space.name &&
      existing.icon === space.icon &&
      existing.color === space.color
    )
      return false;
    await _putRecord(sess, path, {
      ...existing,
      name: space.name,
      icon: space.icon,
      color: space.color,
    });
    logger.info('Updated space in vault', { spaceId: space.id, rootDriveKey });
    return true;
  }
  return await registerSpace(space, rootDriveKey);
}

// Queue a Root Drive move and try it now. The queue (a "<fromKey>:<toKey>" setting) outlives a failed
// attempt: setup updates the local space record first, so once that is saved, nothing else on this
// Device remembers the old key.
export async function queueSpaceRootMove(fromKey, toKey) {
  await settingsDb.set(PENDING_ROOT_MOVE_SETTING, `${fromKey}:${toKey}`);
  return runPendingSpaceRootMove();
}

// Retry a queued Root Drive move. Setup calls this on every start; it clears the queue once the
// move is done (or there is no Vault record to move).
export async function runPendingSpaceRootMove() {
  const pending = await settingsDb.get(PENDING_ROOT_MOVE_SETTING);
  if (!pending) return;
  const [fromKey, toKey] = String(pending).split(':');
  if (fromKey && toKey && fromKey !== toKey) await moveSpaceRoot(fromKey, toKey);
  await settingsDb.set(PENDING_ROOT_MOVE_SETTING, '');
}

// A Space's Root Drive got a new key on this Device (setup recreates an unusable root drive).
// Index the Space under the new key and leave the old record as a `movedTo` pointer, so paired
// Devices repoint their copy of the Space instead of adding a second one. Writers of the old Root
// Drive are not Writers of the new one: each Device asks for the new one (bg/hyper/drive-writers.ts).
export async function moveSpaceRoot(fromKey, toKey) {
  const sess = await getVault();
  if (!sess) return;
  const old = await _readRecord(sess, `${SPACES_PREFIX}${fromKey}.json`);
  if (!old || old.movedTo) {
    logger.info('No space root to move in vault', {
      fromKey,
      toKey,
      found: !!old,
      movedTo: old?.movedTo,
    });
    return;
  }
  await _putRecord(sess, `${SPACES_PREFIX}${toKey}.json`, { ...old, rootDriveKey: toKey });
  await _putRecord(sess, `${SPACES_PREFIX}${fromKey}.json`, {
    rootDriveKey: fromKey,
    movedTo: toKey,
  });
  // The Space's Reader subscriptions (ADR-0017), its own Notes and Names (ADR-0029) and its home
  // page (ADR-0048) are keyed by its Root Drive key: move them too.
  for (const prefix of [READER_PREFIX, SPACE_LIB_PREFIX, HOME_SPACES_PREFIX]) {
    const from = `${prefix}${fromKey}/`;
    for (const { path, value } of await _readPrefixEntries(sess, from)) {
      if (_isAssetPath(path)) continue;
      await _carryRecord(sess, `${prefix}${toKey}/${path.slice(from.length)}`, value);
    }
  }
  // Its Assets are files (shared/assets.mjs): they move as they are.
  await autobases.copyFiles(
    sess,
    `${SPACE_LIB_PREFIX}${fromKey}/assets/`,
    sess,
    `${SPACE_LIB_PREFIX}${toKey}/assets/`
  );
  logger.info('Moved space root in vault', { fromKey, toKey });
}

// Fold one Space's Vault records into another's (app/lib/personal-merge.ts): a computer's own
// Personal Space merging into the Vault's. Every Space-keyed record under `fromKey` is carried to
// the same place under `intoKey` (a Note keeps its newer edit, read marks are merged, anything else
// already there wins); Assets keep their blob pointers, so no file is copied. `fromKey`'s own Space
// record, if a desktop from before #349 indexed one, becomes a `movedTo` pointer, so the user's other
// Devices drop their copy of it. Nothing under `fromKey` is deleted: running it again after a restart
// picks up what was written there in between. Returns how many records it carried.
export async function mergeSpaceRecords(fromKey: string, intoKey: string): Promise<number> {
  const sess = await getVault();
  if (!sess || !sess.writable || !fromKey || !intoKey || fromKey === intoKey) return 0;
  let carried = 0;
  for (const prefix of SPACE_KEYED_PREFIXES) {
    const from = `${prefix}${fromKey}/`;
    for (const { path, value } of await _readPrefixEntries(sess, from)) {
      if (_isAssetPath(path)) continue;
      if (await _carryRecord(sess, `${prefix}${intoKey}/${path.slice(from.length)}`, value)) carried++;
    }
  }
  const fromAssets = `${SPACE_LIB_PREFIX}${fromKey}/assets/`;
  const intoAssets = `${SPACE_LIB_PREFIX}${intoKey}/assets/`;
  const have = new Set((await autobases.listRecords(sess, intoAssets)).map((r) => r.path));
  for (const { path, record } of await autobases.listRecords(sess, fromAssets)) {
    const dest = intoAssets + path.slice(fromAssets.length);
    if (!record || have.has(dest)) continue;
    await sess.base.append({
      op: 'put',
      path: dest,
      metadata: record.metadata,
      blob: record.blob || null,
      value: record.value || null,
    });
    carried++;
  }
  const own = await _readRecord(sess, `${SPACES_PREFIX}${fromKey}.json`);
  if (own && !own.movedTo && !isDeletedSpace(own)) {
    await _putRecord(sess, `${SPACES_PREFIX}${fromKey}.json`, { rootDriveKey: fromKey, movedTo: intoKey });
  }
  await sess.base.update();
  logger.info('Merged a space into another in the vault', { fromKey, intoKey, carried });
  return carried;
}

// _neverAddVaultKeys: a Device's key in the Vault is its Vault writer core, so it must never be
// added as a Writer of a Root Drive (or any other drive). The drive would take that core's Vault
// ops into its own view (every Note, Reader feed, Name and Device record), and the core's
// checkpoints name the Vault's system core, so once two such Writers index the drive, Autobase
// fast-forwards it to a system it can't find and closes it ("Cannot read properties of null
// (reading 'core')" in _applyFastForward). This used to happen to every new Space, and so to
// Set up a home, on a Vault with two or more other Devices. tests/unit/vault-key-writers.test.js.

// Add a Device: make its key a Writer of the Vault, then record human-readable metadata. It asks
// for each Root Drive on its own (bg/hyper/drive-writers.ts), never with this key
// (_neverAddVaultKeys). The Autobase oplog (addWriter) is the security boundary; the device record
// is for naming/management.
export async function addDevice(
  deviceKey: string,
  { name, platform }: { name?: string; platform?: string } = {}
) {
  const sess = await ensureVault();
  logger.info('addDevice: appending addWriter', { deviceKey });
  await sess.base.append({ addWriter: deviceKey });
  await sess.base.update();
  logger.info('addDevice: writing device record', { deviceKey });
  await _putRecord(sess, `${DEVICES_PREFIX}${deviceKey}.json`, {
    key: deviceKey,
    name: name || 'Unnamed device',
    platform: platform || 'unknown',
    addedAt: new Date().toISOString(),
  });
  logger.info('Added device to vault', { deviceKey, platform });
}

// Ensure THIS Device has its own record in the Vault index. The creating/owner Device is the
// Autobase bootstrap writer, so it never passes through addDevice() (which is only run for
// candidates that pair in) — without this, its record never exists and therefore never replicates,
// so no OTHER Device can see it. That's why a freshly-linked phone only ever saw itself.
// Idempotent and cheap: a module flag + an existence check short-circuit once the record is written,
// and it never re-adds a writer (the owner already is one). Safe to call on every status poll.
let _ownDeviceRegistered = false;
export async function registerOwnDevice({
  name,
  platform,
}: { name?: string; platform?: string } = {}) {
  if (_ownDeviceRegistered) return;
  const sess = await getVault();
  if (!sess) return;
  const localKey = sess.base?.local?.key;
  if (!localKey) return;
  const key = b4a.toString(localKey, 'hex');
  const existing = await _readRecord(sess, `${DEVICES_PREFIX}${key}.json`);
  if (existing) {
    _ownDeviceRegistered = true;
    return;
  }
  await _putRecord(sess, `${DEVICES_PREFIX}${key}.json`, {
    key,
    name: name || 'This device',
    platform: platform || 'unknown',
    addedAt: new Date().toISOString(),
  });
  _ownDeviceRegistered = true;
  logger.info('Registered own device in vault', { key });
}

// Record the Spaces this Device has on its own Device record (`spaces: [{ rootDriveKey, name }]`),
// so the user's other Devices can show what each Device holds — a Space that is on one Device and
// missing on another is how a sync gap shows up. Writes only when the list changed, and only with a
// writable Vault; a Device that can't write yet publishes on a later change or status poll.
export async function publishOwnSpaces() {
  const sess = await getVault();
  if (!sess || !sess.writable) return false;
  const localKey = sess.base?.local?.key;
  if (!localKey) return false;
  const path = `${DEVICES_PREFIX}${b4a.toString(localKey, 'hex')}.json`;
  const rec = await _readRecord(sess, path);
  if (!rec) return false; // registerOwnDevice writes it first
  const spaces = [];
  for (const space of await spacesDb.list()) {
    const rootDriveKey = space.root_drive_url ? drives.fromURLToKey(space.root_drive_url) : null;
    if (rootDriveKey) spaces.push({ rootDriveKey, name: space.name });
  }
  if (JSON.stringify(rec.spaces || null) === JSON.stringify(spaces)) return false;
  await _putRecord(sess, path, { ...rec, spaces, spacesUpdatedAt: new Date().toISOString() });
  logger.info('Published own spaces to vault', { count: spaces.length });
  return true;
}

// Record the Nomad version this Device runs on its own Device record (`version`), so Settings →
// Devices on the user's other Devices can show it and flag Devices that run a different one.
// Writes only when it changed (after an update), and only with a writable Vault.
export async function publishOwnVersion(version) {
  if (!version) return false;
  const sess = await getVault();
  if (!sess || !sess.writable) return false;
  const localKey = sess.base?.local?.key;
  if (!localKey) return false;
  const path = `${DEVICES_PREFIX}${b4a.toString(localKey, 'hex')}.json`;
  const rec = await _readRecord(sess, path);
  if (!rec) return false; // registerOwnDevice writes it first
  if (rec.version === version) return false;
  await _putRecord(sess, path, { ...rec, version });
  logger.info('Published own version to vault', { version });
  return true;
}

// A Device that just paired in has no Spaces on its Vault record yet: the member's addWriter only
// becomes writable once the Vault linearises it (seconds after the approve), and publishOwnSpaces
// then returns false silently with nothing to re-fire it until the next Spaces change or a
// Devices-page poll — so the owner's Devices page showed the newcomer with no Spaces at all (#348).
// Retry until this Device's own record carries a `spaces` list (the observable published state:
// publishOwnSpaces returns false for "no change" too, so its return can't be the stop condition),
// giving up after `attempts` so a Device that never becomes writable stops quietly.
export async function publishOwnRecordWithRetry({
  name,
  platform,
  version,
  attempts = 12,
  delayMs = 5000,
}: { name?: string; platform?: string; version?: string; attempts?: number; delayMs?: number } = {}) {
  for (let i = 0; i < attempts; i++) {
    const sess = await getVault();
    const localKey = sess?.base?.local?.key ? b4a.toString(sess.base.local.key, 'hex') : null;
    if (sess?.writable && localKey) {
      const path = `${DEVICES_PREFIX}${localKey}.json`;
      const rec = await _readRecord(sess, path);
      if (Array.isArray(rec?.spaces)) return true; // already published
      await registerOwnDevice({ name, platform });
      await publishOwnSpaces();
      if (version) await publishOwnVersion(version);
      // The publish may have landed: check once more before waiting out another attempt.
      const after = await _readRecord(sess, path);
      if (Array.isArray(after?.spaces)) return true;
    }
    await new Promise((r) => setTimeout(r, delayMs));
  }
  return false;
}

// Republish this Device's Space list whenever a Space is created, renamed or removed. Debounced:
// creating a Space fires once for the row and again when its Root Drive URL lands.
let _publishTimer = null;
let _watchingSpaces = false;
export function watchOwnSpaces() {
  if (_watchingSpaces) return;
  _watchingSpaces = true;
  spacesDb.events.on('changed', () => {
    clearTimeout(_publishTimer);
    _publishTimer = setTimeout(() => {
      publishOwnSpaces().catch((e) =>
        logger.warn('publishOwnSpaces failed', { error: e.toString() })
      );
    }, 1000);
  });
}

// Rename a Device. Any writer can update the record (it's a plain put into the Vault); the change
// replicates to all Devices. The name is cosmetic.
export async function renameDevice(deviceKey, name) {
  const sess = await getVault();
  if (!sess) return;
  const rec = await _readRecord(sess, `${DEVICES_PREFIX}${deviceKey}.json`);
  if (!rec) return;
  rec.name = name;
  await _putRecord(sess, `${DEVICES_PREFIX}${deviceKey}.json`, rec);
  logger.info('Renamed device', { deviceKey, name });
}

// Revoke a Device: removeWriter from the Vault and every indexed Root Drive, drop its record.
// NOTE (ADR-0006): this stops future accepted writes but cannot retroactively un-share data the
// device already replicated, and the device keeps local copies. The UI must say so plainly.
export async function removeDevice(deviceKey) {
  const sess = await getVault();
  if (!sess) return;
  logger.info('removeDevice: appending removeWriter', { deviceKey });
  await sess.base.append({ removeWriter: deviceKey });
  await sess.base.update();
  await _delRecord(sess, `${DEVICES_PREFIX}${deviceKey}.json`);
  // Its open tabs (bg/ui/open-tabs.js): readers already skip a Device that isn't listed.
  if (await _readRecord(sess, `${OPEN_TABS_PREFIX}${deviceKey}.json`)) {
    await _delRecord(sess, `${OPEN_TABS_PREFIX}${deviceKey}.json`);
  }
  logger.info('Removed device from vault', { deviceKey });
  // Background — see addDevice.
  fanOutRemoveWriter(deviceKey).catch((e) =>
    logger.warn('removeWriter fan-out failed', { error: e.toString() })
  );
}

// Always-on Peers (ADR-0038)
// =
// A Peer is no Device: it pairs like one, but gets no writer in the Vault or any drive. Its record
// says what it holds (shared/peers.mjs); the Peer reads it and mirrors that. Removing the record
// makes the Peer stop and wipe its copies.

export async function listPeers() {
  const sess = await getVault();
  if (!sess) return [];
  return (await _readPrefix(sess, peerRules.PEERS_PREFIX)).filter(peerRules.isPeer);
}

export async function addPeer(peerKey: string, { name }: { name?: string } = {}) {
  const sess = await ensureVault();
  const path = peerRules.peerPath(peerKey);
  const prev = await _readRecord(sess, path);
  const own = sess.base?.local?.key ? b4a.toString(sess.base.local.key, 'hex') : null;
  const rec = peerRules.makePeer(
    { key: peerKey, name, kind: 'own', addedBy: own },
    peerRules.isPeer(prev) ? prev : null
  );
  await _putRecord(sess, path, rec);
  logger.info('Added always-on Peer to vault', { peerKey });
  return rec;
}

// Change a Peer's name or what it holds ({ name?, hold? }).
export async function updatePeer(
  peerKey: string,
  { name, hold }: { name?: string; hold?: any } = {}
) {
  const sess = await getVault();
  if (!sess) throw new Error('No vault on this device');
  const path = peerRules.peerPath(peerKey);
  const prev = await _readRecord(sess, path);
  if (!peerRules.isPeer(prev)) throw new Error('That Peer was removed');
  const rec = peerRules.makePeer(
    { key: peerKey, name: name ?? prev.name, hold: hold ?? prev.hold },
    prev
  );
  await _putRecord(sess, path, rec);
  return rec;
}

export async function removePeer(peerKey) {
  const sess = await getVault();
  if (!sess) return;
  await _delRecord(sess, peerRules.peerPath(peerKey));
  logger.info('Removed always-on Peer from vault', { peerKey });
}

// Profile
// =

// The canonical public Profile Drive URL (single-writer, owned by the origin Device).
export async function getProfileUrl() {
  const row = await pdb.get('SELECT url FROM profiles WHERE id = 0');
  return row?.url || null;
}

// Writer fan-out
// =

// Take a removed Device's Vault key off every Root Drive. Nothing adds that key now
// (_neverAddVaultKeys), but Spaces made before this got it from the old fan-out.
export async function fanOutRemoveWriter(deviceKey) {
  await _forEachSpaceDrive(async (sess) => {
    try {
      await sess.base.append({ removeWriter: deviceKey });
      await sess.base.update();
    } catch (e) {
      logger.warn('removeWriter fan-out failed for a drive', { deviceKey, error: e.toString() });
    }
  });
}

async function _forEachSpaceDrive(fn) {
  const spaces = await listSpaces();
  for (const space of spaces) {
    if (!space.rootDriveKey || space.movedTo) continue;
    const sess = await autobases.getOrLoadCollaborativeDrive(space.rootDriveKey);
    if (sess) await fn(sess);
  }
}

// Candidate side: after pairing into a Vault, mirror its Space index into the local spaces DB so
// the joined Device shows the same Spaces. Idempotent — skips Spaces already present locally
// (matched by Root Drive key). New Spaces' Root Drives are set up lazily on first activation.
export async function syncSpacesFromVault() {
  const sess = await getVault();
  if (!sess) return { created: 0, deleted: [] };
  const records = await _listSpaceRecords();
  const vaultSpaces = records.filter((s) => !isDeletedSpace(s));
  const local = await spacesDb.list();
  const haveKeys = new Set(
    local
      .map((s) => (s.root_drive_url ? drives.fromURLToKey(s.root_drive_url) : null))
      .filter(Boolean)
  );
  // A moved Root Drive: repoint the local copy of the Space so it doesn't turn into a second one.
  for (const vs of vaultSpaces) {
    if (!vs.movedTo || !haveKeys.has(vs.rootDriveKey) || haveKeys.has(vs.movedTo)) continue;
    const space = local.find(
      (s) => s.root_drive_url && drives.fromURLToKey(s.root_drive_url) === vs.rootDriveKey
    );
    if (!space) continue;
    await spacesDb.update(space.id, { rootDriveUrl: `hyper://${vs.movedTo}/` });
    haveKeys.delete(vs.rootDriveKey);
    haveKeys.add(vs.movedTo);
  }
  let created = 0;
  for (const vs of vaultSpaces) {
    if (!vs.rootDriveKey || vs.movedTo || haveKeys.has(vs.rootDriveKey)) continue;
    const space = await spacesDb.create({
      name: vs.name || 'Space',
      icon: vs.icon || 'circle',
      color: vs.color || '#6c6cff',
    });
    await spacesDb.update(space.id, { rootDriveUrl: `hyper://${vs.rootDriveKey}/` });
    created++;
  }
  // Spaces deleted (or left) on another Device. The caller (tabs/manager.ts) closes their tabs and
  // removes them here. Never the Personal Space.
  const gone = new Set(records.filter(isDeletedSpace).map((s) => s.rootDriveKey));
  const deleted = [];
  for (const space of local) {
    const key = space.root_drive_url ? drives.fromURLToKey(space.root_drive_url) : null;
    if (space.id !== 1 && key && gone.has(key)) deleted.push({ id: space.id, rootDriveKey: key });
  }
  // A copy of a Space whose Root Drive moved to one this Device already has (a computer's own
  // Personal merged into the Vault's, app/lib/personal-merge.ts): the same Space twice, so it goes.
  for (const { id, into } of staleMovedCopies(records, local)) {
    if (deleted.some((d) => d.id === id)) continue;
    const space = local.find((s) => s.id === id);
    deleted.push({ id, rootDriveKey: drives.fromURLToKey(space.root_drive_url), into });
  }
  logger.info('Synced spaces from vault', { created, deleted: deleted.length });
  return { created, deleted };
}

// Owner side: publish this Device's local Spaces into the Vault index so they replicate to the
// user's other Devices — the symmetric counterpart of syncSpacesFromVault. A new Space is published
// once its Root Drive exists (filesystem getOrSetupSpaceDrive); this backfills the ones that weren't,
// such as Spaces made before a Vault existed or by a version that didn't publish them. Runs at
// startup and from the Devices page. Idempotent: skips Spaces already indexed in the Vault (matched
// by Root Drive key) so repeated runs don't append redundant ops to the Autobase.
export async function syncSpacesToVault() {
  const sess = await getVault();
  if (!sess) return { registered: 0 };
  // Tombstones count: a Space deleted on another Device must not come back from here.
  const indexed = new Set((await _listSpaceRecords()).map((s) => s.rootDriveKey).filter(Boolean));
  const local = await spacesDb.list();
  let registered = 0;
  for (const space of local) {
    const rootDriveKey = space.root_drive_url ? drives.fromURLToKey(space.root_drive_url) : null;
    if (!rootDriveKey || indexed.has(rootDriveKey)) continue;
    if (await publishSpace(space)) registered++;
  }
  if (registered) logger.info('Synced spaces to vault', { registered });
  return { registered };
}

// Sync status for the Devices page: the Vault, plus every Space known here OR in the Vault index,
// so a Space this Device has under one key and the Vault under another shows up as a mismatch.
// Only reads drives that are already loaded — never opens one, so this can't hang on a missing peer.
export async function getSyncStatus() {
  const swarm = await daemon.getDaemonStatus();
  const vaultSess = await getVault();
  const vaultSpaces = vaultSess ? await listSpaces() : [];
  const local = await spacesDb.list();

  const byKey = new Map();
  for (const sp of local) {
    const key = sp.root_drive_url ? drives.fromURLToKey(sp.root_drive_url) : null;
    if (key) byKey.set(key, { name: sp.name, rootDriveKey: key, here: true, inVault: false });
  }
  for (const vs of vaultSpaces) {
    if (!vs.rootDriveKey) continue;
    const row = byKey.get(vs.rootDriveKey) || {
      name: vs.name,
      rootDriveKey: vs.rootDriveKey,
      here: false,
    };
    row.inVault = true;
    if (vs.movedTo) row.movedTo = vs.movedTo;
    byKey.set(vs.rootDriveKey, row);
  }

  const spaces = [];
  for (const row of byKey.values()) {
    const sess = autobases.getCollaborativeDrive(row.rootDriveKey);
    const st = sess ? await _driveStatus(sess) : { loaded: false };
    let driveCount = null;
    if (sess) {
      try {
        const reg = await autobases.readJson(sess, '/drives.json');
        driveCount = Array.isArray(reg?.drives) ? reg.drives.length : 0;
      } catch {}
    }
    spaces.push({ ...row, ...st, driveCount });
  }
  return {
    connections: swarm.connections || 0,
    vault: vaultSess ? await _driveStatus(vaultSess) : null,
    spaces,
  };
}

// One Autobase's replication state. `peers` and the lengths come from its bootstrap core (the
// creating writer's log): synced when every peer's length is no longer than ours.
async function _driveStatus(sess) {
  const base = sess.base;
  const out = {
    loaded: true,
    key: sess.keyStr,
    writable: !!base.writable,
    viewLength: base.view?.core?.length ?? 0,
    peers: 0,
    length: 0,
    remoteLength: 0,
  };
  const core = daemon.getCorestore().get({ key: base.key });
  try {
    await core.ready();
    out.peers = core.peers.length;
    out.length = core.length;
    out.remoteLength = Math.max(core.length, ...core.peers.map((p) => p.remoteLength || 0));
  } catch {
  } finally {
    await core.close().catch(() => {});
  }
  return out;
}

// internal record helpers (Hyperbee view <-> JSON)
// =

// A Space's Assets in the Vault (`/.vault/space-lib/<space>/assets/…`, shared/assets.mjs): files,
// which the record copies above would misread.
function _isAssetPath(path) {
  return (
    path.startsWith(SPACE_LIB_PREFIX) &&
    path.slice(SPACE_LIB_PREFIX.length).split('/')[1] === 'assets'
  );
}

async function _putRecord(sess, path, obj) {
  // Vault index records are small JSON control records — stored inline in the view.
  await autobases.putInline(sess, path, obj);
}

async function _delRecord(sess, path) {
  await autobases.deletePath(sess, path);
}

async function _readRecord(sess, path) {
  await sess.base.update();
  return autobases.readJson(sess, path);
}

// Like _readPrefix, with each record's path.
async function _readPrefixEntries(sess, prefix) {
  await sess.base.update();
  const out = [];
  for await (const node of sess.drive.createReadStream({ gte: prefix, lt: prefix + '\xff' })) {
    try {
      const buf = await autobases.resolveRecordContent(node.value);
      const path = typeof node.key === 'string' ? node.key : b4a.toString(node.key);
      if (buf) out.push({ path, value: JSON.parse(b4a.toString(buf)) });
    } catch {}
  }
  return out;
}

async function _readPrefix(sess, prefix) {
  await sess.base.update();
  const out = [];
  for await (const node of sess.drive.createReadStream({ gte: prefix, lt: prefix + '\xff' })) {
    try {
      const buf = await autobases.resolveRecordContent(node.value);
      if (buf) out.push(JSON.parse(b4a.toString(buf)));
    } catch {}
  }
  return out;
}
