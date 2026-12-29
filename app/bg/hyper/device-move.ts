//
// Moving to a new computer (ADR-0061). After the new computer pairs into the Vault (Settings →
// Devices), it takes over from one of the user's other computers:
//
//   1. start(): the new computer writes the move record, with a box key for this run of Nomad.
//   2. The old computer sees it and lists every drive it has, with its own writer key on each it
//      edits (drives.json). No click: the list holds no secret.
//   3. The new computer asks to edit each drive the old one edits (drive-writers.ts; the old one
//      grants with no prompt, as for any of the user's Devices) and copies every drive in full.
//   4. handOver(), a click on the old computer: its secrets, passwords, passkeys, site permissions,
//      settings and AI send grants, sealed to the box key (device-move-seal.ts). The new computer
//      opens them, brings them in, and deletes the sealed copy.
//   5. retire(), a click on the new computer once app/lib/device-move.ts canRetire says so: Jobs that
//      ran on the old computer run here, the old computer's writer keys come off every drive this
//      one edits, it leaves the Vault, and this computer's Personal Space becomes the old one's (a
//      restart). The removals hold once the old computer, online, has signed them.
//   6. The old computer shows that it was retired, and offers to erase its data (erase-on-start.ts).
//
// Each computer keeps its own keys throughout, so a forgotten old computer that wakes up later can't
// fork a drive: its key was taken off. Rules: app/lib/device-move.ts.

import { app } from 'electron';
import b4a from 'b4a';
import { EventEmitter } from 'events';
import * as logLib from '../logger';
import * as autobases from './autobases';
import * as drives from './drives';
import * as daemon from './daemon';
import * as vault from './vault';
import * as driveWriters from './drive-writers';
import * as spaceLibrary from './space-library';
import * as devicePresence from './device-presence';
import * as filesystem from '../filesystem/index';
import * as spacesDb from '../dbs/spaces';
import * as settingsDb from '../dbs/settings';
import * as sitedata from '../dbs/sitedata';
import * as archivesDb from '../dbs/archives';
import * as secretStore from '../ai/secret-store';
import * as sendGrants from '../ai/send-grants';
import * as passkeyStore from '../passkeys/store';
import * as passwordStore from '../passwords/store';
import * as jobs from '../ai/jobs';
import { markForErase } from '../lib/erase-on-start';
import { newBox, seal, open, type Box } from '../../lib/device-move-seal';
import * as rules from '../../lib/device-move';
import * as tabs from '../ui/tabs/manager';
import {
  PERSONAS_PREFIX,
  isPersona,
  normalizeProfileUrl,
} from '../../../shared/personas.mjs';

const logger = logLib
  .get()
  .child({ category: 'hyper', subcategory: 'device-move' });

// Emits 'changed' when the move's state or progress moves on, for Settings → Devices.
export const events = new EventEmitter();

const TICK_MS = 4000;
const LIST_EVERY_MS = 60_000;
const LOAD_TIMEOUT = 30_000;
const READ_TIMEOUT = 20_000;
const PASS_AGAIN_MS = 30_000;

const hex = (buf: Uint8Array | null | undefined): string | null =>
  buf ? b4a.toString(buf, 'hex') : null;

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | null> {
  let timer;
  return Promise.race([
    Promise.resolve(p).catch(() => null),
    new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

async function self(): Promise<string | null> {
  const sess = await vault.getVault().catch(() => null);
  return sess ? hex(sess.base?.local?.key) : null;
}

async function moveRecords(): Promise<rules.Move[]> {
  return (
    await vault.listAppRecords(rules.MOVES_PREFIX).catch(() => [])
  ).filter(rules.isMove);
}

async function current() {
  const me = await self();
  return { me, found: rules.moveFor(await moveRecords(), me) };
}

/** Why a Device can't be removed by hand right now, or null (a move it's part of is running). */
export async function removalBlocked(deviceKey: string): Promise<string | null> {
  const mv = rules.moveBlockingRemoval(await moveRecords(), deviceKey);
  if (!mv) return null;
  return deviceKey === mv.from
    ? `${mv.fromName} is moving to ${mv.toName}. Retire it from the move, or stop the move first.`
    : `${mv.toName} is taking over from ${mv.fromName}. Stop the move first.`;
}

async function readMove(from: string): Promise<rules.Move | null> {
  const rec = await vault.readAppRecord(rules.movePath(from)).catch(() => null);
  return rules.isMove(rec) ? rec : null;
}

async function writeMove(fields: Partial<rules.Move>, prev: rules.Move | null) {
  const rec = rules.makeMove(fields, prev);
  await vault.putAppRecord(rules.movePath(rec.from), rec);
  events.emit('changed');
  return rec;
}

// The new computer's box key: in memory only, a new one each run of Nomad.
let box: Box | null = null;
const myBox = () => (box = box || newBox());

// The new computer's side
// =

/** Take over from `fromKey`, another of the user's computers in the Vault. */
export async function start(fromKey: string) {
  const me = await self();
  if (!me) throw new Error('Link this computer to your other one first');
  if (!rules.isKey(fromKey) || fromKey === me)
    throw new Error('Pick another of your computers');
  const devices = await vault.listDevices();
  const from = devices.find((d) => d.key === fromKey);
  const to = devices.find((d) => d.key === me);
  if (!from) throw new Error('That computer isn’t linked to your Vault');
  if (from.platform === 'mobile' || from.platform === 'peer')
    throw new Error(
      'Only a computer can be moved from. A phone or Peer just keeps syncing.',
    );
  const { found } = await current();
  if (found?.role === 'to' && found.move.from !== fromKey)
    throw new Error(
      `This computer is already taking over from ${found.move.fromName}`,
    );
  const rec = await writeMove(
    {
      from: fromKey,
      to: me,
      fromName: from.name,
      toName: to?.name,
      box: myBox().publicKey,
      state: 'copying',
    },
    null,
  );
  logger.info('Started taking over from another computer', { from: fromKey });
  kick();
  return rec;
}

/** Stop a move that hasn't retired the old computer. Nothing it copied or was granted is undone. */
export async function cancel() {
  const { found } = await current();
  if (!found) return;
  if (found.move.state !== 'copying')
    throw new Error('The old computer is already being retired');
  for (const p of [
    rules.movePath(found.move.from),
    rules.drivesPath(found.move.from),
    rules.handoverPath(found.move.from),
  ])
    await vault.delAppRecord(p).catch(() => {});
  await deleteItems(found.move.from);
  progress.clear();
  events.emit('changed');
}

/** Retire the old computer without its passwords, passkeys, secrets and settings. */
export async function skipItems(skip = true) {
  const { found } = await current();
  if (found?.role !== 'to') throw new Error('No move to this computer');
  return writeMove({ skipItems: !!skip }, found.move);
}

// What this computer knows about each drive it's copying, by key.
type Entry = rules.DriveProgress & {
  _busy?: boolean;
  _at?: number;
  _view?: number;
  _files?: number;
};
const progress = new Map<string, Entry>();

async function driveListFor(
  move: rules.Move,
): Promise<{ listed: boolean; list: rules.MoveDrive[] }> {
  const rec = await vault
    .readAppRecord(rules.drivesPath(move.from))
    .catch(() => null);
  if (rules.isDriveList(rec, move.from))
    return { listed: true, list: rec.drives };
  // Until the old computer lists them: the Vault's Spaces, which every Device can see.
  const spaces = (await vault.listSpaces().catch(() => [])).filter(
    (s) => rules.isKey(s?.rootDriveKey) && !s.movedTo,
  );
  return {
    listed: false,
    list: rules.makeDriveList(
      move.from,
      spaces.map((s) => ({
        key: s.rootDriveKey,
        kind: 'root',
        type: 'autobase',
        title: s.name,
        space: s.rootDriveKey,
      })),
    ).drives,
  };
}

function entryFor(d: rules.MoveDrive): Entry {
  let e = progress.get(d.key);
  if (!e) {
    e = {
      key: d.key,
      kind: d.kind,
      type: d.type,
      title: d.title,
      space: d.space,
      needsWrite: !!d.writerKey,
      loaded: false,
      writable: false,
      have: 0,
      length: 0,
      missing: 0,
      passed: false,
    };
    progress.set(d.key, e);
  }
  Object.assign(e, {
    kind: d.kind,
    type: d.type,
    title: d.title || e.title,
    space: d.space,
    needsWrite: !!d.writerKey,
  });
  return e;
}

function coreCounts(cores: any[]) {
  let have = 0;
  let length = 0;
  for (const core of cores) {
    try {
      const remote = Math.max(
        core.length,
        ...(core.peers || []).map((p) => p.remoteLength || 0),
      );
      length += remote;
      have += Math.min(core.contiguousLength ?? core.length, remote);
    } catch {}
  }
  return { have, length };
}

// The cores of an Autobase drive this copy keeps in full: its first writer's and every writer's the
// view records (fs-core writes one record per addWriter). Opened once and downloaded as they grow.
const writerCores = new Map<string, Map<string, any>>();

async function copyAutobase(e: Entry) {
  const sess = await withTimeout(
    autobases.getOrLoadCollaborativeDrive(e.key),
    LOAD_TIMEOUT,
  );
  if (!sess) return;
  e.loaded = !autobases.viewEmpty(sess);
  e.writable = !!sess.writable;
  if (e.needsWrite && !e.writable) {
    const st = await withTimeout(driveWriters.status(e.key), LOAD_TIMEOUT);
    e.legacy = !!st?.legacy;
    if (st && st.canAsk && !st.request)
      await driveWriters.request(e.key).catch(() => {});
  }
  await sess.base.update().catch(() => {});
  const cores = writerCores.get(e.key) || new Map();
  writerCores.set(e.key, cores);
  const keys = [e.key];
  for (const { path } of await autobases
    .listRecords(sess, '/.data/walled.garden/writers/')
    .catch(() => [])) {
    const k = path
      .split('/')
      .pop()
      ?.replace(/\.json$/, '');
    if (rules.isKey(k)) keys.push(k);
  }
  for (const k of keys) {
    if (cores.has(k)) continue;
    const core = daemon.getCorestore().get({ key: b4a.from(k, 'hex') });
    cores.set(k, core);
    try {
      await core.ready();
      core.download({ start: 0, end: -1 });
    } catch {}
  }
  const viewLength = sess.base.view?.core?.length ?? 0;
  const due = !e.passed || e.missing > 0 || e._view !== viewLength;
  if (due && (!e._at || Date.now() - e._at > (e.missing ? PASS_AGAIN_MS : 0))) {
    let files = 0;
    let missing = 0;
    for (const { record } of await autobases
      .listRecords(sess, '/')
      .catch(() => [])) {
      if (!record) continue;
      files++;
      const buf = await withTimeout(
        autobases.resolveRecordContent(record),
        READ_TIMEOUT,
      );
      if (buf == null) missing++;
    }
    e.missing = missing;
    e.passed = true;
    e._at = Date.now();
    e._view = viewLength;
    e._files = files;
  }
  const counts = coreCounts([...cores.values()]);
  const files = e._files || 0;
  e.have = counts.have + (files - e.missing);
  e.length = counts.length + files;
}

async function copyHyperdrive(e: Entry) {
  const drive = await withTimeout(drives.getOrLoadDrive(e.key), LOAD_TIMEOUT);
  if (!drive) return;
  e.loaded = true;
  e.writable = !!drive.writable;
  const due = !e.passed || e.missing > 0 || e._view !== drive.drive.core.length;
  if (due && (!e._at || Date.now() - e._at > (e.missing ? PASS_AGAIN_MS : 0))) {
    const ok = await withTimeout(
      drive.drive.download('/').then(() => true),
      5 * 60_000,
    );
    e.missing = ok ? 0 : 1;
    e.passed = true;
    e._at = Date.now();
    e._view = drive.drive.core.length;
  }
  const blobs: any = await withTimeout(drive.drive.getBlobs(), 5000);
  const counts = coreCounts([drive.drive.core, blobs?.core].filter(Boolean));
  e.have = counts.have;
  e.length = counts.length;
}

async function copyOne(e: Entry) {
  if (e._busy) return;
  e._busy = true;
  try {
    if (e.type === 'hyperdrive') await copyHyperdrive(e);
    else await copyAutobase(e);
  } catch (err) {
    logger.debug('Copy pass failed', { drive: e.key, error: String(err) });
  } finally {
    e._busy = false;
    events.emit('changed');
  }
}

async function receiveItems(move: rules.Move) {
  if (move.received || !box) return move;
  const handover = await vault
    .readAppRecord(rules.handoverPath(move.from))
    .catch(() => null);
  if (!handover || handover.box !== box.publicKey) return move;
  const sess = await vault.getVault();
  const sealed = await withTimeout(
    autobases.readContent(sess, rules.itemsPath(move.from)),
    READ_TIMEOUT,
  );
  if (!sealed) return move;
  let items: rules.Items;
  try {
    items = JSON.parse(b4a.toString(open(Buffer.from(sealed), box)));
  } catch (err) {
    logger.warn('Could not open what the old computer handed over', {
      error: String(err),
    });
    return move;
  }
  const failed = await bringIn(items, move);
  const counts = rules.countItems(items);
  const next = await writeMove(
    {
      received: {
        at: new Date().toISOString(),
        box: box.publicKey,
        counts,
        ...(failed.length ? { failed } : {}),
      } as any,
    },
    move,
  );
  await deleteItems(move.from);
  logger.info('Brought in the old computer’s things', { counts, failed });
  return next;
}

async function deleteItems(from: string) {
  const sess = await vault.getVault().catch(() => null);
  if (sess)
    await autobases.deletePath(sess, rules.itemsPath(from)).catch(() => {});
}

// Bring the old computer's things in. Returns the kinds that couldn't (no keychain here, say).
async function bringIn(
  items: rules.Items,
  move: rules.Move,
): Promise<string[]> {
  const failed: string[] = [];
  const step = async (kind: string, fn: () => Promise<any>) => {
    try {
      await fn();
    } catch (err) {
      failed.push(kind);
      logger.warn('Could not bring in part of the handover', {
        kind,
        error: String(err),
      });
    }
  };
  if (items.secrets?.length)
    await step('secrets', () => secretStore.importFromMove(items.secrets));
  if (items.passwords?.logins?.length || items.passwords?.never?.length)
    await step('passwords', () =>
      passwordStore.importLogins(
        items.passwords.logins || [],
        items.passwords.never || [],
        { replace: false },
      ),
    );
  if (items.passkeys?.length)
    await step('passkeys', () => passkeyStore.importFromMove(items.passkeys));
  if (items.sitedata?.length)
    await step('sitePermissions', () => sitedata.importRows(items.sitedata));
  if (items.sendGrants?.length)
    await step('sendGrants', () => sendGrants.importFromMove(items.sendGrants));
  await step('settings', async () => {
    for (const [k, v] of Object.entries(
      rules.settingsToMove(items.settings?.global || {}),
    ))
      await settingsDb.set(k, v);
    const list = await driveListFor(move);
    const personal = list.list.find(
      (d) => d.kind === 'root' && d.personal,
    )?.key;
    const local = await spacesDb.list();
    for (const [rootKey, values] of Object.entries(
      items.settings?.spaces || {},
    )) {
      const id =
        rootKey === personal
          ? 1
          : local.find(
              (s) =>
                s.root_drive_url &&
                drives.fromURLToKey(s.root_drive_url) === rootKey,
            )?.id;
      if (!id) continue;
      for (const [k, v] of Object.entries(rules.settingsToMove(values || {})))
        await settingsDb.setForSpace(id, k, v);
    }
  });
  return failed;
}

/** What Settings → Devices shows. */
export async function status() {
  const { me, found } = await current();
  const out: any = {
    self: me,
    role: found?.role || null,
    move: found?.move || null,
  };
  if (!me) return out;
  if (!found) {
    const devices = await vault.listDevices().catch(() => []);
    out.candidates = devices
      .filter(
        (d) => d.key !== me && d.platform !== 'mobile' && d.platform !== 'peer',
      )
      .map((d) => ({ key: d.key, name: d.name, platform: d.platform }));
    // A computer that was retired: its device record is gone, and a move from it says so.
    const all = await moveRecords();
    const retiredFrom = all.find((m) => m.from === me && m.state === 'retired');
    if (retiredFrom)
      out.retired = { to: retiredFrom.toName, at: retiredFrom.retiredAt };
    const tookOver = all
      .filter((m) => m.to === me && m.state === 'retired')
      .pop();
    if (tookOver)
      out.done = { from: tookOver.fromName, at: tookOver.retiredAt };
    // Taking over the old computer's Personal Space finishes on a restart, which can come after
    // the old one is retired.
    if (tookOver && (await restartPendingFor()) === tookOver.from)
      out.needsRestart = true;
    return out;
  }
  const { move, role } = found;
  const connected = new Set(devicePresence.connectedDevices());
  if (role === 'from') {
    const handover = await vault
      .readAppRecord(rules.handoverPath(move.from))
      .catch(() => null);
    out.handover = handover && handover.box === move.box ? handover : null;
    out.received = move.received || null;
    out.newConnected = connected.has(move.to);
    out.listed = rules.isDriveList(
      await vault.readAppRecord(rules.drivesPath(move.from)).catch(() => null),
      move.from,
    );
    const stillListed = (await vault.listDevices().catch(() => [])).some(
      (d) => d.key === me,
    );
    out.retired =
      move.state === 'retired' || (move.state === 'retiring' && !stillListed);
    return out;
  }
  const { listed, list } = await driveListFor(move);
  const shown = list.map((d) => {
    const e = entryFor(d);
    const { _busy, _at, _view, ...rest } = e as any;
    delete rest._files;
    return { ...rest, state: rules.driveState(e) };
  });
  out.listed = listed;
  out.drives = shown;
  out.summary = rules.summarize(shown);
  out.oldConnected = connected.has(move.from);
  out.check = rules.canRetire({
    move,
    drives: shown,
    oldConnected: out.oldConnected,
    listed,
  });
  out.removals = removalState;
  out.needsRestart = (await restartPendingFor()) === move.from;
  return out;
}

// Retire
// =

let removalState: { total: number; done: number } | null = null;

/**
 * Retire the old computer. `force` goes on past what canRetire is waiting for (the old computer
 * died, say): drives not copied yet may never be, and its writer keys stay where this computer
 * can't take them off. Returns { restart: true } when Nomad must restart to finish.
 */
export async function retire({ force = false }: { force?: boolean } = {}) {
  const { me, found } = await current();
  if (!me || found?.role !== 'to') throw new Error('No move to this computer');
  let move = found.move;
  const st = await status();
  if (!force && !st.check?.ok)
    throw new Error(st.check.waiting[0] || 'Not ready yet');
  const { list } = await driveListFor(move);
  move = await writeMove({ state: 'retiring' }, move);

  // Jobs that ran on the old computer run here.
  for (const id of rules.jobsToMove(jobs.list(), move.from)) {
    await jobs
      .save({ id, runHere: true })
      .catch((err) =>
        logger.warn('Could not move a Job', { id, error: String(err) }),
      );
  }

  // The old computer's writer keys come off every drive this one edits.
  const writable = new Set<string>();
  for (const d of list) {
    const sess =
      d.type === 'autobase'
        ? await withTimeout(autobases.getOrLoadCollaborativeDrive(d.key), LOAD_TIMEOUT)
        : null;
    if (sess?.writable) writable.add(d.key);
  }
  const removals = rules.removalsToMake(list, {
    writable: (k) => writable.has(k),
    self: me,
  });
  for (const r of removals) {
    try {
      const sess = await autobases.getOrLoadCollaborativeDrive(r.drive);
      await sess.base.append({ removeWriter: r.writerKey });
      await sess.base.update();
    } catch (err) {
      logger.warn('Could not take the old computer’s key off a drive', {
        drive: r.drive,
        error: String(err),
      });
    }
  }
  pendingRemovals = removals;
  removalState = { total: removals.length + 1, done: 0 };

  // This computer's Personal Space becomes the old one's, if that is the Vault's Personal.
  const personal = list.find((d) => d.kind === 'root' && d.personal);
  const own = filesystem.getSpaceRootDrive(1)?.keyStr || null;
  const vaultPersonal = rules.personalOf(
    await vault.listSpaces().catch(() => []),
  );
  let restart = false;
  if (personal && personal.key !== own) {
    if (vaultPersonal?.rootDriveKey === personal.key) {
      const dup = (await spacesDb.list()).filter(
        (s) =>
          s.id !== 1 &&
          s.root_drive_url &&
          drives.fromURLToKey(s.root_drive_url) === personal.key,
      );
      await filesystem.adoptPersonalRoot(personal.key, {
        name: vaultPersonal.name,
        color: vaultPersonal.color,
        icon: vaultPersonal.icon,
      });
      for (const s of dup)
        await tabs.dropSpace(s.id, { keepSessions: true }).catch(() => {});
      restart = true;
    } else {
      // The old computer's Personal was its own, never shared: bring its files into this one's.
      await filesystem
        .mergeIntoPersonal(personal.key)
        .catch((err) =>
          logger.warn('Could not bring the old Personal Space’s files along', {
            error: String(err),
          }),
        );
    }
  }

  // It leaves the Vault last: the steps above write to it.
  await vault.removeDevice(move.from);
  if (restart) await settingsDb.set(RESTART_SETTING, move.from);
  logger.info('Retired the old computer', {
    from: move.from,
    removals: removals.length,
    restart,
  });
  kick();
  return { restart };
}

// The removals wait for the old computer to sign them (two indexers need both). The move counts as
// retired once every one holds.
let pendingRemovals: { drive: string; writerKey: string }[] | null = null;

async function checkRemovals(move: rules.Move) {
  if (!pendingRemovals) {
    const { list } = await driveListFor(move);
    const mine = list
      .filter(
        (d) =>
          d.kind !== 'vault' &&
          d.type === 'autobase' &&
          rules.isKey(d.writerKey),
      )
      .map((d) => ({ drive: d.key, writerKey: d.writerKey as string }));
    const waiting = [];
    for (const r of mine) {
      const sess = await withTimeout(
        autobases.getOrLoadCollaborativeDrive(r.drive),
        LOAD_TIMEOUT,
      );
      if (sess?.writable !== false) waiting.push(r);
    }
    pendingRemovals = waiting;
  }
  const vaultSess = await vault.getVault();
  const checks = [
    ...pendingRemovals,
    { drive: vaultSess.keyStr, writerKey: move.from },
  ];
  let done = 0;
  for (const r of checks) {
    const sess = await withTimeout(
      autobases.getOrLoadCollaborativeDrive(r.drive),
      LOAD_TIMEOUT,
    );
    await sess?.base.update().catch(() => {});
    const indexers = sess?.base?.linearizer?.indexers || [];
    if (!indexers.some((w) => hex(w?.core?.key) === r.writerKey)) done++;
  }
  removalState = { total: checks.length, done };
  if (done === checks.length) {
    await writeMove(
      { state: 'retired', retiredAt: new Date().toISOString() },
      move,
    );
    logger.info('The old computer’s keys are off every drive', {
      from: move.from,
    });
  }
  events.emit('changed');
}

/** Restart Nomad, to finish taking over the Personal Space. */
export function restart() {
  app.relaunch();
  app.exit(0);
}

// The old computer's side
// =

async function listOwnDrives(me: string): Promise<rules.DriveList> {
  const out: Partial<rules.MoveDrive>[] = [];
  const v = await vault.getVault();
  out.push({
    key: v.keyStr,
    kind: 'vault',
    type: 'autobase',
    title: 'Vault',
    writerKey: me,
  });
  const writerOf = (sess) =>
    sess?.writable ? hex(sess.base?.local?.key) : null;
  const titleOf = async (key: string, fallback = '') =>
    (await archivesDb.getMeta(key, { noDefault: true }).catch(() => null))
      ?.title || fallback;
  for (const space of await spacesDb.list()) {
    if (!space.root_drive_url) continue;
    const rootKey = drives.fromURLToKey(space.root_drive_url);
    if (!rules.isKey(rootKey)) continue;
    const root = await withTimeout(
      autobases.getOrLoadCollaborativeDrive(rootKey),
      10_000,
    );
    out.push({
      key: rootKey,
      kind: 'root',
      type: 'autobase',
      title: space.name,
      space: rootKey,
      writerKey: writerOf(root),
      ...(space.id === 1 ? { personal: true } : {}),
    });
    const lib = await withTimeout(spaceLibrary.forSpace(rootKey), 10_000);
    if (lib?.sess)
      out.push({
        key: lib.sess.keyStr,
        kind: 'library',
        type: 'autobase',
        title: `${space.name} library`,
        space: rootKey,
        writerKey: writerOf(lib.sess),
      });
    const reg =
      (await withTimeout(filesystem.listDrivesForSpace(space.id), 10_000)) ||
      [];
    for (const d of reg) {
      if (!rules.isKey(d?.key)) continue;
      const isAutobase =
        d.type === 'autobase' || (await autobases.isKnownAutobase(d.key));
      if (isAutobase) {
        const sess = await withTimeout(
          autobases.getOrLoadCollaborativeDrive(d.key),
          10_000,
        );
        out.push({
          key: d.key,
          kind: 'drive',
          type: 'autobase',
          title: await titleOf(d.key),
          space: rootKey,
          writerKey: writerOf(sess),
        });
      } else {
        const drive = await withTimeout(drives.getOrLoadDrive(d.key), 10_000);
        out.push({
          key: d.key,
          kind: 'drive',
          type: 'hyperdrive',
          title: await titleOf(d.key),
          space: rootKey,
          writerKey: drive?.writable ? d.key : null,
        });
      }
    }
  }
  for (const p of (
    await vault.listAppRecords(PERSONAS_PREFIX).catch(() => [])
  ).filter(isPersona)) {
    let key = null;
    try {
      key = drives.fromURLToKey(normalizeProfileUrl(p.profileUrl));
    } catch {}
    if (!rules.isKey(key)) continue;
    const sess = await withTimeout(
      autobases.getOrLoadCollaborativeDrive(key),
      10_000,
    );
    out.push({
      key,
      kind: 'profile',
      type: 'autobase',
      title: p.label || 'Profile',
      writerKey: writerOf(sess),
    });
  }
  return rules.makeDriveList(me, out);
}

let lastListed = 0;
let lastListText = '';
async function publishList(move: rules.Move, me: string) {
  if (Date.now() - lastListed < LIST_EVERY_MS && lastListText) return;
  lastListed = Date.now();
  const list = await listOwnDrives(me);
  const text = JSON.stringify(list.drives);
  const prev = await vault
    .readAppRecord(rules.drivesPath(move.from))
    .catch(() => null);
  if (
    rules.isDriveList(prev, move.from) &&
    JSON.stringify(prev.drives) === text
  ) {
    lastListText = text;
    return;
  }
  await vault.putAppRecord(rules.drivesPath(move.from), list);
  lastListText = text;
  logger.info('Listed this computer’s drives for the move', {
    count: list.drives.length,
  });
  events.emit('changed');
}

/** The old computer's click: seal its own things to the new computer. Only from Settings. */
export async function handOver() {
  const { me, found } = await current();
  if (!me || found?.role !== 'from')
    throw new Error('No move from this computer');
  const move = found.move;
  if (move.state !== 'copying')
    throw new Error('This computer is already being retired');
  const local = await spacesDb.list();
  const bySpace = await settingsDb.listStoredForSpaces();
  const spaces: Record<string, Record<string, any>> = {};
  for (const s of local) {
    const key = s.root_drive_url ? drives.fromURLToKey(s.root_drive_url) : null;
    if (rules.isKey(key) && bySpace[s.id])
      spaces[key] = rules.settingsToMove(bySpace[s.id]);
  }
  const items: rules.Items = {
    v: 1,
    from: me,
    at: new Date().toISOString(),
    secrets: await secretStore.exportForMove(),
    passwords: await passwordStore.exportForMove(),
    passkeys: await passkeyStore.exportForMove(),
    sitedata: await sitedata.listPermissionRows(),
    settings: {
      global: rules.settingsToMove(await settingsDb.listStored()),
      spaces,
    },
    sendGrants: await sendGrants.exportForMove(),
  };
  const sealed = seal(Buffer.from(JSON.stringify(items)), move.box);
  const sess = await vault.getVault();
  await autobases.writeFile(sess, rules.itemsPath(me), sealed);
  const counts = rules.countItems(items);
  await vault.putAppRecord(rules.handoverPath(me), {
    type: 'nomad/device-move-handover',
    from: me,
    box: move.box,
    at: items.at,
    counts,
  });
  logger.info('Handed this computer’s things over, sealed', { counts });
  events.emit('changed');
  return counts;
}

/** The old computer, once retired: erase Nomad's data here and restart. */
export async function eraseThisComputer() {
  const st = await status();
  if (!st.retired)
    throw new Error('Only a computer that was retired can be erased here');
  markForErase(app.getPath('userData'));
  logger.info('Erasing Nomad’s data on this computer at restart');
  setTimeout(() => {
    app.relaunch();
    app.exit(0);
  }, 300);
}

// The loop
// =

let timer: NodeJS.Timeout | null = null;
let running = false;
let moving = false;

/** A move from or to this computer is on: it works through many drives, so none may close. */
export const isMoving = () => running || moving;

async function tick() {
  if (running) return;
  running = true;
  try {
    const { me, found } = await current();
    moving = !!(me && found);
    if (!me || !found) return;
    const { move, role } = found;
    if (role === 'from') {
      if (move.state === 'copying') await publishList(move, me);
      return;
    }
    // This computer takes over. A new run of Nomad has a new box: the old computer seals to it.
    if (
      move.state === 'copying' &&
      !move.received &&
      move.box !== myBox().publicKey
    ) {
      await writeMove({ box: myBox().publicKey }, move);
      return;
    }
    if (move.state === 'retiring') return checkRemovals(move);
    if (move.state !== 'copying') return;
    await receiveItems(move);
    const { list } = await driveListFor(move);
    const todo = list.filter(
      (d) => d.kind !== 'vault' || !progress.get(d.key)?.passed,
    );
    // A few at a time, so a big drive doesn't hold up the rest and many don't load at once.
    const queue = todo.slice();
    await Promise.all(
      Array.from({ length: Math.min(3, queue.length) }, async () => {
        for (let d = queue.shift(); d; d = queue.shift())
          await copyOne(entryFor(d));
      }),
    );
  } catch (err) {
    logger.warn('Move tick failed', { error: String(err) });
  } finally {
    running = false;
  }
}

function kick() {
  setTimeout(() => tick(), 200);
}

/** Start following moves: on start and whenever the Vault changes. */
// The restart a takeover of the Personal Space asks for: set when it's retired, cleared when this
// run of Nomad starts (which is that restart).
const RESTART_SETTING = 'device_move_restart';
let restartCleared: Promise<void> | null = null;
async function restartPendingFor(): Promise<string | null> {
  await restartCleared;
  return (await settingsDb.get(RESTART_SETTING).catch(() => null)) || null;
}

export function watch() {
  if (timer) return;
  restartCleared = Promise.resolve(settingsDb.set(RESTART_SETTING, ''))
    .then(() => {})
    .catch(() => {});
  timer = setInterval(() => tick(), TICK_MS);
  timer.unref?.();
  vault.events.on('changed', kick);
  kick();
}
