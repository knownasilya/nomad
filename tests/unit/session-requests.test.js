// Every Space's session gets the same request checks (app/bg/session-requests.ts): the ad blocker
// and the nomad:// and private-drive guards ran only in Personal's default session, so pages in
// every other Space loaded their ads and reached what those guards keep from web pages.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { EventEmitter } from 'events';

class FakeSession {
  constructor(name) {
    this.name = name;
    this.before = [];
    this.completed = [];
    this.verify = [];
    this.webRequest = {
      onBeforeRequest: (fn) => this.before.push(fn),
      onCompleted: (fn) => this.completed.push(fn),
    };
  }
  setCertificateVerifyProc(fn) {
    this.verify.push(fn);
  }
}

const personal = new FakeSession('personal');
let app;
let open = [];

vi.mock('electron', () => ({
  get app() {
    return app;
  },
  session: { defaultSession: personal },
  webContents: { getAllWebContents: () => open },
}));

const page = (sess) => ({ session: sess });
const hooks = {
  onBeforeRequest() {},
  onCompleted() {},
  verifyCertificate() {},
};

beforeEach(() => {
  vi.resetModules();
  app = new EventEmitter();
  for (const k of ['before', 'completed', 'verify']) personal[k] = [];
  open = [];
});

const load = () => import('../../app/bg/session-requests');

describe('request hooks in every session', () => {
  it('sets up Personal, sessions with a page open already, and sessions made later, once each', async () => {
    const early = new FakeSession('persist:space-2');
    const late = new FakeSession('persist:space-3');
    open = [page(personal), page(early), page(early)];
    (await load()).setup(hooks);
    app.emit('web-contents-created', {}, page(late));
    app.emit('web-contents-created', {}, page(late));
    app.emit('web-contents-created', {}, page(personal));
    for (const s of [personal, early, late]) {
      expect(s.before.length).toBe(1);
      expect(s.completed).toEqual([hooks.onCompleted]);
      expect(s.verify).toEqual([hooks.verifyCertificate]);
    }
  });

  it('tells the request hook which session the request is in', async () => {
    const seen = [];
    const space = new FakeSession('persist:space-2');
    open = [page(space)];
    (await load()).setup({
      ...hooks,
      onBeforeRequest: (d, cb, sess) => seen.push([d.url, sess.name]),
    });
    space.before[0]({ url: 'https://ads.example/x.js' }, () => {});
    personal.before[0]({ url: 'https://example.com/' }, () => {});
    expect(seen).toEqual([
      ['https://ads.example/x.js', 'persist:space-2'],
      ['https://example.com/', 'personal'],
    ]);
  });

  it('does nothing before setup, and skips a page with no session', async () => {
    const m = await load();
    const s = new FakeSession('persist:space-4');
    m.guardSession(s);
    expect(s.before).toEqual([]);
    m.setup(hooks);
    expect(() => app.emit('web-contents-created', {}, {})).not.toThrow();
    m.guardSession(s);
    expect(s.before.length).toBe(1);
  });
});
