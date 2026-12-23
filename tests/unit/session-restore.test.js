import { describe, it, expect } from 'vitest';
import { planRestore, hasTabs, MAX_CLOSED_WINDOWS } from '../../app/lib/session-restore.ts';

const win = (n, tag) => ({ x: 0, y: 0, width: 800, height: 600, tag, pages: Array.from({ length: n }, (_, i) => ({ i })) });

describe('planRestore', () => {
  it('opens the open windows and keeps the closed ones reopenable', () => {
    const a = win(6, 'a');
    const closed = win(46, 'closed');
    const plan = planRestore({ windows: [a], closedWindows: [closed] }, true);
    expect(plan.open).toEqual([a]);
    expect(plan.closed).toEqual([closed]);
  });

  it('opens the newest closed window when no window was open, and keeps the rest', () => {
    const c1 = win(3, 'c1');
    const c2 = win(2, 'c2');
    const plan = planRestore({ windows: [], closedWindows: [c1, c2] }, true);
    expect(plan.open).toEqual([c1]);
    expect(plan.closed).toEqual([c2]);
  });

  it('keeps every window reopenable when the session is not restored', () => {
    const a = win(96, 'a');
    const b = win(4, 'b');
    const c = win(2, 'c');
    const plan = planRestore({ windows: [a, b], closedWindows: [c] }, false);
    expect(plan.open).toEqual([]);
    expect(plan.closed).toEqual([a, b, c]);
  });

  it('drops empty and broken entries, and keeps at most the newest ten', () => {
    const many = Array.from({ length: 14 }, (_, i) => win(1, 'c' + i));
    const plan = planRestore({ windows: [null], closedWindows: [null, { pages: [] }, ...many] }, true);
    expect(plan.open).toEqual([many[0]]);
    expect(plan.closed).toHaveLength(MAX_CLOSED_WINDOWS);
    expect(plan.closed[0]).toBe(many[1]);
    expect(planRestore({}, true)).toEqual({ open: [], closed: [] });
    expect(planRestore({}, false)).toEqual({ open: [], closed: [] });
  });

  it('hasTabs', () => {
    expect(hasTabs(win(1))).toBe(true);
    expect(hasTabs({ pages: [] })).toBe(false);
    expect(hasTabs(null)).toBe(false);
  });
});
