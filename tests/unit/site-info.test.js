// The site-info popup's layout (app/lib/site-info.ts): its tabs, the tab a view opens, its title,
// and the More menu's library item.
import { describe, it, expect } from 'vitest';
import {
  MAX_TABS,
  siteInfoTabs,
  tabForView,
  tabAfterKey,
  siteTitle,
  libraryAction,
} from '../../app/lib/site-info.ts';

const KEY = 'a'.repeat(64);
const ids = (tabs) => tabs.map((t) => t.id);

describe('siteInfoTabs', () => {
  it('gives a web page Identity and Permissions', () => {
    expect(ids(siteInfoTabs({ isDrive: false }))).toEqual(['identity', 'permissions']);
  });

  it('gives an Autobase drive every tab, and no more than fit', () => {
    const tabs = siteInfoTabs({ isDrive: true, collaborative: false });
    expect(ids(tabs)).toEqual(['identity', 'permissions', 'editors', 'online', 'ai', 'forks']);
    expect(tabs.length).toBeLessThanOrEqual(MAX_TABS);
  });

  it('leaves Editors out for an old Hyperdrive', () => {
    expect(ids(siteInfoTabs({ isDrive: true }))).not.toContain('editors');
  });

  it('has no Logged in tab: the Session is the top of Permissions', () => {
    expect(ids(siteInfoTabs({ isDrive: true, collaborative: true }))).not.toContain('session');
  });

  it('gives every tab a label, an icon and a tooltip', () => {
    for (const t of siteInfoTabs({ isDrive: true, collaborative: true })) {
      expect(t.label).toBeTruthy();
      expect(t.icon).toMatch(/^fas fa-/);
      expect(t.tip).toBeTruthy();
    }
  });
});

describe('tabForView', () => {
  const web = siteInfoTabs({ isDrive: false });
  const drive = siteInfoTabs({ isDrive: true, collaborative: true });

  it('opens the session view on Permissions', () => {
    expect(tabForView('session', web)).toBe('permissions');
  });

  it('keeps a tab the site has', () => {
    expect(tabForView('editors', drive)).toBe('editors');
  });

  it('opens Identity for a tab the site lacks, or no view', () => {
    expect(tabForView('editors', web)).toBe('identity');
    expect(tabForView(undefined, drive)).toBe('identity');
    expect(tabForView('nope', drive)).toBe('identity');
  });
});

describe('tabAfterKey', () => {
  const tabs = siteInfoTabs({ isDrive: true, collaborative: true });

  it('moves with the arrows and wraps', () => {
    expect(tabAfterKey('ArrowRight', 'identity', tabs)).toBe('permissions');
    expect(tabAfterKey('ArrowLeft', 'identity', tabs)).toBe('forks');
    expect(tabAfterKey('ArrowRight', 'forks', tabs)).toBe('identity');
  });

  it('jumps with Home and End', () => {
    expect(tabAfterKey('Home', 'ai', tabs)).toBe('identity');
    expect(tabAfterKey('End', 'ai', tabs)).toBe('forks');
  });

  it('ignores other keys', () => {
    expect(tabAfterKey('Enter', 'ai', tabs)).toBe(null);
  });
});

describe('siteTitle', () => {
  it('uses the title', () => {
    expect(siteTitle(`hyper://${KEY}/`, { title: '  Budget ' })).toBe('Budget');
  });

  it('falls back to the host, shortening a drive key', () => {
    expect(siteTitle('https://example.com/news/', null)).toBe('example.com');
    expect(siteTitle(`hyper://${KEY}/x`, { title: '' })).toBe('aaaaaa…aa');
    expect(siteTitle('nomad://library/', undefined)).toBe('library');
  });

  it('returns what it was given when it is no URL', () => {
    expect(siteTitle('not a url')).toBe('not a url');
  });
});

describe('libraryAction', () => {
  it('removes or adds back a drive you write', () => {
    expect(libraryAction({ writable: true, saved: true }).label).toBe('Remove from library');
    expect(libraryAction({ writable: true, saved: false }).label).toBe('Add back to library');
  });

  it('hosts or stops hosting a drive you only read', () => {
    expect(libraryAction({ writable: false, saved: false }).label).toBe('Host this site');
    expect(libraryAction({ writable: false, saved: true }).label).toBe('Stop hosting');
  });

  it('offers nothing for an internal drive', () => {
    expect(libraryAction({ writable: true, saved: true, internal: true })).toBe(null);
  });
});
