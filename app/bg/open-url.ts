// Opening a URL from outside a page: the OS (another app's link while Nomad is the default
// browser, a file opened with Nomad, a second instance's argv) or nomad.browser.openUrl.
import { app, BrowserWindow } from 'electron';
import * as windows from './ui/windows';
import * as tabManager from './ui/tabs/manager';
import type { CreateTabOpts } from './ui/tabs/manager';
import { acceptUrlFor } from './hyper/invites';

type Queued = { url: string; opts: CreateTabOpts; fromApp: boolean };

// URLs that arrived before a shell window was ready, opened once one has restored its tabs.
const queue: Queued[] = [];
// Has a shell window finished loading at least once? Until then the app's own startup makes the
// window, so a URL only waits for it.
let isLoaded = false;

// A link another app handed Nomad: it opens in a new tab that is shown, in a window brought to
// the front, as in any other browser. A link to a pinned page shows its pinned tab instead, in
// whichever Space has it, switching to that Space (tabManager.openPinnedLink).
export function openFromApp(url: string) {
  return open(url, { setActive: true }, true);
}

export function open(url: string, opts: CreateTabOpts = {}, fromApp = false) {
  // An invite link (ADR-0040 §4) opens the page that reads it, never the link as a tab URL.
  url = acceptUrlFor(url) || url;
  const win = windows.getActiveWindow();
  if (isLoaded && win) {
    const tab = (fromApp && tabManager.openPinnedLink(win, url)) || tabManager.create(win, url, opts);
    // a routed tab can land in another window, which create() has brought forward
    const shown = (tab && tab.browserWindow) || win;
    if (fromApp) bringForward(shown);
    else shown.show();
  } else {
    queue.push({ url, opts, fromApp });
    // Every window was closed (macOS keeps running): bring one back, with its tabs, to open it in.
    if (isLoaded) windows.ensureOneWindowExists();
  }
  return win && win.webContents;
}

// Called by the shell window once its tabs are in place (restored from the last session or new),
// so a queued URL is added to them and shown, and doesn't stop the session from being restored.
export function windowReady(win: BrowserWindow) {
  isLoaded = true;
  if (!queue.length) return;
  const items = queue.splice(0);
  let shown: BrowserWindow | null = null;
  for (const item of items) {
    if (item.fromApp) {
      const tab =
        tabManager.openPinnedLink(win, item.url) ||
        tabManager.create(win, item.url, { ...item.opts, setActive: true });
      // a pinned page or a routed tab can be in another window
      shown = (tab && tab.browserWindow) || win;
    } else tabManager.create(win, item.url, item.opts);
  }
  if (shown) bringForward(shown);
}

function bringForward(win: BrowserWindow) {
  if (win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  // The link's app is in front; the user asked to see the page, so Nomad takes the focus.
  if (process.platform === 'darwin') app.focus({ steal: true });
}
