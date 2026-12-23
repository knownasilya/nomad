// The order the Ctrl+Tab switcher lists tabs in: the tab used most recently first, like Arc and
// macOS's app switcher, so a quick Ctrl+Tab goes back to the tab you were just on. Pure, so
// tests/unit/recent-tabs.test.js runs it without Electron.

// `recent` with `item` moved to the front.
export function touchRecent(recent, item) {
  return [item, ...recent.filter((x) => x !== item)];
}

// `items` (the tabs the switcher may show, in tab-strip order) sorted most recently used first.
// Tabs never used yet keep their strip order, after the used ones.
export function recentOrder(recent, items) {
  const set = new Set(items);
  const used = recent.filter((x) => set.has(x));
  const usedSet = new Set(used);
  return [...used, ...items.filter((x) => !usedSet.has(x))];
}

// Where the switcher's selection starts, for `count` tabs listed in recent order (the current tab
// is first): on the tab before it, or on the oldest one when Shift is held, so a single press and
// release switches. 0 with only one tab.
export function switcherStart(count, backwards = false) {
  if (count < 2) return 0;
  return backwards ? count - 1 : 1;
}

// When the current tab closes, the tab to show instead if it should be the one that opened it (a
// sign-in tab that closes itself when it's done, a link opened in a new tab), as Chrome does: only
// when that tab is still here and was the one used last (`recentVisible`, recentOrder of the tabs
// left), so a tab the user went somewhere else from closes to its neighbour as before. null if not.
export function openerToShow(opener, recentVisible) {
  return opener && recentVisible[0] === opener ? opener : null;
}
