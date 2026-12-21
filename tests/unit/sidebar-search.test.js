// The desktop sidebar's search field (app/lib/sidebar-search.ts): it narrows whatever the current
// view shows, with the Notes and Reader rule (every word, any order, no case or accents).

import { describe, it, expect } from 'vitest'
import {
  queryWords,
  matchesFields,
  tabItems,
  pinMatches,
  bookmarkMatches,
  deviceMatches,
  visitMatches,
  historySearchText,
  downloadMatches,
  driveMatches,
  noMatchNote,
  SEARCH_PLACEHOLDERS,
} from '../../app/lib/sidebar-search.ts'

const w = (q) => queryWords(q)

describe('matchesFields', () => {
  it('needs every word, across the fields, ignoring case and accents', () => {
    expect(matchesFields(w('github issues'), 'Issues', 'https://github.com/x')).toBe(true)
    expect(matchesFields(w('CAFE'), 'Le Café')).toBe(true)
    expect(matchesFields(w('cafe paris'), 'Le Café')).toBe(false)
    expect(matchesFields([], undefined)).toBe(true)
    expect(matchesFields(w('x'), undefined, null, '')).toBe(false)
  })
})

describe('tabItems', () => {
  const groups = [
    { id: 'g1', name: 'Work' },
    { id: 'g2', name: 'Recipes' },
    { id: 'g3', name: 'Empty' },
  ]
  const tabs = [
    { url: 'https://pinned.example/', title: 'Pinned mail', isPinned: true },
    { url: 'https://news.example/', title: 'News' },
    { url: 'https://github.com/a', title: 'Pull requests', groupId: 'g1' },
    { url: 'https://docs.example/', title: 'Docs', groupId: 'g1' },
    { url: 'https://food.example/soup', title: 'Soup', groupId: 'g2' },
    { url: 'https://mail.example/', title: 'Mail' },
  ]
  const shape = (items) =>
    items.map((i) => (i.group ? [i.group.id, i.tabs.map((t) => t.index)] : i.index))

  it('lists every tab in tab order without a search, groups where their first tab is', () => {
    expect(shape(tabItems(tabs, groups))).toEqual([1, ['g1', [2, 3]], ['g2', [4]], 5, ['g3', []]])
  })

  it('keeps the matching tabs, and only the groups that still have one', () => {
    expect(shape(tabItems(tabs, groups, w('github')))).toEqual([['g1', [2]]])
    expect(shape(tabItems(tabs, groups, w('mail')))).toEqual([5])
    expect(shape(tabItems(tabs, groups, w('nothing here')))).toEqual([])
  })

  it("a group's name finds all of its tabs", () => {
    expect(shape(tabItems(tabs, groups, w('recipes')))).toEqual([['g2', [4]]])
    expect(shape(tabItems(tabs, groups, w('work')))).toEqual([['g1', [2, 3]]])
  })

  it('never lists a pinned tab (those are the tiles)', () => {
    expect(shape(tabItems(tabs, groups, w('pinned')))).toEqual([])
  })

  it('a tab in a group that no longer exists shows on its own', () => {
    expect(shape(tabItems([{ url: 'a', title: 'A', groupId: 'gone' }], groups))).toEqual([
      0,
      ['g1', []],
      ['g2', []],
      ['g3', []],
    ])
  })
})

describe('pinMatches', () => {
  const tiles = [
    { href: 'https://mail.example/', title: 'Mail', index: 0 },
    { href: 'https://cal.example/', title: 'Calendar', index: -1 },
  ]
  it('keeps each tile with its place among all of them', () => {
    expect(pinMatches(tiles, w('cal'))).toEqual([{ tile: tiles[1], position: 1 }])
    expect(pinMatches(tiles, []).map((p) => p.position)).toEqual([0, 1])
  })
  it("matches the open tab's address too", () => {
    expect(pinMatches(tiles, w('inbox'), (t) => (t.index === 0 ? 'https://mail.example/inbox' : undefined)))
      .toEqual([{ tile: tiles[0], position: 0 }])
  })
})

describe('bookmarkMatches', () => {
  const bookmarks = [
    { href: 'https://b.example/', title: 'Beta', folder: 'Dev/Docs' },
    { href: 'https://a.example/', title: 'alpha' },
    { href: 'https://c.example/', title: 'Gamma', folder: 'Home' },
  ]
  it('looks in every folder, by title, address or folder, sorted by title', () => {
    expect(bookmarkMatches(bookmarks, w('example')).map((b) => b.title)).toEqual(['alpha', 'Beta', 'Gamma'])
    expect(bookmarkMatches(bookmarks, w('docs')).map((b) => b.title)).toEqual(['Beta'])
    expect(bookmarkMatches(bookmarks, w('c.example')).map((b) => b.title)).toEqual(['Gamma'])
  })
})

describe('deviceMatches', () => {
  const devices = [
    {
      name: 'Work laptop',
      spaces: [
        { name: 'Personal', tabs: [{ title: 'Weather', url: 'https://w.example/' }] },
        { name: 'Projects', tabs: [{ title: 'Board', url: 'https://b.example/' }, { title: 'Wiki', url: 'https://wiki.example/' }] },
      ],
    },
    { name: 'Phone', spaces: [{ name: 'Personal', tabs: [{ title: 'Maps', url: 'https://maps.example/' }] }] },
  ]
  it('keeps the tree down to the tabs that match', () => {
    const found = deviceMatches(devices, w('wiki'))
    expect(found).toHaveLength(1)
    expect(found[0].spaces).toEqual([{ name: 'Projects', tabs: [{ title: 'Wiki', url: 'https://wiki.example/' }] }])
  })
  it("a Device's or Space's name keeps all of its tabs", () => {
    expect(deviceMatches(devices, w('phone'))).toEqual([devices[1]])
    expect(deviceMatches(devices, w('projects'))[0].spaces[0].tabs).toHaveLength(2)
  })
  it('everything without a search, nothing when nothing matches', () => {
    expect(deviceMatches(devices, [])).toBe(devices)
    expect(deviceMatches(devices, w('zzz'))).toEqual([])
  })
})

describe('visitMatches', () => {
  const recent = [
    { url: 'https://a.example/', title: 'Apples', ts: 30 },
    { url: 'https://b.example/', title: 'Bananas', ts: 20 },
  ]
  const found = [
    { url: 'https://a.example/', title: 'Apples', ts: 30 },
    { url: 'https://old.example/', title: 'Old apples', ts: 1 },
    { url: 'https://x.example/', title: 'Unrelated', ts: 5 },
  ]
  it('joins the recent visits and the database, newest first, each once, by the rule', () => {
    expect(visitMatches(recent, found, w('apples')).map((v) => v.ts)).toEqual([30, 1])
  })
  it('the recent visits as they are without a search', () => {
    expect(visitMatches(recent, found, [])).toBe(recent)
  })
  it('asks the database only for plain text', () => {
    expect(historySearchText('  "foo"  (bar):* ')).toBe('foo bar')
    expect(historySearchText('  ')).toBe(null)
  })
})

describe('downloads and drives', () => {
  it('match by name or address, and by title, description or address', () => {
    const dls = [{ name: 'report.pdf', url: 'https://x.example/r' }, { name: 'photo.jpg', url: 'https://y.example/p' }]
    expect(downloadMatches(dls, w('pdf'))).toEqual([dls[0]])
    expect(downloadMatches(dls, w('y.example'))).toEqual([dls[1]])
    const drives = [
      { key: 'aa', url: 'hyper://aa/', info: { title: 'Blog', description: 'my notes' } },
      { key: 'bb', url: 'hyper://bb/', info: null },
    ]
    expect(driveMatches(drives, w('notes'))).toEqual([drives[0]])
    expect(driveMatches(drives, w('bb'))).toEqual([drives[1]])
  })
})

describe('wording', () => {
  it('has a placeholder for every view and a note for no match', () => {
    for (const v of ['tabs', 'bookmarks', 'devices', 'history', 'downloads', 'drives']) {
      expect(SEARCH_PLACEHOLDERS[v]).toBeTruthy()
      expect(noMatchNote(v, ' x ')).toMatch(/“x”\.$/)
    }
  })
})
