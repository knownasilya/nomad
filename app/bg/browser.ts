import {
  app,
  dialog,
  BrowserWindow,
  webContents,
  ipcMain,
  shell,
  Menu,
  screen,
  nativeImage,
  autoUpdater as nativeUpdater,
} from 'electron';
import { autoUpdater } from 'electron-updater';
import os from 'os';
import path from 'path';
import fs from 'fs';
import jetpack from 'fs-jetpack';
import ICO from 'icojs';
import toIco from 'to-ico';
import emitStream from 'emit-stream';
import EventEmitter from 'events';
import LRU from 'lru';
import AutoLaunch from 'auto-launch';
const exec = require('util').promisify(require('child_process').exec);
import * as logLib from './logger';
import * as adblocker from './adblocker';
import * as settingsDb from './dbs/settings';
import * as spacesDb from './dbs/spaces';
import { open as openUrl } from './open-url';
import * as windows from './ui/windows';
import {
  createMenuItem as createContextMenuItem,
  shouldShowMenuItem as shouldShowContextMenuItem,
} from './ui/context-menu';
import * as tabManager from './ui/tabs/manager';
import * as personas from './ui/personas';
import * as terminal from './ui/terminal';
import { updateSetupState } from './ui/setup-flow';
import * as modals from './ui/subwindows/modals';
import * as siteInfo from './ui/subwindows/site-info';
import { findWebContentsParentWindow, spawnAndExecuteJs } from './lib/electron';
import * as hyperDaemon from './hyper/daemon';
import * as aiAwake from './ai/awake';
import * as crawlerHost from './hyper/crawler-host';
import * as bookmarks from './filesystem/bookmarks';
import { getDriveIdentFull, isRootUrl } from './filesystem/index';
import { isSameOrigin } from '../lib/urls';
import * as wcTrust from './wc-trust';
import * as sessionRequests from './session-requests';

const logger = logLib.child({ category: 'browser' });

// constants
// =

const IS_FROM_SOURCE =
  process.defaultApp || /node_modules[\\/]electron[\\/]/.test(process.execPath);
const IS_LINUX = !/^win/.test(process.platform) && process.platform !== 'darwin';
const DOT_DESKTOP_FILENAME = 'appimagekit-nomad.desktop';
const isBrowserUpdatesSupported = !(IS_LINUX || IS_FROM_SOURCE); // linux is temporarily not supported

// how long between scheduled auto updates?
const SCHEDULED_AUTO_UPDATE_DELAY = 24 * 60 * 60 * 1e3; // once a day

// possible updater states
const UPDATER_STATUS_IDLE = 'idle';
const UPDATER_STATUS_CHECKING = 'checking';
const UPDATER_STATUS_DOWNLOADING = 'downloading';
const UPDATER_STATUS_DOWNLOADED = 'downloaded';

// On macOS electron-updater says 'update-downloaded' as soon as it has the zip, before Squirrel.Mac
// has fetched, checked and unpacked it. Only then can quitAndInstall() restart into it: a click on
// "Restart to update" before that just waits, and if Squirrel then fails nothing restarts at all. So
// on macOS the update counts as downloaded when Squirrel says so (onSquirrelReady), and a Squirrel
// that hasn't answered after this long counts as an error, so the next check can try again.
const IS_MAC = process.platform === 'darwin';
const SQUIRREL_READY_TIMEOUT = 10 * 60 * 1e3;

// globals
// =

// dont automatically check for updates (need to respect user preference)
autoUpdater.autoDownload = false;

// what's the updater doing?
var updaterState = UPDATER_STATUS_IDLE;
var updaterError = undefined; // has there been an error?
var updaterVersion = undefined; // the version being downloaded, or downloaded
var squirrelTimer = undefined; // macOS: waiting for Squirrel.Mac to stage the download

// content-type tracker
var resourceContentTypes = new LRU(100); // URL -> Content-Type

// certificate tracker
var originCerts = new LRU(100); // hostname -> {issuerName, subjectName, validExpiry}

// cert bypass: persistent (from settings) and transient (current load only)
var certPersistentExceptions = new Set(); // Set<hostname>
var certOnceExceptions = new Set(); // Set<hostname>, cleared after each load

// events emitted to rpc clients
var browserEvents = new EventEmitter();

process.on('unhandledRejection', (reason: any, p) => {
  console.error('Unhandled Rejection at: Promise', p, 'reason:', reason, reason.stack);
  logger.error(
    `Unhandled Rejection at: Promise ${p.toString()} reason: ${reason.toString()} ${reason.stack}`
  );
});
process.on('uncaughtException', (err) => {
  console.error('Uncaught exception:', err);
  logger.error(`Uncaught exception: ${err.toString()}`);
});

// exported methods
// =

export async function setup() {
  wcTrust.setup();

  // setup auto-updater
  if (isBrowserUpdatesSupported) {
    try {
      autoUpdater.setFeedURL(getAutoUpdaterFeedSettings());
      autoUpdater.on('update-available', onUpdateAvailable);
      autoUpdater.on('update-not-available', onUpdateNotAvailable);
      autoUpdater.on('update-downloaded', onUpdateDownloaded);
      autoUpdater.on('error', onUpdateError);
      if (IS_MAC) {
        nativeUpdater.on('update-downloaded', onSquirrelReady);
        nativeUpdater.on('before-quit-for-update', () => {
          logger.info('[AUTO-UPDATE] Closing windows to install the update and restart.');
        });
      }
    } catch (e) {
      logger.error(`Auto-updater error: ${e.toString()}`);
    }
    setTimeout(scheduledAutoUpdate, 15e3); // wait 15s for first run
  }

  // wire up events
  app.on('web-contents-created', onWebContentsCreated);

  // window.prompt handling
  //  - we have use ipc directly instead of using rpc, because we need custom
  //    response-lifecycle management in the main thread
  ipcMain.on('page-prompt-dialog', async (e, message, def) => {
    var wc = e.sender;
    var res = await modals
      .create(e.sender, 'prompt', { message, default: def })
      .catch((e) => false);
    wc.focus();
    e.returnValue = res && res.value ? res.value : false;
  });

  // HACK
  // Electron has an issue where browserviews fail to calculate click regions after a resize
  // https://github.com/electron/electron/issues/14038
  // we can solve this by forcing a recalculation after every resize
  // -prf
  ipcMain.on('resize-hackfix', (e, message) => {
    var win = findWebContentsParentWindow(e.sender);
    if (win) {
      win.webContents.executeJavaScript(
        `if (window.forceUpdateDragRegions) { window.forceUpdateDragRegions() }; undefined`
      );
    }
  });

  // request blocking for security purposes, the ad blocker, and response/cert tracking, in every
  // Space's session (not only Personal's default session)
  sessionRequests.setup({ onBeforeRequest, onCompleted, verifyCertificate });

  // Global cert-error override: fires for ALL webContents/sessions regardless of partition, so
  // the user's exceptions hold in every Space.
  app.on('certificate-error', (event, wc, url, error, certificate, callback) => {
    try {
      const hostname = new URL(url).hostname.toLowerCase().trim();
      if (certPersistentExceptions.has(hostname) || certOnceExceptions.has(hostname)) {
        event.preventDefault();
        callback(true);
        return;
      }
    } catch (_) {}
    callback(false);
  });

  // Load persistent cert exceptions
  const storedExceptions = await settingsDb.get('cert_exceptions');
  if (Array.isArray(storedExceptions)) {
    for (const h of storedExceptions) certPersistentExceptions.add(h);
  }
  settingsDb.on('set:cert_exceptions', (val) => {
    // settings.js JSON-encodes the value before emitting, so we may receive a string
    let list = val;
    if (typeof list === 'string') {
      try {
        list = JSON.parse(list);
      } catch (e) {
        return;
      }
    }
    certPersistentExceptions.clear();
    if (Array.isArray(list)) {
      for (const h of list) certPersistentExceptions.add(h);
    }
  });

  // Ensure run on startup is set correctly
  const runOnStartup = getSetting('launch_on_startup');
  await setRunOnStartup(runOnStartup);
}

export const WEBAPI = {
  createEventsStream,
  getInfo,
  getDaemonStatus,
  getDaemonNetworkStatus,
  getAiKeepAwakeStatus,
  // nomad://search: where the built-in crawler serves its search API (bg/hyper/crawler-host.js).
  getCrawlerEndpoint: () => crawlerHost.getEndpoint(),
  checkForUpdates,
  restartBrowser,
  setRunOnStartup,

  async getSetting(key) {
    return settingsDb.getForSpace(senderSpaceId(this.sender), key);
  },
  async getSettings() {
    return settingsDb.getAllForSpace(senderSpaceId(this.sender));
  },
  async setSetting(key, value) {
    return settingsDb.setForSpace(senderSpaceId(this.sender), key, value);
  },
  async getSpaces() {
    const spaces = await spacesDb.list();
    return spaces.map((s) => ({ id: s.id, name: s.name, icon: s.icon, color: s.color }));
  },
  // The Space the calling tab is in, for My Library's Space page (#295): its name and color,
  // whether it is shared and the user's role there, and its Persona.
  async getCurrentSpace() {
    const id = senderSpaceId(this.sender) || 1;
    const space = (await tabManager.listSpacesWithShare()).find((s) => s.id === id);
    if (!space) return null;
    const st = personas.state();
    const sp = st.spaces.find((x) => x.id === id);
    return {
      id: space.id,
      name: space.name,
      color: space.color,
      personal: space.id === 1,
      shared: !!space.shared,
      role: space.role || null,
      personaId: sp?.personaId || null,
      resolvedPersonaId: sp?.resolvedId || null,
      defaultPersonaId: st.defaultId || null,
      personas: st.personas.map((p) => ({ id: p.id, label: p.label, title: p.title, state: p.state })),
    };
  },
  // Rename or recolor that Space, or set its Persona (null: the default). Only My Library.
  async updateCurrentSpace(opts: { name?: string; color?: string; personaId?: string | null } = {}) {
    if (!/^nomad:\/\/library\//.test(this.sender.getURL())) throw new Error('Only My Library can change the Space');
    const id = senderSpaceId(this.sender) || 1;
    if (opts.name !== undefined || opts.color !== undefined) {
      await tabManager.updateSpace(id, { name: opts.name, color: opts.color });
    }
    if (opts.personaId !== undefined) await personas.setSpacePersona(id, opts.personaId || null);
    return true;
  },
  updateAdblocker,
  updateSetupState,
  migrate08to09,
  setStartPageBackgroundImage,

  getDefaultProtocolSettings,
  setAsDefaultProtocolClient,
  removeAsDefaultProtocolClient,

  fetchBody,
  downloadURL,

  getResourceContentType,
  getCertificate,

  async getCertExceptions() {
    return Array.from(certPersistentExceptions);
  },
  async addCertException(hostname) {
    hostname = String(hostname).toLowerCase().trim();
    certPersistentExceptions.add(hostname);
    const list = Array.from(certPersistentExceptions);
    await settingsDb.set('cert_exceptions', list);
    return list;
  },
  async removeCertException(hostname) {
    hostname = String(hostname).toLowerCase().trim();
    certPersistentExceptions.delete(hostname);
    const list = Array.from(certPersistentExceptions);
    await settingsDb.set('cert_exceptions', list);
    return list;
  },

  listBuiltinFavicons,
  getBuiltinFavicon,
  uploadFavicon,
  imageToIco,

  reconnectHyperdriveDaemon() {
    return hyperDaemon.setup();
  },

  executeShellWindowCommand,
  toggleSiteInfo,
  toggleLiveReloading,
  setWindowDimensions,
  setWindowDragModeEnabled,
  moveWindow,
  maximizeWindow,
  toggleWindowMaximized,
  minimizeWindow,
  closeWindow,
  resizeSiteInfo,
  refreshTabState,

  spawnAndExecuteJs,

  showOpenDialog,
  showContextMenu,
  async showModal(name, opts) {
    return modals.create(this.sender, name, opts);
  },
  newWindow,
  newPane,
  openTerminal,
  gotoUrl,
  getPageUrl,
  refreshPage,
  focusPage,
  executeJavaScriptInPage,
  injectCssInPage,
  uninjectCssInPage,
  openUrl: (url, opts) => {
    openUrl(url, opts);
  }, // dont return anything
  openFolder,
  doWebcontentsCmd,
  doTest,
  closeModal: () => {}, // DEPRECATED, probably safe to remove soon
};

export function addCertOnceException(hostname) {
  hostname = String(hostname).toLowerCase().trim();
  certOnceExceptions.add(hostname);
}

export function removeCertOnceException(hostname) {
  hostname = String(hostname).toLowerCase().trim();
  certOnceExceptions.delete(hostname);
}

export function isCertPersistentException(hostname) {
  return certPersistentExceptions.has(String(hostname).toLowerCase().trim());
}

export async function addCertPersistentException(hostname) {
  hostname = String(hostname).toLowerCase().trim();
  certPersistentExceptions.add(hostname);
  const list = Array.from(certPersistentExceptions);
  await settingsDb.set('cert_exceptions', list);
}

export function fetchBody(url) {
  return new Promise((resolve) => {
    var http = url.startsWith('https') ? require('https') : require('http');

    http.get(url, (res) => {
      var body = '';
      res.setEncoding('utf8');
      res.on('data', (data) => {
        body += data;
      });
      res.on('end', () => resolve(body));
    });
  });
}

export async function downloadURL(url) {
  this.sender.downloadURL(url);
}

export function getResourceContentType(url) {
  let i = url.indexOf('#');
  if (i !== -1) url = url.slice(0, i); // strip the fragment
  return resourceContentTypes.get(url);
}

export async function getCertificate(url) {
  try {
    let urlp = new URL(url);
    url = urlp.protocol + '//' + urlp.hostname + '/';
  } catch (e) {}
  var cert = originCerts.get(url);
  if (cert) {
    return Object.assign({ type: 'tls' }, cert);
  } else if (url.startsWith('nomad:')) {
    return { type: 'nomad' };
  } else if (url.startsWith('hyper://')) {
    let ident = await getDriveIdentFull(url);
    return { type: 'hyperdrive', ident };
  }
}

export async function listBuiltinFavicons({
  filter,
  offset,
  limit,
}: { filter?: string; offset?: number; limit?: number } = {}) {
  const re = filter ? new RegExp(filter, 'i') : null;

  // list files in assets/favicons and filter on the name
  var dir = jetpack.cwd(__dirname).cwd('assets/favicons');
  var items = (await dir.listAsync()).filter((filename) => {
    if (re && !re.test(filename)) {
      return false;
    }
    return filename.endsWith('.ico');
  });
  return items.slice(offset || 0, limit || Number.POSITIVE_INFINITY);
}

export async function getBuiltinFavicon(name) {
  var dir = jetpack.cwd(__dirname).cwd('assets/favicons');
  return dir.readAsync(name, 'buffer');
}

export async function uploadFavicon() {
  let favicon = dialog.showOpenDialogSync({
    title: 'Upload Favicon...',
    defaultPath: app.getPath('home'),
    buttonLabel: 'Upload Favicon',
    filters: [{ name: 'Images', extensions: ['png', 'ico', 'jpg'] }],
    properties: ['openFile'],
  });

  if (!favicon) return;

  let faviconBuffer = await jetpack.readAsync(favicon[0], 'buffer');
  let extension = path.extname(favicon[0]);

  if (extension === '.png') {
    return toIco(faviconBuffer, { resize: true });
  }
  if (extension === '.jpg') {
    let imageToPng = nativeImage.createFromBuffer(faviconBuffer).toPNG();
    return toIco(imageToPng, { resize: true });
  }
  if (extension === '.ico' && ICO.isICO(faviconBuffer)) {
    return faviconBuffer;
  }
}

export async function imageToIco(image) {
  // TODO expand on this function to be png/jpg to ico
  let imageToPng = nativeImage.createFromDataURL(image).toPNG();
  return toIco(imageToPng, { resize: true });
}

async function executeShellWindowCommand(...args) {
  var win = findWebContentsParentWindow(this.sender);
  if (!win) return;
  win.webContents.send('command', ...args);
}

async function toggleSiteInfo(override) {
  var win = findWebContentsParentWindow(this.sender);
  if (override === true) {
    siteInfo.show(win);
  } else if (override === false) {
    siteInfo.hide(win);
  } else {
    siteInfo.toggle(win);
  }
}

export async function toggleLiveReloading(enabled) {
  var win = findWebContentsParentWindow(this.sender);
  tabManager.getActive(win).toggleLiveReloading(enabled);
}

export async function setWindowDimensions({
  width,
  height,
}: { width?: number; height?: number } = {}) {
  var win = findWebContentsParentWindow(this.sender);
  var [currentWidth, currentHeight] = win.getSize();
  width = width || currentWidth;
  height = height || currentHeight;
  win.setSize(width, height);
}

var _windowDragInterval = undefined;
export async function setWindowDragModeEnabled(enabled) {
  var win = findWebContentsParentWindow(this.sender);
  if (enabled) {
    if (_windowDragInterval) return;

    // poll the mouse cursor every 15ms
    var lastPt = screen.getCursorScreenPoint();
    _windowDragInterval = setInterval(() => {
      var newPt = screen.getCursorScreenPoint();

      // if the mouse has moved, move the window accordingly
      var delta = { x: newPt.x - lastPt.x, y: newPt.y - lastPt.y };
      if (delta.x || delta.y) {
        var pos = win.getPosition();
        win.setPosition(pos[0] + delta.x, pos[1] + delta.y);
        lastPt = newPt;
      }

      // if the mouse has moved out of the window, stop
      var bounds = win.getBounds();
      if (
        newPt.x < bounds.x ||
        newPt.y < bounds.y ||
        newPt.x > bounds.x + bounds.width ||
        newPt.y > bounds.y + bounds.height
      ) {
        clearInterval(_windowDragInterval);
        _windowDragInterval = undefined;
      }
    }, 15);
  } else {
    // stop the poll
    if (!_windowDragInterval) return;
    clearInterval(_windowDragInterval);
    _windowDragInterval = undefined;
  }
}

export async function moveWindow(x, y) {
  var win = findWebContentsParentWindow(this.sender);
  var pos = win.getPosition();
  win.setPosition(pos[0] + x, pos[1] + y);
}

export async function maximizeWindow() {
  var win = findWebContentsParentWindow(this.sender);
  win.maximize();
}

async function toggleWindowMaximized() {
  var win = findWebContentsParentWindow(this.sender);
  if (win.isMaximized()) {
    win.unmaximize();
  } else {
    win.maximize();
  }
}

async function minimizeWindow() {
  var win = findWebContentsParentWindow(this.sender);
  win.minimize();
}

async function closeWindow() {
  var win = findWebContentsParentWindow(this.sender);
  win.close();
}

export function resizeSiteInfo(bounds) {
  var win = findWebContentsParentWindow(this.sender);
  if (!win) return;
  siteInfo.resize(win, bounds);
}

export async function refreshTabState() {
  var win = findWebContentsParentWindow(this.sender);
  if (!win) return;
  var tab = tabManager.getActive(win);
  if (!tab) return;
  await tab.refreshState();
}

export function setStartPageBackgroundImage(srcPath, appendCurrentDir) {
  if (appendCurrentDir) {
    srcPath = path.join(__dirname, `/${srcPath}`);
  }

  var destPath = path.join(app.getPath('userData'), 'start-background-image');

  return new Promise<void>((resolve) => {
    if (srcPath) {
      fs.readFile(srcPath, (_, data) => {
        fs.writeFile(destPath, data, () => resolve());
      });
    } else {
      fs.unlink(destPath, () => resolve());
    }
  });
}

// What each "default browser" switch in Settings covers. Web links are http AND https: registering
// http alone left every https link from another app opening in the old browser.
const DEFAULT_PROTOCOL_GROUPS = {
  http: { schemes: ['http', 'https'], linuxTypes: ['text/html', 'application/xhtml+xml'] },
  hyper: { schemes: ['hyper'], linuxTypes: [] },
};

async function linuxDefaultFor(type) {
  // xdg-settings doesn't handle apps you can't `which`, so ask xdg-mime directly (beaker#915).
  // A type with no default makes exec reject: count it as not ours.
  const res = await exec(`xdg-mime query default "${type}"`).catch(() => '');
  return ((res && res.stdout) || '').toString().trim();
}

export async function getDefaultProtocolSettings() {
  const out = {};
  for (const [key, { schemes }] of Object.entries(DEFAULT_PROTOCOL_GROUPS)) {
    if (IS_LINUX) {
      const handlers = await Promise.all(
        schemes.map((s) => linuxDefaultFor(`x-scheme-handler/${s}`))
      );
      out[key] = handlers.every((h) => h === DOT_DESKTOP_FILENAME);
    } else {
      out[key] = schemes.every((s) => app.isDefaultProtocolClient(s));
    }
  }
  return out;
}

export async function setAsDefaultProtocolClient(protocol) {
  const group = DEFAULT_PROTOCOL_GROUPS[protocol] || { schemes: [protocol], linuxTypes: [] };
  if (IS_LINUX) {
    for (const s of group.schemes) {
      await exec(`xdg-mime default ${DOT_DESKTOP_FILENAME} "x-scheme-handler/${s}"`);
    }
    for (const t of group.linuxTypes) {
      await exec(`xdg-mime default ${DOT_DESKTOP_FILENAME} "${t}"`).catch(() => {});
    }
    return true;
  }
  // macOS asks the user once per scheme ("Do you want to change your default web browser?").
  return group.schemes.map((s) => app.setAsDefaultProtocolClient(s)).every(Boolean);
}

export function removeAsDefaultProtocolClient(protocol) {
  const group = DEFAULT_PROTOCOL_GROUPS[protocol] || { schemes: [protocol] };
  return Promise.resolve(
    group.schemes.map((s) => app.removeAsDefaultProtocolClient(s)).every(Boolean)
  );
}

export function getInfo() {
  return {
    version: app.getVersion(),
    electronVersion: process.versions.electron,
    chromiumVersion: process.versions.chrome,
    nodeVersion: process.versions.node,
    platform: os.platform(),
    updater: {
      isBrowserUpdatesSupported,
      error: updaterError,
      state: updaterState,
    },
    paths: {
      userData: app.getPath('userData'),
    },
    isDaemonActive: hyperDaemon.isActive(),
  };
}

export async function getDaemonStatus() {
  return hyperDaemon.getDaemonStatus();
}

// The AI page (nomad://ai/setup) surfaces this so a keep-awake hold that is paused (on battery) or inert (a Linux
// session with no inhibit backend) is visible, instead of looking like a broken phone.
export async function getAiKeepAwakeStatus() {
  return aiAwake.getStatus();
}

export async function getDaemonNetworkStatus() {
  const status = await hyperDaemon.getDaemonStatus();
  return [
    {
      key: 'all',
      peers: status.connections > 0 ? hyperDaemon.listPeerAddresses() || [] : [],
    },
  ];
}

export async function checkForUpdates(opts: { prerelease?: boolean } = {}) {
  // dont overlap
  if (updaterState != UPDATER_STATUS_IDLE) {
    return;
  }

  // update global state
  logger.info('[AUTO-UPDATE] Checking for a new version.');
  updaterError = undefined;
  setUpdaterState(UPDATER_STATUS_CHECKING);
  // Beta releases are GitHub prereleases. With allowPrerelease, electron-updater takes the newest
  // published release of either kind; without it, only GitHub's "latest" (never a prerelease).
  // Set on every check, so turning the setting off takes effect on the next one.
  const prerelease =
    !!opts.prerelease || +(await settingsDb.get('auto_update_prerelease').catch(() => 0)) === 1;
  if (prerelease) {
    logger.info('[AUTO-UPDATE] Including beta releases.');
  }
  autoUpdater.allowPrerelease = prerelease;
  autoUpdater.checkForUpdates();

  // results will be emitted
}

// For another of the user's Devices asking this one to update (remote-update.js): check, download,
// and resolve with { downloaded: true, version } once an update is ready to install, or
// { downloaded: false } when there is nothing newer. Rejects when the updater fails or this build
// can't update itself (Linux, or run from source). A check already going is waited for, not doubled.
export function downloadUpdateNow({ prerelease = false } = {}) {
  if (!isBrowserUpdatesSupported) {
    const err = new Error(
      IS_FROM_SOURCE
        ? 'This copy of Nomad runs from source, so it can’t update itself.'
        : 'Nomad can’t update itself on Linux yet.'
    );
    (err as Error & { code?: string }).code = 'unsupported';
    return Promise.reject(err);
  }
  if (updaterState == UPDATER_STATUS_DOWNLOADED) {
    return Promise.resolve({ downloaded: true, version: updaterVersion || null });
  }
  return new Promise((resolve, reject) => {
    const off = () => {
      browserEvents.removeListener('updater-downloaded', onDownloaded);
      browserEvents.removeListener('updater-not-available', onNone);
      browserEvents.removeListener('updater-error', onError);
    };
    const onDownloaded = ({ version }) => {
      off();
      resolve({ downloaded: true, version: version || null });
    };
    const onNone = () => {
      off();
      resolve({ downloaded: false, version: null });
    };
    const onError = (e) => {
      off();
      reject(new Error(e?.message || 'The updater failed'));
    };
    browserEvents.on('updater-downloaded', onDownloaded);
    browserEvents.on('updater-not-available', onNone);
    browserEvents.on('updater-error', onError);
    if (updaterState == UPDATER_STATUS_IDLE) {
      checkForUpdates({ prerelease }).catch(onError);
    }
  });
}

// Install a downloaded update and come back up, for an update asked for by another Device: silent,
// and relaunched afterwards on every platform (Squirrel.Mac always relaunches; NSIS needs both flags).
export function installUpdateAndRestart() {
  if (updaterState != UPDATER_STATUS_DOWNLOADED) return false;
  logger.info('[AUTO-UPDATE] Quitting and installing, asked for by another device.', {
    version: updaterVersion,
  });
  autoUpdater.quitAndInstall(true, true);
  return true;
}

export function onUpdaterState(fn) {
  browserEvents.on('updater-state-changed', fn);
}

export function offUpdaterState(fn) {
  browserEvents.removeListener('updater-state-changed', fn);
}

/**
 * The Space a setting call is for: the caller's tab's, or, for the shell window and the other
 * windows that aren't a tab, the active Space of the window it belongs to. Without the second, the
 * URL bar read the global table for a per-Space setting and searched with an engine the user had
 * removed in Settings.
 */
function senderSpaceId(sender: Electron.WebContents): number | undefined {
  const tab = tabManager.findTab(sender);
  if (tab) return tab.spaceId;
  const win = findWebContentsParentWindow(sender);
  if (!win || win.webContents.getURL() !== 'nomad://shell-window/') return undefined;
  return tabManager.getWindowActiveSpaceId(win);
}

export function restartBrowser() {
  if (updaterState == UPDATER_STATUS_DOWNLOADED) {
    // run the update installer
    logger.info('[AUTO-UPDATE] Quitting and installing.', { version: updaterVersion });
    autoUpdater.quitAndInstall();
  } else {
    logger.info('Restarting Nomad by restartBrowser()');
    // do a simple restart
    app.relaunch();
    setTimeout(() => app.exit(0), 1e3);
  }
}

export function getSetting(key) {
  return settingsDb.get(key);
}

export function getSettings() {
  return settingsDb.getAll();
}

export function setSetting(key, value) {
  return settingsDb.set(key, value);
}

export function updateAdblocker() {
  return adblocker.setup();
}

export async function migrate08to09() {
  await bookmarks.migrateBookmarksFromSqlite();
}

const SCROLLBAR_WIDTH = 16;
export async function capturePage(
  url: string,
  opts: { width?: number; height?: number; resizeTo?: Electron.ResizeOptions } = {}
) {
  var width = opts.width || 1024;
  var height = opts.height || 768;

  var win = new BrowserWindow({
    width: width + SCROLLBAR_WIDTH,
    height,
    show: false,
    webPreferences: {
      preload: 'file://' + path.join(app.getAppPath(), 'fg', 'webview-preload', 'index.build.js'),
      contextIsolation: true,
      webviewTag: false,
      sandbox: true,
      defaultEncoding: 'utf-8',
      nodeIntegration: false,
      navigateOnDragDrop: true,
    },
  });
  win.loadURL(url);

  // wait for load
  await new Promise<void>((resolve) => {
    win.webContents.on('did-finish-load', () => resolve());
  });
  await new Promise((r) => setTimeout(r, 200)); // give an extra 200ms for rendering

  // capture the page
  var image = await win.webContents.capturePage({ x: 0, y: 0, width, height });

  // resize if asked
  if (opts.resizeTo) {
    image = image.resize(opts.resizeTo);
  }

  return image;
}

// rpc methods
// =

function createEventsStream() {
  return emitStream(browserEvents);
}

async function showOpenDialog(opts: Electron.OpenDialogOptions = {}) {
  var wc = this.sender;
  var res = await dialog.showOpenDialog({
    title: opts.title,
    buttonLabel: opts.buttonLabel,
    filters: opts.filters,
    properties: opts.properties,
    defaultPath: opts.defaultPath,
  });
  wc.focus(); // return focus back to the the page
  return res.filePaths;
}

function showContextMenu(menuDefinition) {
  var webContents = this.sender;
  var tab = tabManager.findTab(webContents);
  return new Promise((resolve) => {
    var cursorPos = screen.getCursorScreenPoint();

    // add a click item to all menu items
    menuDefinition = massageItems(menuDefinition);
    function massageItems(items) {
      return items
        .map((item) => {
          if (item.id && item.id.startsWith('builtin:')) {
            let id = item.id.slice('builtin:'.length);
            let opts = { webContents, tab, x: cursorPos.x, y: cursorPos.y };
            if (shouldShowContextMenuItem(id, opts)) {
              return createContextMenuItem(id, opts);
            }
            return false;
          } else if (item.type === 'submenu' && Array.isArray(item.submenu)) {
            item.submenu = massageItems(item.submenu);
          } else if (item.type !== 'separator' && item.id) {
            item.click = clickHandler;
          }
          return item;
        })
        .filter(Boolean);
    }

    // track the selection
    var selection;
    function clickHandler(item) {
      selection = item.id;
    }

    // show the menu
    var win = findWebContentsParentWindow(this.sender);
    var menu = Menu.buildFromTemplate(menuDefinition);
    menu.popup({
      window: win,
      callback() {
        resolve(selection);
      },
    });
  });
}

async function newWindow(state = {}) {
  windows.createShellWindow(state);
}

async function newPane(url, opts: { replaceSameOrigin?: boolean; splitDir?: string } = {}) {
  var tab = tabManager.findTab(this.sender);
  var pane = tab && tab.findPane(this.sender);
  if (tab && pane) {
    if (opts.replaceSameOrigin) {
      let existingPane = tab.findPaneByOrigin(url);
      if (existingPane) {
        existingPane.loadURL(url);
        return;
      }
    }
    tab.createPane({
      url,
      setActive: true,
      after: pane,
      splitDir: opts.splitDir || 'vert',
    });
  }
}

// "Open in Terminal" in nomad://explorer and the editor's files panel, and ~ in the explorer: the
// sender's tab gets the drive terminal in `at` (a hyper:// file or folder), ui/terminal.ts. With
// `toggle`, an open terminal closes instead.
async function openTerminal(at?: string, opts: { toggle?: boolean } = {}) {
  var tab = tabManager.findTab(this.sender);
  if (!tab) return false;
  if (opts && opts.toggle) {
    const open = terminal.findTerminal(tab);
    if (open && tab.panes.length > 1) {
      tab.removePane(open);
      return true;
    }
  }
  var pane = tab.findPane(this.sender);
  if (pane && tab.activePane !== pane) tab.setActivePane(pane);
  await terminal.openTerminal(tab, at);
  return true;
}

async function gotoUrl(url) {
  getSenderTab(this.sender).loadURL(url);
}

async function getPageUrl() {
  return getSenderTab(this.sender).url;
}

async function refreshPage() {
  getSenderTab(this.sender).webContents.reload();
}

async function focusPage() {
  getSenderTab(this.sender).focus();
}

async function executeJavaScriptInPage(js) {
  return getSenderTab(this.sender)
    .webContents.executeJavaScript(js, true)
    .catch((err) => {
      if (err.toString().includes('Script failed to execute')) {
        throw 'Injected script failed to execute';
      }
      throw err;
    });
}

async function injectCssInPage(css) {
  return getSenderTab(this.sender).webContents.insertCSS(css);
}

async function uninjectCssInPage(key) {
  return getSenderTab(this.sender).webContents.removeInsertedCSS(key);
}

function openFolder(folderPath) {
  shell.openExternal('file://' + folderPath);
}

async function doWebcontentsCmd(method, wcId, ...args) {
  var wc = webContents.fromId(+wcId);
  if (!wc) throw new Error(`WebContents not found (${wcId})`);
  return wc[method](...args);
}

async function doTest(test) {}

// internal methods
// =

function getSenderTab(sender) {
  const tab = tabManager.findTab(sender);
  if (tab) return tab;
  const win = findWebContentsParentWindow(sender);
  return tabManager.getActive(win);
}

function setUpdaterState(state) {
  updaterState = state;
  browserEvents.emit('updater-state-changed', { state });
}

function getAutoUpdaterFeedSettings() {
  return {
    provider: 'github' as const,
    repo: 'nomad',
    owner: 'knownasilya',
    vPrefixedTagName: true,
    private: false,
  };
}

// run a daily check for new updates
function scheduledAutoUpdate() {
  settingsDb.get('auto_update_enabled').then((v) => {
    // if auto updates are enabled, run the check
    if (+v === 1) {
      checkForUpdates();
    }

    // schedule next check
    setTimeout(scheduledAutoUpdate, SCHEDULED_AUTO_UPDATE_DELAY);
  });
}

// event handlers
// =

function onUpdateAvailable(info) {
  updaterVersion = info?.version || undefined;
  logger.info('[AUTO-UPDATE] New version available. Downloading...');
  autoUpdater.downloadUpdate();
  setUpdaterState(UPDATER_STATUS_DOWNLOADING);
}

function onUpdateNotAvailable() {
  logger.info('[AUTO-UPDATE] No browser update available.');
  setUpdaterState(UPDATER_STATUS_IDLE);
  browserEvents.emit('updater-not-available', {});
}

function onUpdateDownloaded(info) {
  if (info?.version) updaterVersion = info.version;
  if (IS_MAC) {
    // Squirrel.Mac fetches it from electron-updater now; ready once it says so (onSquirrelReady).
    logger.info('[AUTO-UPDATE] New browser version downloaded. Waiting for macOS to stage it.');
    clearTimeout(squirrelTimer);
    squirrelTimer = setTimeout(() => {
      squirrelTimer = undefined;
      onUpdateError(new Error('macOS did not get the update ready to install'));
    }, SQUIRREL_READY_TIMEOUT);
    return;
  }
  markUpdateDownloaded();
}

function onSquirrelReady() {
  if (updaterState == UPDATER_STATUS_DOWNLOADED) return;
  clearTimeout(squirrelTimer);
  squirrelTimer = undefined;
  markUpdateDownloaded();
}

function markUpdateDownloaded() {
  logger.info('[AUTO-UPDATE] New browser version downloaded. Ready to install.', {
    version: updaterVersion,
  });
  setUpdaterState(UPDATER_STATUS_DOWNLOADED);
  browserEvents.emit('updater-downloaded', { version: updaterVersion || null });
}

function onUpdateError(e) {
  clearTimeout(squirrelTimer);
  squirrelTimer = undefined;
  console.error(e);
  logger.error(`[AUTO-UPDATE] error: ${e.toString()}`);
  setUpdaterState(UPDATER_STATUS_IDLE);

  let message = (e.toString() || '').split('\n')[0];
  if (message.includes('[object Object]')) {
    message = typeof e.message === 'string' ? e.message : 'Updater failed to contact the server';
  }
  updaterError = { message };
  browserEvents.emit('updater-error', updaterError);
}

function onWebContentsCreated(e, webContents) {
  webContents.on('will-prevent-unload', onWillPreventUnload);
  webContents.on('remote-require', (e) => {
    // do not allow
    e.preventDefault();
  });
  webContents.on('remote-get-global', (e) => {
    // do not allow
    e.preventDefault();
  });
}

function onWillPreventUnload(e) {
  const choice = dialog.showMessageBoxSync({
    type: 'question',
    buttons: ['Leave', 'Stay'],
    title: 'Do you want to leave this site?',
    message: 'Changes you made may not be saved.',
    defaultId: 0,
    cancelId: 1,
  });
  const leave = choice === 0;

  if (leave) {
    e.preventDefault();
  }
}

function onBeforeRequest(details, cb, sess) {
  if (details.url.startsWith('asset:') || details.url.startsWith('nomad:')) {
    if (details.resourceType === 'mainFrame') {
      // allow toplevel navigation
      return cb({ cancel: false });
    } else if (details.webContentsId && wcTrust.isWcTrusted(details.webContentsId)) {
      // allow trusted WCs
      return cb({ cancel: false });
    } else if (details.webContentsId) {
      // fall back to URL check for WCs created before wcTrust.setup() (e.g. init window)
      const wc = webContents.fromId(details.webContentsId);
      return cb({ cancel: !(wc && /^(nomad:\/\/|asset:)/.test(wc.getURL())) });
    } else {
      // disallow all other requesters
      return cb({ cancel: true });
    }
  } else if (
    details.url.startsWith('hyper://private') ||
    (details.url.startsWith('hyper://') && isRootUrl(details.url))
  ) {
    // A private drive: hyper://private/, or any Space's Root Drive by its key.
    if (details.resourceType === 'mainFrame') {
      // Always allow top-level navigation to hyper://private/ — it resolves via local DNS
      // to the user's root Hyperdrive regardless of what the tab's current URL is.
      return cb({ cancel: false });
    }
    if (!details.webContentsId) {
      return cb({ cancel: true });
    }
    const pageUrl = webContents.fromId(details.webContentsId)?.getURL() || '';
    if (/^(nomad:\/\/|hyper:\/\/private\/)/.test(pageUrl) || isSameOrigin(pageUrl, details.url)) {
      // allow sub-resource requests from nomad pages and from the private drive itself
      cb({ cancel: false });
    } else {
      cb({ cancel: true });
    }
  } else {
    adblocker.onBeforeRequest(details, cb, sess);
  }
}

// Electron doesn't give us a convenient way to fetch the certs of a hostname, so we track them as
// they're verified (the default verification, unchanged)
function verifyCertificate(request, cb) {
  originCerts.set('https://' + request.hostname + '/', {
    issuerName: request.certificate.issuerName,
    subjectName: request.certificate.subjectName,
    validExpiry: request.certificate.validExpiry,
  });
  cb(request.errorCode);
}

// Electron doesn't give us a convenient way to check the content-types of responses, so we
// track the last 100 responses' headers
function onCompleted(details) {
  wcTrust.onWebRequestCompleted(details);
  function set(v) {
    resourceContentTypes.set(details.url, Array.isArray(v) ? v[0] : v);
  }
  if (!details.responseHeaders) return;
  if ('Content-Type' in details.responseHeaders) {
    set(details.responseHeaders['Content-Type']);
  } else if ('content-type' in details.responseHeaders) {
    set(details.responseHeaders['content-type']);
  }
}

async function setRunOnStartup(desiredState) {
  if (IS_LINUX) {
    const autoLauncher = new AutoLaunch({
      name: 'Nomad',
      path: process.execPath,
    });
    const currentState = await autoLauncher.isEnabled();
    if (currentState !== desiredState) {
      if (desiredState === true) {
        await autoLauncher.enable();
      } else {
        await autoLauncher.disable();
      }
    }
    return;
  }
  //using setLoginItems
  const opts: Electron.Settings = {};
  if (process.platform !== 'darwin') {
    // mac
    opts.path = path.resolve(path.dirname(process.execPath), '..', 'Update.exe');
    opts.args = [
      '--processStart',
      `"${path.basename(process.execPath)}"`,
      '--process-start-args',
      `"--hidden"`,
    ];
  }
  const currentState = app.getLoginItemSettings(opts);

  if (currentState !== desiredState) {
    opts.openAtLogin = desiredState;
    app.setLoginItemSettings(opts);
  }
}
