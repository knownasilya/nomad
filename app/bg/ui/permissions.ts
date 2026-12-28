import {
  app,
  session,
  webContents as allWebContents,
  type BrowserWindow,
  type Session,
  type WebContents,
} from 'electron';
import { PERMS, getPermId, getPermParam, renderPermDesc } from '../../lib/permissions';
import hyper from '../hyper/index';
import * as sitedata from '../dbs/sitedata';
import { parseDriveUrl } from '../../lib/urls';
import * as permPromptSubwindow from './subwindows/perm-prompt';
import * as tabManager from './tabs/manager';
import { PermissionsError, UserDeniedError } from 'beaker-error-constants';
import * as wcTrust from '../wc-trust';
import * as personas from './personas';
import * as filesystem from '../filesystem/index';
import { textTag, promptAlert } from './notify-rules.mjs';
import { EventEmitter } from 'events';

// types
// =

/** How a permission behaves (its entry in app/lib/permissions.ts PERMS). */
interface PermDef {
  /** true keeps every answer for the site; 'allow' keeps only a yes. */
  persist?: boolean | 'allow';
  /** Asks for the same permission on the same page share one prompt. */
  idempotent?: boolean;
  alwaysAllow?: boolean;
  alwaysDisallow?: boolean;
  /** Asked even of a trusted nomad:// page (the AI's permissions). */
  promptTrusted?: boolean;
  /** Only a login Session grants it; never prompted for. */
  sessionOnly?: boolean;
  experimental?: boolean;
  requiresRefresh?: boolean;
}

/** Extra details a prompt shows, such as `externalURL` for openExternal. */
export type PermOpts = Record<string, any>;

/**
 * The answer: true or false, or a yes with more in it from the prompt: 'similar' (allow similar
 * clicks for the chat), or the length of a timed grant.
 */
export type Decision = boolean | string | number;
type DecisionCb = (decision: Decision) => void;

interface ActiveRequest {
  id: number;
  webContents: WebContents;
  tab: any;
  win: BrowserWindow;
  url: string;
  permission: string;
  cbs: DecisionCb[];
  /** When it opened (ISO). */
  at: string;
  /** The prompt as plain text, for the home page. */
  text?: { title?: string; body?: string; ai?: boolean };
}

/** What the home page shows for a prompt that waits. */
export interface WaitingPrompt {
  id: number;
  title: string;
  body: string;
  ai: boolean;
  at: string;
  tabTitle: string;
}

export type PromptHook = (prompt: {
  win: BrowserWindow;
  tab: any;
  url: string;
  desc: string;
  ai: boolean;
}) => Promise<{ done(): void } | void> | { done(): void } | void;

// globals
// =

var idCounter = 0;
var activeRequests: ActiveRequest[] = [];
// Told when a prompt opens, so the OS can say so when nobody sees it (bg/ui/desktop-notifications.js).
// Returns { done() } for when it's answered.
var promptHook: PromptHook | null = null;
// 'changed' when a prompt opens or is answered (the home page's Needs you, vault.ts `watchHome`).
export const events = new EventEmitter();

// exported api
// =

// Sessions whose asks come here.
const guardedSessions = new WeakSet<Session>();

export function setup() {
  // Every Space but Personal has its own session (its partition), and Electron grants every ask in a
  // session with no handler. So each session is guarded as soon as it has a page: the pages open
  // now, and each one made from here on, before it loads anything.
  guardSession(session.defaultSession);
  for (const wc of allWebContents.getAllWebContents()) guardSession(wc.session);
  app.on('web-contents-created', (_e, wc) => guardSession(wc.session));
}

/** Send what the pages of `sess` ask for through the user's prompts and stored answers (idempotent). */
function guardSession(sess: Session) {
  if (!sess || guardedSessions.has(sess)) return;
  guardedSessions.add(sess);
  // Electron's own asks (media, notifications, openExternal, …): its details are the prompt's opts.
  sess.setPermissionRequestHandler((wc, permission, cb, details) =>
    onPermissionRequestHandler(wc, permission, (decision) => cb(!!decision), details as PermOpts)
  );
}

export function setPromptHook(fn: PromptHook | null) {
  promptHook = fn;
}

/** Ask the user (or a stored answer) whether the page in `webContents` may have `permission`. */
export function requestPermission(
  permission: string,
  webContents: WebContents,
  opts?: PermOpts
): Promise<Decision> {
  return new Promise((resolve) =>
    onPermissionRequestHandler(webContents, permission, resolve, opts)
  );
}

function permDef(permission: string): PermDef | undefined {
  return PERMS[getPermId(permission)];
}

export function grantPermission(permission: string, webContents: WebContents | string): Promise<void> {
  var siteURL = typeof webContents === 'string' ? webContents : webContents.getURL();

  // update the DB
  const PERM = permDef(permission);
  if (PERM && PERM.persist) {
    sitedata.setPermission(siteURL, permission, 1);
  }
  return Promise.resolve();
}

export function revokePermission(permission: string, webContents: WebContents | string): Promise<void> {
  var siteURL = typeof webContents === 'string' ? webContents : webContents.getURL();

  // update the DB
  const PERM = permDef(permission);
  if (PERM && PERM.persist) {
    sitedata.clearPermission(siteURL, permission);
  }
  return Promise.resolve();
}

export function queryPermission(permission: string, webContents: WebContents) {
  return sitedata.getPermission(webContents.getURL(), permission);
}

// The prompts open now, for the home page: { id, title, body, ai, at, tabTitle }, in plain text.
export function waitingPrompts(): WaitingPrompt[] {
  return activeRequests
    .filter((req) => req.win && !req.win.isDestroyed())
    .map((req) => ({
      id: req.id,
      title: req.text?.title || '',
      body: req.text?.body || '',
      ai: !!req.text?.ai,
      at: req.at,
      tabTitle: tabTitleOf(req.tab),
    }));
}

// Bring a waiting prompt's window and tab to the front. False when it was answered already.
export function showPrompt(id: number | string): boolean {
  const req = activeRequests.find((r) => r.id === Number(id));
  if (!req || !req.win || req.win.isDestroyed()) return false;
  if (req.win.isMinimized()) req.win.restore();
  req.win.show();
  req.win.focus();
  if (req.tab && !req.tab.isActive) tabManager.setActive(req.win, req.tab);
  return true;
}

function tabTitleOf(tab: any): string {
  try {
    return String(tab?.activePane?.title || tab?.title || '').slice(0, 200);
  } catch {
    return '';
  }
}

export function denyAllRequests(win: BrowserWindow) {
  // remove all requests in the window, denying as we go
  activeRequests = activeRequests.filter((req) => {
    if (req.win === win) {
      for (let cb of req.cbs) {
        cb(false);
      }
      return false;
    }
    return true;
  });
  events.emit('changed');
}

/** A hyper:// page may use an experimental API once its index.json opts in and the user says yes. */
export async function checkLabsPerm({
  perm,
  labApi,
  apiDocsUrl,
  sender,
}: {
  perm: string;
  labApi: string;
  apiDocsUrl: string;
  sender: WebContents;
}): Promise<true> {
  var urlp = parseDriveUrl(sender.getURL());
  if (urlp.protocol === 'nomad:') return true;
  if (urlp.protocol === 'hyper:') {
    // resolve name
    let key = await hyper.dns.resolveName(urlp.hostname);

    // check index.json for opt-in
    let isOptedIn = false;
    let drive = hyper.drives.getDrive(key);
    if (drive) {
      let { checkoutFS } = await hyper.drives.getDriveCheckout(drive, urlp.version);
      let indexJson: Record<string, any> = {};
      try {
        const buf = await checkoutFS.drive.get('/index.json');
        if (buf) indexJson = JSON.parse(buf.toString());
      } catch {}
      let apis = indexJson?.experimental?.apis;
      if (apis && Array.isArray(apis)) {
        isOptedIn = apis.includes(labApi);
      }
    }
    if (!isOptedIn) {
      throw new PermissionsError(
        `You must include "${labApi}" in your index.json experimental.apis list. See ${apiDocsUrl} for more information.`
      );
    }

    // ask user
    let allowed = await requestPermission(perm, sender);
    if (!allowed) throw new UserDeniedError();
    return true;
  }
  throw new PermissionsError();
}

// event handlers
// =

async function onPermissionRequestHandler(
  webContents: WebContents,
  permission: string,
  cb: DecisionCb,
  opts?: PermOpts
) {
  const url = webContents.getURL();

  // always allow trusted interfaces, except for a perm the AI asks for (promptTrusted)
  const PERM = permDef(permission);
  if (wcTrust.isWcTrusted(webContents) && !PERM?.promptTrusted) {
    return cb(true);
  }

  // check if the perm is auto-allowed or auto-disallowed
  if (!PERM) return cb(false);
  if (PERM && PERM.alwaysAllow) return cb(true);
  if (PERM && PERM.alwaysDisallow) return cb(false);

  // special cases
  if (permission === 'openExternal' && opts?.externalURL?.startsWith('mailto:')) {
    return cb(true);
  }

  // check the sitedatadb
  var res = await sitedata.getPermission(url, permission).catch((err) => undefined);
  if (res === 1) return cb(true);
  if (res === 0) return cb(false);

  // the page's live Session in its Space (ADR-0031 §9): its tokens count as granted. A Session
  // only narrows: it holds only tokens a normal prompt could grant, and nothing on hyper://private/.
  if (sessionGrants(webContents, url, permission)) return cb(true);
  // a Session-only token (`profile`) is never asked for with a normal prompt
  if (PERM.sessionOnly) return cb(false);

  // look up the containing window
  var { win, tab } = getContaining(webContents);
  if (!win) {
    console.error('Warning: failed to find containing window of permission request, ' + permission);
    return cb(false);
  }

  // if we're already tracking this kind of permission request, and the perm is idempotent, then bundle them
  var req: ActiveRequest | undefined = PERM.idempotent
    ? activeRequests.find((req) => req.webContents === webContents && req.permission === permission)
    : undefined;
  if (req) {
    req.cbs.push(cb);
    return;
  }

  // wait for any existing perm requests on the tab to finish
  await waitForPendingTabRequests(tab);

  // track the new cb
  req = { id: ++idCounter, webContents, tab, win, url, permission, cbs: [cb], at: new Date().toISOString() };
  req.text = promptAlert({ url, desc: describe({ url, permission, opts }), ai: !!PERM?.promptTrusted || !!opts?.doing });
  activeRequests.push(req);
  events.emit('changed');

  // run the UI flow
  tab.setActivePane(tab.findPane(webContents));
  var alert = await openPromptAlert({ win, tab, url, permission, opts, PERM });
  var decision: Decision;
  try {
    decision = await permPromptSubwindow.create(win, tab, {
      permission,
      url,
      opts,
    });
  } finally {
    alert.done();
  }

  // persist decisions
  if (PERM && PERM.persist) {
    if (PERM.persist === 'allow' && !decision) {
      // only persist allows
      await sitedata.clearPermission(req.url, req.permission);
    } else {
      // persist all decisions
      await sitedata.setPermission(req.url, req.permission, decision);
    }
  }

  // untrack
  activeRequests.splice(activeRequests.indexOf(req), 1);
  events.emit('changed');

  // A lock or fullscreen the page asked for applies to the view that has focus. The prompt took
  // focus while it was up, so give it back to the page before the yes, or the lock can land while
  // another view is focused (macOS then keeps moving the real cursor, #306).
  if (decision && FOCUS_PAGE_FIRST.has(permission) && !webContents.isDestroyed()) {
    try {
      webContents.focus();
    } catch {}
  }

  // hand down the decision
  for (let cb of req.cbs) {
    cb(decision);
  }
}

const FOCUS_PAGE_FIRST = new Set(['pointerLock', 'fullscreen', 'keyboardLock']);

// A notification for a prompt nobody sees (Nomad isn't in front, or its tab isn't showing), with
// what the prompt asks as plain text.
async function openPromptAlert({
  win,
  tab,
  url,
  permission,
  opts,
  PERM,
}: {
  win: BrowserWindow;
  tab: any;
  url: string;
  permission: string;
  opts?: PermOpts;
  PERM: PermDef;
}): Promise<{ done(): void }> {
  const none = { done() {} };
  if (!promptHook) return none;
  try {
    const desc = describe({ url, permission, opts });
    return (await promptHook({ win, tab, url, desc, ai: !!PERM?.promptTrusted || !!opts?.doing })) || none;
  } catch {
    return none;
  }
}

// What a prompt asks, as plain text.
function describe({ url, permission, opts }: { url: string; permission: string; opts?: PermOpts }): string {
  try {
    return renderPermDesc({
      html: textTag,
      bg: null,
      url,
      permId: getPermId(permission),
      permParam: getPermParam(permission),
      permOpts: opts || {},
    });
  } catch {
    return '';
  }
}

function sessionGrants(webContents: WebContents, url: string, permission: string): boolean {
  try {
    const spaceId = filesystem.getSpaceIdForWebContents(webContents.id) || 1;
    return personas.sessionGrants(url, spaceId, permission);
  } catch {
    return false;
  }
}

async function waitForPendingTabRequests(tab: any) {
  var reqs = activeRequests.filter((req) => req.tab === tab);
  if (reqs.length === 0) return;
  let promises: Promise<unknown>[] = [];
  for (let req of reqs) {
    promises.push(new Promise((resolve) => req.cbs.push(resolve)));
  }
  await Promise.all(promises);
}

function getContaining(webContents: WebContents): { win?: BrowserWindow; tab?: any } {
  var tab = tabManager.findTab(webContents);
  if (tab) {
    return { win: tab.browserWindow, tab };
  }
  return {};
}
