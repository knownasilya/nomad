import { app, BrowserWindow, ipcMain, webContents, dialog, nativeTheme } from 'electron';
import { defaultBrowsingSessionState, defaultWindowState } from './default-state';
import SessionWatcher, { getLastRecordedPositioning } from './session-watcher';
import jetpack from 'fs-jetpack';
import * as tabManager from './tabs/manager';
import {
  createGlobalKeybindingsHandler,
  createKeybindingProtectionsHandler,
  registerGlobalKeybinding,
} from './keybindings';
import path from 'path';
import * as openURL from '../open-url';
import * as permissions from './permissions';
import * as windowRecovery from './window-recovery';
import { planRestore } from '../../lib/session-restore';
import * as shellMenusSubwindow from './subwindows/shell-menus';
import * as locationBarSubwindow from './subwindows/location-bar';
import * as promptsSubwindow from './subwindows/prompts';
import * as permPromptSubwindow from './subwindows/perm-prompt';
import * as modalsSubwindow from './subwindows/modals';
import * as overlaySubwindow from './subwindows/overlay';
import * as siteInfoSubwindow from './subwindows/site-info';
import * as tabSwitcherSubwindow from './subwindows/tab-switcher';
import * as sidebarShelfSubwindow from './subwindows/sidebar-shelf';
import { findWebContentsParentWindow } from '../lib/electron';
import * as settingsDb from '../dbs/settings';
import { getEnvVar } from '../lib/env';
import { pick } from '../../lib/async';
import * as logLib from '../logger';
const logger = logLib.child({ category: 'browser' });

const IS_WIN = process.platform === 'win32';
const IS_LINUX = process.platform === 'linux';
const subwindows = {
  locationBar: locationBarSubwindow,
  menu: shellMenusSubwindow,
  prompts: promptsSubwindow,
  permPrompt: permPromptSubwindow,
  modals: modalsSubwindow,
  overlay: overlaySubwindow,
  siteInfo: siteInfoSubwindow,
  tabSwitcher: tabSwitcherSubwindow,
  sidebarShelf: sidebarShelfSubwindow,
};

// globals
// =

var userDataDir;
var numActiveWindows = 0;
var firstWindow = null;
var sessionWatcher = null;
var focusedDevtoolsHost;
var hasFirstWindowLoaded = false;
var isTabSwitcherActive = {}; // map of {[window.id] => Boolean}
var windowAddedSettings = {}; // map of {[window.id] => Object}
const BROWSING_SESSION_PATH = './shell-window-state.json';
export const ICON_PATH = path.join(
  __dirname,
  process.platform === 'win32' ? './assets/img/logo.ico' : './assets/img/logo.png'
);
export const PRELOAD_PATH = path.join(__dirname, 'fg', 'shell-window', 'index.build.js');

// exported methods
// =

export async function setup() {
  // config
  userDataDir = jetpack.cwd(app.getPath('userData'));
  // before any window: a window whose page process dies reloads it rather than staying white
  windowRecovery.setup();
  sessionWatcher = new SessionWatcher(userDataDir);
  var previousSessionState = getPreviousBrowsingSession();
  var isTestDriverActive = !!getEnvVar('NOMAD_TEST_DRIVER');
  var isOpenUrlEnvVar = !!getEnvVar('NOMAD_OPEN_URL');

  // When sidebar layout settings change from any settings page, push the
  // new values to all open windows immediately so no restart is required.
  const onSidebarSettingChanged = async () => {
    const [tabLayout, sidebarSide, sidebarWidth] = await Promise.all([
      settingsDb.get('tab_layout'),
      settingsDb.get('sidebar_side'),
      settingsDb.get('sidebar_width'),
    ]);
    for (const win of BrowserWindow.getAllWindows()) {
      updateAddedWindowSettings(win, {
        tabLayout: tabLayout || 'top-bar',
        sidebarSide: sidebarSide || 'left',
        sidebarWidth: Number(sidebarWidth) || 220,
      });
      tabManager.emitReplaceState(win);
      win.emit('resize');
    }
  };
  settingsDb.on('set:tab_layout', onSidebarSettingChanged);
  settingsDb.on('set:sidebar_side', onSidebarSettingChanged);
  settingsDb.on('set:sidebar_width', onSidebarSettingChanged);

  // set up app events
  app.on('activate', () => {
    // wait for ready (not waiting can trigger errors)
    if (app.isReady()) ensureOneWindowExists();
    else app.on('ready', ensureOneWindowExists);
  });
  ipcMain.on('new-window', () => createShellWindow());
  ipcMain.on('tab-switcher:commit', (e) => {
    // click-to-switch from the tab-switcher page: commit the selection immediately
    var win = tabSwitcherSubwindow.findParentWindow(e.sender);
    if (win && isTabSwitcherActive[win.id]) {
      isTabSwitcherActive[win.id] = false;
      tabSwitcherSubwindow.hide(win);
    }
  });
  app.on('custom-window-all-closed', async () => {
    if (process.platform !== 'darwin') {
      var runBackground = await settingsDb.get('run_background');
      if (runBackground != 1) {
        app.quit();
      }
    }
  });

  await tabManager.setup();

  app.on('custom-background-tabs-update', (backgroundTabs) => {
    sessionWatcher.updateBackgroundTabs(backgroundTabs);
  });

  app.on('custom-ready-to-show', () => {
    if (!previousSessionState.backgroundTabs) return;
    tabManager.initializeBackgroundFromSnapshot(previousSessionState);
  });

  app.on('before-quit', async (e) => {
    sessionWatcher.stopRecording();
    sessionWatcher.exit();
  });

  app.on('web-contents-created', async (e, wc) => {
    // await setup
    await new Promise<void>((resolve) => wc.once('did-start-loading', () => resolve()));

    // handle shell-window webcontents
    const window = BrowserWindow.fromWebContents(wc);
    if (window) {
      // attach global keybindings
      wc.on('before-input-event', globalTabSwitcherKeyHandler);
      wc.on('before-input-event', createGlobalKeybindingsHandler(window));
      return;
    }

    // handle tab webcontents
    var parentWindow = findWebContentsParentWindow(wc);
    if (!parentWindow) {
      parentWindow = tabManager.findContainingWindow(wc);
      if (!parentWindow) {
        return;
      }
    }

    // attach global keybindings
    wc.on('before-input-event', globalTabSwitcherKeyHandler);
    wc.on('before-input-event', createGlobalKeybindingsHandler(parentWindow));
    wc.on('before-input-event', createKeybindingProtectionsHandler(parentWindow));

    // HACK
    // add link-click handling to page devtools
    // (it would be much better to update Electron to support this, rather than overriding like this)
    // -prf
    wc.on('devtools-opened', () => {
      if (wc.devToolsWebContents) {
        wc.devToolsWebContents.executeJavaScript(
          'InspectorFrontendHost.openInNewTab = (url) => window.open(url); undefined'
        );
        // Electron dropped the 'new-window' event; a link opened from devtools goes to a new tab.
        wc.devToolsWebContents.setWindowOpenHandler(({ url }) => {
          if (url.startsWith('chrome-devtools://') || url.startsWith('devtools://')) {
            return { action: 'allow' };
          }
          tabManager.create(parentWindow, url, {
            setActive: true,
            adjacentActive: true,
          });
          return { action: 'deny' };
        });
      }
    });

    // track focused devtools host
    wc.on('devtools-focused', () => {
      focusedDevtoolsHost = wc;
    });
    wc.on('devtools-closed', unfocusDevtoolsHost);
    wc.on('destroyed', unfocusDevtoolsHost);
    function unfocusDevtoolsHost() {
      if (focusedDevtoolsHost === wc) {
        focusedDevtoolsHost = undefined;
      }
    }
  });

  // Always restore the previous session's tabs so they're preserved across both a hard quit and
  // closing every window before quitting (falls back to the last soft-closed window's tabs). On an
  // UNCLEAN exit (crash) we still ask first, in case a bad page caused the crash.
  // Windows that don't open stay reopenable (File > Reopen Closed Window), including every window
  // of a session the user chose not to restore after a crash (session-restore.ts).
  const prevWindows = (previousSessionState.windows || []).filter(Boolean);
  const prevClosed = (previousSessionState.closedWindows || []).filter(Boolean);
  const hasSession = prevWindows.length > 0 || prevClosed.length > 0;
  const restore =
    !isTestDriverActive &&
    !isOpenUrlEnvVar &&
    hasSession &&
    (previousSessionState.cleanExit || userWantsToRestoreSession());
  const plan = planRestore(previousSessionState, restore);
  sessionWatcher.keepClosedWindows(plan.closed);
  if (restore) {
    // restore old window(s)
    restoreBrowsingSession(plan.open);
  } else {
    let opts: ShellWindowState = {};
    const pos = prevWindows[0] || prevClosed[0];
    if (pos) {
      // use the last session's window position
      let { x, y, width, height } = pos;
      opts.x = x;
      opts.y = y;
      opts.width = width;
      opts.height = height;
    }
    if (isOpenUrlEnvVar) {
      // use the env var if specified
      opts.pages = [getEnvVar('NOMAD_OPEN_URL')];
    }
    // create new window
    createShellWindow(opts);
  }
}

export interface ShellWindowState {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  pages?: string[];
  [key: string]: any;
}

export function createShellWindow(
  windowState?: ShellWindowState,
  createOpts: { dontInitPages?: boolean } = { dontInitPages: false }
): BrowserWindow | undefined {
  if (!sessionWatcher) {
    logger.error('Attempted to create a shell window prior to setup', {
      stack: new Error().stack,
    });
    return;
  }
  // create window
  let state = ensureVisibleOnSomeDisplay(
    Object.assign({}, defaultWindowState(), lastWindowPositioning(), windowState)
  );
  var { x, y, width, height, minWidth, minHeight } = state;
  var frameSettings: Electron.BrowserWindowConstructorOptions = {
    titleBarStyle: 'hidden',
    trafficLightPosition: { x: 12, y: 11 },
    frame: IS_LINUX || IS_WIN,
    title: undefined,
  };
  var win = new BrowserWindow(
    Object.assign(
      {
        autoHideMenuBar: false,
        fullscreenable: true,
        alwaysOnTop: state.isAlwaysOnTop,
        x,
        y,
        width,
        height,
        minWidth,
        minHeight,
        backgroundColor: '#fff',
        webPreferences: {
          preload: PRELOAD_PATH,
          defaultEncoding: 'utf-8',
          nodeIntegration: false,
          contextIsolation: false,
          webviewTag: false,
          sandbox: false,
          webSecurity: false, // disable same-origin-policy in the shell window, webviews have it restored
          // enableRemoteModule: false, TODO would prefer this were true, but shell window needs this to get the webviews' webContents IDs -prf
          allowRunningInsecureContent: false,
        },
        icon: ICON_PATH,
        show: false, // will show when ready
      },
      frameSettings
    )
  );
  // pauls-electron-rpc adds a did-navigate listener per concurrent RPC call;
  // during shell-window startup many calls fire simultaneously so raise the limit.
  win.webContents.setMaxListeners(50);
  win.once('ready-to-show', () => {
    win.show();
    if (!hasFirstWindowLoaded) {
      hasFirstWindowLoaded = true;
      app.emit('custom-ready-to-show');
    }
  });
  for (let k in subwindows) {
    subwindows[k].setup(win);
  }
  // the tab-switcher steals keyboard focus when clicked, and before-input-event only fires
  // on the focused webContents — without this, the Ctrl keyup that dismisses the switcher
  // is never seen and the overlay gets stuck on top of the window
  tabSwitcherSubwindow.get(win).webContents.on('before-input-event', globalTabSwitcherKeyHandler);
  win.loadURL('nomad://shell-window');
  sessionWatcher.watchWindow(win, state);

  numActiveWindows++;
  if (numActiveWindows === 1) {
    firstWindow = win.webContents.id;
  }

  ipcMain.on('shell-window:ready', handlePagesReady);
  win.on('close', () => {
    ipcMain.removeListener('shell-window:ready', handlePagesReady);
    for (let k in subwindows) {
      subwindows[k].destroy(win);
    }
    tabManager.destroyAll(win);
  });

  async function handlePagesReady({ sender }) {
    if (!win || win.isDestroyed()) return;

    if (sender === win.webContents) {
      if (win.webContents.id === firstWindow) {
        // if this is the first window opened (since app start or since all windows closing)
        // NOTE this is legacy compat- the pins are now stored in the session state
        tabManager.loadPins(win);
      }
      // Load sidebar settings before any tab bounds are computed so BrowserViews
      // are placed correctly from the first paint rather than jumping on first toggle.
      await initSidebarSettings(win, settingsDb);
      if (!createOpts.dontInitPages) {
        if (tabManager.getAll(win).length === 0) {
          // Only initialize from snapshot on first load; on shell-window reload
          // tabs already exist in the main process, so skip to avoid resetting groups.
          tabManager.initializeWindowFromSnapshot(win, state);
        }
        if (tabManager.getAll(win).length === 0) {
          tabManager.create(win); // create default new tab
        }
      }
      if (state.isShellInterfaceHidden) {
        setShellInterfaceHidden(win, true);
      }
      if (state.isSidebarHidden) {
        setSidebarHidden(win, true);
      }
      tabManager.emitReplaceState(win);
      // a link that came in while the window loaded goes in after its tabs are restored
      openURL.windowReady(win);
      win.emit('custom-pages-ready');

      // DISABLED
      // not sure whether we'll need this
      // -prf
      // run setup modal
      // let isTestDriverActive = !!getEnvVar('NOMAD_TEST_DRIVER')
      // let hasDoneSetup = Number(await sitedataDb.get('nomad://shell-window', 'has_done_setup')) === 1
      // if (!!getEnvVar('NOMAD_RUN_SETUP_FLOW')) {
      //   hasDoneSetup = false
      // }
      // if (!isTestDriverActive && !hasDoneSetup) {
      //   subwindows.modals.create(win.webContents, 'setup')
      //   await sitedataDb.set('nomad://shell-window', 'has_done_setup', 1)
      // }
    }
  }

  // register shortcuts
  registerGlobalKeybinding(win, 'CmdOrCtrl+[', onGoBack);
  registerGlobalKeybinding(win, 'CmdOrCtrl+]', onGoForward);
  registerGlobalKeybinding(win, 'Alt+D', onFocusLocation);
  registerGlobalKeybinding(win, 'F5', onReload);
  registerGlobalKeybinding(win, 'F6', onFocusLocation);
  // Toggle between this window's last two Spaces (the Spaces menu has Ctrl/Cmd+1–9 for picking one)
  registerGlobalKeybinding(win, 'CmdOrCtrl+Shift+S', () => tabManager.toggleLastSpace(win));
  if (process.platform === 'darwin') {
    // Chrome's and Arc's previous / next tab on macOS (the menu has Alt+Cmd+Left / Right)
    registerGlobalKeybinding(win, 'Cmd+Shift+[', () => tabManager.changeActiveBy(win, -1));
    registerGlobalKeybinding(win, 'Cmd+Shift+]', () => tabManager.changeActiveBy(win, 1));
  }

  // register event handlers
  // win.on('scroll-touch-begin', sendScrollTouchBegin) // TODO readd?
  // win.on('scroll-touch-end', sendToWebContents('scroll-touch-end')) // TODO readd?
  win.on('focus', (e) => {
    // sendToWebContents('focus')(e) TODO readd?
    var active = tabManager.getActive(win);
    if (active) active.focus();
  });
  win.on('blur', () => {
    // if focus leaves the window while the tab-switcher is open, the Ctrl keyup that
    // dismisses it will never arrive — cancel it (without committing a tab switch)
    if (isTabSwitcherActive[win.id]) {
      isTabSwitcherActive[win.id] = false;
      tabSwitcherSubwindow.hide(win, { commit: false });
    }
  });
  win.on('app-command', (e, cmd) => {
    onAppCommand(win, e, cmd);
  });
  win.on('enter-full-screen', () => {
    // update UI
    tabManager.emitReplaceState(win);

    // TODO
    // registerGlobalKeybinding(win, 'Esc', onEscape(win))
    // sendToWebContents('enter-full-screen')(e)
  });
  win.on('leave-full-screen', () => {
    // update UI
    tabManager.emitReplaceState(win);
    // The window left fullscreen (the green button, View > Toggle Full Screen) while a page was
    // fullscreen in it: the page leaves too, or it would cover the window with no way out.
    tabManager.getActive(win)?.pageFullscreenPane?.exitPageFullscreen();

    // TODO
    // unregisterGlobalKeybinding(win, 'Esc')
    // sendToWebContents('leave-full-screen')(e)
  });
  function onMaxChange() {
    tabManager.resize(win);
    // on ubuntu, the maximize/unmaximize animations require multiple resizings
    setTimeout(() => tabManager.resize(win), 250);
    setTimeout(() => tabManager.resize(win), 500);
  }
  win.on('maximize', onMaxChange);
  win.on('unmaximize', onMaxChange);
  win.on('resize', () => {
    tabManager.resize(win);
    for (let k in subwindows) {
      subwindows[k].reposition(win);
    }
  });
  win.on('move', () => {
    for (let k in subwindows) {
      subwindows[k].reposition(win);
    }
  });
  win.on('close', onClose(win));

  return win;
}

export function restoreLastShellWindow() {
  // nothing to reopen: don't open an empty window
  if (!hasClosedWindow()) return;
  return createShellWindow(sessionWatcher.popLastClosedWindow());
}

/** Is there a closed window whose tabs Reopen Closed Window (or the tray's Restore) brings back? */
export function hasClosedWindow(): boolean {
  return Boolean(sessionWatcher?.hasClosedWindow());
}

export function getActiveWindow() {
  // try to pull the `focus`ed window; if there isnt one, fallback to the last created
  var win = BrowserWindow.getFocusedWindow();
  if (!win || win.webContents.getURL() !== 'nomad://shell-window/') {
    win = BrowserWindow.getAllWindows()
      .filter((win) => win.webContents.getURL() === 'nomad://shell-window/')
      .pop();
  }
  return win;
}

export function getFocusedDevToolsHost() {
  // check first if it's the shell window's devtools
  let win = BrowserWindow.getAllWindows().find((w) => w.webContents.isDevToolsFocused());
  if (win) return win.webContents;
  // fallback to our manually tracked devtools host
  return focusedDevtoolsHost;
}

export async function getFocusedWebContents(win) {
  win = win || getActiveWindow();
  var id = await win.webContents.executeJavaScript(`
    (function () {
      var webview = document.querySelector('webview:not(.hidden)')
      return webview && webview.getWebContents().id
    })()
  `);
  if (id) {
    return webContents.fromId(id);
  }
}

export function getAddedWindowSettings(win) {
  if (!win || !win.id) return {};
  return windowAddedSettings[win.id] || {};
}

export function updateAddedWindowSettings(win, settings) {
  windowAddedSettings[win.id] = Object.assign(getAddedWindowSettings(win), settings);
}

export function ensureOneWindowExists() {
  if (numActiveWindows === 0) {
    // Reopening after every window was closed (e.g. clicking the macOS dock icon): bring back the
    // last closed window's tabs rather than a blank window, so a soft close never loses them.
    createShellWindow(sessionWatcher?.popLastClosedWindow());
  }
}

export function toggleShellInterface(win) {
  setShellInterfaceHidden(win, !getAddedWindowSettings(win).isShellInterfaceHidden);
}

export function setShellInterfaceHidden(win, isShellInterfaceHidden) {
  updateAddedWindowSettings(win, { isShellInterfaceHidden });
  if (win.setWindowButtonVisibility) {
    win.setWindowButtonVisibility(!isShellInterfaceHidden);
  }
  sessionWatcher.updateState(win, { isShellInterfaceHidden });
  tabManager.emitReplaceState(win);
  win.emit('resize');
}

export function toggleSidebarHidden(win) {
  setSidebarHidden(win, !getAddedWindowSettings(win).isSidebarHidden);
}

export function setSidebarHidden(win, isSidebarHidden) {
  updateAddedWindowSettings(win, { isSidebarHidden });
  sessionWatcher.updateState(win, { isSidebarHidden });
  tabManager.emitReplaceState(win);
  win.emit('resize');
}

export function setSidebarWidth(win, width) {
  updateAddedWindowSettings(win, { sidebarWidth: width });
  tabManager.emitReplaceState(win);
  win.emit('resize');
}

export function toggleSidebarCollapsed(win) {
  const current = getAddedWindowSettings(win).sidebarCollapsed || false;
  updateAddedWindowSettings(win, { sidebarCollapsed: !current });
  tabManager.emitReplaceState(win);
  win.emit('resize');
}

// The AI sidebar (right-docked, toggled from the URL bar) belongs to the window, like the tab
// sidebar above: its width, and whether it's open. Its assistant isn't tied to a tab (ADR-0021),
// so it stays open when the user changes tabs.
export function setAiSidebarWidth(win, width) {
  updateAddedWindowSettings(win, { aiSidebarWidth: width });
  tabManager.emitReplaceState(win);
  win.emit('resize');
}

export function toggleAiSidebarOpen(win) {
  const current = getAddedWindowSettings(win).aiSidebarOpen || false;
  updateAddedWindowSettings(win, { aiSidebarOpen: !current });
  tabManager.emitReplaceState(win);
  win.emit('resize');
}

export function setAiSidebarOpen(win, open) {
  if (!!getAddedWindowSettings(win).aiSidebarOpen === !!open) return;
  updateAddedWindowSettings(win, { aiSidebarOpen: !!open });
  tabManager.emitReplaceState(win);
  win.emit('resize');
}

export async function initSidebarSettings(win, settingsDb) {
  const [tabLayout, sidebarSide, sidebarWidth, aiSidebarWidth] = await Promise.all([
    settingsDb.get('tab_layout'),
    settingsDb.get('sidebar_side'),
    settingsDb.get('sidebar_width'),
    settingsDb.get('ai_sidebar_width'),
  ]);
  updateAddedWindowSettings(win, {
    tabLayout: tabLayout || 'top-bar',
    sidebarSide: sidebarSide || 'left',
    sidebarWidth: Number(sidebarWidth) || 220,
    aiSidebarWidth: Number(aiSidebarWidth) || 380,
    aiSidebarOpen: false,
    sidebarCollapsed: false,
  });
}

// internal methods
// =

function windowWithinBounds(windowState, bounds) {
  return (
    windowState.x >= bounds.x &&
    windowState.y >= bounds.y &&
    windowState.x + windowState.width <= bounds.x + bounds.width &&
    windowState.y + windowState.height <= bounds.y + bounds.height
  );
}

function userWantsToRestoreSession() {
  let answer = dialog.showMessageBoxSync({
    type: 'question',
    message: 'Sorry! It looks like Nomad did not exit properly',
    detail: 'Would you like to restore your previous browsing session?',
    buttons: ['Restore Session', 'Start New Session'],
    defaultId: 0,
    icon: ICON_PATH,
  });
  return answer === 0;
}

function restoreBrowsingSession(windows) {
  if (windows.length) {
    for (let windowState of windows) {
      createShellWindow(windowState);
    }
  } else {
    createShellWindow();
  }
}

function getPreviousBrowsingSession() {
  var restoredState = {};
  try {
    restoredState = userDataDir.read(BROWSING_SESSION_PATH, 'json');
  } catch (err) {
    // For some reason json can't be read (might be corrupted).
    // No worries, we have defaults.
    console.error('Failed to read previous browsing session state', err);
  }
  return Object.assign({}, defaultBrowsingSessionState(), restoredState);
}

function lastWindowPositioning() {
  var activeWin = getActiveWindow();
  if (activeWin) {
    return activeWin.getBounds();
  }
  return getLastRecordedPositioning();
}

function ensureVisibleOnSomeDisplay(windowState) {
  // HACK
  // for some reason, electron.screen comes back null sometimes
  // not sure why, shouldn't be happening
  // check for existence for now, see #690
  // -prf
  const screen = getScreenAPI();
  var visible =
    screen &&
    screen.getAllDisplays().some((display) => windowWithinBounds(windowState, display.bounds));
  if (!visible) {
    // Window is partially or fully not visible now.
    // Reset it to safe defaults.
    return Object.assign(
      {},
      windowState,
      pick(defaultWindowState(), ['x', 'y', 'width', 'height', 'minWidth', 'minHeight'])
    );
  }
  return windowState;
}

// shortcut event handlers
// =

function onClose(win) {
  return (e) => {
    numActiveWindows--;
    if (numActiveWindows === 0) {
      // emit a custom 'window-all-closed'
      // we need to do this because we have hidden windows running additional behaviors
      app.emit('custom-window-all-closed');
    }

    // deny any outstanding permission requests
    permissions.denyAllRequests(win);
  };
}

function onGoBack() {
  var win = BrowserWindow.getFocusedWindow();
  tabManager.getActive(win).webContents.navigationHistory.goBack();
}

function onGoForward() {
  var win = BrowserWindow.getFocusedWindow();
  tabManager.getActive(win).webContents.navigationHistory.goForward();
}

function onReload() {
  var win = BrowserWindow.getFocusedWindow();
  tabManager.getActive(win).webContents.reload();
}

function onFocusLocation() {
  var win = BrowserWindow.getFocusedWindow();
  win.webContents.send('command', 'focus-location');
}

function onAppCommand(win, e, cmd) {
  // handles App Command events (Windows)
  // see https://electronjs.org/docs/all#event-app-command-windows
  // A page in fullscreen (a game) keeps the mouse's back and forward buttons (app/lib/mouse-nav.ts).
  if (tabManager.getActive(win)?.pageFullscreenPane) return;
  switch (cmd) {
    case 'browser-backward':
      tabManager.getActive(win).webContents.navigationHistory.goBack();
      break;
    case 'browser-forward':
      tabManager.getActive(win).webContents.navigationHistory.goForward();
      break;
    default:
      break;
  }
}

function onEscape(win) {
  return () => win.webContents.send('window-event', 'leave-page-full-screen');
}

// tab switcher input handling
// =

function globalTabSwitcherKeyHandler(e, input) {
  var win = getActiveWindow();

  if (input.type === 'keyDown' && input.key === 'Tab' && input.control) {
    if (!isTabSwitcherActive[win.id]) {
      isTabSwitcherActive[win.id] = true;
      tabSwitcherSubwindow.show(win, { backwards: input.shift });
    } else {
      if (input.shift) {
        tabSwitcherSubwindow.moveSelection(win, -1);
      } else {
        tabSwitcherSubwindow.moveSelection(win, 1);
      }
    }
  } else if (isTabSwitcherActive[win.id] && input.type === 'keyDown' && input.key === 'Escape') {
    // Esc while Ctrl is still held: close the switcher and stay on this tab
    e.preventDefault();
    isTabSwitcherActive[win.id] = false;
    tabSwitcherSubwindow.hide(win, { commit: false });
  } else if (isTabSwitcherActive[win.id] && input.type === 'keyUp' && input.key === 'Control') {
    isTabSwitcherActive[win.id] = false;
    tabSwitcherSubwindow.hide(win);
  }
}

// helpers
// =

function getScreenAPI() {
  return require('electron').screen;
}
