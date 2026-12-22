/**
 * Modal
 *
 * NOTES
 * - Modal views are created as-needed, and desroyed when not in use
 * - Modal views are attached to individual BrowserView instances
 * - Modal views are shown and hidden based on whether its owning BrowserView is visible
 */

import path from 'path';
import {
  app,
  BrowserWindow,
  BrowserView,
  Menu,
  clipboard,
  type ContextMenuParams,
  type MenuItemConstructorOptions,
  type WebContents,
} from 'electron';
import * as rpc from 'pauls-electron-rpc';
import { ModalActiveError } from 'beaker-error-constants';
import * as tabManager from '../tabs/manager';
import type { Tab } from '../tabs/manager';
import modalsRPCManifest from '../../rpc-manifests/modals';
import { findWebContentsParentWindow, raiseBrowserView } from '../../lib/electron';
import * as filesystem from '../../filesystem/index';

// globals
// =

const MARGIN_SIZE = 16;
const SHADOW_EXTRA = 16; // extra height below content for box-shadow clearance
interface Size {
  width?: number;
  height?: number;
}
// A modal's view, with the modal it shows and the size it was last given. `keepOnNavigate` is a
// modal that stays open when its tab's page goes to a new address (the save password prompt, which
// a sign-in form's own navigation would otherwise close before the user can answer it).
type ModalView = BrowserView & { modalName?: string; currentBounds?: Size; keepOnNavigate?: boolean };
export interface ModalOptions {
  keepOnNavigate?: boolean;
}

var views: Record<string, ModalView> = {}; // map of {[tab.id] => BrowserView}

// exported api
// =

export function setup(parentWindow: BrowserWindow) {
  // listen for the basic auth login event
  app.on('login', async function (e, webContents, request, authInfo, cb) {
    e.preventDefault(); // default is to cancel the auth; prevent that
    var res = await create(webContents, 'basic-auth', authInfo);
    cb(res.username, res.password);
  });
}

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
      setBounds(views[tab.id], parentWindow);
    }
  }
}

export async function create(
  webContents: WebContents,
  modalName: string,
  params: Record<string, any> = {},
  opts: ModalOptions = {}
): Promise<any> {
  // find parent window
  var parentWindow = BrowserWindow.fromWebContents(webContents);
  var tab: Tab;
  if (!parentWindow) {
    // if there's no window, then a web page or "sub-window" created the prompt
    // use its containing window
    tab = tabManager.findTab(webContents);
    parentWindow = findWebContentsParentWindow(webContents);
    if (!tab) {
      // this can happen when the passed `webContents` is a shell-menu or similar sub-window
      tab = tabManager.getActive(parentWindow);
    }
  } else {
    // shell window created the prompt
    tab = tabManager.getActive(parentWindow);
    parentWindow = tab.browserWindow;
  }

  // make sure a prompt window doesnt already exist
  if (tab.id in views) {
    throw new ModalActiveError();
  }

  // wait for tab to be actives
  if (!tab.isActive) {
    await tab.awaitActive();
  }

  // create the view
  var view: ModalView = (views[tab.id] = new BrowserView({
    webPreferences: {
      defaultEncoding: 'utf-8',
      contextIsolation: false,
      preload: path.join(__dirname, 'fg', 'modals', 'index.build.js'),
    },
  }));
  view.modalName = modalName;
  view.keepOnNavigate = !!opts.keepOnNavigate;
  parentWindow.addBrowserView(view);
  setBounds(view, parentWindow);
  view.webContents.on('console-message', (e) => {
    console.log('Modals window says:', e.message);
  });
  view.webContents.loadURL('nomad://modals/');
  view.webContents.focus();

  // Propagate the calling tab's space to the modal so space-aware APIs work
  if (tab.spaceId) filesystem.registerWebContentsSpace(view.webContents.id, tab.spaceId);

  // run the modal flow
  var result;
  var err;
  try {
    result = await view.webContents.executeJavaScript(
      `runModal("${modalName}", ${JSON.stringify(params)})`
    );
  } catch (e) {
    err = e;
  }

  // destroy the window
  parentWindow.removeBrowserView(view);
  filesystem.unregisterWebContentsSpace(view.webContents.id);
  view.webContents.destroy();
  delete views[tab.id];

  // return/throw
  if (err) throw err;
  return result;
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
    var view = views[tab.id];
    if (tab.browserWindow) tab.browserWindow.removeBrowserView(view);
    view.webContents.destroy();
    delete views[tab.id];
  }
}

/** The tab's page went to a new address: close its modal unless it asked to stay. */
export function closeOnNavigate(tab: Tab) {
  if (tab.id in views && !views[tab.id].keepOnNavigate) close(tab);
}

export function handleContextMenu(
  webContents: WebContents,
  targetWindow: BrowserWindow,
  can: (flag: string) => boolean,
  props: ContextMenuParams
) {
  var menuItems: MenuItemConstructorOptions[] = [];
  if (props.linkURL) {
    menuItems.push({
      label: 'Open Link in New Tab',
      click: (item, win) =>
        tabManager.create(win as BrowserWindow, props.linkURL, {
          setActive: true,
          adjacentActive: true,
        }),
    });
    menuItems.push({
      label: 'Copy Link Address',
      click: () => clipboard.writeText(props.linkURL),
    });
  }
  if (props.mediaType == 'image') {
    menuItems.push({
      label: 'Copy Image',
      click: () => webContents.copyImageAt(props.x, props.y),
    });
    menuItems.push({
      label: 'Copy Image URL',
      click: () => clipboard.writeText(props.srcURL),
    });
    menuItems.push({
      label: 'Open Image in New Tab',
      click: (item, win) =>
        tabManager.create(win as BrowserWindow, props.srcURL, { adjacentActive: true }),
    });
  }
  if (props.isEditable) {
    menuItems.push({ label: 'Cut', role: 'cut', enabled: can('Cut') });
    menuItems.push({ label: 'Copy', role: 'copy', enabled: can('Copy') });
    menuItems.push({
      label: 'Paste',
      role: 'paste',
      enabled: props.editFlags.canPaste,
    });
  } else if (props.selectionText.trim().length > 0) {
    menuItems.push({ label: 'Copy', role: 'copy', enabled: can('Copy') });
  }
  if (menuItems.length === 0) return;

  var menuInstance = Menu.buildFromTemplate(menuItems);
  menuInstance.popup({ window: targetWindow });
}

// rpc api
// =

rpc.exportAPI('background-process-modals', modalsRPCManifest, {
  async createTab(url) {
    var win = findWebContentsParentWindow(this.sender);
    tabManager.create(win, url, { setActive: true, adjacentActive: true });
  },

  async resizeSelf(dimensions) {
    var view = Object.values(views).find((view) => view.webContents === this.sender);
    if (!view) return;
    var parentWindow = findWebContentsParentWindow(this.sender);
    setBounds(view, parentWindow, dimensions);
  },
});

// internal methods
// =

function getDefaultWidth(view: ModalView) {
  if (view.modalName === 'select-drive') return 600;
  if (view.modalName === 'select-file') return 800;
  if (view.modalName === 'select-contact') return 700;
  if (view.modalName === 'folder-sync') return 700;
  return 500;
}

function getDefaultHeight(view: ModalView) {
  if (view.modalName === 'select-file') return 460;
  if (view.modalName === 'select-contact') return 460;
  return 400;
}

function setBounds(view: ModalView, parentWindow: BrowserWindow, { width, height }: Size = {}) {
  var parentBounds = parentWindow.getContentBounds();
  // HACK workaround the lack of view.getBounds() -prf
  view.currentBounds = view.currentBounds || {
    width: undefined,
    height: undefined,
  };
  view.currentBounds.width = Math.min(
    width || view.currentBounds.width || getDefaultWidth(view),
    parentBounds.width - 20
  );
  view.currentBounds.height = Math.min(
    height || view.currentBounds.height || getDefaultHeight(view),
    parentBounds.height - 20
  );
  view.setBounds({
    x: Math.round(parentBounds.width / 2) - Math.round(view.currentBounds.width / 2) - MARGIN_SIZE, // centered
    y: 70,
    width: view.currentBounds.width + MARGIN_SIZE * 2,
    height: view.currentBounds.height + MARGIN_SIZE * 2 + SHADOW_EXTRA,
  });
}
