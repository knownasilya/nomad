// The user's phone as a remote and a game controller for this computer (ADR-0064). The phone's
// presses come over a link that only the user's own Devices can open (shared/note-live.mjs, each side
// proving its Vault writer key); the frames and their rules are shared/remote-pad.mjs.
//
// Presses go to the page in front: the active tab of the window in use. Its preload
// (fg/webview-preload/phone-remote.ts) makes them a controller for nomad.input, or keys on a page that
// doesn't use it. Never to the browser's own windows, so a phone can't answer a permission prompt.

import os from 'os';
import { BrowserWindow, ipcMain, type WebContents } from 'electron';
import * as logLib from '../logger';
import * as settingsDb from '../dbs/settings';
import * as vault from '../hyper/vault';
import * as liveNotes from '../notes/live-notes';
import * as tabManager from './tabs/manager';
import * as windows from './windows';
import * as prompts from './subwindows/prompts';
import {
  REMOTE,
  REMOTE_PROTOCOL,
  PAD_SILENT_MS,
  decodeRemote,
  newlyPressed,
  padFrame,
  screenFrame,
} from '../../../shared/remote-pad.mjs';

const logger = logLib.get().child({ category: 'browser', subcategory: 'phone-remote' });

const SETTING = 'phone_remote';
const TV = 'nomad://tv/';
const LOOK_MS = 400; // how often the page in front is looked at while a phone is in use

interface Phone {
  name: string;
  pad: any; // the last PAD
  at: number; // when it came
  wc: WebContents | null; // the page that has it
}

const phones = new Map<string, Phone>(); // Device key -> a phone in use
let link: any = null;
let inFront: BrowserWindow | null = null;
let watched: WebContents | null = null; // the page telling us its field
let field: any = null;
let pressedAt = 0;
let lastScreen = '';
let looking: any = null;

const enabled = async () => Number(await settingsDb.get(SETTING)) !== 0;

// As the app starts. The link opens once the Vault does, as live Notes' does.
export function setup() {
  liveNotes.events.on('installed', install);
  install();
}

// Idempotent: again for connections made before the Vault was open.
function install() {
  if (!link) {
    link = liveNotes.vaultLink({
      protocol: REMOTE_PROTOCOL,
      decodeOther: decodeRemote,
      hello: () => null,
      onPeer: (key: string, up: boolean) => (up ? greet(key) : leave(key)),
      onFrame: (key: string, f: any) => onFrame(key, f).catch((err) => logger.warn('phone remote frame failed', { error: String(err) })),
      log: (...args: any[]) => logger.info(args.join(' ')),
    });
    vault.events.on('changed', () => {
      for (const key of [...phones.keys()]) leave(key);
      link.reset();
      link.install();
    });
    ipcMain.on('nomad-phone-remote:field', (e, f) => {
      if (e.sender !== watched || e.senderFrame !== e.sender.mainFrame) return;
      field = f || null;
      void sendScreen();
    });
    ipcMain.on('nomad-phone-remote:key', (e, key) => pressKey(e.sender, key));
    ipcMain.on('nomad-phone-remote:rumble', (e, r) => {
      const phone = phones.get(r?.id);
      if (phone?.wc === e.sender) link.send(r.id, { t: REMOTE.RUMBLE, ms: r.ms, strong: r.strong });
    });
    settingsDb.on('set:' + SETTING, () => void settingChanged());
  }
  link.install();
}

async function settingChanged() {
  if (!(await enabled())) for (const key of [...phones.keys()]) leave(key);
  lastScreen = '';
  for (const key of link.devices()) void greet(key);
}

async function greet(key: string) {
  link.send(key, await screenNow());
}

// The window in use: the focused one. With none focused (another app is in front) it stays the one it
// was, since getActiveWindow then names any of them.
function frontWindow() {
  const focused = BrowserWindow.getFocusedWindow();
  if (!inFront || inFront.isDestroyed() || (focused && focused !== inFront)) inFront = windows.getActiveWindow() || null;
  return inFront;
}

// The page in front, or null with no window open.
function front(): WebContents | null {
  const win = frontWindow();
  const tab: any = win && tabManager.getActive(win);
  const wc = tab?.activePane?.webContents || tab?.primaryPane?.webContents;
  return wc && !wc.isDestroyed() ? wc : null;
}

async function screenNow() {
  const wc = front();
  const url = wc?.getURL() || '';
  return screenFrame({
    name: os.hostname().replace(/\.local$/, ''),
    on: await enabled(),
    screen: !wc ? 'none' : url.startsWith(TV) ? 'tv' : 'page',
    title: wc ? wc.getTitle() : '',
    field: wc && wc === watched ? field : null,
  });
}

async function sendScreen() {
  const frame = await screenNow();
  const json = JSON.stringify(frame);
  if (json === lastScreen) return;
  lastScreen = json;
  for (const key of phones.keys()) link.send(key, frame);
}

async function onFrame(key: string, f: any) {
  if (f.t === REMOTE.BYE) return leave(key);
  if (!(await enabled())) return;
  let phone = phones.get(key);
  if (!phone) {
    if (f.t !== REMOTE.USE) return;
    phone = { name: f.name, pad: padFrame(), at: Date.now(), wc: null };
    phones.set(key, phone);
    logger.info('A phone is the remote', { device: key.slice(0, 8) });
    say(`${phone.name} is the remote now`);
    look();
    if (!looking) looking = setInterval(look, LOOK_MS);
  }
  if (f.t === REMOTE.USE) {
    phone.name = f.name;
    return void link.send(key, await screenNow());
  }
  if (f.t === REMOTE.PAD) return onPad(key, phone, f);
  if (f.t === REMOTE.TV) return showTv();
  const wc = front();
  if (!wc) return;
  if (f.t === REMOTE.VOLUME) return wc.send('nomad-phone-remote:volume', f.by);
  if (f.t === REMOTE.TEXT) return onText(wc, f);
}

function onPad(key: string, phone: Phone, f: any) {
  const pressed = newlyPressed(phone.pad.buttons, f.buttons);
  phone.at = Date.now();
  phone.pad = f;
  if (pressed.length) pressedAt = phone.at;
  // Home is TV mode, wherever the computer is.
  if (pressed.includes('home')) void showTv();
  give(key, phone, front());
}

// What the phone holds, to the page in front. The page that had it before lets go.
function give(key: string, phone: Phone, wc: WebContents | null) {
  if (phone.wc && phone.wc !== wc && !phone.wc.isDestroyed()) phone.wc.send('nomad-phone-remote:gone', key);
  phone.wc = wc;
  const { buttons, x, y, x2, y2 } = phone.pad;
  wc?.send('nomad-phone-remote:pad', { id: key, name: phone.name, buttons: buttons.filter((b: string) => b !== 'home'), x, y, x2, y2 });
}

function onText(wc: WebContents, f: any) {
  if (wc === watched && field) {
    wc.send('nomad-phone-remote:text', { text: f.text });
    if (f.done) key(wc, 'Return');
  } else if (wc.getURL().startsWith(TV)) {
    // No field in use: on TV mode it's a search.
    const words = encodeURIComponent(`search=${f.text}`);
    wc.executeJavaScript(`location.hash = ${JSON.stringify('#' + words)}; undefined`).catch(() => {});
  }
}

function pressKey(wc: WebContents, name: string) {
  // Only what a phone just asked for, on the page it is asking.
  if (wc !== front() || Date.now() - pressedAt > 1000) return;
  if (name === 'Back') {
    if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
    return;
  }
  if (['Up', 'Down', 'Left', 'Right', 'Return', 'Space', 'Escape'].includes(name)) key(wc, name);
}

function key(wc: WebContents, keyCode: string) {
  wc.focus();
  wc.sendInputEvent({ type: 'keyDown', keyCode });
  if (keyCode === 'Return') wc.sendInputEvent({ type: 'char', keyCode: '\r' });
  if (keyCode === 'Space') wc.sendInputEvent({ type: 'char', keyCode: ' ' });
  wc.sendInputEvent({ type: 'keyUp', keyCode });
}

// TV mode in front: where the page is one already, its home page; else its tab, or a new one.
async function showTv() {
  const isTv = (t: any) => t.primaryPane?.url?.startsWith(TV);
  let win = frontWindow();
  // Another window may have it open already.
  if (win && !tabManager.getAll(win).some(isTv)) {
    win = BrowserWindow.getAllWindows().find((w) => tabManager.getAll(w).some(isTv)) || win;
  }
  win ||= windows.createShellWindow(undefined, { dontInitPages: true }) || null;
  if (!win) return;
  inFront = win;
  const wc = front();
  if (wc?.getURL().startsWith(TV)) {
    wc.executeJavaScript('location.hash = ""; undefined').catch(() => {});
  } else {
    const tab = tabManager.getAll(win).find(isTv);
    if (tab) tabManager.setActive(win, tab);
    else tabManager.create(win, TV, { setActive: true });
  }
  if (win.isMinimized()) win.restore();
  win.show();
  look();
}

// The page in front can change at any time; its title too.
function look() {
  const wc = front();
  if (wc !== watched) {
    if (watched && !watched.isDestroyed()) {
      watched.send('nomad-phone-remote:watch', false);
      watched.off('did-navigate', watch);
    }
    watched = wc;
    field = null;
    watch();
    wc?.on('did-navigate', watch);
  }
  const now = Date.now();
  for (const [key, phone] of phones) {
    // Not heard from: its screen went off, or it's out of reach. It holds nothing.
    if (now - phone.at > PAD_SILENT_MS && (phone.pad.buttons.length || phone.pad.x || phone.pad.y)) phone.pad = padFrame();
    else if (phone.wc === wc) continue;
    give(key, phone, wc);
  }
  void sendScreen();
}

// A new page has its own preload, which knows nothing of the phone yet.
function watch() {
  field = null;
  if (!watched || watched.isDestroyed()) return;
  watched.send('nomad-phone-remote:watch', true);
  for (const [key, phone] of phones) if (phone.wc === watched) give(key, phone, watched);
}

function leave(key: string) {
  const phone = phones.get(key);
  if (!phone) return;
  phones.delete(key);
  if (phone.wc && !phone.wc.isDestroyed()) phone.wc.send('nomad-phone-remote:gone', key);
  if (phones.size) return;
  clearInterval(looking);
  looking = null;
  if (watched && !watched.isDestroyed()) {
    watched.send('nomad-phone-remote:watch', false);
    watched.off('did-navigate', watch);
  }
  watched = null;
  field = null;
  lastScreen = '';
}

function say(message: string) {
  const win = frontWindow();
  if (win) prompts.create(win.webContents, 'toast', { message }).catch(() => {});
}
