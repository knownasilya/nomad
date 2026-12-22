// Which of the last session's windows open again at start, and which stay closed but can be
// reopened (File > Reopen Closed Window, the tray's Restore last window). A window is never
// dropped just because Nomad restarted: one the user closed stays reopenable, and so does every
// window of a session the user chose not to restore after Nomad quit unexpectedly.

/** One window of the saved session (session-watcher.ts WindowState): bounds, `pages`, groups. */
export interface SavedWindow {
  pages?: unknown[];
  [key: string]: unknown;
}

export interface SavedSession {
  windows?: (SavedWindow | null | undefined)[];
  closedWindows?: (SavedWindow | null | undefined)[];
}

/** How many closed windows are kept to reopen, newest first. */
export const MAX_CLOSED_WINDOWS = 10;

/** A closed window worth keeping: it had tabs. */
export function hasTabs(win: SavedWindow | null | undefined): win is SavedWindow {
  return Boolean(win && Array.isArray(win.pages) && win.pages.length > 0);
}

/**
 * `restore`: the session opens again (a clean quit, or the user said Restore Session). Its open
 * windows open; if it had none, its most recently closed window opens instead. When it doesn't
 * open, its windows join the closed ones, ahead of them.
 */
export function planRestore(
  prev: SavedSession,
  restore: boolean
): { open: SavedWindow[]; closed: SavedWindow[] } {
  const windows = (prev.windows || []).filter((w): w is SavedWindow => Boolean(w));
  const closed = (prev.closedWindows || []).filter(hasTabs);
  if (!restore) {
    return { open: [], closed: [...windows.filter(hasTabs), ...closed].slice(0, MAX_CLOSED_WINDOWS) };
  }
  if (windows.length) return { open: windows, closed: closed.slice(0, MAX_CLOSED_WINDOWS) };
  return { open: closed.slice(0, 1), closed: closed.slice(1, MAX_CLOSED_WINDOWS + 1) };
}
