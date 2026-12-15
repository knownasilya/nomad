// The location bar's Draft icon (ADR-0012) follows the Draft as it changes, not only when the tab
// loads. drafts.js emits `changed` on every stage, discard, publish and mode toggle; an AI turn can
// stage many files in a row, so each Drive's refresh is batched: the first change starts a short
// wait, changes during it join that refresh, and the refresh reads the Draft as it is by then.

export type DraftChange = { baseKey?: string } | null | undefined;

type Timers = {
  setTimeout: (fn: () => void, ms: number) => unknown;
};

/**
 * Wraps `refresh(baseKey)` as a listener for drafts.js `changed` events, calling it at most once
 * per `delayMs` for each Drive.
 */
export function draftRefresher(
  refresh: (baseKey: string) => void,
  delayMs = 150,
  timers: Timers = { setTimeout: (fn, ms) => setTimeout(fn, ms) }
): (e: DraftChange) => void {
  const waiting = new Set<string>();
  return (e) => {
    const baseKey = e?.baseKey;
    if (!baseKey || waiting.has(baseKey)) return;
    waiting.add(baseKey);
    timers.setTimeout(() => {
      waiting.delete(baseKey);
      refresh(baseKey);
    }, delayMs);
  };
}
