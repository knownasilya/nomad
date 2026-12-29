// A Space's pinned pages (shared/pins.mjs), kept in memory per Space and watched for changes from
// the user's other Devices. They live in /nomad/pins.json of the Space's Root Drive, or of its Space
// Library when the Space is shared (ADR-0029) — the same file the phone's home shortcuts and the
// new tab page use — so pinning on one Device pins on all of them.
//
// The tab manager (tabs/manager.ts) draws them as tiles at the top of the sidebar and binds each
// pinned tab to its pin. 'changed' fires with { spaceId } when a Space's pins change, and
// 'drive-update' with { spaceId } whenever the drive they're in changes.

import { EventEmitter } from 'events';
import b4a from 'b4a';
import { bookmarkSlug } from '../filesystem/bookmark-slug';
import hyper from '../hyper/index';
import * as autobases from '../hyper/autobases';
import * as spaceLibrary from '../hyper/space-library';
import * as filesystem from '../filesystem/index';
import * as spacesDb from '../dbs/spaces';
import * as logLib from '../logger';
import * as sp from '../../../shared/pins.mjs';
import { cleanFolder } from '../../../shared/bookmark-folders.mjs';

const logger = logLib.get().child({ category: 'browser', subcategory: 'space-pins' });

export const events = new EventEmitter();

const REFRESH_MS = 300;
const RETRY_MS = 5000; // between first reads that found nothing yet (the drive's 'update' also retries)

export interface Pin {
  href: string;
  title: string;
}
// What this Device knows of one Space's pins.
interface Entry {
  loaded: boolean;
  pins: Pin[];
  writable: boolean;
  base: any; // the drive's Autobase, watched for 'update'
  onUpdate?: () => void;
  timer: ReturnType<typeof setTimeout> | null;
  loading: Promise<void> | null;
  writing?: Promise<void>; // the last write
  triedAt?: number;
}
// A bookmark record in the Space's drive (filesystem/bookmarks.ts writes the same shape).
interface BookmarkRecord {
  type: string;
  href: string;
  title: string;
  createdAt: string;
  folder?: string;
}

const spaces = new Map<number, Entry>();

function entry(spaceId: number): Entry {
  let e = spaces.get(spaceId);
  if (!e) {
    e = { loaded: false, pins: [], writable: true, base: null, timer: null, loading: null };
    spaces.set(spaceId, e);
  }
  return e;
}

// The drive a Space keeps its pins and bookmarks in, and whether this Device can change it.
// (filesystem/bookmarks.ts reads and writes a Space's bookmarks there too.)
export async function spaceDrive(spaceId: number) {
  return driveOf(spaceId);
}

// The Space's pin list as the drive has it now (not the cache).
export async function readSpacePins(spaceId: number): Promise<string[]> {
  const d = await driveOf(spaceId);
  return d ? readPins(d.sess) : [];
}

async function driveOf(spaceId: number): Promise<{ sess: any; writable: boolean } | null> {
  const space = spacesDb.getCachedAll().find((s) => s.id === spaceId);
  if (!space) return null;
  if (space.root_drive_url) {
    const rootKey = await hyper.drives.fromURLToKey(space.root_drive_url, true);
    const lib = await spaceLibrary.forSpace(rootKey).catch(() => null);
    if (lib) return { sess: lib.sess, writable: !!lib.writable };
  }
  const sess = await filesystem.getOrSetupSpaceDrive(space);
  return sess ? { sess, writable: sess.writable !== false } : null;
}

async function readBookmarks(sess) {
  const out = [];
  for (const { path, record } of await autobases.listRecords(sess, sp.BOOKMARKS_PREFIX)) {
    if (!(path.endsWith('.goto') || path.endsWith('.json'))) continue;
    try {
      const buf = await autobases.resolveRecordContent(record);
      const data = buf ? JSON.parse(b4a.toString(buf)) : null;
      if (data?.href) out.push({ href: data.href, title: data.title });
    } catch {}
  }
  return out;
}

async function readPins(sess): Promise<string[]> {
  const buf = await autobases.readContent(sess, sp.PINS_PATH);
  return buf ? sp.parsePins(b4a.toString(buf)) : [];
}

function watch(e: Entry, sess, spaceId: number) {
  const base = sess?.base;
  if (!base || base === e.base) return;
  const onUpdate = () => {
    scheduleRefresh(spaceId);
    // Others that keep a file in the same drive (./sidebar-widgets.ts) read it again on this, so
    // the drive has one watcher.
    events.emit('drive-update', { spaceId });
  };
  if (e.base && e.onUpdate) e.base.removeListener('update', e.onUpdate);
  e.base = base;
  e.onUpdate = onUpdate;
  base.on('update', onUpdate);
}

function scheduleRefresh(spaceId: number) {
  const e = entry(spaceId);
  clearTimeout(e.timer);
  e.timer = setTimeout(() => refresh(spaceId), REFRESH_MS);
}

function samePins(a: Pin[], b: Pin[]) {
  return a.length === b.length && a.every((p, i) => p.href === b[i].href && p.title === b[i].title);
}

// Read a Space's pins again; 'changed' when they differ (or on the first read).
export async function refresh(spaceId: number): Promise<void> {
  const e = entry(spaceId);
  if (e.loading) return e.loading;
  e.loading = (async () => {
    try {
      const d = await driveOf(spaceId);
      if (!d) return;
      watch(e, d.sess, spaceId);
      e.writable = d.writable;
      // A Root Drive whose view hasn't synced yet reads as empty; that isn't "no pins", and treating
      // it so would unpin every pinned tab in the Space. One this Device writes is really empty.
      if (!sp.pinsReadable({ viewEmpty: autobases.viewEmpty(d.sess), writable: d.writable })) return;
      const [hrefs, bookmarks] = await Promise.all([readPins(d.sess), readBookmarks(d.sess)]);
      const pins = sp.titledPins(hrefs, bookmarks);
      if (e.loaded && samePins(e.pins, pins)) return;
      e.pins = pins;
      e.loaded = true;
      events.emit('changed', { spaceId });
    } catch (err) {
      logger.warn('Could not read pinned pages', { spaceId, error: err?.message || String(err) });
    } finally {
      e.loading = null;
    }
  })();
  return e.loading;
}

// The pins of a Space as far as they are known ([] until the first read, which this starts).
export function forSpace(spaceId: number): Pin[] {
  const e = entry(spaceId);
  if (!e.loaded && !e.loading && Date.now() - (e.triedAt || 0) > RETRY_MS) {
    e.triedAt = Date.now();
    refresh(spaceId);
  }
  return e.pins;
}

export function isLoaded(spaceId: number) {
  return entry(spaceId).loaded;
}

export function canWrite(spaceId: number) {
  return entry(spaceId).writable;
}

// Write a Space's pin list, after showing it here at once (so the tile doesn't flicker while the
// write is on its way). `titles` names new pins.
// One write at a time per Space, so two quick changes don't read the same list.
function write(
  spaceId: number,
  fn: (pins: string[]) => string[],
  titles: Record<string, string> = {}
) {
  const e = entry(spaceId);
  const run = (e.writing || Promise.resolve())
    .catch(() => {})
    .then(() => doWrite(spaceId, fn, titles));
  e.writing = run;
  return run;
}

async function doWrite(
  spaceId: number,
  fn: (pins: string[]) => string[],
  titles: Record<string, string>
) {
  const e = entry(spaceId);
  const d = await driveOf(spaceId);
  if (!d) throw new Error('No such Space');
  if (!d.writable) throw new Error('You can view this Space, but not change it');
  const current = await readPins(d.sess);
  const next = fn(current);
  const known = new Map(e.pins.map((p) => [p.href, p.title]));
  e.pins = next.map((href) => ({
    href,
    title: titles[href] || known.get(href) || sp.fallbackTitle(href),
  }));
  e.loaded = true;
  events.emit('changed', { spaceId });
  // The phone and the new tab page title a pin by its bookmark, so a new pin needs one.
  const bookmarks = await readBookmarks(d.sess);
  const have = new Set(bookmarks.map((b) => sp.normalizePinUrl(b.href)));
  for (const href of next) {
    if (current.includes(href) || have.has(href)) continue;
    const slug = bookmarkSlug(href); // the phone's bookmark name
    const rec: BookmarkRecord = {
      type: 'nomad/bookmark',
      href,
      title: titles[href] || sp.fallbackTitle(href),
      createdAt: new Date().toISOString(),
    };
    await autobases.putInline(d.sess, `${sp.BOOKMARKS_PREFIX}${slug}.json`, JSON.stringify(rec));
  }
  await autobases.putInline(d.sess, sp.PINS_PATH, b4a.from(sp.serializePins(next)));
  scheduleRefresh(spaceId);
}

export function pin(spaceId: number, url: string, title?: string, at?: number) {
  const href = sp.normalizePinUrl(url);
  if (!sp.isPinnable(href)) return Promise.reject(new Error('This page can’t be pinned'));
  return write(spaceId, (pins) => sp.withPin(pins, href, at), { [href]: (title || '').trim() });
}

export function unpin(spaceId: number, url: string) {
  return write(spaceId, (pins) => sp.withoutPin(pins, url));
}

// Swap the pin `from` for `to` in the same place (a pinned tab pinned again at the page it is on).
export function repin(spaceId: number, from: string, to: string, title?: string) {
  const href = sp.normalizePinUrl(to);
  if (!sp.isPinnable(href)) return Promise.reject(new Error('This page can’t be pinned'));
  return write(spaceId, (pins) => sp.replacePin(pins, from, href), { [href]: (title || '').trim() });
}

export function move(spaceId: number, url: string, to: number) {
  return write(spaceId, (pins) => sp.movePin(pins, url, to));
}

// Add several pages at once (pinned tabs found before the pins were read).
// `pages`: [{ url, title }].
export function pinAll(spaceId: number, pages: { url: string; title?: string }[]) {
  const titles: Record<string, string> = {};
  for (const p of pages) {
    const h = sp.normalizePinUrl(p.url);
    if (sp.isPinnable(h)) titles[h] = (p.title || '').trim();
  }
  const hrefs = Object.keys(titles);
  if (!hrefs.length) return Promise.resolve();
  return write(spaceId, (pins) => hrefs.reduce((list, h) => sp.withPin(list, h), pins), titles);
}

// Bookmark pages in a Space's drive (the Arc import's folders, arc-import.js), in the record the
// phone and the new tab page read, with the `folder` they came from. A page the Space already has
// a bookmark for is left as it is. `pages`: [{ href, title, folder? }]. -> how many were added.
export async function addBookmarks(
  spaceId: number,
  pages: { href: string; title?: string; folder?: string }[]
): Promise<number> {
  const d = await driveOf(spaceId);
  if (!d) throw new Error('No such Space');
  if (!d.writable) throw new Error('You can view this Space, but not change it');
  const have = new Set((await readBookmarks(d.sess)).map((b) => sp.normalizePinUrl(b.href)));
  let added = 0;
  for (const p of pages || []) {
    const href = sp.normalizePinUrl(p?.href);
    if (!sp.isPinnable(href) || have.has(href)) continue;
    have.add(href);
    const slug = bookmarkSlug(href);
    const rec: BookmarkRecord = {
      type: 'nomad/bookmark',
      href,
      title: String(p.title || '').trim() || sp.fallbackTitle(href),
      createdAt: new Date().toISOString(),
    };
    const folder = cleanFolder(p.folder);
    if (folder) rec.folder = folder;
    await autobases.putInline(d.sess, `${sp.BOOKMARKS_PREFIX}${slug}.json`, JSON.stringify(rec));
    added++;
  }
  return added;
}
