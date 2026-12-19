// Toggling between two Spaces (Ctrl/Cmd+Shift+S): which Space the hotkey picks, and how a window's
// history changes when it switches. Pure rules in app/lib/space-toggle.ts.
import { describe, it, expect } from 'vitest';
import { toggleTarget, rememberSpaceLeft, HISTORY_LIMIT } from '../../app/lib/space-toggle.ts';

describe('toggleTarget', () => {
  it('picks the most recent other Space', () => {
    // current: 2; visited before it: 1, then 3
    expect(toggleTarget(2, [1, 3], [1, 2, 3])).toBe(1);
  });
  it('skips a Space that is gone from this device', () => {
    expect(toggleTarget(2, [7, 1], [1, 2, 3])).toBe(1);
  });
  it('has nothing to toggle to with one Space or an empty history', () => {
    expect(toggleTarget(1, [], [1])).toBeUndefined();
    expect(toggleTarget(1, [1], [1, 2])).toBeUndefined();
  });
  it('never returns the current Space', () => {
    expect(toggleTarget(2, [2, 1], [1, 2, 3])).toBe(1);
  });
});

describe('rememberSpaceLeft', () => {
  it('puts the Space left at the front', () => {
    // was showing 1 (2, then 3, before it), switched to 2
    expect(rememberSpaceLeft([2, 3], 1, 2)).toEqual([1, 3]);
  });
  it('drops the Space being entered, so toggling back does not duplicate it', () => {
    // was showing 3 (1 and 2 before it), switched back to 1
    expect(rememberSpaceLeft([2, 1], 3, 1)).toEqual([3, 2]);
  });
  it('keeps at most HISTORY_LIMIT Spaces', () => {
    const out = rememberSpaceLeft(
      Array.from({ length: HISTORY_LIMIT }, (_, i) => i + 1),
      99,
      100
    );
    expect(out).toHaveLength(HISTORY_LIMIT);
    expect(out[0]).toBe(99);
  });
  it('leaves the history alone when nothing changed', () => {
    expect(rememberSpaceLeft([1, 2], 2, 2)).toEqual([1, 2]);
  });
});