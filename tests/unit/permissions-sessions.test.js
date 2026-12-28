// Every Space's session asks before a site gets a permission (app/bg/ui/permissions.ts): Electron grants
// every ask in a session with no handler, and each Space but Personal has a session of its own.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { EventEmitter } from 'events';

class FakeSession {
  constructor(name) {
    this.name = name;
    this.handlers = [];
  }
  setPermissionRequestHandler(fn) {
    this.handlers.push(fn);
  }
}

const personal = new FakeSession('personal');
let app;
let open = [];
let stored = new Map();
let prompts = [];
let answer = true;

vi.mock('electron', () => ({
  get app() {
    return app;
  },
  session: { defaultSession: personal },
  webContents: { getAllWebContents: () => open },
}));
vi.mock('../../app/bg/hyper/index', () => ({ default: {} }));
vi.mock('../../app/bg/filesystem/index', () => ({ getSpaceIdForWebContents: () => 2 }));
vi.mock('../../app/bg/wc-trust', () => ({ isWcTrusted: (wc) => wc.getURL().startsWith('nomad://') }));
vi.mock('../../app/bg/ui/personas', () => ({ sessionGrants: () => false }));
vi.mock('../../app/bg/dbs/sitedata', () => ({
  getPermission: async (url, perm) => stored.get(`${new URL(url).origin} ${perm}`),
  setPermission: async (url, perm, v) => void stored.set(`${new URL(url).origin} ${perm}`, v ? 1 : 0),
  clearPermission: async (url, perm) => void stored.delete(`${new URL(url).origin} ${perm}`),
}));
vi.mock('../../app/bg/ui/tabs/manager', () => ({
  findTab: (wc) => (wc.noTab ? undefined : { browserWindow: {}, findPane: () => ({}), setActivePane() {} }),
}));
vi.mock('../../app/bg/ui/subwindows/perm-prompt', () => ({
  create: async (_win, _tab, opts) => {
    prompts.push(opts);
    return answer;
  },
}));

const page = (sess, url = 'https://example.com/', more = {}) => ({
  session: sess,
  getURL: () => url,
  isDestroyed: () => false,
  focus() {},
  ...more,
});
const ask = (wc, permission) =>
  new Promise((resolve) => wc.session.handlers[0](wc, permission, resolve, {}));

beforeEach(async () => {
  vi.resetModules();
  app = new EventEmitter();
  personal.handlers = [];
  open = [];
  stored = new Map();
  prompts = [];
  answer = true;
});
const setup = async () => (await import('../../app/bg/ui/permissions')).setup();

describe('permission asks in every session', () => {
  it('guards Personal, sessions with a page open already, and sessions made later, once each', async () => {
    const early = new FakeSession('persist:space-2');
    const late = new FakeSession('persist:space-3');
    open = [page(personal), page(early), page(early)];
    await setup();
    expect(personal.handlers.length).toBe(1);
    expect(early.handlers.length).toBe(1);
    app.emit('web-contents-created', {}, page(late));
    app.emit('web-contents-created', {}, page(late));
    app.emit('web-contents-created', {}, page(personal));
    expect(late.handlers.length).toBe(1);
    expect(personal.handlers.length).toBe(1);
  });

  it("asks the user for a site in another Space, and keeps the answer", async () => {
    await setup();
    const wc = page(new FakeSession('persist:space-2'));
    app.emit('web-contents-created', {}, wc);
    answer = false;
    expect(await ask(wc, 'notifications')).toBe(false);
    expect(prompts.map((p) => p.permission)).toEqual(['notifications']);
    expect(await ask(wc, 'notifications')).toBe(false);
    expect(prompts.length).toBe(1);
  });

  it('refuses what Nomad never gives, and what no tab can ask for, with no prompt', async () => {
    await setup();
    const sess = new FakeSession('persist:space-2');
    const wc = page(sess);
    app.emit('web-contents-created', {}, wc);
    expect(await ask(wc, 'geolocation')).toBe(false);
    expect(await ask(wc, 'clipboard-read')).toBe(false);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await ask(page(sess, undefined, { noTab: true }), 'media')).toBe(false);
    expect(prompts).toEqual([]);
  });

  it("lets a site's Copy button write the clipboard in every Space, with no prompt", async () => {
    const other = new FakeSession('persist:space-2');
    open = [page(personal), page(other)];
    await setup();
    expect(await ask(page(personal), 'clipboard-sanitized-write')).toBe(true);
    expect(await ask(page(other), 'clipboard-sanitized-write')).toBe(true);
    expect(prompts).toEqual([]);
  });
});
