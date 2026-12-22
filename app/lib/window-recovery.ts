// When a page's process dies under it (it crashed, ran out of memory, or the OS or the user killed
// it), Nomad brings the page back instead of leaving a white window: the browser's own chrome (the
// shell window and its menus and bars) reloads at once, and a tab reloads when it is shown. These
// are the rules; app/bg/ui/window-recovery.ts and Pane apply them.

/** Electron's `render-process-gone` reasons (RenderProcessGoneDetails.reason). */
export type GoneReason =
  | 'clean-exit'
  | 'abnormal-exit'
  | 'killed'
  | 'crashed'
  | 'oom'
  | 'launch-failed'
  | 'integrity-failure'
  | 'memory-eviction';

/** A page whose process ended any other way than a normal exit is brought back. */
export function isCrash(reason: string | undefined): boolean {
  return reason !== 'clean-exit';
}

/** How many reloads one page gets inside `RELOAD_WINDOW_MS` before Nomad stops trying. */
export const MAX_RELOADS = 3;
export const RELOAD_WINDOW_MS = 60_000;

/**
 * May a page that crashed at `now` be reloaded, given when it was last reloaded after a crash
 * (`recent`, newest last)? A page that keeps crashing stops being reloaded, so it can't spin; it
 * stays as it is until the user reloads it. Returns the answer and the times to keep.
 */
export function mayReload(
  recent: readonly number[],
  now: number,
  { max = MAX_RELOADS, windowMs = RELOAD_WINDOW_MS } = {}
): { allow: boolean; recent: number[] } {
  const kept = recent.filter((t) => now - t < windowMs);
  if (kept.length >= max) return { allow: false, recent: kept };
  return { allow: true, recent: [...kept, now] };
}

/**
 * The browser's own pages, which reload as soon as they crash: the shell window and the views it
 * keeps over the tabs (location bar, menus, site info, overlay, tab switcher). Tabs are not here:
 * they are Panes, and wait until they are shown. Nor are a tab's prompts and modals: each holds
 * one question that a reload would empty, and it goes when the tab closes.
 */
export function isBrowserUi(url: string | undefined): boolean {
  if (!url) return false;
  if (/^file:.*\/fg\/(overlay|tab-switcher)\/index\.html([?#]|$)/.test(url)) return true;
  return /^nomad:\/\/(shell-window|location-bar|shell-menus|site-info)\//.test(url);
}
