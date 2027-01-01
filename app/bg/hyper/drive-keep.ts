// Keeps open only the Autobase drives that need it (rules: lib/drive-keep.ts). Every drive in the
// user's Spaces is announced at start, and Corestore serves a closed drive's cores from disk to a
// peer that asks, so a drive that isn't open here is still online for other Devices and people.
// What needs an open drive is taking in changes, answering writer requests and invite links, and
// reading its manifest: <userData>/drive-keep.json remembers the manifest's part for the next start.

import fs from 'fs';
import path from 'path';
import b4a from 'b4a';
import crypto from 'hypercore-crypto';
import { webContents } from 'electron';
import * as logLib from '../logger';
import * as autobases from './autobases';
import * as daemon from './daemon';
import * as discovery from './discovery';
import {
  drivesToOpen,
  driveKeysIn,
  isHosted,
  mayClose,
  noteOf,
  openSpaceDrives,
  type DriveNote,
} from '../../lib/drive-keep';

const logger = logLib.get().child({ category: 'hyper', subcategory: 'drive-keep' });

const FILE = 'drive-keep.json';
const START_DELAY = 5000; // the window and the open tabs' drives come first
const GAP = 250; // between two drives opened in the background
const SWEEP_EVERY = 60_000;

export interface KeepOptions {
  dir: string;
  /** Every Autobase drive key in the user's Spaces, by Space id. */
  spaceDrives: () => Promise<Map<number, string[]>>;
  /** The Spaces some window shows. */
  openSpaces: () => number[];
  /** Drives other parts of Nomad hold for as long as it runs (Root Drives, Profile Drives). */
  kept: () => string[];
  /** True while something works through many drives at once (moving to a new computer). */
  busy: () => boolean;
}

let opts: KeepOptions | null = null;
let notes: Record<string, DriveNote> = {};
let openSpaceKeys = new Set<string>();
// The drives announced from here, with the swarm session each join gave (destroying it takes back
// only this announce, not an open drive's own join of the same topic).
const announced = new Map<string, { destroy: () => Promise<void> } | null>();
// While hosting is paused (battery saver, hosting-pause.ts), drives this computer can't write
// aren't announced: it stops hosting other people's drives for peers.
let hostingPaused = false;
let opening: Promise<void> | null = null;
let again = false;
let saveTimer: NodeJS.Timeout | null = null;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function setup(o: KeepOptions) {
  opts = o;
  try {
    const saved = JSON.parse(fs.readFileSync(path.join(o.dir, FILE), 'utf8'));
    if (saved?.version === 1 && saved.drives) notes = saved.drives;
  } catch (e: any) {
    if (e?.code !== 'ENOENT') logger.warn('Could not read the drive notes', { error: String(e) });
  }
  autobases.noteAutobases(Object.keys(notes));
  // A drive's manifest or invite links changed here, or it was just opened.
  autobases.events.on('noted', (key: string) => void note(key).catch(() => {}));
  announceAll().catch((e) => logger.warn('Could not announce the drives', { error: String(e) }));
  setTimeout(spaceOpened, START_DELAY).unref();
  setInterval(() => void sweep().catch(() => {}), SWEEP_EVERY).unref();
}

/** What this computer remembers of a drive's manifest, without opening it: as it is now when the
 *  drive is open, else as it was the last time. A drive noted before notes kept `app` is opened once. */
export async function noteFor(key: string): Promise<DriveNote | null> {
  if (notes[key] && notes[key].app === undefined) await autobases.openWithin(key, 2000).catch(() => {});
  await note(key).catch(() => {});
  return notes[key] || null;
}

// Remember what a drive's manifest says while it's open.
async function note(key: string) {
  const sess = autobases.getCollaborativeDrive(key);
  if (!sess || autobases.viewEmpty(sess)) return;
  const manifest = await autobases.readJson(sess, '/index.json');
  const invites = sess.writable ? await autobases.listInvites(sess) : [];
  const next = noteOf(manifest, { writable: sess.writable, invites });
  if (JSON.stringify(next) === JSON.stringify(notes[key])) return;
  notes[key] = next;
  save();
}

function save() {
  if (saveTimer || !opts) return;
  const file = path.join(opts.dir, FILE);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      fs.writeFileSync(file + '.tmp', JSON.stringify({ version: 1, drives: notes }));
      fs.renameSync(file + '.tmp', file);
    } catch (e) {
      logger.warn('Could not save the drive notes', { error: String(e) });
    }
  }, 500);
}

// Put every drive online without opening it, and list the listed ones again (ADR-0016).
async function announceAll() {
  const all = new Set([...(await opts.spaceDrives()).values()].flat());
  for (const key of all) announce(key);
  for (const key of all) {
    const n = notes[key];
    if (n?.writable && n.listing) await discovery.setListed(key, { indexable: true, ...n.listing }).catch(() => {});
  }
  logger.info('Announced the drives', { drives: all.size });
}

function announce(key: string) {
  const swarm = daemon.getSwarm();
  if (!swarm || announced.has(key)) return;
  if (hostingPaused && knownWritable(key) === false) return;
  // Server only: others find this Device. Looking for peers starts when the drive opens.
  announced.set(
    key,
    swarm.join(crypto.discoveryKey(b4a.from(key, 'hex')), { server: true, client: false }) || null
  );
}

/**
 * Pause or resume announcing the drives this computer can't write (battery saver; see
 * hosting-pause.ts). The user's own drives stay announced, so their Devices and the people they
 * share with still reach them. Resuming announces every drive in the Spaces again.
 */
export async function setHostingPaused(paused: boolean) {
  if (paused === hostingPaused) return;
  hostingPaused = paused;
  if (!paused) {
    if (!opts) return;
    for (const key of new Set([...(await opts.spaceDrives()).values()].flat())) announce(key);
    return;
  }
  let stopped = 0;
  for (const [key, session] of announced) {
    if (knownWritable(key) !== false) continue;
    announced.delete(key);
    await session?.destroy().catch(() => {});
    stopped++;
  }
  if (stopped) logger.info('Stopped announcing the drives hosted for others', { drives: stopped });
}

/** Open what should be open for the Spaces the windows show. Called at start and on each switch. */
export function spaceOpened() {
  if (!opts) return;
  if (opening) {
    again = true;
    return;
  }
  opening = openAll()
    .catch((e) => void logger.warn('Could not open a Space’s drives', { error: String(e) }))
    .finally(() => {
      opening = null;
      if (again) {
        again = false;
        spaceOpened();
      }
    });
}

async function openAll() {
  const bySpace = await refreshOpenSpace();
  const all = [...bySpace.values()].flat();
  let opened = 0;
  for (const key of drivesToOpen(all, { openSpace: openSpaceKeys, notes, now: Date.now() })) {
    if (again) return; // the user went to another Space: start over with its drives
    announce(key);
    if (autobases.getCollaborativeDrive(key)) continue;
    try {
      const sess = await autobases.getOrLoadCollaborativeDrive(key);
      await note(key);
      const n = notes[key];
      if (sess && n?.writable && n.listing)
        await discovery.setListed(key, { indexable: true, ...n.listing });
      opened++;
    } catch {} // one drive that won't open never holds up the others
    await sleep(GAP);
  }
  if (opened) logger.info('Opened drives to keep in step', { opened, drives: all.length });
}

async function refreshOpenSpace() {
  const bySpace = await opts.spaceDrives();
  openSpaceKeys = openSpaceDrives(bySpace, opts.openSpaces());
  return bySpace;
}

// The addresses every page and frame shows, in tabs, panes and home page widgets.
function shownDrives(): Set<string> {
  const urls: string[] = [];
  for (const wc of webContents.getAllWebContents()) {
    try {
      urls.push(wc.getURL());
      for (const f of wc.mainFrame.framesInSubtree) urls.push(f.url);
    } catch {}
  }
  return driveKeysIn(urls);
}

/** Close the drives nothing needs open. */
export async function sweep(now = Date.now()) {
  if (!opts || opening || opts.busy()) return [];
  const bySpace = await refreshOpenSpace();
  const mine = new Set([...bySpace.values()].flat());
  const kept = new Set(opts.kept());
  const closed: string[] = [];
  for (const sess of autobases.openDrives()) {
    const key = sess.keyStr;
    const may = () =>
      mayClose({
        idleMs: now - sess._lastUsed,
        kept: kept.has(key),
        watched: sess.base.listenerCount('update') > 0,
        shown: shownDrives().has(key),
        inOpenSpace: openSpaceKeys.has(key),
        hosted: isHosted(notes[key], now),
      });
    if (!may()) continue;
    await note(key).catch(() => {}); // another Device may have listed it since
    if (!may()) continue;
    if (mine.has(key)) announce(key); // stays online for others
    autobases.closeIdle(sess);
    closed.push(key);
  }
  if (closed.length) logger.info('Closed idle drives', { closed: closed.length });
  return closed;
}

/** This computer can edit the drive, as far as it knows without opening it (null: it doesn't know). */
export function knownWritable(key: string): boolean | null {
  return notes[key] ? notes[key].writable : null;
}
