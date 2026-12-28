// Opening a page where it already is: which tab a notification's page shows, and which Spaces'
// pins a link from another app may open. Pure rules in app/lib/open-in-space.ts.
import { describe, it, expect } from 'vitest';
import { tabForPage, needsLoad, pinnedLinkSpaces } from '../../app/lib/open-in-space.ts';

describe('tabForPage', () => {
  const tabs = [
    { url: 'https://news.example/', spaceId: 1 },
    { url: 'nomad://chat/?space=aa&channel=general', spaceId: 2 },
    { url: 'nomad://library/jobs?id=j1', spaceId: 2 },
    { url: 'nomad://calendar/?day=2026-12-24', spaceId: 3 },
  ];

  it('finds the page open in another Space', () => {
    expect(tabForPage('nomad://chat/?space=aa&channel=general', tabs, 1)).toBe(1);
  });
  it('finds a nomad:// app open on another of its pages, which then goes there', () => {
    expect(tabForPage('nomad://chat/?space=bb&channel=x', tabs, 1)).toBe(1);
    expect(needsLoad('nomad://chat/?space=bb&channel=x', tabs[1])).toBe(true);
    expect(tabForPage('nomad://calendar/?day=2027-01-02', tabs, 1)).toBe(3);
  });
  it('does not take another path of the same app for it', () => {
    expect(tabForPage('nomad://library/sharing', tabs, 1)).toBe(-1);
  });
  it('matches a website page only by its address, not the rest of its site', () => {
    expect(tabForPage('https://news.example/#top', tabs, 2)).toBe(0);
    expect(needsLoad('https://news.example/#top', tabs[0])).toBe(false);
    expect(tabForPage('https://news.example/other', tabs, 2)).toBe(-1);
  });
  it('prefers the Space in front, then the same page over the same app', () => {
    const two = [
      { url: 'nomad://library/jobs?id=j1', spaceId: 2 },
      { url: 'nomad://library/jobs?id=j1', spaceId: 1 },
    ];
    expect(tabForPage('nomad://library/jobs?id=j1', two, 1)).toBe(1);
    const appVsPage = [
      { url: 'nomad://library/jobs', spaceId: 1 },
      { url: 'nomad://library/jobs?id=j1', spaceId: 2 },
    ];
    expect(tabForPage('nomad://library/jobs?id=j1', appVsPage, 1)).toBe(1);
    expect(tabForPage('nomad://library/jobs?id=j9', appVsPage, 1)).toBe(0);
  });
  it('finds nothing for no page', () => {
    expect(tabForPage('', tabs, 1)).toBe(-1);
    expect(tabForPage('nomad://messages/', [], 1)).toBe(-1);
    expect(tabForPage('nomad://messages/', [{ spaceId: 1 }], 1)).toBe(-1);
  });
});

describe('pinnedLinkSpaces', () => {
  it('looks in the Space in front, then the others', () => {
    expect(pinnedLinkSpaces(2, undefined, [1, 2, 3])).toEqual([2, 1, 3]);
  });
  it('looks only in the Space a routing rule names', () => {
    expect(pinnedLinkSpaces(2, 3, [1, 2, 3])).toEqual([3]);
    expect(pinnedLinkSpaces(2, 2, [1, 2, 3])).toEqual([2]);
  });
  it('ignores a rule for a Space that is gone', () => {
    expect(pinnedLinkSpaces(2, 9, [1, 2, 3])).toEqual([2, 1, 3]);
  });
});
