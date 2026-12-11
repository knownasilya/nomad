// My Library's drive names on the phone: the backend reads each drive's own title
// (mobile/backend/lib/drive-titles.mjs, on a real DriveManager with no network), and the UI keeps
// them and shows them in place of keys (mobile/lib/driveTitles.ts).

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createRequire } from 'module';
import path from 'path';
import os from 'os';
import fs from 'fs';
import DriveManager from '../../mobile/backend/lib/drive-manager.mjs';
import { createDriveTitles } from '../../mobile/backend/lib/drive-titles.mjs';
import {
  parseTitleCache, mergeTitles, drivesToAsk, withTitles, keyOfDrive, MAX_TITLES, REFRESH_MS,
} from '../../mobile/lib/driveTitles.ts';

const rq = createRequire(path.join(process.cwd(), 'mobile', 'package.json'));
const Corestore = rq('corestore');
const b4a = rq('b4a');

const offline = () => ({
  connections: new Set(),
  on() {},
  join: () => ({ flushed: async () => {}, destroy() {} }),
  flush: async () => {},
  destroy: async () => {},
});

describe('backend drive titles', () => {
  let store, manager, titles;
  beforeEach(async () => {
    store = new Corestore(fs.mkdtempSync(path.join(os.tmpdir(), 'mdt-titles-')));
    manager = new DriveManager(store, null, { swarm: offline() });
    titles = createDriveTitles(manager, { openTimeout: 3000, budget: 8000 });
  });
  afterEach(async () => {
    await manager.close().catch(() => {});
    await store.close().catch(() => {});
  });

  it('reads the title of each kind of drive, with or without its type', async () => {
    const garden = await manager.createDrive('autobase', { title: 'Garden' });
    const trip = await manager.createDrive('hyperdrive', { title: 'Trip to Lisbon' });
    const res = await titles.titles([
      { key: garden.key, type: 'autobase', ns: garden.ns },
      { key: trip.key, type: 'hyperdrive', ns: trip.ns },
    ]);
    expect(res.missing).toBe(0);
    expect(res.titles).toEqual(expect.arrayContaining([
      { key: garden.key, title: 'Garden', type: 'autobase' },
      { key: trip.key, title: 'Trip to Lisbon', type: 'hyperdrive' },
    ]));
  });

  it('finds the type of a drive listed by key only', async () => {
    const recipes = await manager.createDrive('hyperdrive', { title: 'Recipes' });
    const res = await titles.titles([{ key: recipes.key.toUpperCase(), ns: recipes.ns }]);
    expect(res.titles).toEqual([{ key: recipes.key, title: 'Recipes', type: 'hyperdrive' }]);
  });

  it('tries the other type when a drive listed by key only isn’t a Hyperdrive', async () => {
    const shared = await manager.createDrive('autobase', { title: 'Shared plans' });
    const res = await titles.titles([{ key: shared.key }]);
    expect(res.titles).toEqual([{ key: shared.key, title: 'Shared plans', type: 'autobase' }]);
    expect(manager.drives.has(manager.cacheKey('hyperdrive', shared.key))).toBe(false);
  });

  it('falls back to index.html and index.md for a drive with no title in index.json', async () => {
    const d = await manager.createDrive('autobase', { title: 'x' });
    const key = b4a.from(d.key, 'hex');
    await manager.writeFile('autobase', key, d.ns, '/index.json', b4a.from('{}'));
    await manager.writeFile('autobase', key, d.ns, '/index.html', b4a.from('<title>Our &amp; place</title>'));
    const res = await titles.titles([{ key: d.key, type: 'autobase', ns: d.ns }]);
    expect(res.titles[0].title).toBe('Our & place');
  });

  it('skips what isn’t a drive key and leaves out a drive it can’t read', async () => {
    const res = await titles.titles([{ key: 'nope' }, null, { key: 'f'.repeat(64), type: 'autobase' }]);
    expect(res.titles).toEqual([]);
    expect(res.missing).toBe(1);
  });
});

const K = (c) => c.repeat(64);
const drive = (c, name, type = 'autobase', extra = {}) => ({ url: `hyper://${K(c)}/`, name, type, ts: 1, ...extra });

describe('kept titles', () => {
  it('keeps only titles for drive keys', () => {
    const raw = JSON.stringify({
      [K('a')]: { title: '  Family   recipes ', type: 'autobase', at: 5 },
      [K('b')]: { title: 'Trip', type: 'bogus', at: 6 },
      [K('c')]: { title: '', at: 7 },
      [K('d')]: { title: 'No time' },
      nope: { title: 'x', at: 1 },
    });
    expect(parseTitleCache(raw)).toEqual({
      [K('a')]: { title: 'Family recipes', type: 'autobase', at: 5 },
      [K('b')]: { title: 'Trip', at: 6 },
    });
    for (const bad of [null, '', '{', '[]', '"x"']) expect(parseTitleCache(bad)).toEqual({});
  });

  it('adds answers and keeps the newest', () => {
    const merged = mergeTitles({ [K('a')]: { title: 'Old', at: 1 } }, [
      { key: K('A'), title: 'New', type: 'hyperdrive' },
      { key: 'bad', title: 'x' },
      { key: K('b'), title: '   ' },
    ], 10);
    expect(merged).toEqual({ [K('a')]: { title: 'New', type: 'hyperdrive', at: 10 } });
    const many = {};
    for (let i = 0; i < MAX_TITLES; i++) many[i.toString(16).padStart(64, '0')] = { title: 't', at: i };
    const capped = mergeTitles(many, [{ key: K('f'), title: 'Newest' }], 1e6);
    expect(Object.keys(capped)).toHaveLength(MAX_TITLES);
    expect(capped[K('f')].title).toBe('Newest');
    expect(capped['0'.repeat(64)]).toBeUndefined();
  });

  it('asks about drives with no title or an old one, once each', () => {
    const now = 1e6;
    const cache = { [K('a')]: { title: 'A', at: now - 1000 }, [K('b')]: { title: 'B', at: now - REFRESH_MS - 1 } };
    const drives = [drive('a', 'A'), drive('b', 'B'), drive('c', 'ccc'), drive('c', 'ccc again'), drive('d', 'D'), { url: 'hyper://short/', name: 'x', type: 'autobase', ts: 0 }];
    expect(drivesToAsk(drives, cache, now, new Set([K('d')])).map((d) => keyOfDrive(d.url))).toEqual([K('b'), K('c')]);
  });

  it('shows each drive’s kept title, and its type where the list had none', () => {
    const cache = { [K('a')]: { title: 'Family recipes', type: 'hyperdrive', at: 1 }, [K('b')]: { title: 'Trip', type: 'hyperdrive', at: 1 } };
    const drives = [drive('a', 'aaaaaa…aaaa', 'autobase', { type: undefined }), drive('b', 'Trip', 'autobase', { ns: 'n' }), drive('c', 'Garden')];
    const out = withTitles(drives, cache);
    expect(out.map((d) => [d.name, d.type])).toEqual([['Family recipes', 'hyperdrive'], ['Trip', 'autobase'], ['Garden', 'autobase']]);
    expect(out[1]).toBe(drives[1]);
    expect(out[1].ns).toBe('n');
    const same = [drive('b', 'Trip', 'hyperdrive')];
    expect(withTitles(same, cache)).toBe(same);
  });
});
