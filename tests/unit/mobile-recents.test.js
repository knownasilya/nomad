// The phone home page's Recent list (mobile/lib/recents.ts): pages from one site back to back show
// as one row, the newest.

import { describe, it, expect } from 'vitest'
import { collapseRecents, recentSite, recentRun, withoutUrls, latestPerSite, sitePages } from '../../mobile/lib/recents.ts'

const urls = (list) => collapseRecents(list.map((url) => ({ url }))).map((h) => h.url)

describe('collapseRecents', () => {
  it('keeps only the newest page of a run from one site', () => {
    expect(urls([
      'https://example.com/c',
      'https://example.com/b',
      'https://example.com/a',
      'https://other.org/'
    ])).toEqual(['https://example.com/c', 'https://other.org/'])
  })

  it('keeps the same site apart when another site came between', () => {
    expect(urls([
      'https://example.com/b',
      'https://other.org/',
      'https://example.com/a'
    ])).toEqual(['https://example.com/b', 'https://other.org/', 'https://example.com/a'])
  })

  it('treats www, case and ports as the same site, and subdomains as different ones', () => {
    expect(urls(['https://www.Example.com/b', 'https://example.com:443/a'])).toEqual(['https://www.Example.com/b'])
    expect(urls(['https://docs.google.com/', 'https://mail.google.com/'])).toEqual(['https://docs.google.com/', 'https://mail.google.com/'])
  })

  it('folds pages of one hyper:// drive, not two drives', () => {
    const a = 'hyper://' + 'a'.repeat(64)
    const b = 'hyper://' + 'b'.repeat(64)
    expect(urls([a + '/x', a + '/', b + '/'])).toEqual([a + '/x', b + '/'])
  })

  it('never folds entries without a host', () => {
    expect(urls(['about:blank', 'about:blank'])).toEqual(['about:blank', 'about:blank'])
  })

  it('counts http and https of one host as one site', () => {
    expect(recentSite('http://example.com/')).toBe(recentSite('https://example.com/a'))
    expect(recentSite('hyper://example.com/')).not.toBe(recentSite('https://example.com/'))
  })
})

describe('recentRun', () => {
  const history = [
    { url: 'https://example.com/c', ts: 5 },
    { url: 'https://example.com/b', ts: 4 },
    { url: 'https://other.org/', ts: 3 },
    { url: 'https://example.com/a', ts: 2 },
    { url: 'about:blank', ts: 1 },
    { url: 'about:blank#2', ts: 0 }
  ]
  const run = (i) => recentRun(history, history[i]).map((h) => h.url)

  it('is the row and the pages of its site it folded', () => {
    expect(run(0)).toEqual(['https://example.com/c', 'https://example.com/b'])
    expect(run(2)).toEqual(['https://other.org/'])
  })

  it('stops where another site came between', () => {
    expect(run(3)).toEqual(['https://example.com/a'])
  })

  it('is only the row for an entry with no host, or one no longer in the history', () => {
    expect(run(4)).toEqual(['about:blank'])
    expect(recentRun(history, { url: 'https://gone.example/', ts: 9 }).map((h) => h.url)).toEqual(['https://gone.example/'])
  })

  it('swiping every row of collapseRecents away leaves nothing', () => {
    let left = history
    for (const row of collapseRecents(history)) left = withoutUrls(left, recentRun(history, row).map((h) => h.url))
    expect(left).toEqual([])
  })
})

describe('withoutUrls', () => {
  it('drops those addresses, ignoring case', () => {
    expect(withoutUrls([{ url: 'https://A.example/' }, { url: 'https://b.example/' }], ['https://a.example/']))
      .toEqual([{ url: 'https://b.example/' }])
  })
})

describe('latestPerSite', () => {
  const list = [
    { url: 'https://example.com/c' },
    { url: 'https://other.org/' },
    { url: 'https://www.example.com/a' },
    { url: 'about:blank' },
    { url: 'about:blank' },
    { url: `hyper://${'a'.repeat(64)}/post/2` },
    { url: `hyper://${'a'.repeat(64)}/` },
  ];

  it('keeps one row per site, its newest page, in order', () => {
    expect(latestPerSite(list).map((h) => h.url)).toEqual([
      'https://example.com/c',
      'https://other.org/',
      'about:blank',
      'about:blank',
      `hyper://${'a'.repeat(64)}/post/2`,
    ]);
  });

  it('keeps subdomains apart', () => {
    expect(latestPerSite([{ url: 'https://docs.google.com/' }, { url: 'https://mail.google.com/' }]).length).toBe(2);
  });
});

describe('sitePages', () => {
  const list = [{ url: 'https://example.com/c' }, { url: 'https://other.org/' }, { url: 'https://www.example.com/a' }];

  it('names every page of the row\'s site', () => {
    expect(sitePages(list, 'https://example.com/c')).toEqual(['https://example.com/c', 'https://www.example.com/a']);
  });

  it('is just the page for an address with no site, or one not in the list', () => {
    expect(sitePages(list, 'about:blank')).toEqual(['about:blank']);
    expect(sitePages(list, 'https://new.example/')).toEqual(['https://new.example/']);
  });
});
