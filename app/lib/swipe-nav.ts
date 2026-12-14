// Swipe with two fingers on a touchpad to go back or forward, as in Chrome (#281).
//
// Electron's views don't do Chrome's overscroll history navigation, so the webview preload
// (fg/webview-preload/swipe-nav.ts) watches the page's wheel events and asks these rules what a
// gesture is doing. A gesture is a run of wheel events with no gap longer than GESTURE_GAP_MS.
// It counts only when the page wouldn't take it, the rules Chrome follows:
// - it starts mostly sideways (a touchpad's pixel deltas, not a mouse wheel's lines, no Shift
//   held, which turns a mouse wheel sideways, and no Ctrl, which is a pinch);
// - nothing under the pointer scrolls that way at its start (a carousel, a wide table, the page);
// - the page didn't call preventDefault() on it (a map, a game);
// - there is a page to go to that way.
// Fingers moving right (deltaX below 0, content pulled right) go back; left go forward. Letting
// go past SWIPE_TRIGGER goes; letting go before it does nothing.

export const SWIPE_TRIGGER = 180; // px of sideways travel
export const GESTURE_GAP_MS = 200;

export type SwipeDir = 'back' | 'forward';

export interface WheelInfo {
  deltaX: number;
  deltaY: number;
  deltaMode: number;
  shiftKey: boolean;
  ctrlKey: boolean;
  defaultPrevented: boolean;
}

export interface SwipeState {
  last: number; // time of the gesture's last event
  phase: 'idle' | 'off' | 'swipe' | 'done';
  total: number; // sideways travel so far, below 0 toward back
}

export function newSwipe(): SwipeState {
  return { last: -Infinity, phase: 'idle', total: 0 };
}

export function dirOf(total: number): SwipeDir | null {
  return total < 0 ? 'back' : total > 0 ? 'forward' : null;
}

/** 0 to 1, how close the gesture is to going. */
export function swipeProgress(total: number): number {
  return Math.min(1, Math.abs(total) / SWIPE_TRIGGER);
}

/** Does this event start a gesture the browser may take? */
export function startsSideways(e: WheelInfo): boolean {
  if (e.deltaMode !== 0 || e.shiftKey || e.ctrlKey || e.defaultPrevented) return false;
  const ax = Math.abs(e.deltaX), ay = Math.abs(e.deltaY);
  return ax > 0 && ax > ay * 1.5;
}

export interface SwipeContext {
  /** Does something under the pointer scroll toward this side? */
  scrolls(dir: SwipeDir): boolean;
  /** Is there a page to go to this way? Unknown counts as no. */
  can: { back: boolean; forward: boolean };
}

/** The gesture after one more wheel event at time `at`. */
export function stepSwipe(s: SwipeState, e: WheelInfo, at: number, ctx: SwipeContext): SwipeState {
  let next: SwipeState = at - s.last > GESTURE_GAP_MS ? { last: at, phase: 'idle', total: 0 } : { ...s, last: at };
  if (next.phase === 'off' || next.phase === 'done') return next;
  if (e.defaultPrevented) return { ...next, phase: 'off', total: 0 };
  if (next.phase === 'idle') {
    if (!startsSideways(e)) return { ...next, phase: 'off' };
    const dir = dirOf(e.deltaX);
    if (!dir || ctx.scrolls(dir)) return { ...next, phase: 'off' };
    next = { ...next, phase: 'swipe' };
  }
  let total = next.total + e.deltaX;
  const dir = dirOf(total);
  // Toward a side with no page, nothing shows (but the gesture can still turn round).
  if (dir && !ctx.can[dir]) total = 0;
  return { ...next, total };
}

/** The gesture ended (no event for GESTURE_GAP_MS): where to go, if anywhere. */
export function endSwipe(s: SwipeState): SwipeDir | null {
  if (s.phase !== 'swipe' || Math.abs(s.total) < SWIPE_TRIGGER) return null;
  return dirOf(s.total);
}
