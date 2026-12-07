/**
 * Overlay
 *
 * NOTES
 * - There can only ever be one overlay for a given browser window
 * - Overlay views are created with each browser window and then shown/hidden as needed
 */
import { BrowserWindow, BrowserView, type WebContents } from 'electron';
import path from 'path';
import * as rpc from 'pauls-electron-rpc';
import overlayRPCManifest from '../../rpc-manifests/overlay';

// globals
// =

var views: Record<number, BrowserView> = {}; // map of {[parentWindow.id] => BrowserView}

// exported api
// =

export function setup(parentWindow: BrowserWindow) {
  var view = (views[parentWindow.id] = new BrowserView({
    webPreferences: {
      defaultEncoding: 'utf-8',
    },
  }));
  view.webContents.loadFile(path.join(__dirname, 'fg', 'overlay', 'index.html'));
}

export function destroy(parentWindow: BrowserWindow) {
  if (get(parentWindow)) {
    get(parentWindow).webContents.destroy();
    delete views[parentWindow.id];
  }
}

export function get(parentWindow: BrowserWindow) {
  return views[parentWindow.id];
}

export function reposition(parentWindow: BrowserWindow) {
  // noop
}

export function show(parentWindow: BrowserWindow) {
  var view = get(parentWindow);
  if (view) {
    parentWindow.addBrowserView(view);
  }
}

export function hide(parentWindow: BrowserWindow) {
  var view = get(parentWindow);
  if (view) {
    parentWindow.removeBrowserView(view);
  }
}

export function set(
  parentWindow: BrowserWindow,
  opts?: { bounds: Electron.Rectangle; [key: string]: any } | null
) {
  var view = get(parentWindow);
  if (view) {
    if (opts) {
      show(parentWindow);
      view.setBounds(opts.bounds);
      view.webContents.executeJavaScript(`set(${JSON.stringify(opts)}); undefined`);
    } else {
      hide(parentWindow);
      view.webContents.executeJavaScript(`set({}); undefined`);
    }
  }
}
// rpc api
// =

rpc.exportAPI('background-process-overlay', overlayRPCManifest, {
  async set(opts) {
    set(getParentWindow(this.sender), opts);
  },
});

// internal methods
// =

function getParentWindow(sender: WebContents) {
  var win = BrowserWindow.fromWebContents(sender);
  if (win) return win;
  throw new Error('Parent window not found');
}
