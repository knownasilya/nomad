// A Space's widgets pinned to the desktop sidebar (ADR-0060 amendment 2): drive widgets shown on a
// shelf under the pinned tiles. The list is /nomad/sidebar-widgets.json beside the Space's pins
// (shared/sidebar-widgets.mjs), in its Root Drive or its Space Library once shared, so pinning on
// one computer pins on the user's others and, in a shared Space, for everyone in it. Which ones are
// folded is this computer's own (the per-Space setting `sidebar_widgets_folded`).
//
// Kept in memory per Space and read again when the drive changes: ./space-pins.ts watches the drive
// and says so with 'drive-update', so the drive has one watcher. 'changed' fires with { spaceId }.
// The shelf itself is ./subwindows/sidebar-shelf.ts.

import { EventEmitter } from 'events';
import b4a from 'b4a';
import * as autobases from '../hyper/autobases';
import * as spacePins from './space-pins';
import * as driveWidgets from './drive-widgets';
import * as settingsDb from '../dbs/settings';
import * as logLib from '../logger';
import * as sw from '../../../shared/sidebar-widgets.mjs';
import * as dw from '../../../shared/drive-widgets.mjs';

const logger = logLib.get().child({ category: 'browser', subcategory: 'sidebar-widgets' });

export const events = new EventEmitter();

const FOLDED = 'sidebar_widgets_folded';
const REFRESH_MS = 300;
// How often the widgets' own drives are asked what they list now (a drive that changes a widget's
// page or size is followed), at most.
const MANIFEST_MS = 5 * 60 * 1000;

interface Entry {
  loaded: boolean;
  list: any[]; // widgetRef()s, top to bottom
  writable: boolean;
  folded: string[];
  now: Map<string, any>; // key -> currentWidget(), from the widget's drive
  nowAt: number;
  loading: Promise<void> | null;
  writing?: Promise<void>;
  timer: ReturnType<typeof setTimeout> | null;
}

const spaces = new Map<number, Entry>();

function entry(spaceId: number): Entry {
  let e = spaces.get(spaceId);
  if (!e) {
    e = {
      loaded: false,
      list: [],
      writable: true,
      folded: [],
      now: new Map(),
      nowAt: 0,
      loading: null,
      timer: null,
    };
    spaces.set(spaceId, e);
  }
  return e;
}

spacePins.events.on('drive-update', ({ spaceId }) => {
  if (spaces.has(spaceId)) scheduleRefresh(spaceId);
});

function scheduleRefresh(spaceId: number) {
  const e = entry(spaceId);
  clearTimeout(e.timer);
  e.timer = setTimeout(() => refresh(spaceId), REFRESH_MS);
}

async function readList(sess): Promise<any[]> {
  const buf = await autobases.readContent(sess, sw.SIDEBAR_WIDGETS_PATH);
  return buf ? sw.parseShelf(b4a.toString(buf)) : [];
}

async function readFolded(spaceId: number): Promise<string[]> {
  const v = await settingsDb.getForSpace(spaceId, FOLDED).catch(() => []);
  return Array.isArray(v) ? v.filter((k) => typeof k === 'string') : [];
}

const sameList = (a: any[], b: any[]) => JSON.stringify(a) === JSON.stringify(b);

// Read a Space's shelf again; 'changed' when it differs (or on the first read).
export async function refresh(spaceId: number): Promise<void> {
  const e = entry(spaceId);
  if (e.loading) return e.loading;
  e.loading = (async () => {
    try {
      const d = await spacePins.spaceDrive(spaceId);
      if (!d) return;
      const [list, folded] = await Promise.all([readList(d.sess), readFolded(spaceId)]);
      const changed =
        !e.loaded ||
        e.writable !== d.writable ||
        !sameList(e.list, list) ||
        !sameList(e.folded, folded);
      e.list = list;
      e.folded = folded;
      e.writable = d.writable;
      e.loaded = true;
      if (changed) events.emit('changed', { spaceId });
      if (list.length && Date.now() - e.nowAt > MANIFEST_MS) readManifests(spaceId);
    } catch (err) {
      logger.warn('Could not read the sidebar’s widgets', { spaceId, error: err?.message || String(err) });
    } finally {
      e.loading = null;
    }
  })();
  return e.loading;
}

// Ask each pinned widget's drive what it lists now; 'changed' when that changes a widget.
async function readManifests(spaceId: number) {
  const e = entry(spaceId);
  e.nowAt = Date.now();
  const drives = [...new Set(e.list.map((r) => r.drive))];
  const read = await Promise.all(
    drives.map((d) => driveWidgets.readWidgets(`hyper://${d}/`, driveWidgets.ONE_TIMEOUT_MS))
  );
  const byDrive = new Map(drives.map((d, i) => [d, read[i]]));
  let changed = false;
  for (const ref of e.list) {
    const got = byDrive.get(ref.drive);
    if (!got) continue; // not served right now: the shelf keeps its copy
    const now = dw.currentWidget(ref, got.widgets, got.title);
    const key = sw.widgetKey(ref);
    if (JSON.stringify(e.now.get(key)) !== JSON.stringify(now)) {
      e.now.set(key, now);
      changed = true;
    }
  }
  if (changed) events.emit('changed', { spaceId });
}

/**
 * What the shelf shows for a Space, as far as it is known (the first call starts the read):
 * { loaded, writable, widgets: [{ ...currentWidget(), key, folded, frame: { src, height } }] }.
 */
export function forSpace(spaceId: number) {
  const e = entry(spaceId);
  if (!e.loaded && !e.loading) refresh(spaceId);
  const folded = new Set(e.folded);
  return {
    loaded: e.loaded,
    writable: e.writable,
    widgets: e.list.map((ref) => {
      const key = sw.widgetKey(ref);
      const w = e.now.get(key) || ref;
      return { ...w, key, folded: folded.has(key), frame: sw.sidebarFrame(w) };
    }),
  };
}

// The shelf's height before its page has measured it.
export function estimateHeight(spaceId: number) {
  const e = entry(spaceId);
  return sw.estimateHeight(
    e.list.map((r) => e.now.get(sw.widgetKey(r)) || r),
    e.folded
  );
}

export function count(spaceId: number) {
  return entry(spaceId).list.length;
}

// The ids of a drive's widgets on a Space's shelf (site info marks them).
export async function pinnedIds(spaceId: number, drive: string): Promise<string[]> {
  const e = entry(spaceId);
  if (!e.loaded) await refresh(spaceId);
  return e.list.filter((r) => r.drive === drive).map((r) => r.id);
}

// One write at a time per Space, so two quick changes don't read the same list.
function write(spaceId: number, fn: (list: any[]) => any[]) {
  const e = entry(spaceId);
  const run = (e.writing || Promise.resolve()).catch(() => {}).then(() => doWrite(spaceId, fn));
  e.writing = run;
  return run;
}

async function doWrite(spaceId: number, fn: (list: any[]) => any[]) {
  const e = entry(spaceId);
  const d = await spacePins.spaceDrive(spaceId);
  if (!d) throw new Error('No such Space');
  if (!d.writable) throw new Error('You can view this Space, but not change it');
  const next = fn(await readList(d.sess));
  // Show it here at once, so the shelf doesn't wait for the drive.
  e.list = sw.parseShelf({ widgets: next });
  e.loaded = true;
  e.writable = true;
  events.emit('changed', { spaceId });
  await autobases.putInline(d.sess, sw.SIDEBAR_WIDGETS_PATH, b4a.from(sw.serializeShelf(next)));
  scheduleRefresh(spaceId);
}

/**
 * Pin one of a drive's widgets to the Space's shelf, at the end. Returns { added }: false when it
 * was there already. It shows open, even if it was folded here before.
 */
export async function pin(spaceId: number, url: string, id: string) {
  if (!dw.isWidgetId(id)) throw new Error('Not a widget id: ' + id);
  const got = await driveWidgets.readWidgets(url);
  if (!got) throw new Error('Couldn’t read the drive’s index.json. Is it online?');
  const widget = got.widgets.find((w) => w.id === id);
  if (!widget) throw new Error('The drive doesn’t list a widget called “' + id + '”');
  const ref = dw.widgetRef(got.drive, widget, got.title);
  const key = sw.widgetKey(ref);
  const e = entry(spaceId);
  if (!e.loaded) await refresh(spaceId);
  // Decided inside the write, against the list it changes: two quick pins add it once.
  let added = false;
  await write(spaceId, (list) => {
    added = !sw.hasWidget(list, key);
    return sw.withWidget(list, ref);
  });
  e.now.delete(key);
  if (e.folded.includes(key)) await fold(spaceId, key, false);
  return { added };
}

export function unpin(spaceId: number, key: string) {
  if (!sw.parseKey(key)) return Promise.reject(new Error('Not a widget'));
  return write(spaceId, (list) => sw.withoutWidget(list, key));
}

export function move(spaceId: number, key: string, to: number) {
  if (!sw.parseKey(key)) return Promise.reject(new Error('Not a widget'));
  return write(spaceId, (list) => sw.moveWidget(list, key, to));
}

// Fold a widget on this computer, or open it.
export async function fold(spaceId: number, key: string, folded: boolean) {
  if (!sw.parseKey(key)) throw new Error('Not a widget');
  const e = entry(spaceId);
  const next = sw.withFold(e.folded, key, !!folded, e.loaded ? e.list : undefined);
  if (sameList(next, e.folded)) return;
  e.folded = next;
  events.emit('changed', { spaceId });
  await settingsDb.setForSpace(spaceId, FOLDED, next);
}
