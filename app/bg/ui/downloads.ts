import path from 'path';
import fs from 'fs';
import { app, dialog, session, shell } from 'electron';
import type { BrowserWindow, Session, WebContents } from 'electron';
import speedometer from 'speedometer';
import emitStream from 'emit-stream';
import EventEmitter from 'events';
import parseDataURL from 'data-urls';
import {
  openOrFocusDownloadsPage,
  findTab,
  remove as removeTab,
  getAllAcrossWindows,
} from './tabs/manager';
import { findWebContentsParentWindow } from '../lib/electron';
import { progressBarValue, sizeOf } from '../../lib/download-progress';
import { downloadsToStop, type DownloadStop } from '../../lib/download-stop';

// globals
// =

// downloads list
// - shared across all windows
// Electron's DownloadItems with our own fields (id, isHandled, downloadSpeed), and captures of
// finished ones (capture()).
var downloads: any[] = [];

// used for rpc
var downloadsEvents = new EventEmitter();

// exported api
// =

// Sessions whose downloads this module handles. Every Space has its own session (its partition),
// so each one is watched, not only the default session.
const watchedSessions = new WeakSet<Session>();

// Save As paths asked for by download() below, by the URL it starts.
const pendingSaves = new Map<string, ListenerOpts>();

export function setup() {
  watchSession(session.defaultSession);
  app.on('session-created', (sess) => watchSession(sess));
}

export const WEBAPI = {
  createEventsStream,
  getDownloads,
  pause,
  resume,
  cancel,
  remove,
  open,
  showInFolder,
};

interface ListenerOpts {
  saveAs?: string;
  suppressNewDownloadEvent?: boolean;
}

/** Handle the downloads of `sess` (idempotent). A tab's pane calls it for its Space's session. */
export function watchSession(sess: Session) {
  if (!sess || watchedSessions.has(sess)) return;
  watchedSessions.add(sess);
  sess.prependListener('will-download', (e, item, wc) => onWillDownload(item, wc));
}

function onWillDownload(item, wc: WebContents) {
  // dont touch if already being handled
  if (item.isHandled) {
    return;
  }
  const startUrl = item.getURLChain()[0] || item.getURL();
  const opts = pendingSaves.get(startUrl) || {};
  pendingSaves.delete(startUrl);
  const win: BrowserWindow | null =
    (wc && !wc.isDestroyed() && findWebContentsParentWindow(wc)) || null;

  // track as an active download
  item.id = '' + Date.now() + ('' + Math.random());
  if (opts.saveAs) item.setSavePath(opts.saveAs);
  item.isHandled = true;
  item.downloadSpeed = speedometer();
  // the page it came from, whose Stop button ends it (lib/download-stop.ts)
  item.sourceId = wc && !wc.isDestroyed() ? wc.id : null;

  downloads.push(item);
  refreshStopButtons();

  // This is to prevent the browser-dropdown-menu from opening
  // For now it is being used when downloading `.html` pages
  if (!opts.suppressNewDownloadEvent) {
    downloadsEvents.emit('new-download', toJSON(item));
    if (win) openOrFocusDownloadsPage(win);
  }

  if (wc && !wc.isDestroyed() && !wc.getURL()) {
    // download was triggered when the user opened a new tab
    // close the tab and do the download instead
    let tab = findTab(wc);
    if (tab) removeTab(tab.browserWindow, tab);
  }

  const setProgressBar = (value: number) => {
    if (win && !win.isDestroyed()) win.setProgressBar(value);
  };

  var lastBytes = 0;
  item.on('updated', () => {
    // set name if not already done
    if (!item.name && item.getSavePath()) {
      item.name = path.basename(item.getSavePath());
      refreshStopButtons();
    }

    var sumProgress = {
      receivedBytes: getSumReceivedBytes(),
      totalBytes: getSumTotalBytes(),
    };

    // track rate of download
    item.downloadSpeed(item.getReceivedBytes() - lastBytes);
    lastBytes = item.getReceivedBytes();

    // emit
    downloadsEvents.emit('updated', toJSON(item));
    downloadsEvents.emit('sum-progress', sumProgress);
    setProgressBar(progressBarValue(getActiveDownloads().map(sizeOfItem)));
  });

  item.on('done', (e, state) => {
    if (!item.name) item.name = path.basename(item.getSavePath());
    // inform users of error conditions
    var overrides: any = false;
    if (state === 'interrupted') {
      // this can sometimes happen because the link is a data: URI
      // in that case, we can manually parse and save it
      if (item.getURL().startsWith('data:')) {
        let parsed = parseDataURL(item.getURL());
        if (parsed) {
          fs.writeFileSync(item.getSavePath(), parsed.body);
          overrides = {
            state: 'completed',
            receivedBytes: parsed.body.length,
            totalBytes: parsed.body.length,
          };
        }
      }
      if (!overrides) {
        dialog.showErrorBox(
          'Download error',
          `The download of ${item.getFilename()} was interrupted`
        );
      }
    }

    downloadsEvents.emit('done', toJSON(item, overrides));

    // replace entry with a clone that captures the final state
    downloads.splice(downloads.indexOf(item), 1, capture(item, overrides));

    refreshStopButtons();

    // reset progress bar when done
    if (isNoActiveDownloads()) {
      setProgressBar(-1);
    }

    if (state === 'completed') {
      // flash the dock on osx
      if (process.platform === 'darwin') {
        app.dock.downloadFinished(item.getSavePath());
      }
    }
  });
}

/** Download `url` through `wc`'s session, to `opts.saveAs` when given. */
export function download(win, wc: WebContents, url: string, opts: ListenerOpts = {}) {
  watchSession(wc.session);
  pendingSaves.set(url, opts);
  wc.downloadURL(url);
}

/** What the Stop button of the page `wc` (showing `url`) ends among the running downloads. */
export function stopFor(wc: WebContents | undefined, url: string): DownloadStop | null {
  if (!wc || wc.isDestroyed()) return null;
  const running = getActiveDownloads().map((d) => ({
    id: d.id,
    name: d.name || d.getFilename?.() || '',
    sourceId: d.sourceId ?? null,
  }));
  return downloadsToStop(running, wc.id, url);
}

/** End the downloads the Stop button of `wc` stands for. Answers how many it ended. */
export function stopForPage(wc: WebContents | undefined, url: string): number {
  const stop = stopFor(wc, url);
  if (!stop) return 0;
  for (const id of stop.ids) cancel(id);
  return stop.ids.length;
}

// A download started, got its name or ended: every page whose Stop button changes says so.
function refreshStopButtons() {
  for (const tabs of Object.values(getAllAcrossWindows() || {}) as any[]) {
    for (const tab of tabs || []) {
      for (const pane of tab?.panes || []) {
        const wc = pane.webContents;
        if (!pane.tab || !wc || wc.isDestroyed()) continue;
        const key = JSON.stringify(stopFor(wc, pane.url || ''));
        if (key === pane.downloadStopKey) continue;
        pane.downloadStopKey = key;
        pane.emitUpdateState();
      }
    }
  }
}

// rpc api
// =

function createEventsStream() {
  return emitStream(downloadsEvents);
}

function getDownloads() {
  return Promise.resolve(downloads.map((d) => toJSON(d)));
}

function pause(id) {
  var download = downloads.find((d) => d.id == id);
  if (download) {
    download.pause();
  }
  return Promise.resolve();
}

function resume(id) {
  var download = downloads.find((d) => d.id == id);
  if (download) {
    download.resume();
  }
  return Promise.resolve();
}

function cancel(id) {
  var download = downloads.find((d) => d.id == id);
  if (download) {
    download.cancel();
  }
  return Promise.resolve();
}

function remove(id) {
  var download = downloads.find((d) => d.id == id);
  if (download && download.getState() != 'progressing') {
    downloads.splice(downloads.indexOf(download), 1);
  }
  return Promise.resolve();
}

function open(id) {
  return new Promise<void>((resolve, reject) => {
    // find the download
    var download = downloads.find((d) => d.id == id);
    if (!download || download.state != 'completed') {
      return reject();
    }

    // make sure the file is still there
    fs.stat(download.getSavePath(), (err) => {
      if (err) {
        return reject();
      }

      // open (shell.openItem left Electron in v9; openPath answers an error message or '')
      shell
        .openPath(download.getSavePath())
        .then((error) => (error ? reject(new Error(error)) : resolve()));
    });
  });
}

function showInFolder(id) {
  return new Promise<void>((resolve, reject) => {
    // find the download
    var download = downloads.find((d) => d.id == id);
    if (!download || download.state != 'completed') {
      return reject();
    }

    // make sure the file is still there
    fs.stat(download.getSavePath(), (err) => {
      if (err) {
        return reject();
      }

      // open
      shell.showItemInFolder(download.getSavePath());
      resolve();
    });
  });
}

// internal helpers
// =

// reduce down to attributes
function toJSON(item, overrides?: any) {
  const state = overrides ? overrides.state : item.getState();
  const receivedBytes = overrides ? overrides.receivedBytes : item.getReceivedBytes();
  const totalBytes = overrides ? overrides.totalBytes : item.getTotalBytes();
  return {
    id: item.id,
    name: item.name,
    url: item.getURL(),
    state,
    isPaused: item.isPaused(),
    receivedBytes,
    // 0 while the size isn't known (a server that compresses the file, as Google's does)
    totalBytes: sizeOf({ state, receivedBytes, totalBytes }).totalBytes,
    downloadSpeed: item.downloadSpeed(),
  };
}

function sizeOfItem(item) {
  return sizeOf({
    state: item.getState(),
    receivedBytes: item.getReceivedBytes(),
    totalBytes: item.getTotalBytes(),
  });
}

// create a capture of the final state of an item
function capture(item, overrides?: any) {
  var savePath = item.getSavePath();
  var dlspeed = item.download;
  item = toJSON(item, overrides);
  item.getURL = () => item.url;
  item.getState = () => (overrides === true ? 'completed' : item.state);
  item.isPaused = () => false;
  item.getReceivedBytes = () => (overrides ? overrides.receivedBytes : item.receivedBytes);
  item.getTotalBytes = () => (overrides ? overrides.totalBytes : item.totalBytes);
  item.getSavePath = () => savePath;
  item.downloadSpeed = () => dlspeed;
  return item;
}

// sum of received bytes
function getSumReceivedBytes() {
  return getActiveDownloads().reduce((acc, item) => acc + item.getReceivedBytes(), 0);
}

// sum of total bytes
function getSumTotalBytes() {
  return getActiveDownloads().reduce((acc, item) => acc + item.getTotalBytes(), 0);
}

function getActiveDownloads() {
  return downloads.filter((d) => d.getState() == 'progressing');
}

// all downloads done?
function isNoActiveDownloads() {
  return getActiveDownloads().length === 0;
}
