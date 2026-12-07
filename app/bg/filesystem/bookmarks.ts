import b4a from 'b4a';
import { bookmarkSlug } from './bookmark-slug';
import { normalizeUrl } from '../../lib/urls';
import * as autobases from '../hyper/autobases';
import * as filesystem from './index';
import * as spacePins from '../ui/space-pins';
import * as tabManager from '../ui/tabs/manager';
import { findWebContentsParentWindow } from '../lib/electron';
import * as profileDb from '../dbs/profile-data-db';
import * as bf from '../../../shared/bookmark-folders.mjs';

// Bookmarks belong to a Space, as the phone has always had them: records in the Space's drive (its
// Root Drive, or its Space Library once shared; space-pins.ts spaceDrive), JSON BODIES (ADR-0010):
//   /bookmarks/<bookmarkSlug(href)>.json   { type: 'nomad/bookmark', href, title, createdAt, folder? }
// and desktop's older /bookmarks/<slug>.goto with { href, title }, read and updated in place.
// `folder` is a path such as "Work/Docs" (shared/bookmark-folders.mjs). `pinned` is whether the
// Space's pins (/nomad/pins.json, space-pins.ts) hold the page.
//
// The calls the pages and the shell make (the 'bookmarks' internal API) work on the caller's Space:
// a tab's own Space, or its window's active Space for the shell and its menus. The *In functions
// take a Space id for bg code.

const PREFIX = '/bookmarks/';

// A bookmark as the pages see it.
export interface Bookmark {
  bookmarkUrl: string;
  href: string;
  title: string;
  folder: string;
  pinned: boolean;
}
// What adding or changing one takes. `pinned` and `folder` left out keep what it had.
export interface BookmarkInput {
  href: string;
  title?: string;
  pinned?: boolean;
  folder?: string;
}
// A record read from the drive: its path and its JSON.
interface Stored {
  path: string;
  data: { href: string; title?: string; folder?: string; [key: string]: any };
}

// The Space a call is about (`this` is the RPC context: { sender }).
function spaceIdOf(ctx: { sender?: Electron.WebContents } | undefined): number {
  const wc = ctx?.sender;
  let id = wc ? filesystem.getSpaceIdForWebContents(wc.id) : null;
  if (!id && wc) {
    const tab = tabManager.findTab(wc);
    if (tab?.spaceId) id = tab.spaceId;
  }
  if (!id && wc) {
    const win = findWebContentsParentWindow(wc);
    if (win) id = tabManager.getWindowActiveSpaceId(win);
  }
  return Number(id) || 1;
}

async function driveFor(spaceId: number) {
  const d = await spacePins.spaceDrive(spaceId);
  if (!d) throw new Error('That Space isn’t on this device');
  return d;
}

function writable(d: { writable: boolean }) {
  if (!d.writable) throw new Error('You can view this Space, but not change it');
}

async function readAll(sess): Promise<Stored[]> {
  const out: Stored[] = [];
  for (const { path, record } of await autobases.listRecords(sess, PREFIX)) {
    if (!(path.endsWith('.goto') || path.endsWith('.json'))) continue;
    let data;
    try {
      const buf = await autobases.resolveRecordContent(record);
      data = buf ? JSON.parse(b4a.toString(buf)) : null;
    } catch {
      data = null;
    }
    if (!data || !data.href) continue;
    out.push({ path, data });
  }
  return out;
}

function view(sess, { path, data }: Stored, pins: string[]): Bookmark {
  const href = normalizeUrl(data.href) || '';
  return {
    bookmarkUrl: sess.url ? sess.url.replace(/\/$/, '') + path : path,
    href,
    title: data.title || href || '',
    folder: bf.cleanFolder(data.folder),
    pinned: pins.includes(href),
  };
}

// The record a bookmark is kept in, and what to write there.
function recordFor(existing: Stored | undefined, { href, title, folder }: BookmarkInput) {
  const base: Partial<Stored['data']> = existing?.data || {};
  const rec: Stored['data'] = { ...base, href, title: title || href };
  if (!rec.type) rec.type = 'nomad/bookmark';
  if (!rec.createdAt) rec.createdAt = new Date().toISOString();
  const f = bf.cleanFolder(folder);
  if (f) rec.folder = f;
  else delete rec.folder;
  return rec;
}

function hashPath(href: string) {
  return `${PREFIX}${bookmarkSlug(href)}.json`;
}

// bg API: by Space
// =

export async function listIn(spaceId: number): Promise<Bookmark[]> {
  const d = await driveFor(spaceId);
  const pins = (await spacePins.readSpacePins(spaceId)).map((p) => normalizeUrl(p));
  return (await readAll(d.sess)).map((r) => view(d.sess, r, pins));
}

export async function getIn(spaceId: number, href: string): Promise<Bookmark | undefined> {
  href = normalizeUrl(href);
  return (await listIn(spaceId)).find((b) => b.href === href);
}

// Add a bookmark, or change one. `folder` and `pinned` left out keep what the bookmark had.
export async function addIn(
  spaceId: number,
  { href, title, pinned, folder }: BookmarkInput
): Promise<string> {
  href = normalizeUrl(href);
  if (!href) throw new Error('A bookmark needs an address');
  const d = await driveFor(spaceId);
  writable(d);
  const all = await readAll(d.sess);
  const existing = all.find((r) => normalizeUrl(r.data.href) === href);
  if (typeof title === 'undefined') title = existing?.data.title;
  if (typeof folder === 'undefined') folder = existing?.data.folder;
  const rec = recordFor(existing, { href, title, folder });
  const path = existing ? existing.path : hashPath(href);
  await autobases.putInline(d.sess, path, JSON.stringify(rec));
  if (typeof pinned !== 'undefined') {
    const pins = (await spacePins.readSpacePins(spaceId)).map((p) => normalizeUrl(p));
    if (pinned && !pins.includes(href)) await spacePins.pin(spaceId, href, rec.title);
    if (!pinned && pins.includes(href)) await spacePins.unpin(spaceId, href);
  }
  return path;
}

export async function removeIn(spaceId: number, href: string) {
  href = normalizeUrl(href);
  const d = await driveFor(spaceId);
  writable(d);
  const hit = (await readAll(d.sess)).filter((r) => normalizeUrl(r.data.href) === href);
  for (const r of hit) await autobases.deletePath(d.sess, r.path);
  const pins = (await spacePins.readSpacePins(spaceId)).map((p) => normalizeUrl(p));
  if (pins.includes(href)) await spacePins.unpin(spaceId, href);
}

// Rewrite the `folder` of each bookmark a plan from shared/bookmark-folders.mjs changes.
async function applyPlan(spaceId: number, plan) {
  if (!plan.length) return 0;
  const d = await driveFor(spaceId);
  writable(d);
  const all = await readAll(d.sess);
  let n = 0;
  for (const b of plan) {
    const r = all.find((x) => normalizeUrl(x.data.href) === b.href);
    if (!r) continue;
    await autobases.putInline(
      d.sess,
      r.path,
      JSON.stringify(recordFor(r, { ...r.data, folder: b.folder }))
    );
    n++;
  }
  return n;
}

export async function moveFolderIn(spaceId: number, from: string, to: string) {
  const err = bf.moveFolderError(from, to);
  if (err) throw new Error(err);
  return applyPlan(spaceId, bf.moveFolderPlan(await listIn(spaceId), from, to));
}

export async function removeFolderIn(spaceId: number, folder: string) {
  return applyPlan(spaceId, bf.removeFolderPlan(await listIn(spaceId), folder));
}

// The 'bookmarks' internal API: the caller's Space
// =

export async function list() {
  return listIn(spaceIdOf(this));
}

export async function get(href: string) {
  return getIn(spaceIdOf(this), href);
}

export async function add(opts: BookmarkInput) {
  return addIn(spaceIdOf(this), opts || ({} as BookmarkInput));
}

export async function remove(href: string) {
  return removeIn(spaceIdOf(this), href);
}

export async function folders() {
  return bf.allFolders(await listIn(spaceIdOf(this)));
}

export async function moveFolder(from: string, to: string) {
  return moveFolderIn(spaceIdOf(this), from, to);
}

export async function removeFolder(folder: string) {
  return removeFolderIn(spaceIdOf(this), folder);
}

export async function migrateBookmarksFromSqlite() {
  var bookmarks = await profileDb.all(`SELECT * FROM bookmarks`);
  for (let bookmark of bookmarks) {
    await addIn(1, { href: bookmark.url, title: bookmark.title });
  }
}
