// nomad/shared/arc-import.mjs
//
// Bringing the user's Arc browser sidebar into Nomad. Arc keeps it in one JSON file,
// StorableSidebar.json (macOS: ~/Library/Application Support/Arc/; Windows: the
// TheBrowserCompany.Arc* package's LocalCache\Local\Arc\). Its shape, as far as we read it:
//
//   { sidebar: { containers: [ { global: {} }, {
//       spaces: [ "<id>", { id, title?, profile?, customInfo?, containerIDs | newContainerIDs }, … ],
//       items:  [ "<id>", { id, parentID, childrenIds, title?, data }, … ],
//       topAppsContainerIDs: [ { default: {} } | { custom: { … } }, "<id>", … ],
//   } ] } }
//
// The id/object lists alternate an id and its object; we keep the objects. A Space names its
// containers in pairs: `containerIDs` ["pinned", "<id>", "unpinned", "<id>"], or, in newer Arcs,
// `newContainerIDs` [{ pinned: {} }, "<id>", { unpinned: {…} }, "<id>"]. An item is
//   data.tab           { savedURL, savedTitle }     a pinned tab (or a Today tab under "unpinned")
//   data.list          {}                           a folder, its `title` and `childrenIds`
//   data.splitView     {…}                          tabs side by side: we keep the tabs
//   data.itemContainer {…}                          a container itself (its childrenIds give order)
//   anything else      (easels, notes, …)           skipped
// The top apps containers hold the Favorites, one icon row per Arc profile, shared by all its
// Spaces. No Space names them, so they're never read.
//
// How it maps (My Library → Import, app/bg/web-apis/bg/browser-import.ts):
//   Arc Space                → a Nomad Space with the same name (an existing one is reused), its
//                              color the nearest of SPACE_COLORS; or, by choice, any Space the user
//                              can edit (`into`), or a new one even when the name is taken
//   Favorites                → left out: the icon row is Arc's, not a Space's (Ilya, 2026-12-14)
//   pinned tabs              → that Space's bookmarks, in their Arc folders (`folder` "Work/Docs",
//                              shared/bookmark-folders.mjs); or, by choice, the top-level ones pinned
//   Today (unpinned) tabs    → left out: Arc archives them itself
//
// Pure: no imports but the shared palette. Tests: tests/unit/arc-import.test.js.

import { SPACE_COLORS, SPACE_NAME_MAX, cleanSpaceName } from './space-records.mjs';

export const ARC_FILE = 'StorableSidebar.json';
export const MAX_FILE_BYTES = 50 * 1024 * 1024;
const MAX_PINS = 100; // pins.mjs keeps at most this many
const MAX_TITLE = 300;
const MAX_DEPTH = 20;

// ─── reading the file ────────────────────────────────────────────────────────

// The objects of an alternating [id, object, id, object, …] list.
function objectsOf(list) {
  return Array.isArray(list) ? list.filter((v) => v && typeof v === 'object' && !Array.isArray(v)) : [];
}

// The [marker, id] pairs of a containerIDs / newContainerIDs / topAppsContainerIDs list. A marker
// is a string ("pinned") or a one-key object ({ pinned: {} }).
function pairsOf(list) {
  const out = [];
  if (!Array.isArray(list)) return out;
  for (let i = 0; i + 1 < list.length; i++) {
    const marker = list[i];
    const id = list[i + 1];
    if (typeof id !== 'string') continue;
    if (typeof marker === 'string' || (marker && typeof marker === 'object')) {
      out.push([marker, id]);
      i++;
    }
  }
  return out;
}

function markerName(marker) {
  if (typeof marker === 'string') return marker;
  return marker && typeof marker === 'object' ? Object.keys(marker)[0] || '' : '';
}

// The sidebar container that holds the Spaces and items.
function mainContainer(data) {
  const containers = data?.sidebar?.containers;
  if (!Array.isArray(containers)) return null;
  return containers.find((c) => c && Array.isArray(c.spaces) && Array.isArray(c.items)) || null;
}

// Whether a page can come across: web pages and hyper:// drives. arc://, chrome://, file:// and
// the rest stay behind.
export function importableUrl(url) {
  const s = String(url || '').trim();
  if (s.length > 2048) return '';
  const m = /^(https?|hyper):\/\/[^/?#\s]+/i.exec(s);
  return m ? s : '';
}

function cleanTitle(t) {
  return String(t ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE);
}

// ─── colors ──────────────────────────────────────────────────────────────────

// The first { red, green, blue } in `obj` (Arc's colors are 0..1 floats), looking first at the
// palette's midTone, which is the color Arc tints the Space's sidebar with.
function findRgb(obj, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 12) return null;
  if (typeof obj.red === 'number' && typeof obj.green === 'number' && typeof obj.blue === 'number') {
    return { r: obj.red, g: obj.green, b: obj.blue };
  }
  const preferred = obj.primaryColorPalette?.midTone;
  if (preferred) {
    const c = findRgb(preferred, depth + 1);
    if (c) return c;
  }
  for (const v of Object.values(obj)) {
    const c = findRgb(v, depth + 1);
    if (c) return c;
  }
  return null;
}

function clamp01(n) {
  return Math.max(0, Math.min(1, Number(n) || 0));
}

function hsl({ r, g, b }) {
  r = clamp01(r);
  g = clamp01(g);
  b = clamp01(b);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return { h: 0, s: 0, l };
  const s = d / (1 - Math.abs(2 * l - 1));
  let h;
  if (max === r) h = ((g - b) / d) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return { h: (h * 60 + 360) % 360, s, l };
}

function hexRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return { r: ((n >> 16) & 255) / 255, g: ((n >> 8) & 255) / 255, b: (n & 255) / 255 };
}

const GRAY = '#607d8b';

// The Nomad Space color nearest an Arc color ({ r, g, b } in 0..1): by hue, or the gray for a
// washed-out one. null when there is no color.
export function nearestSpaceColor(rgb) {
  if (!rgb) return null;
  const c = hsl(rgb);
  if (c.s < 0.18 || c.l < 0.08 || c.l > 0.95) return GRAY;
  let best = SPACE_COLORS[0];
  let bestD = Infinity;
  for (const hex of SPACE_COLORS) {
    if (hex === GRAY) continue;
    const p = hsl(hexRgb(hex));
    const dh = Math.min(Math.abs(p.h - c.h), 360 - Math.abs(p.h - c.h));
    if (dh < bestD) {
      bestD = dh;
      best = hex;
    }
  }
  return best;
}

// ─── the tree ────────────────────────────────────────────────────────────────

// Reads StorableSidebar.json (text or parsed) into
//   { spaces: [{ arcId, title, color, pinned: Node[], today }], skipped }
// where Node is { kind: 'tab', url, title } | { kind: 'folder', title, children: Node[] }, `today`
// counts the Space's unpinned tabs, and `skipped` counts the pinned items that couldn't come
// across (easels, notes, arc:// pages). Throws when the file isn't Arc's sidebar.
export function parseArcSidebar(input) {
  let data = input;
  if (typeof input === 'string') {
    try {
      data = JSON.parse(input);
    } catch {
      throw new Error('This file isn’t Arc’s sidebar (it isn’t JSON)');
    }
  }
  const main = mainContainer(data);
  if (!main) throw new Error('This file isn’t Arc’s sidebar (no Spaces in it)');

  const items = new Map();
  for (const it of objectsOf(main.items)) if (typeof it.id === 'string') items.set(it.id, it);
  // Children by parent, in file order: the fallback when a parent lists no childrenIds.
  const byParent = new Map();
  for (const it of items.values()) {
    if (typeof it.parentID !== 'string') continue;
    if (!byParent.has(it.parentID)) byParent.set(it.parentID, []);
    byParent.get(it.parentID).push(it);
  }

  const childrenOf = (id) => {
    const parent = items.get(id);
    const listed = Array.isArray(parent?.childrenIds) ? parent.childrenIds : null;
    if (listed && listed.length) {
      const out = listed.map((cid) => items.get(cid)).filter(Boolean);
      // Anything that names this parent but the list leaves out goes at the end.
      for (const it of byParent.get(id) || []) if (!out.includes(it)) out.push(it);
      return out;
    }
    return byParent.get(id) || [];
  };

  let skipped = 0;
  const tabOf = (it) => {
    const t = it.data?.tab;
    const url = importableUrl(t?.savedURL);
    if (!url) return null;
    return { kind: 'tab', url, title: cleanTitle(it.title || t.savedTitle) || url };
  };

  // The nodes under `id`; `count` says whether a node left out counts as skipped.
  const walk = (id, depth = 0, seen = new Set(), count = true) => {
    const out = [];
    if (depth > MAX_DEPTH) return out;
    for (const it of childrenOf(id)) {
      if (seen.has(it.id)) continue;
      seen.add(it.id);
      const d = it.data || {};
      if (d.tab) {
        const tab = tabOf(it);
        if (tab) out.push(tab);
        else if (count) skipped++;
        // Arc can keep a tab under another tab; it sits beside its parent here.
        out.push(...walk(it.id, depth + 1, seen, count));
      } else if (d.list) {
        out.push({
          kind: 'folder',
          title: cleanTitle(it.title) || 'Folder',
          children: walk(it.id, depth + 1, seen, count),
        });
      } else if (d.splitView) {
        out.push(...walk(it.id, depth + 1, seen, count));
      } else if (d.itemContainer) {
        out.push(...walk(it.id, depth + 1, seen, count));
      } else if (count) skipped++;
    }
    return out;
  };

  const spaces = [];
  let n = 1;
  for (const s of objectsOf(main.spaces)) {
    if (typeof s.id !== 'string') continue;
    const pairs = pairsOf(s.newContainerIDs).length ? pairsOf(s.newContainerIDs) : pairsOf(s.containerIDs);
    const pinnedIds = pairs.filter(([m]) => markerName(m) === 'pinned').map(([, id]) => id);
    const unpinnedIds = pairs.filter(([m]) => markerName(m) === 'unpinned').map(([, id]) => id);
    const pinned = pinnedIds.flatMap((id) => walk(id));
    const today = unpinnedIds.reduce(
      (sum, id) => sum + flattenTabs(walk(id, 0, new Set(), false)).length,
      0
    );
    const title = cleanSpaceName(s.title) || `Space ${n}`;
    if (!cleanSpaceName(s.title)) n++;
    spaces.push({
      arcId: s.id,
      title,
      color: nearestSpaceColor(findRgb(s.customInfo?.windowTheme)),
      pinned,
      today,
    });
  }
  return { spaces, skipped };
}

// Every tab in a tree, folders flattened, each with its `folder` path ('' at the top).
export function flattenTabs(nodes, folder = '') {
  const out = [];
  for (const node of nodes || []) {
    if (node.kind === 'tab') out.push({ url: node.url, title: node.title, folder });
    else if (node.kind === 'folder') {
      // A '/' in an Arc folder's name would read as a folder inside a folder here.
      const name = node.title.replace(/\//g, '-');
      const path = folder ? `${folder}/${name}` : name;
      out.push(...flattenTabs(node.children, path));
    }
  }
  return out;
}

function countFolders(nodes) {
  let n = 0;
  for (const node of nodes || [])
    if (node.kind === 'folder') n += 1 + countFolders(node.children);
  return n;
}

// The Nomad Space an Arc Space goes into: one already named the same (any case), or null for a
// new one. `existing`: [{ id, name }].
export function matchSpace(title, existing = []) {
  const want = cleanSpaceName(title).toLowerCase();
  return (existing || []).find((s) => cleanSpaceName(s?.name).toLowerCase() === want) || null;
}

// The Spaces an Arc Space can go into: every Space but one shared with the user to view only.
// `existing`: [{ id, name, color?, role? }].
export function targetSpaces(existing = []) {
  return (existing || [])
    .filter((s) => s && s.role !== 'viewer')
    .map((s) => ({ id: s.id, name: cleanSpaceName(s.name) || 'Space', color: s.color || null }));
}

// A name no Space has yet: `title`, else "title 2", "title 3", …
export function freeSpaceName(title, existing = []) {
  const base = cleanSpaceName(title) || 'Space';
  const taken = new Set((existing || []).map((s) => cleanSpaceName(s?.name).toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  for (let n = 2; ; n++) {
    const tail = ` ${n}`;
    const name = cleanSpaceName(base.slice(0, SPACE_NAME_MAX - tail.length) + tail);
    if (!taken.has(name.toLowerCase())) return name;
  }
}

// Where the user sent an Arc Space: `into` is a Space id, 'new', or missing (the Space with its
// name, else a new one). Returns { space (an entry of `existing`) | null, fresh (make one even if
// the name is taken) }. An id that isn't a target falls back to the default.
export function resolveInto(title, existing = [], into) {
  if (into === 'new') return { space: null, fresh: true };
  if (into !== undefined && into !== null && into !== '') {
    const want = String(into);
    const space = targetSpaces(existing).find((s) => String(s.id) === want);
    if (space) return { space: (existing || []).find((s) => String(s.id) === want), fresh: false };
  }
  const match = matchSpace(title, existing);
  return { space: match && match.role !== 'viewer' ? match : null, fresh: false };
}

// What the import page lists for each Arc Space: counts and where it goes.
export function summarize(parsed, existing = []) {
  return (parsed?.spaces || []).map((s) => {
    const tabs = flattenTabs(s.pinned);
    const into = resolveInto(s.title, existing).space;
    return {
      arcId: s.arcId,
      title: s.title,
      color: s.color,
      pinned: tabs.filter((t) => !t.folder).length,
      inFolders: tabs.filter((t) => t.folder).length,
      folders: countFolders(s.pinned),
      today: s.today,
      into: into ? { id: into.id, name: into.name } : null,
      newName: freeSpaceName(s.title, existing),
    };
  });
}

// What importing one Arc Space writes:
//   { arcId, name, color, spaceId (an existing Space, or null to make one),
//     pins: [{ url, title }], bookmarks: [{ href, title, folder }] }
// `opts.pinTabs` (default false) pins the top-level pinned tabs. Every other pinned tab is
// bookmarked, in its Arc folder (an Arc Space often has 40 to 70 pinned tabs: too many tiles). Pins
// past the cap become bookmarks too. Arc's Favorites never come across.
// `opts.into` picks the Space (resolveInto). In a Space with another name, the bookmarks go in a
// folder named after the Arc Space, so two Arc Spaces in one Nomad Space stay apart, unless
// `opts.ownFolder` is false. A new Space is named so no other Space has its name.
export function planSpace(space, existing = [], opts = {}) {
  const { pinTabs = false, ownFolder = true } = opts;
  const { space: into, fresh } = resolveInto(space.title, existing, opts.into);
  const sameName = !into || cleanSpaceName(into.name).toLowerCase() === cleanSpaceName(space.title).toLowerCase();
  const prefix = ownFolder && !sameName ? space.title.replace(/\//g, '-') : '';
  const tabs = flattenTabs(space.pinned);
  const pins = [];
  const bookmarks = [];
  const pinned = new Set();
  const pin = (t) => {
    if (pinned.has(t.url)) return true;
    if (pins.length >= MAX_PINS) return false;
    pinned.add(t.url);
    pins.push({ url: t.url, title: t.title });
    return true;
  };
  const marked = new Set();
  for (const t of tabs) {
    if (!t.folder && pinTabs && pin(t)) continue;
    if (pinned.has(t.url) || marked.has(t.url)) continue;
    marked.add(t.url);
    const folder = prefix ? (t.folder ? `${prefix}/${t.folder}` : prefix) : t.folder;
    bookmarks.push({ href: t.url, title: t.title, folder });
  }
  return {
    arcId: space.arcId,
    name: into ? into.name : fresh ? freeSpaceName(space.title, existing) : space.title,
    color: space.color || SPACE_COLORS[0],
    spaceId: into ? into.id : null,
    pins,
    bookmarks,
  };
}
