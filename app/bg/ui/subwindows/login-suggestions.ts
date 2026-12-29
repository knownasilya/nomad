/**
 * Login suggestions: the list of saved logins under a sign-in field (ADR-0056 amendment, 2026-12-29)
 *
 * NOTES
 * - One view per browser window, made the first time it's needed, laid over the page under the
 *   field. It never takes focus by showing, so the user keeps typing in the field; the page's
 *   preload forwards the arrow keys, Enter and Escape while it shows (fg/webview-preload/passwords.ts).
 * - It shows usernames only, in a page of Nomad's own (fg/login-suggestions/), so the website never
 *   sees which logins are saved. A pick goes to bg/ui/passwords.ts, which fills it like Fill Password.
 * - It closes when the page navigates, loses focus to anything but the list, or its window moves.
 */
import path from 'path';
import { BrowserView, BrowserWindow, ipcMain, type WebContents } from 'electron';
import { raiseBrowserView } from '../../lib/electron';
import type { Rect } from '../../../lib/passwords';

export interface SuggestionItem {
  username: string;
  host: string | null; // set for a login saved on another subdomain of the site
}

interface Shown {
  owner: WebContents;
  blurred: () => void;
  ids: string[];
  onPick: (id: string) => void;
  onManage: () => void;
  cleanup: () => void;
}

type ListView = BrowserView & { shown?: Shown | null; ready?: Promise<void> };

const BLUR_GRACE_MS = 200;
var views: Record<number, ListView> = {};

function viewFor(win: BrowserWindow): ListView {
  let view = views[win.id];
  if (view && !view.webContents.isDestroyed()) return view;
  view = views[win.id] = new BrowserView({
    webPreferences: {
      defaultEncoding: 'utf-8',
      contextIsolation: false,
      preload: path.join(__dirname, 'fg', 'login-suggestions', 'preload.build.js'),
    },
  }) as ListView;
  view.setBackgroundColor('#00000000');
  view.ready = view.webContents.loadFile(path.join(__dirname, 'fg', 'login-suggestions', 'index.html')).catch(() => {});
  view.webContents.on('blur', () => hide(win));
  const id = win.id;
  win.once('closed', () => {
    const v = views[id];
    if (v && !v.webContents.isDestroyed()) v.webContents.destroy();
    delete views[id];
  });
  return view;
}

function findWindowOf(wc: WebContents): BrowserWindow | null {
  for (const id in views) {
    if (views[id].webContents === wc) return BrowserWindow.fromId(+id);
  }
  return null;
}

/** Whether the list shows for this page. */
export function isOpenFor(owner: WebContents): boolean {
  return Object.values(views).some((v) => v.shown?.owner === owner);
}

export async function show(
  win: BrowserWindow,
  o: {
    owner: WebContents;
    bounds: Rect;
    items: SuggestionItem[];
    ids: string[];
    onPick: (id: string) => void;
    onManage: () => void;
  }
) {
  const view = viewFor(win);
  const same = view.shown?.owner === o.owner;
  if (view.shown && !same) hide(win);
  if (!view.shown) {
    const owner = o.owner;
    let blurTimer: NodeJS.Timeout | null = null;
    const close = () => hide(win);
    const onNav = (_e: any, _url: string, inPlace: boolean, isMainFrame: boolean) => {
      if (isMainFrame && !inPlace) close();
    };
    // The page loses focus when the user clicks in the list: that's the one blur that keeps it. A
    // click on a login picks it on mousedown, before this runs out.
    const onBlur = () => {
      if (blurTimer) clearTimeout(blurTimer);
      blurTimer = setTimeout(() => {
        if (!view.webContents.isDestroyed() && !view.webContents.isFocused()) close();
      }, BLUR_GRACE_MS);
    };
    // A click anywhere else in the window (the tab strip, the location bar, another pane) closes it,
    // whether or not the page's focus events say so.
    const others = [win.webContents, ...win.getBrowserViews().map((v) => v.webContents)].filter(
      (wc) => wc !== owner && wc !== view.webContents && !wc.isDestroyed()
    );
    const onOtherInput = (_e: any, input: Electron.InputEvent) => {
      if (input.type === 'mouseDown') close();
    };
    for (const wc of others) wc.on('input-event', onOtherInput);
    owner.on('did-start-navigation', onNav);
    owner.on('blur', onBlur);
    owner.once('destroyed', close);
    win.on('resize', close);
    win.on('move', close);
    win.on('blur', close);
    view.shown = {
      owner,
      blurred: onBlur,
      ids: o.ids,
      onPick: o.onPick,
      onManage: o.onManage,
      cleanup: () => {
        if (blurTimer) clearTimeout(blurTimer);
        for (const wc of others) if (!wc.isDestroyed()) wc.removeListener('input-event', onOtherInput);
        if (!owner.isDestroyed()) {
          owner.removeListener('did-start-navigation', onNav);
          owner.removeListener('blur', onBlur);
          owner.removeListener('destroyed', close);
          owner.send('nomad-passwords:suggest-state', { open: false });
        }
        win.removeListener('resize', close);
        win.removeListener('move', close);
        win.removeListener('blur', close);
      },
    };
  } else {
    Object.assign(view.shown, { ids: o.ids, onPick: o.onPick, onManage: o.onManage });
  }
  await view.ready;
  if (!view.shown || view.shown.owner !== o.owner || view.webContents.isDestroyed()) return;
  await view.webContents.executeJavaScript(`window.setLogins(${JSON.stringify(o.items)}); undefined`).catch(() => {});
  if (!view.shown || view.shown.owner !== o.owner) return;
  view.setBounds(o.bounds);
  raiseBrowserView(win, view);
  if (!o.owner.isDestroyed()) o.owner.send('nomad-passwords:suggest-state', { open: true });
}

export function hide(win: BrowserWindow | null) {
  if (!win) return;
  const view = views[win.id];
  if (!view || !view.shown) return;
  const shown = view.shown;
  view.shown = null;
  shown.cleanup();
  if (!win.isDestroyed()) win.removeBrowserView(view);
  if (!view.webContents.isDestroyed()) view.webContents.executeJavaScript('window.setLogins([]); undefined').catch(() => {});
}

/** Close the list wherever it shows for this page. */
export function hideFor(owner: WebContents) {
  for (const id in views) {
    if (views[id].shown?.owner === owner) hide(BrowserWindow.fromId(+id));
  }
}

/** The page's window lost focus (its preload says so: WebContents' own blur event isn't always sent). */
export function ownerBlurred(owner: WebContents) {
  for (const id in views) {
    if (views[id].shown?.owner === owner) views[id].shown.blurred();
  }
}

/** The arrow keys and Enter, forwarded from the page's field while the list shows. */
export async function key(owner: WebContents, k: 'up' | 'down' | 'enter') {
  for (const id in views) {
    const view = views[id];
    if (view.shown?.owner !== owner) continue;
    if (k === 'enter') {
      const i = await view.webContents.executeJavaScript('window.selected()').catch(() => -1);
      pick(view, i);
    } else {
      await view.webContents.executeJavaScript(`window.move(${k === 'down' ? 1 : -1}); undefined`).catch(() => {});
    }
  }
}

function pick(view: ListView, i: any) {
  const shown = view.shown;
  if (!shown || typeof i !== 'number' || !Number.isInteger(i) || i < 0 || i >= shown.ids.length) return;
  const win = findWindowOf(view.webContents);
  const id = shown.ids[i];
  hide(win);
  if (!shown.owner.isDestroyed()) shown.owner.focus();
  shown.onPick(id);
}

ipcMain.on('login-suggestions:pick', (e, i) => {
  const win = findWindowOf(e.sender);
  const view = win && views[win.id];
  if (view && view.webContents === e.sender) pick(view, i);
});

ipcMain.on('login-suggestions:manage', (e) => {
  const win = findWindowOf(e.sender);
  const view = win && views[win.id];
  const shown = view?.shown;
  if (!shown) return;
  hide(win);
  shown.onManage();
});
