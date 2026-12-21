import { describe, it, expect } from 'vitest';
import {
  parseArcSidebar,
  flattenTabs,
  importableUrl,
  nearestSpaceColor,
  matchSpace,
  summarize,
  planSpace,
  targetSpaces,
  freeSpaceName,
  resolveInto,
} from '../../shared/arc-import.mjs';

// A StorableSidebar.json shaped like a recent Arc's (1.7x): alternating id/object lists, a newer
// Space with newContainerIDs, an older one with containerIDs, folders, a split view, an easel, a
// custom profile with its own Favorites.
function tab(id, parentID, url, savedTitle, title = null) {
  return [id, { id, parentID, childrenIds: [], title, data: { tab: { savedURL: url, savedTitle } } }];
}
function container(id, children, containerType) {
  return [id, { id, parentID: null, childrenIds: children, title: null, data: { itemContainer: { containerType } } }];
}
function folder(id, parentID, title, children) {
  return [id, { id, parentID, childrenIds: children, title, data: { list: {} } }];
}
function color(red, green, blue) {
  return { red, green, blue, alpha: 1, colorSpace: 'extendedSRGB' };
}

function sample() {
  const items = [
    ...container('fav-default', ['f1', 'f2'], { topApps: { _0: { default: {} } } }),
    ...tab('f1', 'fav-default', 'https://mail.google.com/mail/u/0/', 'Gmail'),
    ...tab('f2', 'fav-default', 'https://calendar.google.com/', 'Calendar'),
    ...container('fav-p1', ['f3'], { topApps: { _0: { custom: { _0: { directoryBasename: 'Profile 1' } } } } }),
    ...tab('f3', 'fav-p1', 'https://outlook.office.com/', 'Outlook'),

    // Work: pinned has a tab, a folder with a subfolder, a split view and an easel
    ...container('work-pinned', ['w1', 'wf', 'ws', 'we', 'w-arc'], { spaceItems: { _0: 'work' } }),
    ...tab('w1', 'work-pinned', 'https://github.com/knownasilya/nomad', 'nomad · GitHub', 'Nomad repo'),
    ...tab('w1a', 'w1', 'https://github.com/knownasilya/nomad/pulls', 'Pulls'),
    ...folder('wf', 'work-pinned', 'Docs', ['wf1', 'wsub']),
    ...tab('wf1', 'wf', 'https://docs.example.com/a', 'Doc A'),
    ...folder('wsub', 'wf', 'Specs', ['wsub1']),
    ...tab('wsub1', 'wsub', 'https://specs.example.com/', 'Spec'),
    ...['ws', { id: 'ws', parentID: 'work-pinned', childrenIds: ['ws1', 'ws2'], data: { splitView: { layoutOrientation: 'horizontal' } } }],
    ...tab('ws1', 'ws', 'https://left.example.com/', 'Left'),
    ...tab('ws2', 'ws', 'https://right.example.com/', 'Right'),
    ...['we', { id: 'we', parentID: 'work-pinned', childrenIds: [], title: 'Board', data: { easel: { easelID: 'x' } } }],
    ...tab('w-arc', 'work-pinned', 'arc://settings', 'Settings'),
    ...container('work-unpinned', ['wt1', 'wt2'], { spaceItems: { _0: 'work' } }),
    ...tab('wt1', 'work-unpinned', 'https://news.ycombinator.com/', 'HN'),
    ...tab('wt2', 'work-unpinned', 'https://example.org/', 'Example'),

    // Home (older containerIDs, no container items: order comes from the file)
    ...tab('h1', 'home-pinned', 'https://www.youtube.com/', 'YouTube'),
    ...tab('h2', 'home-pinned', 'https://mail.google.com/mail/u/0/', 'Gmail'),
  ];
  return {
    sidebar: {
      containers: [
        { global: {} },
        {
          spaces: [
            'work',
            {
              id: 'work',
              title: 'Work',
              profile: { default: true },
              newContainerIDs: [{ pinned: {} }, 'work-pinned', { unpinned: { _0: { shared: {} } } }, 'work-unpinned'],
              customInfo: {
                iconType: { emoji_v2: '💼' },
                windowTheme: {
                  primaryColorPalette: { midTone: color(0.2, 0.45, 0.85), background: color(0.9, 0.9, 0.9) },
                },
              },
            },
            'home',
            {
              id: 'home',
              title: 'Home',
              profile: { custom: { _0: { directoryBasename: 'Profile 1', machineID: 'm' } } },
              containerIDs: ['pinned', 'home-pinned', 'unpinned', 'home-unpinned'],
              customInfo: { windowTheme: { background: { single: { _0: { style: { color: { _0: { blendedSingleColor: { _0: { color: color(0.85, 0.3, 0.25) } } } } } } } } } },
            },
            'nameless',
            { id: 'nameless', newContainerIDs: [{ pinned: {} }, 'none'] },
          ],
          items,
          topAppsContainerIDs: [
            { default: {} },
            'fav-default',
            { custom: { _0: { directoryBasename: 'Profile 1', machineID: 'm' } } },
            'fav-p1',
          ],
        },
      ],
    },
    sidebarSyncState: {},
  };
}

describe('parseArcSidebar', () => {
  it('reads Spaces, folders and split views, and leaves the Favorites out', () => {
    const { spaces, skipped } = parseArcSidebar(JSON.stringify(sample()));
    expect(spaces.map((s) => s.title)).toEqual(['Work', 'Home', 'Space 1']);
    const work = spaces[0];
    expect(work.pinned).toEqual([
      { kind: 'tab', url: 'https://github.com/knownasilya/nomad', title: 'Nomad repo' },
      { kind: 'tab', url: 'https://github.com/knownasilya/nomad/pulls', title: 'Pulls' },
      {
        kind: 'folder',
        title: 'Docs',
        children: [
          { kind: 'tab', url: 'https://docs.example.com/a', title: 'Doc A' },
          { kind: 'folder', title: 'Specs', children: [{ kind: 'tab', url: 'https://specs.example.com/', title: 'Spec' }] },
        ],
      },
      { kind: 'tab', url: 'https://left.example.com/', title: 'Left' },
      { kind: 'tab', url: 'https://right.example.com/', title: 'Right' },
    ]);
    expect(work.today).toBe(2);
    expect(work).not.toHaveProperty('favorites');
    expect(spaces[1].pinned.map((t) => t.title)).toEqual(['YouTube', 'Gmail']);
    expect(spaces[2].pinned).toEqual([]);
    expect(skipped).toBe(2); // the easel and arc://settings
  });

  it('takes the Space colors from the theme', () => {
    const { spaces } = parseArcSidebar(sample());
    expect(spaces[0].color).toBe('#2b9fd4');
    expect(spaces[1].color).toBe('#e85d4a');
    expect(spaces[2].color).toBe(null);
  });

  it('never takes a Favorite as a pinned tab', () => {
    const { spaces } = parseArcSidebar(sample());
    const urls = spaces.flatMap((s) => flattenTabs(s.pinned).map((t) => t.url));
    expect(urls).not.toContain('https://calendar.google.com/');
    expect(urls).not.toContain('https://outlook.office.com/');
  });

  it('refuses a file that isn’t the sidebar', () => {
    expect(() => parseArcSidebar('not json')).toThrow(/isn’t JSON/);
    expect(() => parseArcSidebar({ roots: {} })).toThrow(/no Spaces/);
  });

  it('survives a parent loop', () => {
    const data = sample();
    const items = data.sidebar.containers[1].items;
    items.push(...folder('loop', 'loop', 'Loop', ['loop']));
    items.find((x) => x?.id === 'work-pinned').childrenIds.push('loop');
    const { spaces } = parseArcSidebar(data);
    expect(spaces[0].pinned.at(-1)).toEqual({ kind: 'folder', title: 'Loop', children: [] });
  });
});

describe('importableUrl', () => {
  it('keeps web pages and drives only', () => {
    expect(importableUrl('https://a.com/x')).toBe('https://a.com/x');
    expect(importableUrl('hyper://abc/')).toBe('hyper://abc/');
    expect(importableUrl('arc://settings')).toBe('');
    expect(importableUrl('chrome://extensions')).toBe('');
    expect(importableUrl('file:///Users/me/a.pdf')).toBe('');
    expect(importableUrl('')).toBe('');
  });
});

describe('nearestSpaceColor', () => {
  it('matches by hue and grays out washed-out colors', () => {
    expect(nearestSpaceColor({ r: 0.1, g: 0.7, b: 0.35 })).toBe('#3ab36e');
    expect(nearestSpaceColor({ r: 0.5, g: 0.5, b: 0.52 })).toBe('#607d8b');
    expect(nearestSpaceColor({ r: 0.9, g: 0.1, b: 0.55 })).toBe('#e91e8c');
    expect(nearestSpaceColor(null)).toBe(null);
  });
});

describe('flattenTabs', () => {
  it('gives folder paths', () => {
    const { spaces } = parseArcSidebar(sample());
    expect(flattenTabs(spaces[0].pinned).map((t) => t.folder)).toEqual(['', '', 'Docs', 'Docs/Specs', '', '']);
  });
  it('keeps a slash in a folder name from nesting', () => {
    const nodes = [{ kind: 'folder', title: 'Read/Watch', children: [{ kind: 'tab', url: 'https://a.com/', title: 'A' }] }];
    expect(flattenTabs(nodes)[0].folder).toBe('Read-Watch');
  });
});

describe('matchSpace and summarize', () => {
  const existing = [
    { id: 1, name: 'Personal' },
    { id: 4, name: '  work ' },
  ];
  it('reuses a Space with the same name', () => {
    expect(matchSpace('Work', existing)).toEqual(existing[1]);
    expect(matchSpace('Home', existing)).toBe(null);
  });
  it('counts what each Space brings', () => {
    const [work, home] = summarize(parseArcSidebar(sample()), existing);
    expect(work).toMatchObject({ title: 'Work', pinned: 4, inFolders: 2, folders: 2, today: 2, into: { id: 4 } });
    expect(home).toMatchObject({ title: 'Home', pinned: 2, inFolders: 0, into: null });
    expect(work).not.toHaveProperty('favorites');
  });
});

describe('planSpace', () => {
  const { spaces } = parseArcSidebar(sample());
  it('bookmarks the pinned tabs in their folders and pins nothing', () => {
    const plan = planSpace(spaces[0], [{ id: 4, name: 'Work' }]);
    expect(plan.spaceId).toBe(4);
    expect(plan.pins).toEqual([]);
    expect(plan.bookmarks.map((b) => [b.title, b.folder])).toEqual([
      ['Nomad repo', ''],
      ['Pulls', ''],
      ['Doc A', 'Docs'],
      ['Spec', 'Docs/Specs'],
      ['Left', ''],
      ['Right', ''],
    ]);
  });
  it('pins the top-level tabs too when asked', () => {
    const plan = planSpace(spaces[0], [], { pinTabs: true });
    expect(plan.pins.map((p) => p.title)).toEqual(['Nomad repo', 'Pulls', 'Left', 'Right']);
    expect(plan.bookmarks).toEqual([
      { href: 'https://docs.example.com/a', title: 'Doc A', folder: 'Docs' },
      { href: 'https://specs.example.com/', title: 'Spec', folder: 'Docs/Specs' },
    ]);
  });
  it('bookmarks the top level when pinTabs is off', () => {
    const plan = planSpace(spaces[0], [], { pinTabs: false });
    expect(plan.spaceId).toBe(null);
    expect(plan.pins).toEqual([]);
    expect(plan.bookmarks.map((b) => b.title)).toEqual(['Nomad repo', 'Pulls', 'Doc A', 'Spec', 'Left', 'Right']);
  });
  it('doesn’t pin or bookmark a page twice', () => {
    const plan = planSpace(spaces[1], [], { pinTabs: true });
    expect(plan.pins.map((p) => p.url)).toEqual([
      'https://www.youtube.com/',
      'https://mail.google.com/mail/u/0/',
    ]);
    expect(plan.bookmarks).toEqual([]);
  });
  it('bookmarks what the pin cap leaves out', () => {
    const many = {
      ...spaces[2],
      pinned: Array.from({ length: 105 }, (_, i) => ({ kind: 'tab', url: `https://a${i}.com/`, title: `A${i}` })),
    };
    const plan = planSpace(many, [], { pinTabs: true });
    expect(plan.pins).toHaveLength(100);
    expect(plan.bookmarks).toHaveLength(5);
    expect(plan.color).toBe('#6c6cff');
  });
});

describe('choosing where an Arc Space goes', () => {
  const { spaces } = parseArcSidebar(sample());
  const existing = [
    { id: 1, name: 'Personal', color: '#6c6cff', role: null },
    { id: 4, name: 'Work', color: '#2b9fd4', role: null },
    { id: 7, name: 'Family', color: '#e85d4a', role: 'viewer' },
    { id: 8, name: 'Home', role: 'viewer' },
  ];

  it('offers every Space but one the user can only view', () => {
    expect(targetSpaces(existing).map((s) => s.id)).toEqual([1, 4]);
  });

  it('defaults to the Space with the name, but never one the user can only view', () => {
    expect(resolveInto('Work', existing)).toEqual({ space: existing[1], fresh: false });
    expect(resolveInto('Home', existing)).toEqual({ space: null, fresh: false });
    const [, home] = summarize(parseArcSidebar(sample()), existing);
    expect(home.into).toBe(null);
  });

  it('takes a picked Space, a new one, or falls back on an id it can’t write', () => {
    expect(resolveInto('Home', existing, 1).space).toBe(existing[0]);
    expect(resolveInto('Home', existing, '1').space).toBe(existing[0]);
    expect(resolveInto('Work', existing, 'new')).toEqual({ space: null, fresh: true });
    expect(resolveInto('Work', existing, 7).space).toBe(existing[1]);
    expect(resolveInto('Work', existing, 99).space).toBe(existing[1]);
  });

  it('puts the bookmarks in a folder named after the Arc Space in a Space with another name', () => {
    const plan = planSpace(spaces[0], existing, { into: 1 });
    expect(plan.spaceId).toBe(1);
    expect(plan.name).toBe('Personal');
    expect(plan.bookmarks.map((b) => [b.title, b.folder])).toEqual([
      ['Nomad repo', 'Work'],
      ['Pulls', 'Work'],
      ['Doc A', 'Work/Docs'],
      ['Spec', 'Work/Docs/Specs'],
      ['Left', 'Work'],
      ['Right', 'Work'],
    ]);
  });

  it('keeps Arc’s folders as they are when asked, or when the names match', () => {
    const flat = planSpace(spaces[0], existing, { into: 1, ownFolder: false });
    expect(flat.bookmarks.map((b) => b.folder)).toEqual(['', '', 'Docs', 'Docs/Specs', '', '']);
    const same = planSpace(spaces[0], [{ id: 4, name: 'work' }], { into: 4 });
    expect(same.bookmarks.map((b) => b.folder)).toEqual(['', '', 'Docs', 'Docs/Specs', '', '']);
  });

  it('still pins the top-level tabs in another Space', () => {
    const plan = planSpace(spaces[0], existing, { into: 1, pinTabs: true });
    expect(plan.pins.map((p) => p.title)).toEqual(['Nomad repo', 'Pulls', 'Left', 'Right']);
    expect(plan.bookmarks.map((b) => b.folder)).toEqual(['Work/Docs', 'Work/Docs/Specs']);
  });

  it('names a new Space so it doesn’t take another’s name', () => {
    const plan = planSpace(spaces[0], existing, { into: 'new' });
    expect(plan.spaceId).toBe(null);
    expect(plan.name).toBe('Work 2');
    expect(plan.bookmarks[0].folder).toBe('');
    expect(freeSpaceName('Work', [...existing, { id: 9, name: 'work 2' }])).toBe('Work 3');
    expect(freeSpaceName('Garden', existing)).toBe('Garden');
    const long = 'x'.repeat(60);
    expect(freeSpaceName(long, [{ id: 1, name: long }])).toBe('x'.repeat(58) + ' 2');
    const [work] = summarize(parseArcSidebar(sample()), existing);
    expect(work.newName).toBe('Work 2');
  });
});
