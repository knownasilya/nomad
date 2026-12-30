import { siteKeyOf } from './hyperUrl'

// The home page's Recent list. History is newest first; a run of pages from one site, back to
// back, shows as one row: the newest page of the run. The same site later in the list, after a
// visit somewhere else, is its own row.

// The site a URL is on: the one its favicon belongs to (siteKeyOf: a web host, http and https
// alike, or a drive key), without "www.". Empty when it has none (about:, data:), and such an
// entry is never folded into another.
export function recentSite (url: string): string {
  return siteKeyOf(url).replace(/^www\./, '')
}

export function collapseRecents<T extends { url: string }> (history: T[]): T[] {
  const out: T[] = []
  let last = ''
  for (const h of history) {
    const site = recentSite(h.url)
    if (site && site === last) continue
    out.push(h)
    last = site
  }
  return out
}

// The entries one row of collapseRecents stands for: `head` and the pages of its site right after it
// (the run it folded). Swiping that row away forgets all of them, so the next page of the same run
// doesn't take its place.
export function recentRun<T extends { url: string; ts: number }> (history: T[], head: T): T[] {
  const i = history.findIndex((h) => h.url === head.url && h.ts === head.ts)
  if (i < 0) return [head]
  const site = recentSite(head.url)
  const run = [history[i]]
  if (!site) return run
  for (let j = i + 1; j < history.length && recentSite(history[j].url) === site; j++) run.push(history[j])
  return run
}

// `list` without the entries for these addresses (compared without case, as the recent-sites card
// matches them).
export function withoutUrls<T extends { url: string }> (list: T[], urls: string[]): T[] {
  const gone = new Set(urls.map((u) => u.toLowerCase()))
  return list.filter((h) => !gone.has(h.url.toLowerCase()))
}

// The recent-sites card before anything is typed: one row per site, its newest page. `list` is
// newest first; an entry with no site (about:, data:) is always its own row.
export function latestPerSite<T extends { url: string }> (list: T[]): T[] {
  const seen = new Set<string>()
  const out: T[] = []
  for (const h of list) {
    const site = recentSite(h.url)
    if (site) {
      if (seen.has(site)) continue
      seen.add(site)
    }
    out.push(h)
  }
  return out
}

// The addresses one row of latestPerSite stands for: every page in `list` on the same site as `url`.
// Swiping that row away forgets all of them, so an older page of the site doesn't take its place.
export function sitePages<T extends { url: string }> (list: T[], url: string): string[] {
  const site = recentSite(url)
  if (!site) return [url]
  const urls = list.filter((h) => recentSite(h.url) === site).map((h) => h.url)
  return urls.includes(url) ? urls : [url, ...urls]
}
