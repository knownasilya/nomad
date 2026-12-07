/**
 * Site Infos
 *
 * NOTES
 * - There can only ever be one Site Info view for a given browser window
 * - Site Info views are created with each browser window and then shown/hidden as needed
 * - When unfocused, the Site Info view is hidden (it's meant to act as a popup menu)
 * - A press anywhere else in the window hides it too (popup-close.mjs)
 */

import path from 'path';
import Events from 'events';
import { BrowserView, type BrowserWindow, type Rectangle } from 'electron';
import * as tabManager from '../tabs/manager';
import { watchOutsidePress, createReopenGuard } from './popup-close.mjs';

// globals
// =

const MARGIN_SIZE = 10;
var events = new Events();
// The site-info popup's view and what it keeps between shows.
type SiteInfoView = BrowserView & {
  currentBounds?: Rectangle | null;
  boundsOpt?: { left: number; top: number };
  isVisible?: boolean;
  stopOutsidePress?: (() => void) | null;
};
interface ShowOpts {
  bounds?: { left: number; top: number };
  params?: Record<string, any>;
}

var views: Record<number, SiteInfoView> = {}; // map of {[parentWindow.id] => BrowserView}
var reopenGuards: Record<number, ReturnType<typeof createReopenGuard>> = {}; // map of {[parentWindow.id] => createReopenGuard()}

// exported api
// =

export function setup(parentWindow: BrowserWindow) {
  var view = (views[parentWindow.id] = new BrowserView({
    webPreferences: {
      preload: path.join(__dirname, 'fg', 'webview-preload', 'index.build.js'),
      nodeIntegrationInSubFrames: true,
      contextIsolation: true,
      webviewTag: false,
      sandbox: true,
      defaultEncoding: 'utf-8',
      nodeIntegration: false,
      scrollBounce: true,
      navigateOnDragDrop: false,
    },
  }));
  view.webContents.on('console-message', (e) => {
    console.log('Site-Info window says:', e.message);
  });
  view.webContents.loadURL('nomad://site-info/');
}

export function destroy(parentWindow: BrowserWindow) {
  if (get(parentWindow)) {
    get(parentWindow).stopOutsidePress?.();
    get(parentWindow).webContents.destroy();
    delete views[parentWindow.id];
  }
}

export function get(parentWindow: BrowserWindow): SiteInfoView | undefined {
  return views[parentWindow.id];
}

export function reposition(parentWindow: BrowserWindow) {
  var view = get(parentWindow);
  if (view) {
    const setBounds = (b: Rectangle) => {
      // HACK workaround the lack of view.getBounds() -prf
      if (view.currentBounds) {
        b = view.currentBounds; // use existing bounds
      }
      view.currentBounds = b; // store new bounds
      view.setBounds(adjustBounds(b));
    };
    setBounds({
      x: view.boundsOpt ? view.boundsOpt.left : 170,
      y: (view.boundsOpt ? view.boundsOpt.top : 67) + 5,
      width: 420,
      height: 350,
    });
  }
}

export function resize(
  parentWindow: BrowserWindow,
  bounds: { width?: number; height?: number } = {}
) {
  var view = get(parentWindow);
  if (view && view.currentBounds) {
    view.currentBounds.width = bounds.width || view.currentBounds.width;
    view.currentBounds.height = bounds.height || view.currentBounds.height;
    view.setBounds(adjustBounds(view.currentBounds));
  }
}

export function toggle(parentWindow: BrowserWindow, opts?: ShowOpts) {
  var view = get(parentWindow);
  if (view) {
    if (view.isVisible) {
      return hide(parentWindow);
    } else if (guard(parentWindow).shouldIgnoreToggle('site-info')) {
      // the press on the site-info button already closed it; this is that press's click
      return;
    } else {
      return show(parentWindow, opts);
    }
  }
}

export async function show(parentWindow: BrowserWindow, opts?: ShowOpts) {
  var view = get(parentWindow);
  if (view) {
    view.boundsOpt = opts && opts.bounds;
    parentWindow.addBrowserView(view);
    reposition(parentWindow);
    view.isVisible = true;
    guard(parentWindow).clear();
    view.stopOutsidePress?.();
    view.stopOutsidePress = watchOutsidePress(parentWindow, view.webContents, () => {
      if (!view.isVisible) return;
      guard(parentWindow).closedByPress('site-info');
      hide(parentWindow);
    });

    var params = opts && opts.params ? opts.params : {};
    params.url = tabManager.getActive(parentWindow).url;
    await view.webContents.executeJavaScript(`init(${JSON.stringify(params)}); undefined`);
    view.webContents.focus();

    // await till hidden
    await new Promise((resolve) => {
      events.once('hide', resolve);
    });
  }
}

export function hide(parentWindow: BrowserWindow) {
  var view = get(parentWindow);
  if (view) {
    view.stopOutsidePress?.();
    view.stopOutsidePress = null;
    if (view.isVisible) {
      view.webContents.executeJavaScript(`reset(); undefined`);
    }
    parentWindow.removeBrowserView(view);
    view.currentBounds = null;
    view.isVisible = false;
    events.emit('hide');
  }
}

// internal methods
// =

function guard(parentWindow: BrowserWindow) {
  return (reopenGuards[parentWindow.id] = reopenGuards[parentWindow.id] || createReopenGuard());
}

/**
 * @description
 * Ajust the bounds for margin
 */
function adjustBounds(bounds: Rectangle): Rectangle {
  return {
    x: bounds.x - MARGIN_SIZE,
    y: bounds.y,
    width: bounds.width + MARGIN_SIZE * 2,
    height: bounds.height + MARGIN_SIZE,
  };
}
