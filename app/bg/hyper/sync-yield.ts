// Lets the window's input through while drives sync.
//
// Electron runs the main process's JavaScript on the thread that routes scrolling, clicks and keys.
// Autobase applies the changes another Device sends one after another as promise continuations, so a
// long catch-up (Nomad starting, a Vault update) held that thread for up to half a second at a time.
// Autobase asks its `backoff` option between changes whether to pause: this one says yes once
// SLICE_MS has gone by, and waits for a turn of the event loop.
//
// Every drive shares one, because they share the thread: when several catch up at once, each turn
// lets one of them go on.

export const SLICE_MS = 8;

export interface Backoff {
  /** Has this turn of work gone on long enough? */
  backoff(): boolean;
  /** Resolves in a later turn of the event loop. */
  wait(): Promise<void>;
}

export function createSyncYield({
  sliceMs = SLICE_MS,
  now = () => performance.now(),
  nextTurn = (fn: () => void): unknown => setImmediate(fn)
} = {}): Backoff {
  let turnStarted = -Infinity;
  let scheduled = false;
  const waiting: Array<() => void> = [];

  const turn = () => {
    const resume = waiting.shift();
    scheduled = waiting.length > 0;
    if (scheduled) nextTurn(turn);
    turnStarted = now();
    resume?.();
  };

  return {
    // Others already waiting for a turn: join them, or this one would run ahead of them all.
    backoff: () => waiting.length > 0 || now() - turnStarted >= sliceMs,
    wait: () =>
      new Promise<void>((resolve) => {
        waiting.push(resolve);
        if (scheduled) return;
        scheduled = true;
        nextTurn(turn);
      })
  };
}

/** The one every drive in this process uses. */
export const syncYield = createSyncYield();
