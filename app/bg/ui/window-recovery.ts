import { app, BrowserWindow, powerMonitor, screen, type WebContents } from 'electron';
import { isBrowserUi, isCrash, mayReload } from '../../lib/window-recovery';
import * as logLib from '../logger';
const logger = logLib.child({ category: 'browser' });

// A window can go white while every process behind it still runs: on macOS, when the display
// sleeps and wakes, or a display comes or goes, Chromium can lose the surface a view draws on and
// not draw again until something changes its size. So when the Mac wakes, the screen unlocks or a
// display changes, every window and the views in it are made to draw again.
//
// A page whose process dies leaves a white rectangle where it was, and nothing in Electron brings
// it back. The tabs live in this process, so a window whose chrome died still has every tab: the
// chrome (the shell window and its bars and menus) reloads here and draws them again. A tab's own
// page is a Pane, which reloads it when it is next shown (Pane.onRenderProcessGone). When the GPU
// process dies, Chromium starts another; the windows are asked to paint again, so none stays white.

let quitting = false;
const reloads = new WeakMap<WebContents, number[]>();

export function setup() {
  app.on('before-quit', () => {
    quitting = true;
  });
  app.on('web-contents-created', (_e, wc) => {
    wc.on('render-process-gone', (_ev, details) => onBrowserUiGone(wc, details));
  });
  app.on('child-process-gone', (_e, details) => {
    if (details.type !== 'GPU' || quitting) return;
    logger.warn(`GPU process gone (${details.reason}, exit code ${details.exitCode}): repainting`);
    // Chromium starts the new GPU process on its own; paint once it is up.
    repaintSoon();
  });
  const onDisplayChange = (why: string) => () => {
    if (quitting) return;
    logger.info(`${why}: repainting windows`);
    repaintSoon();
  };
  powerMonitor.on('resume', onDisplayChange('woke from sleep'));
  powerMonitor.on('unlock-screen', onDisplayChange('screen unlocked'));
  if (process.platform === 'darwin') {
    // the display woke (or the user came back) with the computer itself awake
    powerMonitor.on('user-did-become-active', onDisplayChange('user active again'));
  }
  screen.on('display-added', onDisplayChange('display added'));
  screen.on('display-removed', onDisplayChange('display removed'));
  screen.on('display-metrics-changed', onDisplayChange('display changed'));
  // A display can sleep and wake with no event above. Coming back to a window asks it for a new
  // frame too: that costs nothing, and a resize would disturb the page, so it's only that.
  app.on('browser-window-focus', (_e, win) => {
    if (!win.isDestroyed() && !win.webContents.isCrashed()) win.webContents.invalidate();
  });
}

// Paint now and again a little later: a display or GPU process that is just coming back may not be
// ready for the first one. Several events in a row (a wake brings a few) share one round.
let repaintTimers: ReturnType<typeof setTimeout>[] = [];
function repaintSoon() {
  for (const t of repaintTimers) clearTimeout(t);
  repaintTimers = [250, 1500, 4000].map((ms) => setTimeout(repaintAll, ms));
}

function onBrowserUiGone(wc: WebContents, details: Electron.RenderProcessGoneDetails) {
  if (quitting || wc.isDestroyed() || !isCrash(details.reason)) return;
  const url = wc.getURL();
  if (!isBrowserUi(url)) return;
  const { allow, recent } = mayReload(reloads.get(wc) || [], Date.now());
  reloads.set(wc, recent);
  if (!allow) {
    logger.error(`${url} keeps crashing (${details.reason}); not reloading it again for now`);
    return;
  }
  logger.warn(`${url} crashed (${details.reason}, exit code ${details.exitCode}): reloading it`);
  // a moment later, as Pane does: a reload asked for while other processes are still going down
  // can be lost
  setTimeout(() => {
    if (!wc.isDestroyed() && wc.isCrashed()) wc.reload();
  }, 250);
}

// Make every window, and every view in it (the shown tab, the bars over it), draw again. Asking
// for a new frame (invalidate) isn't always enough after a display change, so each view is also
// resized by a pixel and back, which gives it a new surface, the way resizing the window does.
export function repaintAll() {
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed() || !win.isVisible()) continue;
    if (!win.webContents.isDestroyed() && !win.webContents.isCrashed()) win.webContents.invalidate();
    for (const view of win.getBrowserViews()) {
      const wc = view.webContents;
      if (!wc || wc.isDestroyed() || wc.isCrashed()) continue;
      const b = view.getBounds();
      if (b.width > 1 && b.height > 1) {
        view.setBounds({ ...b, width: b.width - 1 });
        setTimeout(() => {
          if (wc.isDestroyed() || win.isDestroyed()) return;
          // unless something moved it meanwhile (the window resized)
          const now = view.getBounds();
          if (now.width === b.width - 1 && now.x === b.x && now.y === b.y) view.setBounds(b);
          wc.invalidate();
        }, 50);
      } else {
        wc.invalidate();
      }
    }
  }
}
