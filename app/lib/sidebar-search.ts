// The desktop sidebar's search field (app/fg/shell-window/sidebar.js): one field under the view
// switcher that narrows whatever the current view shows: tabs, bookmarks, other Devices' tabs,
// history, downloads, drives. It follows the Notes and Reader rule (app-stdlib's search-match.js):
// every word typed, in any order, ignoring case and accents. Pure, so tests/unit/sidebar-search.test.js
// runs it without a window.

import { foldText, queryWords } from '../userland/app-stdlib/js/search-match.js';

export { queryWords };

// Does any of the fields hold every word? Fields are joined, so "github issues" finds a tab titled
// "Issues" on github.com. No words matches everything.
export function matchesFields(words: string[], ...fields: unknown[]): boolean {
  if (!words.length) return true;
  const text = foldText(fields.filter((f) => f != null && f !== '').join('\n'));
  return words.every((w) => text.includes(w));
}

// tabs

export interface SidebarTab {
  url?: string;
  title?: string;
  isPinned?: boolean;
  groupId?: string | null;
}

export interface SidebarGroup {
  id: string;
  name?: string;
}

// An entry of the tab list: an ungrouped tab, or a group with the tabs of it that show.
export type TabItem =
  | { tab: SidebarTab; index: number; group?: undefined }
  | { group: SidebarGroup; tabs: { tab: SidebarTab; index: number }[]; tab?: undefined };

// The tab list as the sidebar draws it, in tab order: ungrouped tabs, and each group where its first
// tab is (a group with no tabs goes at the end). Pinned tabs are the pin tiles above, never here.
// With words, a tab shows when its title or address has them, and a group when its name has them
// (all its tabs) or one of its tabs does (only those); a group with no match goes, and so does an
// empty one.
export function tabItems(
  tabs: SidebarTab[],
  groups: SidebarGroup[] | null | undefined,
  words: string[] = []
): TabItem[] {
  const byId = new Map((groups || []).map((g) => [g.id, g]));
  const searching = words.length > 0;
  const items: TabItem[] = [];
  const groupItems = new Map<string, Extract<TabItem, { group: SidebarGroup }>>();
  const groupHit = new Map<string, boolean>();
  const groupItem = (group: SidebarGroup) => {
    let item = groupItems.get(group.id);
    if (!item) {
      item = { group, tabs: [] };
      groupItems.set(group.id, item);
      groupHit.set(group.id, matchesFields(words, group.name));
      items.push(item);
    }
    return item;
  };
  tabs.forEach((tab, index) => {
    if (tab.isPinned) return;
    const group = tab.groupId ? byId.get(tab.groupId) : undefined;
    if (!group) {
      if (matchesFields(words, tab.title, tab.url)) items.push({ tab, index });
      return;
    }
    const item = groupItem(group);
    if (!searching || groupHit.get(group.id) || matchesFields(words, tab.title, tab.url)) {
      item.tabs.push({ tab, index });
    }
  });
  if (!searching) {
    for (const group of groups || []) groupItem(group);
    return items;
  }
  return items.filter((item) => !('tabs' in item) || item.tabs.length > 0);
}

// pin tiles (shared/pins.mjs pinTiles), keeping each tile's place among all of them, which the
// drop handlers use

export interface PinTile {
  href: string;
  title?: string;
}

export function pinMatches<T extends PinTile>(
  tiles: T[],
  words: string[],
  tabUrl: (tile: T) => string | undefined = () => undefined
): { tile: T; position: number }[] {
  return tiles
    .map((tile, position) => ({ tile, position }))
    .filter(({ tile }) => matchesFields(words, tile.title, tile.href, tabUrl(tile)));
}

// bookmarks

export interface SidebarBookmark {
  href: string;
  title?: string;
  folder?: string;
}

// Every bookmark that matches, in any folder: its title, its address or its folder's path. Sorted
// by title, so the list doesn't jump with the order the drive lists them in.
export function bookmarkMatches<T extends SidebarBookmark>(bookmarks: T[], words: string[]): T[] {
  return (bookmarks || [])
    .filter((b) => matchesFields(words, b.title, b.href, b.folder))
    .sort((a, b) =>
      (a.title || a.href).localeCompare(b.title || b.href, undefined, { sensitivity: 'base' })
    );
}

// other Devices' tabs (nomad.vault.listDeviceTabs): the same Device → Space → tab tree, keeping
// only the tabs that match and the Spaces and Devices that still have one. A Device's or Space's
// name matching keeps all of its tabs.

export interface DeviceTab {
  url?: string;
  title?: string;
}
export interface DeviceSpace {
  name?: string;
  tabs: DeviceTab[];
}
export interface DeviceEntry {
  name?: string;
  spaces: DeviceSpace[];
}

export function deviceMatches<D extends DeviceEntry>(devices: D[], words: string[]): D[] {
  if (!words.length) return devices || [];
  const out: D[] = [];
  for (const device of devices || []) {
    if (matchesFields(words, device.name)) {
      out.push(device);
      continue;
    }
    const spaces = [];
    for (const space of device.spaces || []) {
      if (matchesFields(words, space.name)) {
        spaces.push(space);
        continue;
      }
      const tabs = (space.tabs || []).filter((t) => matchesFields(words, t.title, t.url));
      if (tabs.length) spaces.push({ ...space, tabs });
    }
    if (spaces.length) out.push({ ...device, spaces });
  }
  return out;
}

// history: the recent visits the view loaded that match, with what the history database found
// for the search (its full-text index reaches further back than the recent list), newest first,
// each visit once.

export interface Visit {
  url: string;
  title?: string;
  ts?: number;
}

export function visitMatches<V extends Visit>(recent: V[], found: V[] | null, words: string[]): V[] {
  if (!words.length) return recent || [];
  const seen = new Set<string>();
  const out: V[] = [];
  for (const v of [...(recent || []), ...(found || [])]) {
    const key = `${v.url}\n${v.ts ?? ''}`;
    if (seen.has(key)) continue;
    if (!matchesFields(words, v.title, v.url)) continue;
    seen.add(key);
    out.push(v);
  }
  return out.sort((a, b) => (b.ts ?? 0) - (a.ts ?? 0));
}

// What to ask the history database for: the words as typed, or null when there's nothing to ask.
export function historySearchText(query: string): string | null {
  const text = String(query ?? '')
    .replace(/[:^*"()]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text ? text : null;
}

// downloads and drives

export function downloadMatches<T extends { name?: string; url?: string }>(
  downloads: T[],
  words: string[]
): T[] {
  return (downloads || []).filter((d) => matchesFields(words, d.name, d.url));
}

export function driveMatches<
  T extends { url?: string; key?: string; info?: { title?: string; description?: string } | null },
>(drives: T[], words: string[]): T[] {
  return (drives || []).filter((d) =>
    matchesFields(words, d.info?.title, d.info?.description, d.url)
  );
}

// The field's placeholder for each view.
export const SEARCH_PLACEHOLDERS: Record<string, string> = {
  tabs: 'Search tabs',
  bookmarks: 'Search bookmarks',
  devices: 'Search other Devices’ tabs',
  history: 'Search history',
  downloads: 'Search downloads',
  drives: 'Search drives',
};

// The note for a search that found nothing.
const NO_MATCH: Record<string, string> = {
  tabs: 'No tabs match',
  bookmarks: 'No bookmarks match',
  devices: 'No tabs on your other Devices match',
  history: 'No history matches',
  downloads: 'No downloads match',
  drives: 'No drives match',
};

export function noMatchNote(view: string, query: string): string {
  return `${NO_MATCH[view] || 'Nothing matches'} “${String(query ?? '').trim()}”.`;
}
