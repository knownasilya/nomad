import { describe, it, expect, vi } from 'vitest';
import {
  accessorOf,
  accessorKey,
  addNote,
  forPage,
  stateOf,
  didText,
  agoText,
  rowsFor,
  siteKey,
  MAX_ENTRIES,
  KEEP_MS,
} from '../../app/lib/page-access.ts';

vi.mock('../../app/bg/ai/chat-store', () => ({
  findSession: async (_sender, id) => (id === 'chat1' ? { id, title: 'Trip plan' } : null),
}));
vi.mock('../../app/bg/ai/jobs', () => ({
  get: (id) => (id === 'job1' ? { id, title: 'Morning digest' } : null),
}));

const store = await import('../../app/bg/ui/page-access.ts');

const sidebar = { kind: 'sidebar', chat: 'chat1', space: 'a'.repeat(64) };
const job = { kind: 'job', job: 'job1' };

function fakeWc(id, url) {
  const listeners = {};
  return {
    id,
    url,
    getURL() {
      return this.url;
    },
    isDestroyed: () => false,
    once(ev, fn) {
      listeners[ev] = fn;
    },
    destroy() {
      listeners.destroyed?.();
    },
  };
}

describe('accessorOf', () => {
  it('records the sidebar, Jobs and other programs, never a page or the phone', () => {
    expect(accessorOf({ stage: 'sidebar', chat: 'c', space: 's' })).toEqual({ kind: 'sidebar', chat: 'c', space: 's' });
    expect(accessorOf({ stage: 'sidebar' })).toEqual({ kind: 'sidebar', chat: null, space: null });
    expect(accessorOf({ stage: 'job', job: 'j', chat: 'c' })).toEqual({ kind: 'job', job: 'j', chat: 'c' });
    expect(accessorOf({ stage: 'job' })).toBe(null);
    expect(accessorOf({ stage: 'outside' })).toEqual({ kind: 'outside' });
    expect(accessorOf({ stage: 'page' })).toBe(null);
    expect(accessorOf({ stage: 'phone', chat: 'c' })).toBe(null);
    expect(accessorOf(null)).toBe(null);
  });

  it('keys one entry per chat or Job', () => {
    expect(accessorKey(sidebar)).toBe('sidebar:chat1');
    expect(accessorKey(job)).toBe('job:job1');
    expect(accessorKey({ kind: 'outside' })).toBe('outside');
  });
});

describe('siteKey', () => {
  it('is the scheme and host', () => {
    expect(siteKey('https://Example.com/a?b#c')).toBe('https://example.com');
    expect(siteKey('hyper://abc123/x/y')).toBe('hyper://abc123');
    expect(siteKey('about:blank')).toBe('about:blank');
  });
});

describe('addNote', () => {
  it('merges what one caller did, newest caller first', () => {
    let { list, changed } = addNote([], sidebar, { did: 'read', url: 'https://a.com/1' }, 1000);
    expect(changed).toBe(true);
    ({ list, changed } = addNote(list, sidebar, { did: 'read', url: 'https://a.com/2' }, 2000));
    expect(changed).toBe(false); // nothing the location bar shows changed
    ({ list, changed } = addNote(list, sidebar, { did: 'control', url: 'https://a.com/2', doing: 'Filling in the form' }, 3000));
    expect(changed).toBe(true);
    ({ list } = addNote(list, job, { did: 'open', url: 'https://a.com/2' }, 4000));
    expect(list.map((e) => e.key)).toEqual(['job:job1', 'sidebar:chat1']);
    const s = list[1];
    expect(s.did).toEqual(['read', 'control']);
    expect(s.first).toBe(1000);
    expect(s.last).toBe(3000);
    expect(s.doing).toBe('Filling in the form');
  });

  it('keeps tools and packages, clipped and capped', () => {
    let list = [];
    for (let i = 0; i < 8; i++) {
      ({ list } = addNote(list, sidebar, { did: 'tool', url: 'https://a.com', tool: `t${i}`, viaPackage: i < 2 ? '@me/x' : null }, i));
    }
    expect(list[0].tools).toEqual(['t0', 't1', 't2', 't3', 't4']);
    expect(list[0].packages).toEqual(['@me/x']);
    ({ list } = addNote(list, sidebar, { did: 'read', url: 'https://a.com', doing: 'x'.repeat(200) }, 9));
    expect(list[0].doing.length).toBe(80);
  });

  it('keeps at most MAX_ENTRIES callers, and drops old ones', () => {
    let list = [];
    for (let i = 0; i < MAX_ENTRIES + 3; i++) {
      ({ list } = addNote(list, { kind: 'job', job: `j${i}` }, { did: 'read', url: 'https://a.com' }, i));
    }
    expect(list.length).toBe(MAX_ENTRIES);
    expect(list[0].key).toBe(`job:j${MAX_ENTRIES + 2}`);
    ({ list } = addNote(list, sidebar, { did: 'read', url: 'https://a.com' }, KEEP_MS + 100));
    expect(list.map((e) => e.key)).toEqual(['sidebar:chat1']);
  });
});

describe('forPage and stateOf', () => {
  it('shows only what used this site', () => {
    let { list } = addNote([], sidebar, { did: 'read', url: 'https://a.com/x' }, 0);
    ({ list } = addNote(list, job, { did: 'read', url: 'https://b.com/' }, 0));
    expect(forPage(list, 'https://a.com/y', 10).map((e) => e.key)).toEqual(['sidebar:chat1']);
    expect(stateOf(list, 'https://a.com/', 10)).toEqual({ now: 0, recent: 1 });
    expect(stateOf(list, 'https://c.com/', 10)).toBe(null);
    list[0].live = 1;
    expect(stateOf(list, 'https://b.com/', 10)).toEqual({ now: 1, recent: 1 });
  });
});

describe('text', () => {
  it('says what was done in a set order', () => {
    expect(didText({ did: ['control', 'read'], tools: [] })).toBe('Read it and clicked and typed');
    expect(didText({ did: ['tool'], tools: ['search_flights'] })).toBe('Used its tool “search_flights”');
    expect(didText({ did: ['tool', 'screenshot', 'read'], tools: ['a', 'b'] })).toBe(
      'Read it, took a screenshot and used its tools'
    );
    expect(didText({ did: ['highlight'], tools: [] })).toBe('Highlighted text');
  });

  it('says how long ago', () => {
    expect(agoText(0, 30_000)).toBe('just now');
    expect(agoText(0, 5 * 60_000)).toBe('5 min ago');
    expect(agoText(0, 2 * 3600_000)).toBe('2 h ago');
  });
});

describe('rowsFor', () => {
  it('names each caller and what opens it', () => {
    let { list } = addNote([], sidebar, { did: 'read', url: 'https://a.com', doing: 'Summing up the page' }, 0);
    ({ list } = addNote(list, job, { did: 'open', url: 'https://a.com', jobModule: true }, 0));
    ({ list } = addNote(list, { kind: 'outside' }, { did: 'screenshot', url: 'https://a.com' }, 0));
    ({ list } = addNote(list, { kind: 'sidebar' }, { did: 'read', url: 'https://a.com', viaPackage: '@me/scrape' }, 0));
    list.find((e) => e.key === 'sidebar:chat1').live = 1;
    const rows = rowsFor(list, 'https://a.com', 120_000, { 'sidebar:chat1': 'Trip plan' }, new Set(['sidebar:chat1']));
    const byKey = Object.fromEntries(rows.map((r) => [r.key, r]));
    expect(byKey['sidebar:chat1']).toMatchObject({
      title: 'AI chat “Trip plan”',
      detail: 'Read it · now',
      doing: 'Summing up the page',
      live: true,
      canStop: true,
      open: { kind: 'chat', id: 'chat1', space: sidebar.space },
    });
    expect(byKey['job:job1']).toMatchObject({
      title: 'An AI Job',
      detail: 'Opened it · 2 min ago',
      via: 'Through its job.js',
      doing: '',
      canStop: false,
      open: { kind: 'job', id: 'job1' },
    });
    expect(byKey.outside).toMatchObject({ title: 'A program on this computer', open: null });
    expect(byKey['sidebar:']).toMatchObject({
      title: 'The AI Sidebar',
      via: 'Through your package @me/scrape',
      open: null,
    });
  });
});

describe('the store (bg/ui/page-access.ts)', () => {
  it('counts a turn live until it ends, and tells the location bar', async () => {
    const wc = fakeWc(1, 'https://a.com/page');
    const changes = [];
    const onChange = (id) => changes.push(id);
    store.events.on('changed', onChange);
    const stop = vi.fn();
    const turn = store.openTurn(sidebar, stop);
    expect(store.stateFor(wc)).toBe(null);
    turn.note(wc, 'read', { doing: 'Reading the article' });
    expect(store.stateFor(wc)).toEqual({ now: 1, recent: 1 });
    turn.note(wc, 'read');
    expect(changes).toEqual([1]); // the second read changed nothing the bar shows

    const rows = await store.rowsForTab(wc, null);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ title: 'AI chat “Trip plan”', live: true, canStop: true, doing: 'Reading the article' });
    expect(store.openTarget(wc, rows[0].key)).toEqual(sidebar);
    expect(store.stop(wc, rows[0].key)).toBe(true);
    expect(stop).toHaveBeenCalledTimes(1);

    turn.end();
    expect(store.stateFor(wc)).toEqual({ now: 0, recent: 1 });
    expect(changes).toEqual([1, 1]);
    turn.note(wc, 'control'); // an ended turn notes nothing
    expect((await store.rowsForTab(wc, null))[0]).toMatchObject({ live: false, canStop: false, detail: 'Read it · just now' });

    // Another site in the same tab shows nothing; the tab's list goes when it closes.
    wc.url = 'https://b.com/';
    expect(store.stateFor(wc)).toBe(null);
    wc.url = 'https://a.com/other';
    expect(store.stateFor(wc)).not.toBe(null);
    wc.destroy();
    expect(store.stateFor(wc)).toBe(null);
    store.events.off('changed', onChange);
  });

  it('names Jobs, keeps two turns of one caller live, and records nothing for no one', async () => {
    const wc = fakeWc(2, 'https://a.com/');
    const a = store.openTurn(job, () => {});
    const b = store.openTurn(job, null);
    a.note(wc, 'open');
    b.note(wc, 'read', { jobModule: true });
    expect(store.stateFor(wc)).toEqual({ now: 1, recent: 1 });
    a.end();
    expect(store.stateFor(wc)).toEqual({ now: 1, recent: 1 });
    expect((await store.rowsForTab(wc, null))[0]).toMatchObject({ title: 'Job “Morning digest”', via: 'Through its job.js' });
    b.end();
    expect(store.stateFor(wc)).toEqual({ now: 0, recent: 1 });

    const none = store.openTurn(null);
    none.note(fakeWc(3, 'https://c.com/'), 'read');
    expect(store.stateFor(fakeWc(3, 'https://c.com/'))).toBe(null);
  });
});
