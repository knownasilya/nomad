import { describe, it, expect } from 'vitest';
import { draftRefresher } from '../../app/bg/ui/tabs/draft-watch.ts';

// A hand-run clock: each setTimeout waits until run() is called.
function fakeTimers() {
  const queue = [];
  return {
    setTimeout: (fn, ms) => queue.push({ fn, ms }),
    run() {
      const due = queue.splice(0);
      for (const t of due) t.fn();
      return due.length;
    },
    get pending() {
      return queue.length;
    },
  };
}

describe('draftRefresher (location bar Draft icon follows the Draft)', () => {
  it('refreshes a Drive once for a burst of changes', () => {
    const timers = fakeTimers();
    const seen = [];
    const onChanged = draftRefresher((k) => seen.push(k), 150, timers);
    for (let i = 0; i < 10; i++) onChanged({ baseKey: 'aa' });
    expect(timers.pending).toBe(1);
    timers.run();
    expect(seen).toEqual(['aa']);
  });

  it('keeps Drives apart', () => {
    const timers = fakeTimers();
    const seen = [];
    const onChanged = draftRefresher((k) => seen.push(k), 150, timers);
    onChanged({ baseKey: 'aa' });
    onChanged({ baseKey: 'bb' });
    onChanged({ baseKey: 'aa' });
    timers.run();
    expect(seen.sort()).toEqual(['aa', 'bb']);
  });

  it('refreshes again for a change after the last refresh', () => {
    const timers = fakeTimers();
    const seen = [];
    const onChanged = draftRefresher((k) => seen.push(k), 150, timers);
    onChanged({ baseKey: 'aa' });
    timers.run();
    onChanged({ baseKey: 'aa' });
    timers.run();
    expect(seen).toEqual(['aa', 'aa']);
  });

  it('ignores events with no Drive', () => {
    const timers = fakeTimers();
    const onChanged = draftRefresher(() => {}, 150, timers);
    onChanged(undefined);
    onChanged({});
    expect(timers.pending).toBe(0);
  });
});
