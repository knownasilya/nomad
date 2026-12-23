import { describe, it, expect } from 'vitest';
import { isCrash, mayReload, isBrowserUi, MAX_RELOADS, RELOAD_WINDOW_MS } from '../../app/lib/window-recovery.ts';

describe('crash recovery rules', () => {
  it('brings back a page whose process died any way but a normal exit', () => {
    for (const r of ['crashed', 'oom', 'killed', 'abnormal-exit', 'launch-failed', 'memory-eviction']) {
      expect(isCrash(r)).toBe(true);
    }
    expect(isCrash('clean-exit')).toBe(false);
  });

  it('reloads a crashed page a few times a minute, then stops', () => {
    let recent = [];
    const t0 = 1_000_000;
    for (let i = 0; i < MAX_RELOADS; i++) {
      const r = mayReload(recent, t0 + i * 1000);
      expect(r.allow).toBe(true);
      recent = r.recent;
    }
    const stuck = mayReload(recent, t0 + 5000);
    expect(stuck.allow).toBe(false);
    expect(stuck.recent).toHaveLength(MAX_RELOADS);
    // once the old reloads are out of the window, it may try again
    const later = mayReload(stuck.recent, t0 + RELOAD_WINDOW_MS + 3000);
    expect(later.allow).toBe(true);
    expect(later.recent).toEqual([t0 + RELOAD_WINDOW_MS + 3000]);
  });

  it("knows the browser's own pages from tabs and a tab's prompts", () => {
    expect(isBrowserUi('nomad://shell-window/')).toBe(true);
    expect(isBrowserUi('nomad://location-bar/')).toBe(true);
    expect(isBrowserUi('nomad://shell-menus/')).toBe(true);
    expect(isBrowserUi('nomad://site-info/')).toBe(true);
    expect(isBrowserUi('file:///Applications/Nomad.app/Contents/Resources/app.asar/fg/overlay/index.html')).toBe(true);
    expect(isBrowserUi('file:///home/u/nomad/app/fg/tab-switcher/index.html')).toBe(true);
    expect(isBrowserUi('nomad://perm-prompt/')).toBe(false);
    expect(isBrowserUi('nomad://modals/')).toBe(false);
    expect(isBrowserUi('nomad://notes/')).toBe(false);
    expect(isBrowserUi('https://example.com/fg/overlay/index.html')).toBe(false);
    expect(isBrowserUi('file:///Users/me/index.html')).toBe(false);
    expect(isBrowserUi('')).toBe(false);
    expect(isBrowserUi(undefined)).toBe(false);
  });
});
