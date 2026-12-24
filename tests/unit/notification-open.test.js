import { describe, it, expect, vi, beforeEach } from 'vitest';

// Where a click on a notification goes (app/bg/ui/notification-open.ts): the tab that already has
// the page, in its own window and Space; else a new tab in the window in front. A website's own
// notification shows the tab of the frame that sent the click.

const state = { front: null, found: null, shown: [], created: [], ensured: 0, ipc: {}, tabOf: new Map() };

vi.mock('electron', () => ({
  BrowserWindow: class {},
  ipcMain: { on: (ch, fn) => (state.ipc[ch] = fn) },
}));
vi.mock('../../app/bg/ui/windows', () => ({
  getActiveWindow: () => state.front,
  ensureOneWindowExists: () => state.ensured++,
}));
vi.mock('../../app/bg/ui/tabs/manager', () => ({
  findPageTab: (url, first) => (state.found ? { ...state.found, first } : undefined),
  showTab: (win, tab) => state.shown.push([win.id, tab.id]),
  create: (win, url, opts) => state.created.push([win.id, url, opts]),
  findTab: (wc) => state.tabOf.get(wc)?.tab,
  findContainingWindow: (wc) => state.tabOf.get(wc)?.win,
}));

function fakeWin(id) {
  const w = {
    id,
    calls: [],
    minimized: true,
    isDestroyed: () => false,
    isMinimized: () => w.minimized,
    restore() {
      w.minimized = false;
      w.calls.push('restore');
    },
    show: () => w.calls.push('show'),
    focus: () => w.calls.push('focus'),
  };
  return w;
}

let open;
beforeEach(async () => {
  vi.resetModules();
  Object.assign(state, { front: null, found: null, shown: [], created: [], ensured: 0, ipc: {}, tabOf: new Map() });
  open = await import('../../app/bg/ui/notification-open.ts');
});

describe('notification-open', () => {
  it('shows the tab that has the page, in its window, and leaves it on the page', () => {
    state.front = fakeWin(1);
    const other = fakeWin(2);
    const loads = [];
    state.found = { win: other, tab: { id: 7, url: 'nomad://chat/?space=a&channel=c', loadURL: (u) => loads.push(u) } };
    open.openForNotification('nomad://chat/?space=a&channel=c');
    expect(state.shown).toEqual([[2, 7]]);
    expect(loads).toEqual([]);
    expect(other.calls).toEqual(['restore', 'show', 'focus']);
    expect(state.created).toEqual([]);
  });

  it('takes a tab with the app open elsewhere to the page', () => {
    state.front = fakeWin(1);
    const loads = [];
    state.found = { win: state.front, tab: { id: 3, url: 'nomad://calendar/?day=2026-12-01', loadURL: (u) => loads.push(u) } };
    open.openForNotification('nomad://calendar/?day=2026-12-24');
    expect(loads).toEqual(['nomad://calendar/?day=2026-12-24']);
    expect(state.shown).toEqual([[1, 3]]);
  });

  it('opens a new tab in the window in front when no tab has the page', () => {
    state.front = fakeWin(1);
    open.openForNotification('nomad://library/jobs?id=j');
    expect(state.created).toEqual([[1, 'nomad://library/jobs?id=j', { setActive: true }]]);
    expect(state.front.calls).toEqual(['restore', 'show', 'focus']);
  });

  it('only brings Nomad forward for a notification with no page', () => {
    state.front = fakeWin(1);
    open.openForNotification(null);
    expect(state.created).toEqual([]);
    expect(state.shown).toEqual([]);
    expect(state.front.calls).toEqual(['restore', 'show', 'focus']);
  });

  it('shows a prompt’s tab', () => {
    const win = fakeWin(4);
    open.showTabForNotification(win, { id: 9 });
    expect(state.shown).toEqual([[4, 9]]);
    expect(win.calls).toContain('focus');
  });

  it('shows the tab of the page whose own notification was clicked', () => {
    open.setup();
    const win = fakeWin(5);
    const wc = {};
    state.tabOf.set(wc, { win, tab: { id: 11 } });
    state.ipc['nomad-notifications:clicked']({ sender: wc });
    expect(state.shown).toEqual([[5, 11]]);
    // a frame Nomad has no tab for is ignored
    state.ipc['nomad-notifications:clicked']({ sender: {} });
    expect(state.shown).toHaveLength(1);
  });
});
