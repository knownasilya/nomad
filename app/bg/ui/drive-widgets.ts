// A drive's widgets on the home page (ADR-0060): reading what a drive's index.json lists, and the
// lists the home page and site info show. The rules are shared/drive-widgets.mjs; the cards are
// kept by ./home-layout.ts like any other card on the page.
//
// Every read here is the drive's public manifest, read the way any page reads it (nomad.fs), with a
// short timeout so a drive no peer serves right now leaves the list without holding it up.

import fsAPI from '../web-apis/bg/fs';
import * as drives from '../hyper/drives';
import * as filesystem from '../filesystem/index';
import * as homeLayout from './home-layout';
import * as spacesDb from '../dbs/spaces';
import * as dw from '../../../shared/drive-widgets.mjs';

type SpaceKey = string | null;

// Reads the manifest as a trusted page of Nomad's own would, never through a Draft.
const ctx = {
  sender: { getURL: () => 'nomad://desktop/', getURLOrigin: () => 'nomad://desktop/' },
};

// How long one drive's manifest may take: in the picker, which reads many, and for one drive.
export const LIST_TIMEOUT_MS = 2500;
export const ONE_TIMEOUT_MS = 8000;
// The most drives of a library the picker reads.
export const MAX_DRIVES = 60;

const withTimeout = <T>(p: Promise<T>, ms: number): Promise<T | null> =>
  Promise.race([p, new Promise<null>((resolve) => setTimeout(() => resolve(null), ms))]);

// The drive key of a hyper:// address or key, or null. The private drive has no widgets: its
// pages are the user's own, never a frame on a page.
export async function driveKeyOf(url: string): Promise<string | null> {
  const given = String(url || '');
  if (/^hyper:\/\/private(\/|$)/i.test(given)) return null;
  let key: string | null = null;
  try {
    key = await drives.fromURLToKey(given, true);
  } catch {
    key = null;
  }
  if (!dw.isDriveKey(key)) return null;
  if (filesystem.isRootUrl(`hyper://${key}/`)) return null;
  return key;
}

/**
 * What a drive lists: { drive, title, widgets }, or null when its manifest couldn't be read in
 * time. `widgets` is [] for a drive that lists none.
 */
export async function readWidgets(url: string, timeoutMs = ONE_TIMEOUT_MS) {
  const key = await driveKeyOf(url);
  if (!key) return null;
  const read = (async () => {
    const text: any = await fsAPI.readFile.call(ctx, `hyper://${key}/index.json`, {
      encoding: 'utf8',
      draft: false,
      timeout: timeoutMs,
    });
    let manifest: any = null;
    try {
      manifest = JSON.parse(String(text));
    } catch {
      manifest = null;
    }
    return {
      drive: key,
      title: typeof manifest?.title === 'string' ? manifest.title.trim().slice(0, 80) : '',
      widgets: dw.manifestWidgets(manifest),
    };
  })().catch(() => null);
  return withTimeout(read, timeoutMs);
}

// The ids of a drive's widgets already on the Space's home page.
function addedIds(cards: any[], drive: string) {
  return cards.filter((c) => c.widget?.drive === drive).map((c) => c.widget.id);
}

// One drive's widgets for site info: { drive, title, widgets, added, canChange }, or null when the
// drive lists none or couldn't be read.
export async function forDrive(space: SpaceKey, url: string) {
  const got = await readWidgets(url);
  if (!got || !got.widgets.length) return null;
  const page = await homeLayout.get(space).catch(() => null);
  return {
    ...got,
    added: addedIds(page?.cards || [], got.drive),
    canChange: page ? page.canChange !== false : true,
  };
}

// Put one of a drive's widgets on the Space's home page. Returns { card: { id, title }, added }:
// `added` is false when it was there already.
export async function add(space: SpaceKey, url: string, id: string) {
  if (!dw.isWidgetId(id)) throw new Error('Not a widget id: ' + id);
  const got = await readWidgets(url);
  if (!got) throw new Error('Couldn’t read the drive’s index.json. Is it online?');
  const widget = got.widgets.find((w) => w.id === id);
  if (!widget) throw new Error('The drive doesn’t list a widget called “' + id + '”');
  const res = await homeLayout.addWidget(space, dw.widgetRef(got.drive, widget, got.title));
  return { card: { id: res.card.id, title: res.card.title }, added: res.added };
}

/**
 * The home page's picker: the drives in the Space's library that list widgets, each
 * { drive, url, title, widgets, added }. `spaceId` is the page's Space (its row id), for the library.
 * Drives whose manifest can't be read in time are left out.
 */
export async function choices(space: SpaceKey, spaceId: number | null) {
  const list: any[] = await filesystem.listDrivesForSpace(spaceId).catch(() => []);
  const keys = [...new Set(list.map((d) => d?.key).filter(dw.isDriveKey))].slice(0, MAX_DRIVES);
  const [page, read] = await Promise.all([
    homeLayout.get(space).catch(() => null),
    Promise.all(keys.map((k) => readWidgets(`hyper://${k}/`, LIST_TIMEOUT_MS))),
  ]);
  const cards = page?.cards || [];
  return read
    .filter((d) => d && d.widgets.length)
    .map((d) => ({ ...d, url: `hyper://${d.drive}/`, added: addedIds(cards, d.drive) }))
    .sort((a, b) => (a.title || a.drive).localeCompare(b.title || b.drive));
}

/**
 * The widgets on the Space's home page as their drives list them now: { [cardId]: widget }, each
 * shared/drive-widgets.mjs currentWidget() (with `gone` when the drive no longer lists it). A card
 * whose drive couldn't be read in time is left out, and the page keeps the card's own copy.
 */
export async function current(space: SpaceKey) {
  const page = await homeLayout.get(space).catch(() => null);
  const cards = (page?.cards || []).filter((c: any) => c.widget);
  const byDrive = new Map<string, Promise<any>>();
  for (const c of cards) {
    if (!byDrive.has(c.widget.drive)) {
      byDrive.set(c.widget.drive, readWidgets(`hyper://${c.widget.drive}/`, ONE_TIMEOUT_MS));
    }
  }
  const out: Record<string, any> = {};
  await Promise.all(
    cards.map(async (c: any) => {
      const got = await byDrive.get(c.widget.drive);
      if (!got) return;
      const now = dw.currentWidget(c.widget, got.widgets, got.title);
      if (now) out[c.id] = now;
    })
  );
  return out;
}

/**
 * Every Space's home page cards, for widgetPlaces(): [{ space, name, cards }]. A Space whose home
 * page can't be read is left out.
 */
export async function allHomes() {
  const spaces = await spacesDb.list().catch(() => []);
  const homes = await Promise.all(
    spaces.map(async (s) => {
      if (!s.root_drive_url) return null;
      let key: string | null = null;
      try {
        key = await drives.fromURLToKey(s.root_drive_url, true);
      } catch {
        key = null;
      }
      if (!dw.isDriveKey(key)) return null;
      const cards = await homeLayout.cards(key).catch(() => null);
      return cards ? { space: key, name: s.name || 'Personal', cards } : null;
    })
  );
  return homes.filter(Boolean);
}

/**
 * My Library's Drives page: for the drives it lists, what each offers and where it shows.
 * { [driveKey]: { widgets: [{ id, title, refresh }] | null, places, has, on } } for the drives that
 * list a widget or have one on a home page (shared/drive-widgets.mjs widgetBadges). A drive whose
 * manifest couldn't be read in time has `widgets: null`.
 */
export async function libraryInfo(urls: string[]) {
  const keys = [
    ...new Set(
      (Array.isArray(urls) ? urls : [])
        .map((u) => /^hyper:\/\/([0-9a-f]{64})/i.exec(String(u || ''))?.[1]?.toLowerCase())
        .filter(dw.isDriveKey)
    ),
  ].slice(0, MAX_DRIVES);
  const [homes, read] = await Promise.all([
    allHomes(),
    Promise.all(keys.map((k) => readWidgets(`hyper://${k}/`, LIST_TIMEOUT_MS))),
  ]);
  const places = dw.widgetPlaces(homes);
  const out: Record<string, any> = {};
  keys.forEach((key, i) => {
    const got = read[i];
    const widgets = got
      ? got.widgets.map((w) => ({ id: w.id, title: w.title, refresh: w.refresh }))
      : null;
    const at = places[key] || [];
    if (!widgets?.length && !at.length) return;
    out[key] = { widgets, places: at, ...dw.widgetBadges(widgets, at) };
  });
  return out;
}
