// Family-only drives on desktop (ADR-0054): the switch, the records behind it, and the nomad/family
// link that proves a connection is family.
//
// The records are the Vault's (/.vault/family-drives/, a drive in an unshared Space) and each shared
// Space's Library's (/.space/family-drives/). Whenever either changes, the gate
// (app/bg/hyper/family-gate.ts) gets the drives and their scopes again, and every proven connection
// is checked again. Rules: shared/family-drives.mjs; the link: shared/family-link.mjs.

import b4a from 'b4a';
import crypto from 'hypercore-crypto';
import Protomux from 'protomux';
import c from 'compact-encoding';
import sodium from 'sodium-universal';
import * as logLib from '../logger';
import * as daemon from './daemon';
import * as vault from './vault';
import * as spaceLibrary from './space-library';
import * as autobases from './autobases';
import * as discovery from './discovery';
import { gate } from './family-gate';
import { createFamilyLink, signsForCore } from '../../../shared/family-link.mjs';
import * as fam from '../../../shared/family-drives.mjs';
import * as sl from '../../../shared/space-library.mjs';

const logger = logLib.get().child({ category: 'hyper', subcategory: 'family' });

const hex = (buf) => (buf ? b4a.toString(buf, 'hex') : null);

function hash(bytes) {
  const out = b4a.alloc(32);
  sodium.crypto_generichash(out, bytes);
  return out;
}

const sign = (kp) => (message: string) =>
  kp?.secretKey ? hex(crypto.sign(b4a.from(message), kp.secretKey)) : '';

// Hypercore.key, from any open core (hypercore itself isn't one of app/'s direct dependencies).
let HypercoreClass: any = null;
function coreKey(manifest) {
  return HypercoreClass ? HypercoreClass.key(manifest) : null;
}

// --- Scopes: the Vault, and each shared Space this Device is in ---

interface Scope {
  id: string;
  key: string;
  writerKey: string;
  publicKey: string;
  sign: (message: string) => string;
  space?: string;
}

async function sharedSpaces() {
  return (await vault.listSpaces()).filter((s) => sl.isShared(s) && !s.movedTo && !s.removed);
}

async function scopes(): Promise<Scope[]> {
  const out: Scope[] = [];
  const sess = await vault.getVault().catch(() => null);
  const local = sess?.base?.local;
  if (!sess || !local?.key) return out;
  if (!HypercoreClass) HypercoreClass = local.constructor;
  out.push({
    id: fam.VAULT_SCOPE,
    key: hex(sess.key),
    writerKey: hex(local.key),
    publicKey: hex(local.keyPair?.publicKey),
    sign: sign(local.keyPair),
  });
  for (const s of await sharedSpaces().catch(() => [])) {
    const lib = await spaceLibrary.forSpace(s.rootDriveKey).catch(() => null);
    const l = lib?.sess?.base?.local;
    if (!lib || !l?.key || !l.keyPair) continue;
    out.push({
      id: fam.spaceScope(lib.library),
      key: lib.library,
      writerKey: hex(l.key),
      publicKey: hex(l.keyPair.publicKey),
      sign: sign(l.keyPair),
      space: s.rootDriveKey,
    });
  }
  return out;
}

// Whether `key` may prove `scope` now, and (unless `message` is null, on a recheck) whether `sig`
// is `publicKey`'s signature over it, `publicKey` signing for writer core `key`.
async function check(scope, key, publicKey, message, sigHex) {
  try {
    const listed = await listedNow(scope, key);
    if (!listed) return false;
    if (message === null) return true;
    if (!signsForCore({ b4a, coreKey }, key, publicKey)) return false;
    const sig = b4a.from(sigHex, 'hex');
    return sig.length === 64 && crypto.verify(b4a.from(message), sig, b4a.from(publicKey, 'hex'));
  } catch (err) {
    logger.warn('family proof check failed', { error: String(err) });
    return false;
  }
}

async function listedNow(scope, key) {
  if (scope === fam.VAULT_SCOPE) {
    const [devices, peers] = await Promise.all([vault.listDevices(), vault.listPeers()]);
    return fam.listedFor(scope, key, {
      devices: devices.map((d) => d.key),
      peers: peers.map((p) => p.key),
    });
  }
  const library = fam.scopeLibrary(scope);
  if (!library) return false;
  const space = (await sharedSpaces()).find((s) => s.library === library);
  if (!space) return false;
  return fam.listedFor(scope, key, { members: await spaceLibrary.members(space.rootDriveKey) });
}

// --- The records ---

// Every Family-only drive this Device knows, with its scopes. Null when something couldn't be read,
// so the gate keeps what it had rather than letting a drive go.
async function readAll(): Promise<Map<string, string[]> | null> {
  try {
    const own = await vault.listAppRecords(fam.VAULT_FAMILY_PREFIX);
    const libraries = [];
    for (const s of await sharedSpaces()) {
      const recs = await spaceLibrary.records(s.rootDriveKey, 'family');
      if (!recs.shared) continue;
      const lib = await spaceLibrary.forSpace(s.rootDriveKey);
      libraries.push({ library: lib.library, records: await recs.list() });
    }
    return fam.familyScopes(own, libraries);
  } catch (err) {
    logger.warn('Could not read the family-only drives', { error: String(err) });
    return null;
  }
}

let syncing: Promise<void> | null = null;
let again = false;

export function sync() {
  if (syncing) {
    again = true;
    return syncing;
  }
  syncing = (async () => {
    do {
      again = false;
      const map = await readAll();
      if (!map) break;
      for (const drive of gate.familyDrives()) if (!map.has(drive)) gate.setFamily(drive, null);
      for (const [drive, scopes] of map) {
        const was = gate.isFamily(drive);
        gate.setFamily(drive, scopes);
        if (!was) noteFiles(drive).catch(() => {});
      }
    } while (again);
  })().finally(() => {
    syncing = null;
  });
  return syncing;
}

// The blobs cores a drive's files are in, from its view, for a drive just switched on: its ops from
// earlier runs aren't applied again.
async function noteFiles(drive) {
  const sess = await autobases.getOrLoadCollaborativeDrive(drive);
  if (!sess) return;
  const seen = new Set<string>();
  for (const { record } of await autobases.listRecords(sess, '/')) {
    const k = record?.blob?.core;
    if (typeof k === 'string' && /^[0-9a-f]{64}$/.test(k) && !seen.has(k)) {
      seen.add(k);
      gate.addCore(drive, hex(crypto.discoveryKey(b4a.from(k, 'hex'))));
    }
  }
}

// --- The link ---

let link: ReturnType<typeof createFamilyLink> | null = null;

export function install() {
  const swarm = daemon.getSwarm();
  if (!swarm || link) return;
  link = createFamilyLink({
    swarm,
    Protomux,
    c,
    b4a,
    hash,
    randomHex: () => hex(crypto.randomBytes(32)),
    scopes,
    check,
    onProof: (mux, scope, up, key) => {
      if (up) gate.prove(mux, scope);
      else gate.unprove(mux, scope);
      logger.debug(up ? 'A connection proved it is family' : 'A connection is no longer family', {
        scope: scope.slice(0, 14),
        key: key?.slice(0, 8),
      });
    },
    log: (...args) => logger.info(args.join(' ')),
  });
  link.install();
  const changed = () => {
    sync().catch(() => {});
    link?.refresh().catch(() => {});
    link?.recheck().catch(() => {});
  };
  vault.events.on('changed', changed);
  spaceLibrary.events.on('changed', changed);
  sync().catch(() => {});
}

// --- The switch ---

// Where a drive is, and what the switch says about it: { on, canChange, reason, words, space, shared }.
export async function status(
  drive: string,
  where: { rootDriveKey: string; name?: string; entry?: { type?: string } } | null
) {
  const on = gate.isFamily(drive);
  // An Autobase drive: the registry says so, or it is open as one here. Never opened as one to
  // check: an old Hyperdrive's key never finishes opening as an Autobase.
  const sess = where?.entry?.type === 'autobase' || autobases.isAutobase(drive);
  const info = where ? await spaceLibrary.info(where.rootDriveKey).catch(() => null) : null;
  const shared = !!info?.shared;
  const members = shared
    ? (await spaceLibrary.members(where.rootDriveKey).catch(() => [])).length
    : 0;
  const reason = fam.switchError({
    inSpace: !!where,
    autobase: !!sess,
    shared,
    role: info?.role || null,
  });
  return {
    on,
    canChange: !reason,
    reason,
    shared,
    space: where ? { rootDriveKey: where.rootDriveKey, name: where.name || 'Space' } : null,
    words: fam.familyWords({ shared, spaceName: where?.name || '', members }),
  };
}

// Turn the switch for `drive` in Space `where`. Turning it on also takes the drive off Listing.
export async function setFamily(
  drive: string,
  where: { rootDriveKey: string; name?: string; entry?: { type?: string } } | null,
  on: boolean
) {
  const st = await status(drive, where);
  if (!st.canChange) throw new Error(st.reason || 'This drive can’t be family only');
  const recs = await spaceLibrary.records(where.rootDriveKey, 'family');
  const name = drive + '.json';
  const sess = await vault.getVault();
  const by = hex(sess?.base?.local?.key) || null;
  if (on) {
    await recs.put(name, fam.makeFamilyDrive({ drive, space: where.rootDriveKey, by }));
    await unlist(drive);
  } else {
    await recs.del(name).catch(() => {});
    // An own drive's record may also sit in the Vault from before the Space was shared.
    await vault.delAppRecord(fam.vaultFamilyPath(drive)).catch(() => {});
  }
  await sync();
  return status(drive, where);
}

async function unlist(drive: string) {
  try {
    const sess = await autobases.getOrLoadCollaborativeDrive(drive);
    const manifest = sess ? await autobases.readJson(sess, '/index.json') : null;
    if (manifest?.indexable && sess?.writable) {
      await autobases.putInline(
        sess,
        '/index.json',
        JSON.stringify({ ...manifest, indexable: false }, null, 2)
      );
    }
    discovery.setListed?.(drive, null);
  } catch (err) {
    logger.warn('Could not take a family-only drive off Listing', { error: String(err) });
  }
}

/** Whether `drive` is Family-only here: Listing and invite links refuse it. */
export function isFamilyDrive(drive: string) {
  return gate.isFamily(drive);
}
