/**
 * Tab Switchers
 *
 * NOTES
 * - There is one tab-switcher per BrowserWindow instance
 * - Switcher views are created with each browser window and then shown/hidden as needed
 */

import path from 'path';
import { BrowserView, BrowserWindow, type WebContents } from 'electron';
import * as tabManager from '../tabs/manager';
import type { Tab } from '../tabs/manager';
import * as wcTrust from '../../wc-trust';
import { switcherStart } from '../tabs/recent-order.mjs';

// constants
// =

const VIEW_MARGIN = 10;
const TAB_ENTRY_WIDTH = 120;
const TAB_GAP = 10;
const HEIGHT = 114 + VIEW_MARGIN * 2;

// globals
// =

// The switcher's view and the tabs it shows, in the order drawn.
type SwitcherView = BrowserView & { tabs?: Tab[] | null };

var views: Record<number, SwitcherView> = {}; // map of {[parentWindow.id] => BrowserView}

// exported api
// =

export function setup(parentWindow: BrowserWindow) {
  var view = (views[parentWindow.id] = new BrowserView({
    webPreferences: {
      defaultEncoding: 'utf-8',
      contextIsolation: false,
      preload: path.join(__dirname, 'fg', 'tab-switcher', 'preload.js'),
    },
  }));
  view.webContents.loadFile(path.join(__dirname, 'fg', 'tab-switcher', 'index.html'));
  wcTrust.setWcTrust(view.webContents, wcTrust.TRUST.TRUSTED);
}

export function destroy(parentWindow: BrowserWindow) {
  if (get(parentWindow)) {
    get(parentWindow).webContents.destroy();
    delete views[parentWindow.id];
  }
}

export function get(parentWindow: BrowserWindow): SwitcherView | undefined {
  return views[parentWindow.id];
}

// reverse lookup for ipc events sent by the switcher page itself
export function findParentWindow(wc: WebContents): BrowserWindow | null {
  for (let id in views) {
    if (views[id].webContents === wc) return BrowserWindow.fromId(+id);
  }
  return null;
}

export function reposition(parentWindow: BrowserWindow) {
  var view = get(parentWindow);
  if (view) {
    var { width, height } = parentWindow.getContentBounds();
    var numTabs = view.tabs ? view.tabs.length : 0;

    var viewWidth =
      numTabs * TAB_ENTRY_WIDTH + // tab entry width
      (numTabs - 1) * TAB_GAP + // tab entry grid-gap
      20 + // tab-switcher body padding
      VIEW_MARGIN * 2; // tab-switcher body margin
    var viewHeight = HEIGHT;

    if (viewWidth > width - 100) {
      viewWidth = width - 100;
    }

    view.setBounds({
      x: (width / 2 - viewWidth / 2) | 0,
      y: (height / 2 - viewHeight / 2) | 0,
      width: viewWidth,
      height: viewHeight,
    });
  }
}

// Shows the window's tabs in the Space it's on, most recently used first, with the tab before the
// current one selected (the oldest with `backwards`, for Ctrl+Shift+Tab).
export function show(
  parentWindow: BrowserWindow,
  { backwards = false }: { backwards?: boolean } = {}
) {
  var view = get(parentWindow);
  if (view) {
    var tabs = tabManager.getRecentTabs(parentWindow);
    var tabInfos = tabs.map((tab) => ({ url: tab.url, title: tab.title || tab.url }));
    view.tabs = tabs;

    // render
    parentWindow.addBrowserView(view);
    view.webContents.executeJavaScript(`
      window.setTabs(${JSON.stringify(tabInfos)}, ${switcherStart(tabs.length, backwards)}); undefined
    `);
    reposition(parentWindow);
  }
}

export async function hide(
  parentWindow: BrowserWindow,
  { commit = true }: { commit?: boolean } = {}
) {
  var view = get(parentWindow);
  if (view) {
    if (commit) {
      var selected = await view.webContents.executeJavaScript(`
        window.getSelection()
      `);
      var tab = view.tabs && typeof selected === 'number' ? view.tabs[selected] : null;
      // the tab may have closed while the switcher was open
      if (tab && tabManager.getAll(parentWindow).includes(tab)) {
        tabManager.setActive(parentWindow, tab);
      }
    }
    view.tabs = null;
    parentWindow.removeBrowserView(view);
  }
}

export async function moveSelection(parentWindow: BrowserWindow, dir: number) {
  var view = get(parentWindow);
  if (view) {
    await view.webContents.executeJavaScript(`
      window.moveSelection(${dir}); undefined
    `);
  }
}
