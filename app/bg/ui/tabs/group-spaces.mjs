// Each tab group belongs to one Space, so a Space's tab list never shows another Space's groups.
// Pure, so tests/unit/group-spaces.test.js runs it without Electron.

// Gives a Space to each group saved before groups had one: its first tab's, else `fallbackSpaceId`
// (the window's). Takes a tab out of a group of another Space. Changes `groups` and `tabs` in place.
export function assignGroupSpaces(groups, tabs, fallbackSpaceId) {
  for (const g of groups) {
    if (g.spaceId === undefined || g.spaceId === null) {
      g.spaceId = tabs.find((t) => t.groupId === g.id)?.spaceId ?? fallbackSpaceId;
    }
  }
  for (const t of tabs) {
    if (!t.groupId) continue;
    const g = groups.find((x) => x.id === t.groupId);
    if (!g || g.spaceId !== t.spaceId) t.groupId = null;
  }
}

// The groups of one Space.
export function groupsInSpace(groups, spaceId) {
  return groups.filter((g) => g.spaceId === spaceId);
}
