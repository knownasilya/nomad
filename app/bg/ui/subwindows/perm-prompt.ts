/**
 * Perm Prompt
 *
 * NOTES
 * - Perm Prompt views are created as-needed, and desroyed when not in use
 * - Perm Prompt views are attached to individual BrowserView instances
 * - Perm Prompt views are shown and hidden based on whether its owning BrowserView is visible
 */

import path from 'path';
import { BrowserWindow, BrowserView } from 'electron';
import * as rpc from 'pauls-electron-rpc';
import * as tabManager from '../tabs/manager';
import type { Tab } from '../tabs/manager';
import permPromptRPCManifest from '../../rpc-manifests/perm-prompt';
import { findWebContentsParentWindow, raiseBrowserView } from '../../lib/electron';

// globals
// =

const MARGIN_SIZE = 10;
interface Size {
  width?: number;
  height?: number;
}

var views: Record<string, BrowserView> = {}; // map of {[tab.id] => BrowserView}
var sizes = new WeakMap<BrowserView, Size>(); // the size each prompt last asked for (resizeSelf)

// exported api
// =

export function setup(parentWindow: BrowserWindow) {}

export function destroy(parentWindow: BrowserWindow) {
  // destroy all under this window
  for (let tab of tabManager.getAll(parentWindow)) {
    if (tab.id in views) {
      views[tab.id].webContents.destroy();
      delete views[tab.id];
    }
  }
}

export function reposition(parentWindow: BrowserWindow) {
  // reposition all under this window
  for (let tab of tabManager.getAll(parentWindow)) {
    if (tab.id in views) {
      setBounds(views[tab.id], parentWindow, sizes.get(views[tab.id]));
    }
  }
}

export async function create(
  parentWindow: BrowserWindow,
  tab: Tab,
  params: Record<string, any>
): Promise<any> {
  // make sure a prompt window doesnt already exist
  if (tab.id in views) {
    return false; // abort
  }

  if (!tab.isActive) {
    await tab.awaitActive();
  }

  // create the window
  var view = (views[tab.id] = new BrowserView({
    webPreferences: {
      defaultEncoding: 'utf-8',
      contextIsolation: false,
      preload: path.join(__dirname, 'fg', 'perm-prompt', 'index.build.js'),
    },
  }));
  parentWindow.addBrowserView(view);
  setBounds(view, parentWindow);
  view.webContents.on('console-message', (e) => {
    console.log('Perm-Prompt window says:', e.message);
  });
  view.webContents.loadURL('nomad://perm-prompt/');
  view.webContents.focus();

  // run the prompt flow
  var decision: any = false;
  try {
    const overFullscreen = Boolean(tab.pageFullscreenPane);
    decision = await view.webContents.executeJavaScript(
      `runPrompt(${JSON.stringify({ ...params, overFullscreen })})`
    );
  } catch (e) {
    console.error('Failed to run permission prompt', e);
  }

  // destroy the window
  parentWindow.removeBrowserView(view);
  view.webContents.destroy();
  delete views[tab.id];
  // over a fullscreen page, the keyboard goes back to the page (a game keeps its keys)
  if (tab.isActive) tab.pageFullscreenPane?.focus();
  return decision;
}

export function get(tab: Tab) {
  return views[tab.id];
}

export function show(tab: Tab) {
  if (tab.id in views) {
    if (tab.browserWindow) {
      raiseBrowserView(tab.browserWindow, views[tab.id]);
    }
  }
}

export function hide(tab: Tab) {
  if (tab.id in views) {
    if (tab.browserWindow) {
      tab.browserWindow.removeBrowserView(views[tab.id]);
    }
  }
}

export function close(tab: Tab) {
  if (tab.id in views) {
    views[tab.id].webContents.destroy();
    delete views[tab.id];
  }
}

// rpc api
// =

rpc.exportAPI('background-process-perm-prompt', permPromptRPCManifest, {
  async createTab(url) {
    var win = findWebContentsParentWindow(this.sender);
    tabManager.create(win, url, { setActive: true, adjacentActive: true });
  },

  async resizeSelf(dimensions) {
    var view = Object.values(views).find((view) => view.webContents === this.sender);
    if (!view) return;
    var parentWindow = findWebContentsParentWindow(this.sender);
    sizes.set(view, dimensions);
    setBounds(view, parentWindow, dimensions);
  },
});

// internal methods
// =

function setBounds(view: BrowserView, parentWindow: BrowserWindow, { width, height }: Size = {}) {
  width = width || 300;
  height = height || 118;
  // Under the location bar's site button, or, over a page in fullscreen (no location bar to point
  // at), centered near the top like a modal, so the page stays fullscreen while it asks.
  const tabId = Object.keys(views).find((id) => views[id] === view);
  const tab = tabManager.getAll(parentWindow).find((t) => String(t.id) === tabId);
  const overFullscreen = Boolean(tab?.pageFullscreenPane);
  const { width: winWidth } = parentWindow.getContentBounds();
  view.setBounds({
    x: overFullscreen ? Math.max(0, Math.round((winWidth - width) / 2) - MARGIN_SIZE) : 100 - MARGIN_SIZE,
    y: overFullscreen ? 48 : 70,
    width: width + MARGIN_SIZE * 2,
    height: height + MARGIN_SIZE,
  });
}
