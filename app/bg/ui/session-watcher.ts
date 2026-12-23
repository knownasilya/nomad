import { BrowserWindow, type Rectangle } from 'electron';
import EventEmitter from 'events';
import { debounce } from '../../lib/async';
import { defaultPageState } from './default-state';
import { MAX_CLOSED_WINDOWS } from '../../lib/session-restore';

const SNAPSHOT_PATH = 'shell-window-state.json';
var lastRecordedPositioning: Partial<Rectangle> = {};

// One window's saved state: its bounds, its tabs (`pages`, each a Tab.getSessionSnapshot()) and
// groups, and whatever else windows.ts keeps on it.
export interface WindowState extends Partial<Rectangle> {
  pages?: any[];
  groups?: any[];
  isAlwaysOnTop?: boolean;
  [key: string]: any;
}

export interface SessionSnapshot {
  windows: WindowState[];
  closedWindows: WindowState[];
  backgroundTabs: any[];
  cleanExit: boolean;
}

// The jetpack fs-jetpack directory windows.ts passes in (only write is used here).
interface UserDataDir {
  write(path: string, data: unknown, opts?: { atomic?: boolean }): void;
}

type WindowRef = number | { id: number };

// exported api
// =

export default class SessionWatcher {
  declare userDataDir: UserDataDir;
  declare snapshot: SessionSnapshot;
  declare recording: boolean;
  declare watchers: Record<number, WindowWatcher>;

  static get emptySnapshot(): SessionSnapshot {
    return {
      windows: [],
      // Tabs of recently-closed windows (most-recent first, capped), kept so a soft close never
      // loses its tabs: restored on dock-reopen, or on next launch if every window was closed
      // before quitting. Persisted, unlike an in-memory-only stack.
      closedWindows: [],
      backgroundTabs: [],
      // We set this to false by default and clean this up when the session
      // exits. If we ever open up a snapshot and this isn't cleaned up assume
      // there was a crash
      cleanExit: false,
    };
  }

  constructor(userDataDir: UserDataDir) {
    this.userDataDir = userDataDir;
    this.snapshot = SessionWatcher.emptySnapshot;
    this.recording = true;
    this.watchers = {};
  }

  startRecording() {
    this.recording = true;
  }
  stopRecording() {
    this.recording = false;
  }

  updateBackgroundTabs(tabs: { getSessionSnapshot(): any }[]) {
    this.snapshot.backgroundTabs = tabs.map((tab) => tab.getSessionSnapshot());
    this.writeSnapshot();
  }

  watchWindow(win: BrowserWindow, initialState: WindowState) {
    const winId = win.id;
    let state = initialState;
    this.snapshot.windows.push(state);
    let watcher = new WindowWatcher(win, initialState);
    this.watchers[winId] = watcher;

    watcher.on('change', (nextState: WindowState) => {
      if (this.recording) {
        let { windows } = this.snapshot;
        let i = windows.indexOf(state);
        if (i === -1) return;
        state = windows[i] = nextState;
        this.writeSnapshot();
      }
    });

    watcher.on('remove', () => {
      if (this.recording) {
        let i = this.snapshot.windows.indexOf(state);
        this.snapshot.windows.splice(i, 1);
        // Remember the closed window's tabs (persisted + capped) so they can be restored.
        this.snapshot.closedWindows = [state, ...(this.snapshot.closedWindows || [])].slice(
          0,
          MAX_CLOSED_WINDOWS
        );
        this.writeSnapshot();
      }
      delete this.watchers[winId];
      watcher.removeAllListeners();
    });
  }

  exit() {
    this.snapshot.cleanExit = true;
    this.writeSnapshot();
  }

  writeSnapshot() {
    this.userDataDir.write(SNAPSHOT_PATH, this.snapshot, { atomic: true });
  }

  getState(win: WindowRef): WindowState {
    const winId = typeof win === 'object' && win ? win.id : (win as number);
    return this.watchers[winId].snapshot;
  }

  updateState(win: WindowRef, state: Partial<WindowState>) {
    const winId = typeof win === 'object' && win ? win.id : (win as number);
    return this.watchers[winId].update(state);
  }

  getBackgroundTabsState(): any[] {
    return this.snapshot.backgroundTabs || [];
  }

  // The last session's closed windows (and any it didn't reopen), so a restart doesn't forget them.
  keepClosedWindows(states: WindowState[]) {
    this.snapshot.closedWindows = states.slice(0, MAX_CLOSED_WINDOWS);
  }

  hasClosedWindow(): boolean {
    return (this.snapshot.closedWindows || []).some((w) => w?.pages?.length);
  }

  popLastClosedWindow(): WindowState | undefined {
    const state = (this.snapshot.closedWindows || []).shift();
    if (state) this.writeSnapshot();
    return state;
  }
}

export function getLastRecordedPositioning(): Partial<Rectangle> {
  return lastRecordedPositioning;
}

// internal methods
// =

class WindowWatcher extends EventEmitter {
  declare snapshot: WindowState;
  declare winId: number;

  constructor(win: BrowserWindow, initialState: WindowState) {
    super();
    this.handleClosed = this.handleClosed.bind(this);
    this.handlePagesUpdated = this.handlePagesUpdated.bind(this);
    this.handlePositionChange = this.handlePositionChange.bind(this);
    this.handleAlwaysOnTopChanged = this.handleAlwaysOnTopChanged.bind(this);

    // right now this class trusts that the initial state is correctly formed by this point
    this.snapshot = JSON.parse(JSON.stringify(initialState));
    this.winId = win.id;
    win.on('closed', this.handleClosed);
    win.on('resize', debounce(this.handlePositionChange, 1000));
    win.on('moved', this.handlePositionChange);
    win.on('always-on-top-changed', this.handleAlwaysOnTopChanged);
    win.on('custom-pages-updated', this.handlePagesUpdated);
  }

  getWindow() {
    return BrowserWindow.fromId(this.winId);
  }

  update(state: Partial<WindowState>) {
    for (let k in state) {
      this.snapshot[k] = state[k];
    }
    this.emit('change', this.snapshot);
  }

  // handlers

  handleClosed() {
    var win = BrowserWindow.fromId(this.winId);
    if (win) win.removeListener('custom-pages-updated', this.handlePagesUpdated);
    this.emit('remove');
  }

  handlePagesUpdated(payload: any[] | { pages?: any[]; groups?: any[] } | null) {
    const pages = Array.isArray(payload) ? payload : payload?.pages || [];
    const groups = Array.isArray(payload) ? [] : payload?.groups || [];
    if (
      JSON.stringify(pages) === JSON.stringify(this.snapshot.pages) &&
      JSON.stringify(groups) === JSON.stringify(this.snapshot.groups)
    )
      return;
    this.snapshot.pages = pages && pages.length ? pages : defaultPageState();
    this.snapshot.groups = groups;
    this.emit('change', this.snapshot);
  }

  handlePositionChange() {
    lastRecordedPositioning = this.getWindow().getBounds();
    Object.assign(this.snapshot, lastRecordedPositioning);
    this.emit('change', this.snapshot);
  }

  handleAlwaysOnTopChanged(e: Electron.Event, isAlwaysOnTop: boolean) {
    this.snapshot.isAlwaysOnTop = isAlwaysOnTop;
    this.emit('change', this.snapshot);
  }
}
