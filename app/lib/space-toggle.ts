// Toggling between two Spaces with one key (Ctrl/Cmd+Shift+S, registered in app/bg/ui/windows.ts):
// each window remembers the Spaces it showed before its current one, and the hotkey switches to the
// most recent of them — pressing it again toggles back. The I/O is `toggleLastSpace` in
// app/bg/ui/tabs/manager.ts. Tests: tests/unit/space-toggle.test.js.

// How many Spaces a window keeps in its history.
export const HISTORY_LIMIT = 10;

/**
 * The Space the toggle should switch to: the first entry of the window's history (most recent
 * first, without the current Space) that isn't the current one and still exists on this device.
 * `undefined` when there's nothing to toggle to — one Space, or a history of Spaces that are gone.
 */
export function toggleTarget(
  currentId: number | undefined,
  history: number[],
  availableIds: number[]
): number | undefined {
  for (const id of history) {
    if (id !== currentId && availableIds.includes(id)) return id;
  }
  return undefined;
}

/**
 * The window's history after it switches from `leftId` to `enteredId`: the Space it just left goes
 * to the front (dropped from where it was, so a toggle back doesn't duplicate it), the Space being
 * entered leaves the list (it's the current one now), and the list stays capped.
 */
export function rememberSpaceLeft(
  history: number[],
  leftId: number,
  enteredId: number
): number[] {
  if (leftId === undefined || leftId === enteredId) return history;
  const rest = history.filter((id) => id !== leftId && id !== enteredId);
  return [leftId, ...rest].slice(0, HISTORY_LIMIT);
}