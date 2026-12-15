// A drive's widgets on the phone (ADR-0060 amendment): the backend finds the Space's widget cards'
// pages on the loopback gateway, says how far each drive has got (for live widgets), and where each
// drive's widgets are on a home page (mobile/backend/lib/home-widgets.mjs, on a real DriveManager
// with no network). drive-titles.mjs also answers what a drive offers.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createRequire } from 'module';
import path from 'path';
import os from 'os';
import fs from 'fs';
import DriveManager from '../../mobile/backend/lib/drive-manager.mjs';
import { createHomeWidgets, widgetTitles } from '../../mobile/backend/lib/home-widgets.mjs';
import { createDriveTitles } from '../../mobile/backend/lib/drive-titles.mjs';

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

const SPACE = '5'.repeat(64);
const manifest = {
  title: 'Garden Club',
  widgets: [
    { id: 'latest', title: 'Latest posts', src: '/widgets/latest.html', refresh: 'live', height: 180 },
    { id: 'rota', title: 'Watering rota', src: '/widgets/rota.html' },
  ],
};

describe('phone home widgets', () => {
  let store, manager, club, cards;
  const gateway = { urlFor: async (type, key, p) => `http://127.0.0.1:4000${p}#${type}:${key.slice(0, 4)}` };
  beforeEach(async () => {
    store = new Corestore(fs.mkdtempSync(path.join(os.tmpdir(), 'mdt-widgets-')));
    manager = new DriveManager(store, null, { swarm: offline() });
    club = await manager.createDrive('autobase', { title: 'Garden Club' });
    await manager.writeFile('autobase', b4a.from(club.key, 'hex'), club.ns, '/index.json', b4a.from(JSON.stringify(manifest)));
    const ref = (id, title, extra = {}) => ({ drive: club.key, id, title, src: `/widgets/${id}.html`, refresh: 'static', height: 200, ...extra });
    cards = [
      { id: 'c2', at: '2026-12-15T10:00:00.000Z', title: 'Watering rota', widget: ref('rota', 'Watering rota') },
      { id: 'c1', at: '2026-12-14T10:00:00.000Z', title: 'Latest posts', widget: ref('latest', 'Latest posts') },
      { id: 'c3', at: '2026-12-16T10:00:00.000Z', title: 'Old one', widget: ref('old', 'Old one') },
      { id: 'c4', at: '2026-12-16T11:00:00.000Z', title: 'A drawing', source: 'root = Card([])' },
    ];
  });
  afterEach(async () => {
    await manager.close().catch(() => {});
    await store.close().catch(() => {});
  });

  const make = () => createHomeWidgets({
    manager,
    gateway,
    homeCards: async (space) => (space === SPACE ? cards : []),
    allHomes: async () => [{ space: SPACE, name: 'Personal', cards }, { space: '6'.repeat(64), name: 'Garden', cards: cards.slice(0, 1) }],
  });

  it("gives the Space's widget cards with their pages, as the drive lists them now", async () => {
    const list = await make().widgets(SPACE);
    expect(list.map((w) => w.id)).toEqual(['c2', 'c1', 'c3']);
    const latest = list.find((w) => w.id === 'c1');
    expect(latest.widget).toMatchObject({ id: 'latest', refresh: 'live', height: 180, driveTitle: 'Garden Club' });
    expect(latest.url).toBe(`http://127.0.0.1:4000/widgets/latest.html#autobase:${club.key.slice(0, 4)}`);
    expect(latest.type).toBe('autobase');
    const old = list.find((w) => w.id === 'c3');
    expect(old.widget.gone).toBe(true);
    expect(old.url).toBeNull();
    expect(await make().widgets('7'.repeat(64))).toEqual([]);
  });

  it("says how far each drive has got, and moves on when it changes", async () => {
    const hw = make();
    await hw.widgets(SPACE);
    const before = (await hw.versions([{ key: club.key, type: 'autobase' }, { key: 'nope', type: 'autobase' }]))[club.key];
    expect(typeof before).toBe('number');
    await manager.writeFile('autobase', b4a.from(club.key, 'hex'), club.ns, '/posts.json', b4a.from('[]'));
    const after = (await hw.versions([{ key: club.key, type: 'autobase' }]))[club.key];
    expect(after).toBeGreaterThan(before);
    expect(await hw.versions([{ key: 'f'.repeat(64), type: 'hyperdrive' }])).toEqual({ ['f'.repeat(64)]: null });
  });

  it('says where each drive’s widgets are on a home page', async () => {
    const places = await make().places();
    expect(places[club.key]).toEqual([
      { space: SPACE, name: 'Personal', widgets: ['Watering rota', 'Latest posts', 'Old one'] },
      { space: '6'.repeat(64), name: 'Garden', widgets: ['Watering rota'] },
    ]);
  });

  it("My Library's titles carry the widgets a drive offers", async () => {
    const titles = createDriveTitles(manager, { openTimeout: 3000, budget: 8000 });
    const res = await titles.titles([{ key: club.key, type: 'autobase', ns: club.ns }]);
    expect(res.titles).toEqual([{ key: club.key, title: 'Garden Club', type: 'autobase', widgets: ['Latest posts', 'Watering rota'] }]);
    expect(widgetTitles(null)).toEqual([]);
    expect(widgetTitles(b4a.from('not json'))).toEqual([]);
  });
});
