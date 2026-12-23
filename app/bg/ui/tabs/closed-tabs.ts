// Undo for a closed tab. When a tab closes, the sidebar shows "Closed <title> · Undo" for a few
// seconds; Undo opens that same tab again where it was. These are the pure parts; manager.ts keeps
// the closed tabs (`closedItems`) and does the reopening (`reopenClosedTab`).

/** The fields of a tab (Tab or its sidebar state) these rules read. */
export interface PlacedTab {
  spaceId?: number;
  isPinned?: boolean;
}

/** Where a closed tab sat: the tabs of its Space just above and just below it. */
export interface ClosedPlace<T> {
  above: T | null;
  below: T | null;
}

/** What the sidebar shows for a closed tab. */
export interface ClosedTabNotice {
  id: number;
  title: string;
  url: string;
  spaceId?: number;
  isPinned: boolean;
}

/** The tabs of `tab`'s Space next to it in `tabs` (the window's tabs, every Space). */
export function closedPlace<T extends PlacedTab>(
  tabs: T[],
  tab: T,
): ClosedPlace<T> {
  const i = tabs.indexOf(tab);
  if (i === -1) return { above: null, below: null };
  const same = (t: T) => t !== tab && t.spaceId === tab.spaceId;
  let above: T | null = null;
  for (let j = i - 1; j >= 0; j--) {
    if (same(tabs[j])) {
      above = tabs[j];
      break;
    }
  }
  let below: T | null = null;
  for (let j = i + 1; j < tabs.length; j++) {
    if (same(tabs[j])) {
      below = tabs[j];
      break;
    }
  }
  return { above, below };
}

/**
 * The index in `tabs` to put a closed tab back at: above the tab that was below it, else below the
 * tab that was above it, while that tab is still open. An unpinned tab never goes above the Space's
 * pinned tabs (`firstUnpinned`, manager.ts indexOfLastPinnedTabInSpace). Undefined: neither is
 * open, so the tab goes where a new tab would.
 */
export function placeBack<T>(
  tabs: T[],
  place: ClosedPlace<T> | null | undefined,
  firstUnpinned = 0,
): number | undefined {
  if (!place) return undefined;
  let index: number | undefined;
  const below = place.below ? tabs.indexOf(place.below) : -1;
  if (below !== -1) index = below;
  else {
    const above = place.above ? tabs.indexOf(place.above) : -1;
    if (above !== -1) index = above + 1;
  }
  if (index === undefined) return undefined;
  return Math.min(Math.max(index, firstUnpinned), tabs.length);
}

function hostOf(url: string): string {
  try {
    return new URL(url).host || url;
  } catch (e) {
    return url;
  }
}

/**
 * The sidebar's line for a closed tab, from its session snapshot (Tab.getSessionSnapshot): the
 * title of its first page, else that page's host, else "Tab".
 */
export function closedTabNotice(id: number, snapshot: any): ClosedTabNotice {
  const pane = snapshot?.stacks?.[0]?.panes?.[0] || {};
  const url = typeof pane.url === 'string' ? pane.url : '';
  const title =
    (typeof pane.title === 'string' && pane.title.trim()) ||
    hostOf(url) ||
    'Tab';
  return {
    id,
    title,
    url,
    spaceId: snapshot?.spaceId,
    isPinned: Boolean(snapshot?.isPinned),
  };
}

/**
 * The new tab page a close opened because it was the Space's last tab (manager.ts remove) is
 * closed again when the tab comes back, while it still shows that page: nobody used it.
 */
export function unusedReplacement(
  tab: { url?: string; panes?: unknown[] } | null | undefined,
  newTabUrl: string,
): boolean {
  if (!tab) return false;
  return (tab.panes?.length ?? 1) === 1 && tab.url === newTabUrl;
}
