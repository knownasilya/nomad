// Saved passwords (#303, ADR-0056): asking to save one when the user signs in, the page context
// menu's Fill Password and Suggest Strong Password, and the list of saved logins under a sign-in
// field the user clicks in (./subwindows/login-suggestions.ts). The page's side is
// fg/webview-preload/passwords.ts; the store is ../passwords/store.ts; the rules app/lib/passwords.ts.
//
// The site is always read from the frame that sent the sign-in (top frame only), never from the
// page. A password reaches a page only when the user picks it in the menu, and only that page's own
// origin's logins (or its site's other subdomains', labelled) are offered there.

import { ipcMain, clipboard } from 'electron';
import crypto from 'crypto';
import { getDomain } from 'tldts';
import * as store from '../passwords/store';
import * as unlock from '../passwords/unlock';
import * as passwordSync from '../lib/sealed-sync';
import * as P from '../../lib/passwords';
import * as modals from './subwindows/modals';
import * as loginList from './subwindows/login-suggestions';
import * as tabManager from './tabs/manager';
import * as settingsDb from '../dbs/settings';
import * as logLib from '../logger';

const logger = logLib.get().child({ category: 'browser', subcategory: 'passwords' });
const PRELOAD_WORLD = 999;
const PAGE_CALL_TIMEOUT = 600;

const siteOf = (host: string) => getDomain(host, { allowPrivateDomains: true }) || (host === 'localhost' ? host : null);

export function setup() {
  store.load().catch(() => {});
  unlock.setup();
  passwordSync.setup();
  ipcMain.on('nomad-passwords:submitted', (e, login) => onSubmitted(e, login));
  ipcMain.on('nomad-passwords:form-gone', (e) => {
    const frame = e.senderFrame;
    if (!frame || frame.parent) return;
    signedIn(e.sender, 'form-gone', P.originOf(frame.url), false);
  });
  ipcMain.on('nomad-passwords:field', (e, field) => {
    onField(e, field).catch((err) => logger.warn('Couldn’t list saved logins', { error: err?.message }));
  });
  ipcMain.on('nomad-passwords:field-key', (e, k) => {
    if (k === 'up' || k === 'down' || k === 'enter') loginList.key(e.sender, k);
  });
  ipcMain.on('nomad-passwords:field-close', (e) => loginList.hideFor(e.sender));
  ipcMain.on('nomad-passwords:field-blur', (e) => loginList.ownerBlurred(e.sender));
}

// A click (or typing, or the down arrow) in a sign-in field: list this site's saved logins under it,
// or nothing when there are none. Top frame of a showing tab only; the site comes from the frame.
async function onField(e: Electron.IpcMainEvent, field: any) {
  const wc = e.sender;
  const frame = e.senderFrame;
  if (!frame || frame.parent) return;
  const origin = P.originOf(frame.url);
  const kind = field?.kind;
  const r = field?.rect;
  const num = (v: any) => (typeof v === 'number' && Number.isFinite(v) ? v : NaN);
  const rect = r && { left: num(r.left), top: num(r.top), bottom: num(r.bottom), width: num(r.width) };
  if (!origin || (kind !== 'username' && kind !== 'password') || !rect || Object.values(rect).some(Number.isNaN)) {
    return loginList.hideFor(wc);
  }
  const typed = kind === 'username' && typeof field.typed === 'string' ? field.typed.slice(0, P.MAX_USERNAME) : '';
  const logins = P.suggestionsFor(await store.list(), origin, siteOf, typed);
  const tab = tabManager.findTab(wc);
  const pane = tab?.findPane(wc);
  const win = tab?.browserWindow;
  if (!logins.length || !tab || !pane || !win || !tab.isActive || wc.isDestroyed()) {
    return loginList.hideFor(wc);
  }
  const bounds = P.suggestionBounds({ field: rect, zoom: wc.getZoomFactor(), pane: pane.browserView.getBounds(), rows: logins.length });
  const byId = new Map(logins.map((l) => [l.id, l]));
  await loginList.show(win, {
    owner: wc,
    bounds,
    items: logins.map((l) => ({ username: l.username, host: l.other ? P.hostOf(l.origin) : null })),
    ids: logins.map((l) => l.id),
    onPick: (id) => {
      const l = byId.get(id);
      if (l) fill(wc, l, 'list');
    },
    onManage: () => openManager(wc),
  });
}

function openManager(wc: Electron.WebContents) {
  const win = tabManager.findContainingWindow(wc);
  if (win) tabManager.create(win, 'nomad://library/passwords', { setActive: true, adjacentActive: true });
}

async function offerSave(): Promise<boolean> {
  const v = await settingsDb.get('passwords_offer_save').catch(() => 1);
  return v === undefined || v === null || !!Number(v);
}

// A form with a password was sent. Nothing is asked yet: the page is still signing in, and a
// prompt over it now would take its focus (and a click or key meant for it) and ask about a
// password the site may turn down. The login is held for this tab until the sign-in went through:
// the page goes to a new address that isn't the sign-in form again, or the form goes away without
// one (the preload's form-gone). The site is the frame's, read now, before the page moves on.
interface Sent {
  origin: string;
  username: string;
  password: string;
  at: number;
  timer: ReturnType<typeof setTimeout>;
}
const sent = new Map<number, Sent>();
const watched = new WeakSet<Electron.WebContents>();
const LANDED_WAIT_MS = 4000; // longest wait for the new page to load before looking at it
const LANDED_SETTLE_MS = 400; // for a page that draws its form with a script after it loads

function onSubmitted(e: Electron.IpcMainEvent, login: any) {
  const frame = e.senderFrame;
  if (!frame || frame.parent) return; // the tab's own page only
  const origin = P.originOf(frame.url);
  if (!origin) return;
  // The page sent this as it was on `login.origin`; if the frame is already somewhere else, drop it.
  if (typeof login?.origin === 'string' && P.originOf(login.origin) !== origin) return;
  const username = typeof login?.username === 'string' ? login.username.trim().slice(0, P.MAX_USERNAME) : '';
  const password = typeof login?.password === 'string' ? login.password : '';
  if (!password || password.length > P.MAX_PASSWORD) return;
  const wc = e.sender;
  forget(wc.id);
  sent.set(wc.id, { origin, username, password, at: Date.now(), timer: setTimeout(() => forget(wc.id), P.PENDING_MS) });
  if (watched.has(wc)) return;
  watched.add(wc);
  wc.on('did-navigate', () => landed(wc, false));
  wc.on('did-navigate-in-page', (_e, _url, isMainFrame) => isMainFrame && landed(wc, true));
  wc.once('destroyed', () => forget(wc.id));
}

function forget(id: number) {
  const s = sent.get(id);
  if (!s) return;
  clearTimeout(s.timer);
  sent.delete(id);
}

// The page moved on after a sign-in was sent: once it has loaded, ask whether it shows the sign-in
// form again before asking to save. A page that changed its address without loading (a script's
// history entry) and still shows the form may be signing in yet: its form going away decides.
async function landed(wc: Electron.WebContents, inPage: boolean) {
  const s = sent.get(wc.id);
  if (!s) return;
  await new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(t);
      wc.removeListener('did-stop-loading', done);
      resolve();
    };
    const t = setTimeout(done, LANDED_WAIT_MS);
    if (wc.isLoading()) wc.once('did-stop-loading', done);
    else done();
  });
  await new Promise((r) => setTimeout(r, LANDED_SETTLE_MS));
  if (wc.isDestroyed() || sent.get(wc.id) !== s) return;
  const loginForm = !!(await callPage(wc, 'loginFormShown()'));
  if (wc.isDestroyed() || sent.get(wc.id) !== s) return;
  const origin = P.originOf(wc.getURL());
  if (inPage && loginForm && origin === s.origin) return;
  signedIn(wc, 'navigated', origin, loginForm);
}

function signedIn(wc: Electron.WebContents, how: 'navigated' | 'form-gone', origin: string | null, loginForm: boolean) {
  const s = sent.get(wc.id);
  if (!s) return;
  forget(wc.id);
  if (!P.offerAfterSignIn(s, { origin, loginForm, now: Date.now(), how })) return;
  offerToSave(wc, s).catch((err) => logger.warn('Couldn’t offer to save a password', { error: err?.message }));
}

async function offerToSave(wc: Electron.WebContents, s: Pick<Sent, 'origin' | 'username' | 'password'>) {
  const { origin, password } = s;
  let username = s.username;
  if (!(await offerSave()) || (await store.isNever(origin))) return;

  const existing = (await store.list()).filter((l) => l.origin === origin);
  // A change-password form has no username field: it is the one login Nomad has for the site.
  if (!username && existing.length === 1) username = existing[0].username;
  const withMatch = await Promise.all(existing.map(async (l) => ({ ...l, matches: await store.matches(l.id, password) })));
  const kind = P.saveKind(withMatch, username);
  if (!kind) return;

  if (wc.isDestroyed()) return;
  const tab = tabManager.findTab(wc);
  if (!tab) return;
  const status = await store.encryptionStatus();
  const host = P.hostOf(origin);
  let answer: any;
  try {
    // The page may go on to more addresses (a redirect after sign-in): the prompt stays open
    // through that, and is for the site the password was typed on, not the page it is on now.
    answer = await modals.create(
      wc,
      'save-password',
      {
        kind,
        username,
        site: { host, origin, secure: origin.startsWith('https:') || origin.startsWith('hyper:'), icon: `asset:favicon:${origin}/` },
        canSave: status.ok,
        reason: status.reason,
      },
      { keepOnNavigate: true }
    );
  } catch (err: any) {
    if (err?.name !== 'ModalActiveError') logger.warn('Save password prompt failed', { error: err?.message });
    return;
  }
  if (answer?.action === 'save') {
    const name = typeof answer.username === 'string' ? answer.username.trim().slice(0, P.MAX_USERNAME) : username;
    await store.save({ origin, username: name, password });
  } else if (answer?.action === 'never') {
    await store.setNever(origin, true);
  }
}

function callPage(wc: Electron.WebContents, expr: string): Promise<any> {
  const code = `(window.__nomadPasswords ? window.__nomadPasswords.${expr} : null)`;
  return Promise.race([
    wc.executeJavaScriptInIsolatedWorld(PRELOAD_WORLD, [{ code }]),
    new Promise((resolve) => setTimeout(() => resolve(null), PAGE_CALL_TIMEOUT)),
  ]).catch(() => null);
}

/** Context menu items for a right-click in a sign-in form: a group of its own, or none. */
export async function menuItems(wc: Electron.WebContents, props: Electron.ContextMenuParams): Promise<any[]> {
  if (!props.isEditable) return [];
  if (props.frame && props.frame.parent) return [];
  const origin = P.originOf(props.pageURL);
  if (!origin) return [];
  const ctx = await callPage(wc, 'context()');
  if (!ctx || (ctx.field !== 'password' && ctx.field !== 'username')) return [];

  const items: any[] = [];
  const logins = P.loginsFor(await store.list(), origin, siteOf);
  if (logins.length) {
    items.push({
      label: 'Fill Password',
      submenu: logins.map((l) => ({
        label: `${l.username || 'No username'}${l.other ? ` (${P.hostOf(l.origin)})` : ''}`,
        click: () => fill(wc, l, 'menu'),
      })),
    });
  }
  if (ctx.field === 'password') {
    const status = await store.encryptionStatus();
    items.push({
      label: 'Suggest Strong Password',
      click: () => suggest(wc, ctx.rules, status.ok),
    });
  }
  items.push({ label: 'Manage Passwords…', click: () => openManager(wc) });
  return items;
}

// Fill a saved login into the field the context menu was opened on (`from` 'menu') or the one the
// list of saved logins was open under ('list'). The page side keeps that field for as long as this
// takes (a submenu, then Touch ID).
async function fill(wc: Electron.WebContents, l: P.Login, from: 'menu' | 'list') {
  try {
    // Touch ID first, where this Mac has it (passwords/unlock.ts).
    await unlock.ensure('fill', P.hostOf(l.origin));
    const pw = await store.reveal(l.id, { use: true });
    if (wc.isDestroyed()) return;
    const ok = await callPage(wc, `fill(${JSON.stringify(l.username)}, ${JSON.stringify(pw)}, ${JSON.stringify(from)})`);
    if (!ok) logger.warn('Couldn’t fill a password: the field is gone', { from });
  } catch (err: any) {
    if (err?.name === 'UnlockError') return; // the user cancelled Touch ID
    logger.warn('Couldn’t fill a password', { error: err?.message });
  }
}

// Put a strong password for the field's rules in it. Where this computer can't keep passwords, it
// goes on the clipboard too, so the user has it.
async function suggest(wc: Electron.WebContents, rules: P.FieldRules, canSave: boolean) {
  const pw = P.generatePassword(P.rulesFor(rules || {}), (n) => crypto.randomInt(n));
  await callPage(wc, `suggest(${JSON.stringify(pw)})`);
  if (!canSave) clipboard.writeText(pw);
}

export { store };
