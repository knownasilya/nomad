import { app, BrowserWindow } from 'electron';
import { join as joinPath } from 'path';
import b4a from 'b4a';
import * as logLib from '../logger';
import hyper from '../hyper/index';
import * as db from '../dbs/profile-data-db';
import * as archivesDb from '../dbs/archives';
import * as spacesDb from '../dbs/spaces';
import * as settingsDb from '../dbs/settings';
import * as trash from './trash';
import * as modals from '../ui/subwindows/modals';
import lock from '../../lib/lock';
import { isSameOrigin } from '../../lib/urls';
import { HYPERDRIVE_HASH_REGEX } from '../../lib/const';
import * as autobases from '../hyper/autobases';
import * as vault from '../hyper/vault';
import * as devicePresence from '../hyper/device-presence';
import * as liveNotes from '../notes/live-notes';
import * as family from '../hyper/family';
import * as driveWriters from '../hyper/drive-writers';
import * as spaceChat from '../hyper/space-chat';
import * as objects from '../objects/index';
import * as spaceLibrary from '../hyper/space-library';
import { PINS_PATH, parsePins, serializePins } from '../../../shared/pins.mjs';
import { mergePinLists } from '../../lib/personal-merge';

const logger = logLib.get().child({ category: 'hyper', subcategory: 'filesystem' });

// typedefs
// =

/**
 * @typedef {import('../dbs/archives').LibraryArchiveMeta} LibraryArchiveMeta
 *
 * @typedef {Object} DriveConfig
 * @property {string} key
 * @property {string[]} tags
 * @property {Object} [forkOf]
 * @property {string} [forkOf.key]
 * @property {string} [forkOf.label]
 *
 * @typedef {Object} DriveIdent
 * @property {boolean} internal
 * @property {boolean} system
 */

/** A drive in a Space's library (its Root Drive's `/drives.json`). */
export interface DriveConfig {
  key: string;
  /** 'autobase' for an Autobase drive; a typeless entry is a Hyperdrive. */
  type?: string;
  tags?: string[];
  forkOf?: { key?: string; label?: string };
}

export interface DriveIdent {
  system: boolean;
  internal: boolean;
  profile: boolean;
  feed: boolean;
  person: boolean;
  calendar: boolean;
  listing?: { indexable: boolean; topics: string[]; keywords: string[] };
}

// globals
var browsingProfile;
var rootDrive;
var drives: DriveConfig[] = [];
var spaceRootDrives: Record<string, any> = {}; // {[spaceId]: DriveSession}
var webContentsSpaceMap = new Map(); // {[webContentsId]: spaceId}

// exported api
// =

export function get() {
  return rootDrive;
}

// True for the Root Drive of ANY Space, not only the default one. Every Space's root is a private
// drive (`hyper://private/` in that Space), and the serve path and the private-drive guard rely on
// this to keep pages out of all of them.
export function isRootUrl(url) {
  // browsingProfile is unset until setup(); the request filter in browser.js can ask before that.
  if (isSameOrigin(url, 'hyper://private/')) return true;
  if (browsingProfile?.url && isSameOrigin(url, browsingProfile.url)) return true;
  return Object.values(spaceRootDrives).some((d) => d?.url && isSameOrigin(url, d.url));
}

export async function setup() {
  trash.setup();

  var isInitialCreation = false;
  browsingProfile = await db.get(`SELECT * FROM profiles WHERE id = 0`);
  if (
    !browsingProfile.url ||
    (typeof browsingProfile.url === 'string' && browsingProfile.url.startsWith('dat:'))
  ) {
    const drive = await _createRootDrive();
    logger.info('Root drive created', { url: drive.url });
    await db.run(`UPDATE profiles SET url = ? WHERE id = 0`, [drive.url]);
    browsingProfile.url = drive.url;
    isInitialCreation = true;
  }
  if (!browsingProfile.url.endsWith('/')) browsingProfile.url += '/';

  logger.info('Loading root drive', { url: browsingProfile.url });
  rootDrive = await _loadRootDrive(browsingProfile.url);

  // Recreate the root drive when the stored one can't serve as our writable Autobase:
  //  - not writable (keypair not in this Corestore), OR
  //  - writable but its linearised view is empty (ADR-0010): a profile created BEFORE the
  //    Autobase re-home stored a Hyperdrive URL; opening that key as an Autobase yields a
  //    writable-but-empty base, and writing to it hangs. An owned Autobase root always has local
  //    content, so writable+empty means stale/incompatible — mint a fresh one instead of hanging.
  let rootUnusable =
    !rootDrive.writable || (!isInitialCreation && autobases.viewEmpty(rootDrive));
  // The Personal Space this computer took over from another (ADR-0061) is never replaced by a new
  // one: it is the user's, kept by their other Devices, and this computer was added as its writer.
  // Wait for it to catch up instead.
  if (rootUnusable && (await _isTakenOverRoot(browsingProfile.url))) {
    for (let i = 0; i < 40 && (!rootDrive.writable || autobases.viewEmpty(rootDrive)); i++) {
      await new Promise((r) => setTimeout(r, 250));
      await rootDrive.base.update().catch(() => {});
    }
    logger.info('Kept the Personal Space this computer took over', {
      writable: rootDrive.writable,
      empty: autobases.viewEmpty(rootDrive),
    });
    rootUnusable = false;
  }
  if (rootUnusable) {
    logger.info(
      'Root drive not a usable Autobase (missing keypair or empty view) — creating a fresh one',
      {
        writable: rootDrive.writable,
      }
    );
    const newDrive = await _createRootDrive();
    await db.run(`UPDATE profiles SET url = ? WHERE id = 0`, [newDrive.url]);
    browsingProfile.url = newDrive.url;
    if (!browsingProfile.url.endsWith('/')) browsingProfile.url += '/';
    rootDrive = newDrive;
    isInitialCreation = true;
  }

  hyper.dns.setLocal('private', browsingProfile.url);

  if (isInitialCreation) {
    await _driveWriteFile(rootDrive, `/bookmarks/nomad-dev-docs-templates.goto`, '', {
      href: 'https://nomad.pages.dev/docs/templates/',
      title: 'Drive Templates',
    });
    await _driveWriteFile(rootDrive, `/bookmarks/twitter.goto`, '', {
      href: 'https://twitter.com/',
      title: 'Twitter',
    });
    await _driveWriteFile(rootDrive, `/bookmarks/reddit.goto`, '', {
      href: 'https://reddit.com/',
      title: 'Reddit',
    });
    await _driveWriteFile(rootDrive, `/bookmarks/youtube.goto`, '', {
      href: 'https://youtube.com/',
      title: 'YouTube',
    });
    await _driveWriteFile(
      rootDrive,
      `/nomad/pins.json`,
      JSON.stringify(
        [
          'https://nomad.pages.dev/docs/templates/',
          'https://twitter.com/',
          'https://reddit.com/',
          'https://youtube.com/',
        ],
        null,
        2
      )
    );
  }

  let hostKeys = [];
  try {
    const drivesBuf = await _get(rootDrive, '/drives.json');
    if (drivesBuf) {
      drives = JSON.parse(b4a.toString(drivesBuf)).drives;
      hostKeys = hostKeys.concat(drives.filter((d) => d.type !== 'autobase').map((d) => d.key));
    }
  } catch (e) {
    if (!(e instanceof SyntaxError)) {
      logger.info('Error while reading /drives.json', { error: e.toString() });
    }
  }
  hyper.drives.ensureHosting(hostKeys);
  await migrateAddressBook();

  const staleRootUrl = await spacesDb.backfillDefaultSpaceDrive(browsingProfile.url);
  spaceRootDrives[1] = rootDrive;
  // Paired Devices still follow the old key in the Vault. Point that record at the new one. This
  // runs in the background and must never fail setup.
  _moveDefaultSpaceRoot(staleRootUrl, browsingProfile.url)
    .catch((e) =>
      logger.warn('Could not move the default space in the vault', { error: e.toString() })
    )
    .then(() => _recoverDriveList())
    .catch((e) => logger.warn('Could not recover the drive list', { error: e.toString() }));

  // Pre-load all other spaces' root drives so hyper://private/ resolves to the
  // correct drive for each space before any restored tabs fire their first request.
  // Without this, restored tabs from space N see getSpaceRootDriveUrl(N) === null
  // and fall back to DNS (space 1's drive), silently writing files to the wrong place.
  const allSpaces = await spacesDb.list();
  await Promise.all(
    allSpaces
      .filter((s) => s.id !== 1 && s.root_drive_url)
      .map((s) =>
        getOrSetupSpaceDrive(s).catch((e) =>
          logger.warn('Pre-load space drive failed', { spaceId: s.id, error: e.toString() })
        )
      )
  );

  // Load this Device's Vault at startup so it JOINS the Vault's swarm topic. The Vault is the parent
  // that ties Spaces + Devices together, and being on its topic is what keeps multi-device features
  // live: Space Root Drive replication, Draft sync (ADR-0012), device management, and the AI Bridge
  // reaching this Device's other Devices. Without this the Vault loaded only lazily (when Settings →
  // Devices opened), so the Device sat off the topic and unreachable by its own phone until then.
  // Background + guarded: getVault() is a no-op (null) when this Device has no Vault yet.
  vault.watchOwnSpaces();
  // Family-only drives (ADR-0054): the nomad/family link on every connection, and the gate kept
  // current from the Vault and the Space Libraries.
  family.install();
  vault
    .getVault()
    .then((sess) => {
      if (sess) {
        logger.info('Loaded Vault at startup (joined swarm topic)');
        vault
          .registerOwnDevice({ platform: 'desktop' })
          .then(() => vault.publishOwnSpaces())
          .then(() => vault.publishOwnVersion(app.getVersion()))
          .catch(() => {});
        devicePresence.install();
        liveNotes.install(); // live Note editing between this user's Devices (ADR-0041)
      }
      // Writer grants between this user's Devices (ADR-0026 §2): grants follow the Vault.
      driveWriters.watch();
      // Shared Spaces (ADR-0029): open their Space Libraries so they replicate.
      if (sess) spaceLibrary.watchAll().catch(() => {});
      // Their chats (ADR-0051): open each so messages replicate and alert with no page open.
      if (sess) spaceChat.watchAll().catch(() => {});
    })
    .catch((e) => logger.warn('Vault startup load failed', { error: e.toString() }));

  // Nomad objects this Device keeps (bg/objects): open them so their alarms run with no page open.
  objects.setup().catch((e) => logger.warn('Objects startup failed', { error: String(e) }));

  // Re-announce already-listed drives for public discovery (ADR-0016). Background so it never
  // blocks boot; discovery.setListed queues correctly if the swarm isn't up yet.
  reconcileListedDrives().catch(() => {});
}

export function getDriveIdent(url: string): DriveIdent {
  const system = isRootUrl(url);
  return { system, internal: system, profile: false, feed: false, person: false, calendar: false };
}

export async function getDriveIdentFull(url) {
  const ident = getDriveIdent(url);
  if (ident.system) return ident;
  try {
    // getOrLoadDrive hangs for autobase keys — detect and skip them first
    const hostname = new URL(url).hostname;
    if (HYPERDRIVE_HASH_REGEX.test(hostname)) {
      if (
        getDriveConfig(hostname)?.type === 'autobase' ||
        autobases.getCollaborativeDrive(hostname)
      ) {
        // Autobase drive: getOrLoadDrive would hang, so read the manifest from the
        // already-loaded collaborative session (if present) to recognize feeds.
        try {
          const sess = autobases.getCollaborativeDrive(hostname);
          if (sess) {
            const manifest = await autobases.readJson(sess, '/index.json');
            if (manifest) {
              ident.feed = manifest.type === 'walled.garden/feed';
              // A calendar drive: site-info offers Follow in Calendar (ADR-0042 amendment).
              ident.calendar = manifest.type === 'walled.garden/calendar';
              // A Profile Drive: site-info offers Message (ADR-0036 §9).
              ident.person = manifest.type === 'walled.garden/person';
              _applyListingIdent(ident, manifest);
              // Reconcile the swarm announce with the manifest (ADR-0016): survives restarts, since
              // configure()'s live setListed() doesn't re-fire on a fresh boot. Pass the full index
              // fields so the intake handshake re-broadcasts title/description too.
              hyper.discovery
                .setListed(sess.key, {
                  ...ident.listing,
                  title: manifest.title,
                  description: manifest.description,
                  type: manifest.type,
                })
                .catch(() => {});
            }
          }
        } catch {}
        return ident;
      }
    }
    const drive = await hyper.drives.getOrLoadDrive(url);
    const buf = await drive.drive.get('/index.json');
    if (buf) {
      const manifest = JSON.parse(buf.toString());
      ident.profile = manifest.type === 'walled.garden/person';
      ident.feed = manifest.type === 'walled.garden/feed';
      ident.calendar = manifest.type === 'walled.garden/calendar';
      ident.person = manifest.type === 'walled.garden/person';
      _applyListingIdent(ident, manifest);
    }
  } catch {}
  return ident;
}

// Surface the discovery vocabulary (ADR-0016) on ident for the site-info UI: the current listing
// switch state and the normalized Topics/Keywords the manifest declares.
function _applyListingIdent(ident, manifest) {
  ident.listing = {
    indexable: !!manifest.indexable,
    topics: Array.isArray(manifest.topics) ? manifest.topics : [],
    keywords: Array.isArray(manifest.keywords) ? manifest.keywords : [],
  };
}

// Eager re-announce at boot (ADR-0016): walk the user's own writable drives across all Spaces and
// (re-)list any whose manifest says `indexable`. Announce state is otherwise reconciled only lazily
// (when a manifest is read via getDriveIdentFull), so without this a listed drive would sit
// unannounced after a restart until it happened to be visited. Only Autobase drives are listable
// (the Hyperdrive backend's configure doesn't carry listing fields), and only writable ones — a
// device announces its own listing intent, not drives it merely hosts. Background + fully guarded:
// a single drive that won't load must never hold up the others.
export async function reconcileListedDrives() {
  try {
    const spaces = await spacesDb.list().catch(() => []);
    const spaceIds = [1, ...spaces.map((s) => s.id).filter((id) => id !== 1)];
    const seen = new Set();
    for (const spaceId of spaceIds) {
      const list = spaceId === 1 ? listDrives() : await listDrivesForSpace(spaceId).catch(() => []);
      for (const d of list) {
        if (!d.key || d.key === 'private' || seen.has(d.key)) continue;
        seen.add(d.key);
        if (d.type && d.type !== 'autobase') continue; // only Autobase drives are listable
        try {
          const sess = await autobases.getOrLoadCollaborativeDrive(d.key);
          if (!sess || !sess.writable) continue; // announce only our own drives
          const manifest = await autobases.readJson(sess, '/index.json');
          if (!manifest || !manifest.indexable) continue;
          await hyper.discovery
            .setListed(sess.key, {
              indexable: true,
              title: manifest.title,
              description: manifest.description,
              topics: Array.isArray(manifest.topics) ? manifest.topics : [],
              keywords: Array.isArray(manifest.keywords) ? manifest.keywords : [],
              type: manifest.type,
            })
            .catch(() => {});
        } catch {}
      }
    }
  } catch (e) {
    logger.warn('reconcileListedDrives failed', { error: e.toString() });
  }
}

export function setPrivateAlias(url) {
  if (!url) return;
  if (!url.endsWith('/')) url += '/';
  hyper.dns.setLocal('private', url);
}

export async function getOrSetupSpaceDrive(space) {
  if (spaceRootDrives[space.id]) return spaceRootDrives[space.id];

  if (space.root_drive_url) {
    let url = space.root_drive_url;
    if (!url.endsWith('/')) url += '/';
    const drive = await _loadRootDrive(url);
    spaceRootDrives[space.id] = drive;
    return drive;
  }

  const drive = await _createRootDrive();
  logger.info('Created root drive for space', { spaceId: space.id, url: drive.url });
  const updated = await spacesDb.update(space.id, { rootDriveUrl: drive.url });
  spaceRootDrives[space.id] = drive;
  // Now that the Space has a Root Drive, index it in the Vault so it shows up on the user's other
  // Devices. Does nothing on a Device that isn't paired.
  vault.publishSpace(updated).catch((e) =>
    logger.warn('Could not publish space to the Vault', {
      spaceId: space.id,
      error: e.toString(),
    })
  );
  return drive;
}

// Drop a space's cached Root Drive session so the next getOrSetupSpaceDrive reloads it from the
// (possibly changed) root_drive_url. Used after the Vault migration converts a Root Drive to an
// Autobase, which gives it a new key/url.
export function resetSpaceRootDrive(spaceId) {
  delete spaceRootDrives[spaceId];
}

export function getSpaceRootDrive(spaceId) {
  return spaceRootDrives[spaceId];
}

export function getSpaceRootDriveUrl(spaceId) {
  return spaceRootDrives[spaceId]?.url || null;
}

export function registerWebContentsSpace(wcId, spaceId) {
  webContentsSpaceMap.set(wcId, spaceId);
}

export function unregisterWebContentsSpace(wcId) {
  webContentsSpaceMap.delete(wcId);
}

export function getSpaceIdForWebContents(wcId) {
  return webContentsSpaceMap.get(wcId);
}

var spaceDrivesMap: Record<string, DriveConfig[]> = {};

// The drive a Space keeps its Drive Registry (/drives.json) in: its Space Library when the Space is
// shared (ADR-0029), else its Root Drive. `shared` is true for a Space Library, which is read even
// while this Device can't write it (a viewer's).
async function _registryDrive(space) {
  if (space.root_drive_url) {
    const rootKey = await hyper.drives.fromURLToKey(space.root_drive_url, true);
    const lib = await spaceLibrary.forSpace(rootKey).catch(() => null);
    if (lib) return { drive: lib.sess, shared: true };
  }
  return { drive: await getOrSetupSpaceDrive(space), shared: false };
}

// A Space Library changed: read its Drive Registry again next time.
spaceLibrary.events.on('changed', ({ space }) => {
  for (const s of spacesDb.getCachedAll() || []) {
    try {
      if (s.root_drive_url && hyper.drives.fromURLToKey(s.root_drive_url) === space)
        delete spaceDrivesMap[s.id];
    } catch {}
  }
});

// What sharing the Space would move into its Space Library ("4 drives, 12 notes").
export async function shareSpacePreview(spaceId) {
  const space = await spacesDb.get(spaceId);
  if (!space || spaceId === 1)
    throw new Error('Your Personal Space can’t be shared. Share another Space');
  const root = await getOrSetupSpaceDrive(space);
  return spaceLibrary.preview(await hyper.drives.fromURLToKey(space.root_drive_url, true), root);
}

// Share a Space (ADR-0029 §2). Not the Personal Space, which holds the user's own things.
/** @param {number} spaceId @param {{ name?: string }} [opts] */
export async function shareSpace(spaceId, { name }: { name?: string } = {}) {
  const space = await spacesDb.get(spaceId);
  if (!space || spaceId === 1)
    throw new Error('Your Personal Space can’t be shared. Share another Space');
  const root = await getOrSetupSpaceDrive(space);
  await vault.ensureVault();
  await vault.publishSpace(space);
  const rootKey = await hyper.drives.fromURLToKey(space.root_drive_url, true);
  const res = await spaceLibrary.share({ space: rootKey, root, meta: space, name });
  delete spaceDrivesMap[spaceId];
  return res;
}

// Join a shared Space with a code: ask, wait for an owner to approve, then make the Space here with
// its own new Root Drive, pointed at the Space Library. Returns the new local Space.
/** @param {string} code @param {{ name?: string }} [opts] */
export async function joinSpace(code, { name }: { name?: string } = {}) {
  await vault.ensureVault();
  const { library, memberId, index } = await spaceLibrary.join(code, { name });
  const existing = (await vault.listSpaces()).find((s) => s.library === library && !s.movedTo);
  if (existing) throw new Error('You’re already in this Space');
  let space = await spacesDb.create({ name: index.name, icon: index.icon, color: index.color });
  await getOrSetupSpaceDrive(space);
  space = await spacesDb.get(space.id);
  await vault.publishSpace(space);
  const rootKey = await hyper.drives.fromURLToKey(space.root_drive_url, true);
  await vault.putSpaceShare(rootKey, { library, memberId, role: 'viewer' });
  spaceLibrary.sync(library).catch(() => {});
  vault.events.emit('spaces-synced', { created: 1 });
  return space;
}

// Leave a shared Space: the Library forgets this person (when they can write it), the Vault forgets
// the Space, and the Space goes from this Device. The caller closes its tabs first.
export async function leaveSpace(spaceId) {
  const space = await spacesDb.get(spaceId);
  if (!space?.root_drive_url) return;
  const rootKey = await hyper.drives.fromURLToKey(space.root_drive_url, true);
  await spaceLibrary.leave(rootKey);
  await vault.removeSpace(rootKey).catch(() => {});
  delete spaceDrivesMap[spaceId];
}

// Delete a Space that isn't shared: the Vault keeps a tombstone so the user's other Devices drop it
// too. The caller closes its tabs and removes it here (tabs/manager.ts dropSpace). Its drives and
// their files stay on disk; only the Space and its list of them go.
export async function deleteSpace(spaceId) {
  const space = await spacesDb.get(spaceId);
  if (!space || spaceId === 1) throw new Error('Your Personal Space can’t be deleted');
  if (space.root_drive_url) {
    const rootKey = await hyper.drives.fromURLToKey(space.root_drive_url, true);
    await vault.removeSpace(rootKey);
  }
  delete spaceDrivesMap[spaceId];
}

export async function configDriveForSpace(
  url,
  opts: { tags?: string[]; forkOf?: DriveConfig['forkOf'] } = {},
  spaceId = 1
) {
  if (spaceId === 1) return configDrive(url, opts);
  const space = await spacesDb.get(spaceId);
  if (!space) return configDrive(url, opts);
  const { drive: spaceDrive } = await _registryDrive(space);
  if (!spaceDrive?.writable) {
    // Space drive is read-only (or a Space this person can only view) — fall back to the global
    // drives list.
    return configDrive(url, opts);
  }

  var release = await lock(`filesystem:drives:space-${spaceId}`);
  try {
    var key = await hyper.drives.fromURLToKey(url, true);
    if (!spaceDrivesMap[spaceId]) {
      try {
        const buf = await _get(spaceDrive, '/drives.json');
        spaceDrivesMap[spaceId] = buf ? JSON.parse(b4a.toString(buf)).drives || [] : [];
      } catch (e) {
        spaceDrivesMap[spaceId] = [];
      }
    }
    const spaceDrives = spaceDrivesMap[spaceId];
    if (!spaceDrives.find((d) => d.key === key)) {
      const driveCfg: DriveConfig = { key };
      // Record the type for Autobase drives — a typeless entry is treated as a Hyperdrive
      // by fs routing and hosting, which decode-errors on an Autobase core.
      if (autobases.getCollaborativeDrive(key)) driveCfg.type = 'autobase';
      if (opts.tags) driveCfg.tags = opts.tags;
      if (opts.forkOf) driveCfg.forkOf = opts.forkOf;
      spaceDrives.push(driveCfg);
    }
    await _put(
      spaceDrive,
      '/drives.json',
      b4a.from(JSON.stringify({ drives: spaceDrives }, null, 2))
    );
  } finally {
    release();
  }
}

export function listDrives({ includeSystem } = { includeSystem: false }) {
  var d = drives.slice();
  if (includeSystem) d.unshift({ key: 'private' });
  return d;
}

/** @param {number} spaceId @param {{ includeSystem?: boolean }} [opts] */
export async function listDrivesForSpace(
  spaceId,
  { includeSystem }: { includeSystem?: boolean } = {}
) {
  if (!spaceId || spaceId === 1) return listDrives({ includeSystem });

  // null sentinel = non-writable space drive; fall back to global list without re-checking
  if (spaceDrivesMap[spaceId] === null) return listDrives({ includeSystem });

  if (!spaceDrivesMap[spaceId]) {
    const space = await spacesDb.get(spaceId);
    if (space) {
      const { drive: spaceDrive, shared } = await _registryDrive(space);
      if (!shared && !spaceDrive?.writable) {
        // Non-writable space drive — can't reliably fetch /drives.json without waiting for peers.
        spaceDrivesMap[spaceId] = null; // sentinel: skip future checks
        return listDrives({ includeSystem });
      }
      try {
        const buf = await _get(spaceDrive, '/drives.json');
        spaceDrivesMap[spaceId] = buf ? JSON.parse(b4a.toString(buf)).drives || [] : [];
      } catch (e) {
        spaceDrivesMap[spaceId] = [];
      }
    } else {
      return listDrives({ includeSystem });
    }
  }

  var d = spaceDrivesMap[spaceId].slice();
  if (includeSystem) d.unshift({ key: 'private' });
  return d;
}

export async function listDriveMetas() {
  return Promise.all(drives.map((d) => archivesDb.getMeta(d.key)));
}

export function getDriveConfig(key) {
  return listDrives().find((d) => d.key === key);
}

export async function configDrive(
  url: string,
  { forkOf, tags }: { forkOf?: DriveConfig['forkOf']; tags?: string[] } = {}
) {
  // An Autobase drive must be registered with its type marker — opening it as a Hyperdrive
  // hangs, and a typeless registry entry makes fs routing + hosting treat it as a Hyperdrive
  // forever after (DECODING_ERROR spam, empty listings). The "Host This Hyperdrive" toggle
  // can be hit on any drive, so route here rather than trusting the caller.
  {
    const k = await hyper.drives.fromURLToKey(url, true);
    if (
      autobases.getCollaborativeDrive(k) ||
      drives.find((d) => d.key === k)?.type === 'autobase'
    ) {
      return configAutobaseDrive(url, { tags, forkOf });
    }
  }
  var release = await lock('filesystem:drives');
  try {
    var key = await hyper.drives.fromURLToKey(url, true);
    var driveCfg = drives.find((d) => d.key === key);
    if (!driveCfg) {
      let drive = await hyper.drives.getOrLoadDrive(url);
      let indexMeta: { forkOf?: unknown } = {};
      try {
        const buf = await drive.drive.get('/index.json');
        if (buf) indexMeta = JSON.parse(b4a.toString(buf));
      } catch {}

      driveCfg = { key };
      if (tags && Array.isArray(tags) && tags.every((t) => typeof t === 'string')) {
        driveCfg.tags = tags.filter(Boolean);
      }
      if (forkOf && typeof forkOf === 'object') driveCfg.forkOf = forkOf;

      if (indexMeta.forkOf && typeof indexMeta.forkOf === 'string') {
        if (!driveCfg.forkOf) driveCfg.forkOf = { key: undefined, label: undefined };
        driveCfg.forkOf.key = await hyper.drives.fromURLToKey(indexMeta.forkOf, true);
        if (!driveCfg.forkOf.label) {
          const promptRes = await modals
            .create(BrowserWindow.getFocusedWindow().webContents, 'prompt', {
              message: 'Choose a label to save this fork under (e.g. "dev" or "bobs-changes")',
            })
            .catch((e) => false);
          if (!promptRes || !promptRes.value) return;
          driveCfg.forkOf.label = promptRes.value;
        }
        if (!drives.find((d) => d.key === driveCfg.forkOf.key)) {
          drives.push({ key: driveCfg.forkOf.key });
        }
      }

      drives.push(driveCfg);

      // Hosting a drive we can't write = seeding someone else's content: mirror it in
      // full so peers can sync the whole drive from this node (see hyper/drives.ts).
      if (!drive.writable) {
        hyper.drives.mirrorDrive(key).catch(() => {});
      }
    } else {
      if (typeof tags !== 'undefined') {
        if (tags && Array.isArray(tags) && tags.every((t) => typeof t === 'string')) {
          driveCfg.tags = tags.filter(Boolean);
        } else {
          delete driveCfg.tags;
        }
      }
      if (typeof forkOf !== 'undefined') {
        if (forkOf && typeof forkOf === 'object') driveCfg.forkOf = forkOf;
        else delete driveCfg.forkOf;
      }
    }
    await _put(rootDrive, '/drives.json', b4a.from(JSON.stringify({ drives }, null, 2)));
  } finally {
    release();
  }
}

// Register a non-Hyperdrive (e.g. autobase) URL in the drives list without loading it.
// configDrive() tries to open a Hyperdrive to read /index.json, which hangs for autobase URLs
// because the underlying core isn't a Hyperdrive.
// Self-heal a registry entry discovered to really be an Autobase. Typeless entries predate
// the typed-registration fix and mis-route everything (serving tries Hyperdrive first, boot
// hosting opens the wrong backend and decode-errors). Called from the serve path once a
// drive has actually LOADED as an Autobase with content — authoritative evidence, unlike a
// failed Hyperdrive open, which could be a network miss.
export async function noteAutobaseDrive(key) {
  const cfg = drives.find((d) => d.key === key);
  if (!cfg || cfg.type === 'autobase') return;
  var release = await lock('filesystem:drives');
  try {
    cfg.type = 'autobase';
    await _put(rootDrive, '/drives.json', b4a.from(JSON.stringify({ drives }, null, 2)));
    logger.info('Recorded autobase type for mis-registered drive', { key });
  } finally {
    release();
  }
}

export async function configAutobaseDrive(
  url: string,
  { tags, forkOf }: { tags?: string[]; forkOf?: DriveConfig['forkOf'] } = {}
) {
  var release = await lock('filesystem:drives');
  try {
    var key = await hyper.drives.fromURLToKey(url, true);
    var driveCfg = drives.find((d) => d.key === key);
    if (!driveCfg) {
      driveCfg = { key, type: 'autobase' };
      if (tags && Array.isArray(tags)) driveCfg.tags = tags.filter(Boolean);
      if (forkOf && typeof forkOf === 'object') driveCfg.forkOf = forkOf;
      drives.push(driveCfg);
    } else {
      driveCfg.type = 'autobase';
      if (tags && Array.isArray(tags)) driveCfg.tags = tags.filter(Boolean);
    }
    await _put(rootDrive, '/drives.json', b4a.from(JSON.stringify({ drives }, null, 2)));
  } finally {
    release();
  }
}

export async function removeDrive(url) {
  var release = await lock('filesystem:drives');
  try {
    var key = await hyper.drives.fromURLToKey(url, true);
    const driveIndex = drives.findIndex((d) => d.key === key);
    if (driveIndex === -1) return;
    // Skip Hyperdrive-specific cleanup for autobase drives — getOrLoadDrive()
    // would try to open the autobase core as a Hyperdrive and hang.
    const driveCfg = drives[driveIndex];
    if (driveCfg.type !== 'autobase') {
      hyper.drives.unmirrorDrive(key);
      const drive = await hyper.drives.getOrLoadDrive(url);
      if (!drive.writable) {
        await hyper.daemon.configureNetwork(drive.discoveryKey, { announce: false, lookup: true });
      }
    }
    await trash.add(key);
    drives.splice(driveIndex, 1);
    await _put(rootDrive, '/drives.json', b4a.from(JSON.stringify({ drives }, null, 2)));
  } finally {
    release();
  }
}

export async function removeDriveForSpace(url, spaceId = 1) {
  if (!spaceId || spaceId === 1) return removeDrive(url);
  const space = await spacesDb.get(spaceId);
  if (!space) return removeDrive(url);
  const { drive: spaceDrive } = await _registryDrive(space);

  var release = await lock(`filesystem:drives:space-${spaceId}`);
  try {
    var key = await hyper.drives.fromURLToKey(url, true);
    if (!spaceDrivesMap[spaceId]) spaceDrivesMap[spaceId] = [];
    const idx = spaceDrivesMap[spaceId].findIndex((d) => d.key === key);
    if (idx === -1) return;
    spaceDrivesMap[spaceId].splice(idx, 1);
    await _put(
      spaceDrive,
      '/drives.json',
      b4a.from(JSON.stringify({ drives: spaceDrivesMap[spaceId] }, null, 2))
    );
  } finally {
    release();
  }
}

export async function getAvailableName(
  containingPath,
  basename,
  ext = undefined,
  joiningChar = '-',
  drive = rootDrive
) {
  for (let i = 1; i < 1e9; i++) {
    const name = (i === 1 ? basename : `${basename}${joiningChar}${i}`) + (ext ? `.${ext}` : '');
    const entry = await _entry(drive, joinPath(containingPath, name));
    if (!entry) return name;
  }
  throw new Error('Unable to find an available name for ' + basename);
}

export async function ensureDir(path, drive = rootDrive) {
  // In Hyperdrive v11, directories are implicit — no mkdir needed.
  // Warn only if a file already exists at this exact path (unexpected).
  try {
    const entry = await _entry(drive, path);
    if (entry) {
      logger.error('Filesystem expects a folder but an unexpected file exists.', { path });
    }
  } catch (e) {
    logger.error('Filesystem ensureDir check failed', { path, error: e.toString() });
  }
}

export async function migrateAddressBook() {
  let addressBook;
  try {
    const buf = await _get(rootDrive, '/address-book.json');
    if (!buf) return;
    addressBook = JSON.parse(b4a.toString(buf));
  } catch (e) {
    return;
  }
  // Only touch the file if it's actually the old Beaker Browser address-book format.
  // A user-created file at this path that lacks both arrays must not be deleted.
  if (!Array.isArray(addressBook.profiles) && !Array.isArray(addressBook.contacts)) return;
  addressBook.profiles = Array.isArray(addressBook.profiles) ? addressBook.profiles : [];
  addressBook.contacts = Array.isArray(addressBook.contacts) ? addressBook.contacts : [];
  const profiles = addressBook.profiles.concat(addressBook.contacts);
  for (const profile of profiles) {
    const existing = drives.find((d) => d.key === profile.key);
    if (!existing) {
      drives.push({ key: profile.key, tags: ['contact'] });
    } else {
      const tags = existing.tags || [];
      if (!tags.includes('contact')) existing.tags = tags.concat(['contact']);
    }
  }
  await _put(rootDrive, '/drives.json', b4a.from(JSON.stringify({ drives }, null, 2)));
  await _del(rootDrive, '/address-book.json');
}

// internal helpers
// =
// The root + space drives are Autobase (ADR-0010 Phase 4). These small helpers dispatch on the
// session type so the module works whether a session is an Autobase (has `.base`) or a legacy
// Hyperdrive (`.drive` is a Hyperdrive). Autobase content goes through the shared fs-core helpers
// (inline value for these small control records / JSON bodies; see autobases.js).

// Queue the Vault move when the default space's root changed, then retry any move still queued
// from an earlier start. fromURLToKey returns a key, returns a promise (DNS), or throws, so await it.
async function _moveDefaultSpaceRoot(staleRootUrl, rootUrl) {
  if (staleRootUrl) {
    const fromKey = await hyper.drives.fromURLToKey(staleRootUrl, true);
    const toKey = await hyper.drives.fromURLToKey(rootUrl, true);
    if (fromKey && toKey && fromKey !== toKey) return vault.queueSpaceRootMove(fromKey, toKey);
  }
  return vault.runPendingSpaceRootMove();
}

// Setup recreates an unusable root drive empty, so the drive list (/drives.json) of the old one was
// left behind. If this root still has no drives, copy the list from an earlier root the Vault says
// moved here, or rebuild it from local drive history (below). Merges by key, and does nothing once
// the root has drives, so it is safe to run on every start.
async function _recoverDriveList() {
  if (drives.length) return;
  const rootKey = rootDrive.keyStr;
  const fromKeys = (await vault.listSpaces())
    .filter((s) => s.movedTo === rootKey)
    .map((s) => s.rootDriveKey);
  let list = [];
  for (const key of fromKeys) {
    list = await _readOldDriveList(key);
    if (list.length) break;
    logger.info('No drive list in earlier root drive', { key });
  }
  // No earlier list to copy (it was lost with the old root): rebuild from the Autobase drives this
  // Device created, which its local drive history still records. Skip Space roots and the Vault.
  if (!list.length && fromKeys.length) {
    const skip = new Set([rootKey, ...fromKeys]);
    for (const sp of await spacesDb.list()) {
      if (sp.root_drive_url) skip.add(hyper.drives.fromURLToKey(sp.root_drive_url));
    }
    const vaultKey = await vault.getVaultKey();
    if (vaultKey) skip.add(vaultKey);
    const rows = await db.all(
      `SELECT key FROM archives_meta WHERE type = 'autobase' AND isOwner = 1`
    );
    list = rows
      .filter((r) => r.key && !skip.has(r.key))
      .map((r) => ({ key: r.key, type: 'autobase' }));
    logger.info('Rebuilding drive list from local drive history', { count: list.length });
  }
  if (!list.length) return;
  const release = await lock('filesystem:drives');
  try {
    for (const d of list) {
      if (d && d.key && !drives.find((x) => x.key === d.key)) drives.push(d);
    }
    await _put(rootDrive, '/drives.json', b4a.from(JSON.stringify({ drives }, null, 2)));
  } finally {
    release();
  }
  logger.info('Recovered drive list', { count: drives.length });
}

// An earlier root may be an Autobase or (before ADR-0010) a Hyperdrive. Try both, each with a time
// limit: opening a key as the wrong type can hang.
async function _readOldDriveList(key) {
  const withTimeout = (p) =>
    Promise.race([p, new Promise((resolve) => setTimeout(() => resolve(null), 20000))]).catch(
      () => null
    );
  const parse = (buf) => {
    try {
      const list = JSON.parse(b4a.toString(buf)).drives;
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  };
  const ab = await withTimeout(autobases.getOrLoadCollaborativeDrive(key));
  if (ab && !autobases.viewEmpty(ab)) {
    const buf = await withTimeout(autobases.readContent(ab, '/drives.json'));
    if (buf) return parse(buf);
  }
  const hd = await withTimeout(hyper.drives.loadDrive(key));
  if (hd && hd.drive) {
    const buf = await withTimeout(hd.drive.get('/drives.json'));
    if (buf) return parse(buf);
  }
  return [];
}

// The setting a move to this computer leaves (ADR-0061): the Root Drive key it took over.
const TAKEN_OVER_ROOT_SETTING = 'device_move_root';

async function _isTakenOverRoot(url) {
  try {
    const key = await hyper.drives.fromURLToKey(url, true);
    return !!key && (await settingsDb.get(TAKEN_OVER_ROOT_SETTING)) === key;
  } catch {
    return false;
  }
}

/**
 * A move to this computer (ADR-0061): make the old computer's Personal Space, its hyper://private/,
 * this computer's own. This computer's own Personal comes along: its drive list merges in, and its
 * files the other one doesn't have are copied. Takes effect on the next start, which loads it as the
 * root drive; the caller restarts Nomad. Needs this computer to be a writer of that drive.
 */
export async function adoptPersonalRoot(key: string, { name, color, icon }: { name?: string; color?: string; icon?: string } = {}) {
  const target = await autobases.getOrLoadCollaborativeDrive(key);
  if (!target?.writable) throw new Error('This computer can’t edit that Personal Space yet');
  if (rootDrive && rootDrive.keyStr !== key) await _mergePersonal(rootDrive, target, drives);
  const url = `hyper://${key}/`;
  await settingsDb.set(TAKEN_OVER_ROOT_SETTING, key);
  await db.run(`UPDATE profiles SET url = ? WHERE id = 0`, [url]);
  await spacesDb.backfillDefaultSpaceDrive(url);
  const fields: Record<string, string> = {};
  if (name) fields.name = name;
  if (color) fields.color = color;
  if (icon) fields.icon = icon;
  if (Object.keys(fields).length) await spacesDb.update(1, fields);
}

/**
 * A move to this computer (ADR-0061) from a computer whose Personal Space was its own (not the
 * Vault's): bring its drive list and files into this computer's Personal Space.
 */
export async function mergeIntoPersonal(key: string) {
  const from = await autobases.getOrLoadCollaborativeDrive(key);
  if (!from || !rootDrive || rootDrive.keyStr === key) return;
  const theirs = (await autobases.readJson(from, '/drives.json'))?.drives || [];
  await _mergePersonal(from, rootDrive, theirs);
  const have = new Set(drives.map((d) => d?.key));
  for (const d of theirs) if (d?.key && !have.has(d.key)) drives.push(d);
}

// Merge one Personal Space into another: `fromList` is the source's drive list. The target's list
// gains the drives it lacks, and every file it lacks is copied (not index.json, the list, or /.data/).
async function _mergePersonal(from, to, fromList) {
  const release = await lock('filesystem:drives');
  try {
    const theirs = (await autobases.readJson(to, '/drives.json'))?.drives || [];
    const have = new Set(theirs.map((d) => d?.key));
    const merged = theirs.concat((fromList || []).filter((d) => d?.key && !have.has(d.key)));
    if (merged.length !== theirs.length)
      await autobases.putInline(to, '/drives.json', b4a.from(JSON.stringify({ drives: merged }, null, 2)));
  } finally {
    release();
  }
  // Pinned pages (shared/pins.mjs) are one file in each: the target's, then the source's it lacks.
  const pinsOf = async (d) => {
    const buf = await autobases.readContent(d, PINS_PATH).catch(() => null);
    return buf ? parsePins(b4a.toString(buf)) : [];
  };
  const [toPins, fromPins] = [await pinsOf(to), await pinsOf(from)];
  const pins = mergePinLists(toPins, fromPins);
  if (pins.length !== toPins.length) await autobases.putInline(to, PINS_PATH, b4a.from(serializePins(pins)));
  const present = new Set((await autobases.listRecords(to, '/')).map((r) => r.path));
  present.add(PINS_PATH);
  const copied = await autobases.copyFiles(
    from,
    '/',
    to,
    '/',
    (p) => p !== '/index.json' && p !== '/drives.json' && !p.startsWith('/.data/') && !present.has(p)
  );
  logger.info('Merged a Personal Space into another', { from: from.keyStr, to: to.keyStr, files: copied.length });
}

async function _createRootDrive() {
  return autobases.createCollaborativeDrive({});
}

async function _loadRootDrive(url) {
  const key = await hyper.drives.fromURLToKey(url, true);
  return autobases.getOrLoadCollaborativeDrive(key);
}

async function _get(sess, path) {
  if (sess && sess.base) return autobases.readContent(sess, path); // Autobase → bytes | null
  const buf = await sess.drive.get(path);
  return buf || null;
}

async function _put(sess, path, content) {
  const buf = typeof content === 'string' ? b4a.from(content) : content;
  if (sess && sess.base) return autobases.putInline(sess, path, buf); // small control record → inline
  return sess.drive.put(path, buf);
}

async function _del(sess, path) {
  if (sess && sess.base) return autobases.deletePath(sess, path);
  return sess.drive.del(path);
}

// Existence check: Autobase view is a Hyperbee (`.get` → node|null); Hyperdrive uses `.entry`.
async function _entry(sess, path) {
  if (sess && sess.base) return sess.drive.get(path);
  return sess.drive.entry(path);
}

// Write a bookmark/control file. On Autobase the bookmark href/title live in the file BODY (JSON),
// not entry metadata (which is now filesystem stat). The serve path's .goto handler reads href from
// the body; see bg/protocols/hyper.ts.
async function _driveWriteFile(drive, path, content, metadata = undefined) {
  const body = metadata
    ? JSON.stringify(metadata)
    : typeof content === 'string'
      ? content
      : content;
  await _put(drive, path, body);
}
