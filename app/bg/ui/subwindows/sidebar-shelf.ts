/**
 * The shelf of widgets pinned to the sidebar (ADR-0060 amendment 2): one view per window showing
 * nomad://sidebar-widgets/, placed over a gap the sidebar keeps under its pinned tiles.
 *
 * NOTES
 * - Never frames in the shell window: that page runs with contextIsolation off and webSecurity off,
 *   so a drive's page must not run in it. This view is a page like a tab's, with the webview preload,
 *   in the window's Space's session, and its frames are held to their own drive (frameMayCall).
 * - The sidebar sends the gap's rectangle (setBounds), or null when it doesn't draw one (hidden or
 *   collapsed, another view, searching). With no rectangle or no widgets the view leaves the window.
 * - The view belongs to the window's Space: switching Space makes a new one.
 * - The page says how tall its widgets are (setHeight); the sidebar sizes the gap from that.
 * - A link from a widget opens in a new tab; the view never navigates away.
 */

import path from 'path';
import { BrowserView, type BrowserWindow, type Rectangle } from 'electron';
import * as tabManager from '../tabs/manager';
import * as sidebarWidgets from '../sidebar-widgets';
import * as filesystem from '../../filesystem/index';
import { registerForPartition } from '../../protocols/index';

export const SHELF_URL = 'nomad://sidebar-widgets/';

interface Shelf {
  win: BrowserWindow;
  view: BrowserView | null;
  spaceId: number;
  partition: string;
  bounds: Rectangle | null;
  attached: boolean;
  height: number | null; // what the page measured
}

const shelves: Record<number, Shelf> = {}; // window id -> its shelf
const byWebContents = new Map<number, number>(); // the view's webContents id -> window id

// exported api
// =

export function setup(win: BrowserWindow) {
  shelves[win.id] = {
    win,
    view: null,
    spaceId: 0,
    partition: '',
    bounds: null,
    attached: false,
    height: null,
  };
}

export function destroy(win: BrowserWindow) {
  const sh = shelves[win.id];
  if (!sh) return;
  closeView(sh);
  delete shelves[win.id];
}

// The sidebar sends the gap's place whenever it moves, so a window resize needs nothing here.
export function reposition(_win: BrowserWindow) {}

export function get(win: BrowserWindow) {
  return shelves[win.id]?.view || null;
}

// The window a shelf view belongs to, for the page's calls.
export function windowOf(webContentsId: number): BrowserWindow | null {
  const id = byWebContents.get(webContentsId);
  return id != null ? shelves[id]?.win || null : null;
}

// Where the shelf is in the window, while it shows.
export function boundsOf(win: BrowserWindow): Rectangle | null {
  const sh = shelves[win.id];
  return sh && sh.attached ? sh.bounds : null;
}

export const isShelf = (webContentsId: number) => byWebContents.has(webContentsId);

/**
 * What the window's sidebar draws for its Space: { count, height }. `height` is what the page
 * measured, or an estimate before it has.
 */
export function stateFor(win: BrowserWindow) {
  const spaceId = activeSpace(win).id;
  sidebarWidgets.forSpace(spaceId); // starts the first read
  const count = sidebarWidgets.count(spaceId);
  if (!count) return { count: 0, height: 0 };
  const sh = shelves[win.id];
  const measured = sh && sh.view && sh.spaceId === spaceId ? sh.height : null;
  return { count, height: measured ?? sidebarWidgets.estimateHeight(spaceId) };
}

// The gap's rectangle in the window, or null when the sidebar draws none.
export function setBounds(win: BrowserWindow, rect: Partial<Rectangle> | null) {
  const sh = shelves[win.id];
  if (!sh) return;
  sh.bounds = cleanRect(rect);
  sync(win);
}

// Bring the view in line with the window: its Space, its widgets and the gap.
export function sync(win: BrowserWindow) {
  const sh = shelves[win.id];
  if (!sh || win.isDestroyed()) return;
  const space = activeSpace(win);
  const want = !!sh.bounds && sidebarWidgets.count(space.id) > 0;
  if (sh.view && (sh.spaceId !== space.id || sh.partition !== space.partition)) closeView(sh);
  if (!want) {
    detach(sh);
    return;
  }
  if (!sh.view) createView(sh, space);
  sh.view.setBounds(sh.bounds);
  if (!sh.attached) {
    win.addBrowserView(sh.view);
    sh.attached = true;
  }
}

// The page's own height (its widgets, folded or open). The sidebar resizes the gap to it.
export function setHeight(webContentsId: number, height: unknown) {
  const win = windowOf(webContentsId);
  const sh = win ? shelves[win.id] : null;
  const h = Math.round(Number(height));
  if (!sh || !Number.isFinite(h) || h < 0 || h > 10000 || h === sh.height) return;
  sh.height = h;
  tabManager.emitSidebarShelf(win);
}

// internal methods
// =

function activeSpace(win: BrowserWindow) {
  const s = tabManager.getWindowActiveSpace(win);
  return { id: Number(s?.id || tabManager.getWindowActiveSpaceId(win)) || 1, partition: s?.partition || '' };
}

function cleanRect(rect: Partial<Rectangle> | null): Rectangle | null {
  if (!rect || typeof rect !== 'object') return null;
  const n = (v: unknown) => Math.round(Number(v));
  const out = { x: n(rect.x), y: n(rect.y), width: n(rect.width), height: n(rect.height) };
  if (![out.x, out.y, out.width, out.height].every(Number.isFinite)) return null;
  if (out.width < 40 || out.height < 1 || out.x < 0 || out.y < 0) return null;
  return out;
}

function createView(sh: Shelf, space: { id: number; partition: string }) {
  const webPreferences: Electron.WebPreferences = {
    preload: path.join(__dirname, 'fg', 'webview-preload', 'index.build.js'),
    nodeIntegrationInSubFrames: true,
    contextIsolation: true,
    webviewTag: false,
    sandbox: true,
    defaultEncoding: 'utf-8',
    nodeIntegration: false,
    scrollBounce: true,
    navigateOnDragDrop: false,
    safeDialogs: true,
  };
  // The Space's own session, as its tabs have, so a widget keeps the same storage as on the home page.
  if (space.partition) {
    registerForPartition(space.partition);
    webPreferences.partition = space.partition;
  }
  const view = new BrowserView({ webPreferences });
  view.setBackgroundColor('#00000000');
  const wc = view.webContents;
  const win = sh.win;
  filesystem.registerWebContentsSpace(wc.id, space.id);
  byWebContents.set(wc.id, win.id);
  // A widget's link opens in a new tab; the shelf stays.
  wc.setWindowOpenHandler(({ url }) => {
    openLink(win, url);
    return { action: 'deny' };
  });
  wc.on('will-navigate', (e, url) => {
    if (String(url).startsWith(SHELF_URL)) return;
    e.preventDefault();
    openLink(win, url);
  });
  wc.on('will-redirect', (e, url) => {
    if (!String(url).startsWith(SHELF_URL)) e.preventDefault();
  });
  wc.on('render-process-gone', () => {
    // Make it again the next time the sidebar places it.
    if (sh.view === view) {
      closeView(sh);
      tabManager.emitSidebarShelf(win);
    }
  });
  wc.loadURL(SHELF_URL);
  sh.view = view;
  sh.spaceId = space.id;
  sh.partition = space.partition;
  sh.height = null;
}

function openLink(win: BrowserWindow, url: string) {
  if (!/^(https?|hyper|nomad):/i.test(String(url || ''))) return;
  tabManager.create(win, url, { setActive: true, adjacentActive: true });
}

function detach(sh: Shelf) {
  if (sh.view && sh.attached && !sh.win.isDestroyed()) {
    try {
      sh.win.removeBrowserView(sh.view);
    } catch {}
  }
  sh.attached = false;
}

function closeView(sh: Shelf) {
  if (!sh.view) return;
  detach(sh);
  const wc = sh.view.webContents;
  byWebContents.delete(wc.id);
  filesystem.unregisterWebContentsSpace(wc.id);
  try {
    if (!wc.isDestroyed()) wc.destroy();
  } catch {}
  sh.view = null;
  sh.height = null;
}
