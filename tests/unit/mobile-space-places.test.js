// The phone's Spaces card opens on the Space you're in (mobile/lib/spacePlaces.ts): its apps, and
// the places in its library to open from anywhere.

import { describe, it, expect } from 'vitest'
import { spaceApps, spacePlaces, isEmpty } from '../../mobile/lib/spacePlaces.ts'

const site = (url, ts, title = url) => ({ url, title, ts })
const drive = (key, ts, type = 'hyperdrive') => ({ url: `hyper://${key}/`, name: key, type, ts })

describe('spaceApps', () => {
  it('offers Chat only in a Space shared with other people', () => {
    expect(spaceApps(false).map((a) => a.id)).toEqual(['notes', 'calendar', 'assets', 'reader', 'contacts', 'library'])
    expect(spaceApps(true).map((a) => a.id)).toContain('chat')
  })
})

describe('spacePlaces', () => {
  it('keeps pins in their own order and lists the newest drives and bookmarks first', () => {
    const p = spacePlaces({
      pins: [site('https://b.example/', 1), site('https://a.example/', 9)],
      drives: [drive('aa', 1), drive('bb', 5), drive('cc', 3), drive('dd', 0), drive('ee', 4)],
      bookmarks: [site('https://x.example/', 2), site('https://y.example/', 7)]
    })
    expect(p.pins.map((x) => x.url)).toEqual(['https://b.example/', 'https://a.example/'])
    expect(p.drives.map((d) => d.name)).toEqual(['bb', 'ee', 'cc'])
    expect(p.moreDrives).toBe(2)
    expect(p.bookmarks.map((b) => b.url)).toEqual(['https://y.example/', 'https://x.example/'])
    expect(p.moreBookmarks).toBe(0)
  })

  it('leaves out a bookmark that is already pinned', () => {
    const p = spacePlaces({
      pins: [site('https://a.example', 1)],
      drives: [],
      bookmarks: [site('https://a.example/', 5), site('https://c.example/', 1)]
    })
    expect(p.bookmarks.map((b) => b.url)).toEqual(['https://c.example/'])
  })

  it('keeps the order it was given for drives with no time', () => {
    const p = spacePlaces({ pins: [], drives: [drive('aa', 0), drive('bb', 0)], bookmarks: [] })
    expect(p.drives.map((d) => d.name)).toEqual(['aa', 'bb'])
  })

  it('caps each list', () => {
    const many = Array.from({ length: 12 }, (_, i) => site(`https://s${i}.example/`, i))
    const p = spacePlaces({ pins: many, drives: [], bookmarks: [] })
    expect(p.pins).toHaveLength(8)
  })

  it('says when there is nothing to show', () => {
    expect(isEmpty(spacePlaces({ pins: [], drives: [], bookmarks: [] }))).toBe(true)
    expect(isEmpty(spacePlaces({ pins: [], drives: [drive('aa', 1)], bookmarks: [] }))).toBe(false)
  })
})
