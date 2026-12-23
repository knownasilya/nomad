import { describe, it, expect } from 'vitest';
import {
  closedPlace,
  placeBack,
  closedTabNotice,
  unusedReplacement,
} from '../../app/bg/ui/tabs/closed-tabs.ts';

const tab = (name, spaceId = 1, isPinned = false) => ({
  name,
  spaceId,
  isPinned,
});

describe('closedPlace', () => {
  it("names the Space's tabs above and below, skipping other Spaces' tabs", () => {
    const a = tab('a');
    const x = tab('x', 2);
    const b = tab('b');
    const y = tab('y', 2);
    const c = tab('c');
    const place = closedPlace([a, x, b, y, c], b);
    expect(place.above).toBe(a);
    expect(place.below).toBe(c);
  });

  it('has nothing above the first tab or below the last', () => {
    const a = tab('a');
    const b = tab('b');
    expect(closedPlace([a, b], a)).toEqual({ above: null, below: b });
    expect(closedPlace([a, b], b)).toEqual({ above: a, below: null });
  });

  it('has nothing for a tab that is not in the list', () => {
    expect(closedPlace([tab('a')], tab('b'))).toEqual({
      above: null,
      below: null,
    });
  });
});

describe('placeBack', () => {
  it('goes above the tab that was below it', () => {
    const [a, b, c] = [tab('a'), tab('b'), tab('c')];
    const tabs = [a, c];
    expect(placeBack(tabs, { above: a, below: c })).toBe(1);
  });

  it('goes below the tab above it when the one below closed too', () => {
    const [a, c] = [tab('a'), tab('c')];
    expect(placeBack([tab('n'), a], { above: a, below: c })).toBe(2);
  });

  it('follows its neighbours after tabs moved', () => {
    const [a, b, c] = [tab('a'), tab('b'), tab('c')];
    expect(placeBack([c, tab('n'), a], { above: a, below: c })).toBe(0);
  });

  it('goes where a new tab would when both neighbours are gone', () => {
    expect(
      placeBack([tab('n')], { above: tab('a'), below: tab('c') }),
    ).toBeUndefined();
    expect(placeBack([tab('n')], null)).toBeUndefined();
  });

  it("never goes above the Space's pinned tabs", () => {
    const pin = tab('pin', 1, true);
    const c = tab('c');
    expect(placeBack([pin, c], { above: null, below: pin }, 1)).toBe(1);
  });
});

describe('closedTabNotice', () => {
  const snapshot = (pane, extra = {}) => ({
    spaceId: 3,
    stacks: [{ panes: [pane] }],
    ...extra,
  });

  it("shows the first page's title", () => {
    expect(
      closedTabNotice(
        7,
        snapshot({ url: 'https://example.com/a', title: 'Example' }),
      ),
    ).toEqual({
      id: 7,
      title: 'Example',
      url: 'https://example.com/a',
      spaceId: 3,
      isPinned: false,
    });
  });

  it("falls back to the page's host, then to Tab", () => {
    expect(
      closedTabNotice(
        1,
        snapshot({ url: 'https://news.example/x', title: '  ' }),
      ).title,
    ).toBe('news.example');
    expect(closedTabNotice(1, {}).title).toBe('Tab');
  });

  it('says when the tab was pinned', () => {
    expect(
      closedTabNotice(
        1,
        snapshot({ url: 'https://a.example/' }, { isPinned: true }),
      ).isPinned,
    ).toBe(true);
  });
});

describe('unusedReplacement', () => {
  const NEW = 'nomad://desktop/';
  it('is the new tab page nobody used', () => {
    expect(unusedReplacement({ url: NEW, panes: [{}] }, NEW)).toBe(true);
  });

  it('is not a tab that went somewhere or was split', () => {
    expect(
      unusedReplacement({ url: 'https://a.example/', panes: [{}] }, NEW),
    ).toBe(false);
    expect(unusedReplacement({ url: NEW, panes: [{}, {}] }, NEW)).toBe(false);
    expect(unusedReplacement(null, NEW)).toBe(false);
  });
});
