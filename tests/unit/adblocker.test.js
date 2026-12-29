// The ad blocker matches each Space's pages against that Space's own lists (app/bg/adblocker.ts).
// It used to block only in Personal's session, and read the global setting while Settings writes
// the lists per Space, so a change to the lists never reached it.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { EventEmitter } from 'events';

const sessions = new Map();
const sess = (partition) => {
  if (!sessions.has(partition))
    sessions.set(partition, { partition, storagePath: '/p/' + partition });
  return sessions.get(partition);
};
let spaces;
let lists; // space id -> adblock_lists
let built; // urls each engine was built from
let failing;
const spaceEvents = new EventEmitter();

vi.mock('electron', () => ({
  session: {
    get defaultSession() {
      return sess('');
    },
    fromPartition: (p) => sess(p),
  },
}));
vi.mock('../../app/node_modules/cross-fetch', () => ({ default: () => {} }));
vi.mock('../../app/bg/logger', () => ({ child: () => ({ error() {} }) }));
vi.mock('../../app/bg/dbs/settings', () => ({
  getForSpace: async (id) =>
    lists[id] ?? [{ url: 'easy', selected: true }, { url: 'privacy' }],
}));
vi.mock('../../app/bg/dbs/spaces', () => ({
  events: spaceEvents,
  list: async () => spaces,
  getCachedAll: () => spaces,
}));
vi.mock('../../app/node_modules/@cliqz/adblocker', () => ({
  Request: { fromRawDetails: ({ url }) => ({ url }) },
  FiltersEngine: {
    fromLists: async (_fetch, urls) => {
      if (urls.some((u) => failing.has(u))) throw new Error('offline');
      built.push(urls);
      return {
        urls,
        match: ({ url }) => ({
          match: urls.some((u) => url.includes('/' + u + '/')),
        }),
      };
    },
  },
}));

let ab;
beforeEach(async () => {
  vi.resetModules();
  spaceEvents.removeAllListeners();
  sessions.clear();
  spaces = [
    { id: 1, partition: '' },
    { id: 2, partition: 'persist:space-2' },
    { id: 3, partition: 'persist:space-3' },
  ];
  lists = {};
  built = [];
  failing = new Set();
  ab = await import('../../app/bg/adblocker');
});

const blocked = (url, partition) =>
  new Promise((resolve) =>
    ab.onBeforeRequest({ url }, (r) => resolve(r.cancel), sess(partition)),
  );

describe('ad blocker in every Space', () => {
  it('blocks in Personal and in every other Space, sharing one engine for the same lists', async () => {
    await ab.setup();
    expect(await blocked('https://x.test/easy/ad.js', '')).toBe(true);
    expect(await blocked('https://x.test/easy/ad.js', 'persist:space-2')).toBe(
      true,
    );
    expect(await blocked('https://x.test/easy/ad.js', 'persist:space-3')).toBe(
      true,
    );
    expect(await blocked('https://x.test/page.js', 'persist:space-2')).toBe(
      false,
    );
    expect(built).toEqual([['easy']]);
  });

  it("uses each Space's own lists, and none where a Space turned them all off", async () => {
    lists[2] = [
      { url: 'easy', selected: true },
      { url: 'privacy', selected: true },
    ];
    lists[3] = [{ url: 'easy' }];
    await ab.setup();
    expect(
      await blocked('https://x.test/privacy/t.js', 'persist:space-2'),
    ).toBe(true);
    expect(await blocked('https://x.test/privacy/t.js', '')).toBe(false);
    expect(await blocked('https://x.test/easy/ad.js', 'persist:space-3')).toBe(
      false,
    );
  });

  it('picks up a change to the lists on the next setup, and a new Space', async () => {
    await ab.setup();
    lists[1] = [{ url: 'privacy', selected: true }];
    await ab.setup();
    expect(await blocked('https://x.test/privacy/t.js', '')).toBe(true);
    expect(await blocked('https://x.test/easy/ad.js', '')).toBe(false);
    spaces.push({ id: 4, partition: 'persist:space-4' });
    lists[4] = [{ url: 'easy', selected: true }];
    // before the rebuild a new Space gets Personal's lists
    expect(
      await blocked('https://x.test/privacy/t.js', 'persist:space-4'),
    ).toBe(true);
    spaceEvents.emit('changed');
    await ab.setup();
    expect(await blocked('https://x.test/easy/ad.js', 'persist:space-4')).toBe(
      true,
    );
  });

  it("keeps other Spaces blocking when one Space's list can't be fetched, and retries it", async () => {
    lists[2] = [{ url: 'broken', selected: true }];
    failing.add('broken');
    await ab.setup();
    expect(await blocked('https://x.test/easy/ad.js', '')).toBe(true);
    expect(
      await blocked('https://x.test/broken/ad.js', 'persist:space-2'),
    ).toBe(false);
    failing.clear();
    await ab.setup();
    expect(
      await blocked('https://x.test/broken/ad.js', 'persist:space-2'),
    ).toBe(true);
  });

  it('never blocks nomad: or blob: URLs', async () => {
    lists[1] = [{ url: 'easy', selected: true }];
    await ab.setup();
    expect(await blocked('nomad://x/easy/a.js', '')).toBe(false);
  });

  it('listKey ignores order, repeats and unselected lists', () => {
    expect(
      ab.listKey([
        { url: 'b', selected: true },
        { url: 'a', selected: true },
        { url: 'b', selected: true },
        { url: 'c' },
      ]),
    ).toBe('a\nb');
    expect(ab.listKey(undefined)).toBe('');
  });
});
