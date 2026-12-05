import { describe, it, expect } from 'vitest';
import { touchRecent, recentOrder, switcherStart } from '../../app/bg/ui/tabs/recent-order.mjs';

describe('touchRecent', () => {
  it('moves a tab to the front, once', () => {
    expect(touchRecent([], 'a')).toEqual(['a']);
    expect(touchRecent(['a', 'b', 'c'], 'c')).toEqual(['c', 'a', 'b']);
    expect(touchRecent(['a', 'b'], 'a')).toEqual(['a', 'b']);
  });
});

describe('recentOrder', () => {
  it('lists used tabs most recent first, then the rest in strip order', () => {
    expect(recentOrder(['c', 'a'], ['a', 'b', 'c', 'd'])).toEqual(['c', 'a', 'b', 'd']);
  });

  it("leaves out tabs that aren't listed (closed, or in another Space)", () => {
    expect(recentOrder(['x', 'b', 'y'], ['a', 'b'])).toEqual(['b', 'a']);
  });

  it('keeps strip order when nothing was used yet', () => {
    expect(recentOrder([], ['a', 'b'])).toEqual(['a', 'b']);
  });
});

describe('switcherStart', () => {
  it('starts on the tab used before this one, so a quick Ctrl+Tab goes back to it', () => {
    expect(switcherStart(5)).toBe(1);
  });

  it('starts on the oldest with Shift', () => {
    expect(switcherStart(5, true)).toBe(4);
  });

  it('stays on the only tab', () => {
    expect(switcherStart(1)).toBe(0);
    expect(switcherStart(0, true)).toBe(0);
  });
});
