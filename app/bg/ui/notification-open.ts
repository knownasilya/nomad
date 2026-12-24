// Where a click on a notification goes. Nomad's own notifications (a Job's run, a chat mention, a
// calendar reminder, a Message, a join ask) name a page: the tab that already has it is shown, in
// whichever window and Space it is, switching that window to the tab's Space, and goes to the page
// when it had its app open elsewhere; with no such tab, the page opens in a new tab of the window
// in front. A website's own notification and a prompt's name their tab, which is shown the same
// way. Rules: app/lib/open-in-space.ts.
import { BrowserWindow, ipcMain, type WebContents } from 'electron';
import * as windows from './windows';
import * as tabManager from './tabs/manager';
import { needsLoad } from '../../lib/open-in-space';

/** A notification for `url` was clicked (null: it names no page, so Nomad only comes forward). */
export function openForNotification(url: string | null) {
  windows.ensureOneWindowExists();
  const front = windows.getActiveWindow();
  const found = url ? tabManager.findPageTab(url, front) : undefined;
  if (found && url) {
    if (needsLoad(url, found.tab)) found.tab.loadURL(url);
    bringForward(found.win);
    tabManager.showTab(found.win, found.tab);
    return;
  }
  if (!front) return;
  bringForward(front);
  if (url) tabManager.create(front, url, { setActive: true });
}

/** A notification for `tab` in `win` was clicked: show it, in its Space. */
export function showTabForNotification(win: BrowserWindow | null | undefined, tab) {
  if (!win || win.isDestroyed()) return;
  bringForward(win);
  if (tab) tabManager.showTab(win, tab);
}

function bringForward(win: BrowserWindow) {
  if (win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

// A website's own notification (the page's `new Notification(…)`) was clicked: the webview preload
// (app/fg/webview-preload/notifications.ts) says so for a click the browser itself dispatched, and
// the tab is found from the frame that sent it, never from anything the page says.
export function setup() {
  ipcMain.on('nomad-notifications:clicked', (e) => {
    const wc: WebContents = e.sender;
    const tab = tabManager.findTab(wc);
    const win = tabManager.findContainingWindow(wc);
    if (!tab || !win) return;
    showTabForNotification(win, tab);
  });
}
