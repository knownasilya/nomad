// Widgets pinned to the desktop sidebar (ADR-0060 amendment 2): shared/sidebar-widgets.mjs, the
// shelf's file, its order, how tall it and each widget may be, and the folded keys; and the
// `sidebar` field a drive's index.json may give a widget (shared/drive-widgets.mjs).

import { describe, it, expect } from 'vitest'
import * as sw from '../../shared/sidebar-widgets.mjs'
import * as dw from '../../shared/drive-widgets.mjs'

const A = 'a1'.repeat(32)
const B = 'b2'.repeat(32)
const ref = (drive, id, extra = {}) =>
  dw.widgetRef(drive, { id, title: id, src: `/w/${id}.html`, ...extra }, 'Blog')

describe('the sidebar field in index.json', () => {
  it('keeps a page and a height for the sidebar', () => {
    const [w] = dw.manifestWidgets({
      widgets: [{ id: 'latest', src: '/w/latest.html', sidebar: { src: '/w/small.html', height: 140 } }],
    })
    expect(w.sidebar).toEqual({ src: '/w/small.html', height: 140 })
    expect(dw.widgetRef(A, w).sidebar).toEqual({ src: '/w/small.html', height: 140 })
  })

  it('clamps the height to what the sidebar allows and drops what is not a page', () => {
    expect(dw.cleanSidebar({ height: 900 })).toEqual({ height: dw.SIDEBAR_MAX_HEIGHT })
    expect(dw.cleanSidebar({ height: 10 })).toEqual({ height: dw.MIN_HEIGHT })
    expect(dw.cleanSidebar({ src: 'https://evil.example/x', height: 'tall' })).toBe(null)
    expect(dw.cleanSidebar({ src: '/../secret' })).toBe(null)
    expect(dw.cleanSidebar('yes')).toBe(null)
    expect(dw.cleanSidebar([])).toBe(null)
  })

  it('leaves a widget without one as it was', () => {
    const [w] = dw.manifestWidgets({ widgets: [{ id: 'latest', src: '/w/latest.html', sidebar: {} }] })
    expect(w).not.toHaveProperty('sidebar')
  })
})

describe('the shelf file', () => {
  it('reads what it wrote', () => {
    const list = [ref(A, 'latest'), ref(B, 'scores')]
    const text = sw.serializeShelf(list)
    expect(JSON.parse(text).type).toBe(sw.RECORD_TYPE)
    expect(sw.parseShelf(text)).toEqual(list)
  })

  it('treats anything unreadable as an empty shelf', () => {
    expect(sw.parseShelf('nope{')).toEqual([])
    expect(sw.parseShelf('[]')).toEqual([])
    expect(sw.parseShelf(null)).toEqual([])
    expect(sw.parseShelf({ widgets: [{ drive: 'xyz', id: 'a', src: '/a' }] })).toEqual([])
  })

  it('keeps the first of each widget and at most MAX_PINNED', () => {
    const many = Array.from({ length: 9 }, (_, i) => ref(A, `w${i}`))
    expect(sw.parseShelf({ widgets: [ref(A, 'w0'), ...many] }).map((r) => r.id)).toEqual(
      ['w0', 'w1', 'w2', 'w3', 'w4', 'w5'].slice(0, sw.MAX_PINNED)
    )
  })
})

describe('pinning, unpinning and moving', () => {
  it('pins at the end or at a place, and a second pin of the same widget stays put', () => {
    let list = sw.withWidget([], ref(A, 'latest'))
    list = sw.withWidget(list, ref(B, 'scores'), 0)
    expect(list.map(sw.widgetKey)).toEqual([`${B}/scores`, `${A}/latest`])
    list = sw.withWidget(list, ref(A, 'latest', { title: 'Newest' }))
    expect(list.map(sw.widgetKey)).toEqual([`${B}/scores`, `${A}/latest`])
    expect(list[1].title).toBe('Newest')
  })

  it('refuses a seventh widget', () => {
    let list = []
    for (let i = 0; i < sw.MAX_PINNED; i++) list = sw.withWidget(list, ref(A, `w${i}`))
    expect(() => sw.withWidget(list, ref(B, 'one-more'))).toThrow(/holds 6 widgets/)
  })

  it('unpins and moves by key', () => {
    const list = [ref(A, 'a'), ref(A, 'b'), ref(A, 'c')]
    expect(sw.withoutWidget(list, `${A}/b`).map((r) => r.id)).toEqual(['a', 'c'])
    expect(sw.moveWidget(list, `${A}/c`, 0).map((r) => r.id)).toEqual(['c', 'a', 'b'])
    expect(sw.moveWidget(list, `${A}/a`, 99).map((r) => r.id)).toEqual(['b', 'c', 'a'])
    expect(sw.moveWidget(list, `${A}/zz`, 0).map((r) => r.id)).toEqual(['a', 'b', 'c'])
    expect(sw.hasWidget(list, `${A}/b`)).toBe(true)
  })

  it('splits keys back and refuses what is not one', () => {
    expect(sw.parseKey(`${A}/latest`)).toEqual({ drive: A, id: 'latest' })
    expect(sw.parseKey(`${A}/../x`)).toBe(null)
    expect(sw.parseKey('private/latest')).toBe(null)
  })
})

describe('sizes', () => {
  it('shows the sidebar page and height when the drive gave them', () => {
    const r = ref(A, 'latest', { height: 400, sidebar: { src: '/w/small.html', height: 140 } })
    expect(sw.sidebarFrame(r)).toEqual({ src: '/w/small.html', height: 140 })
  })

  it('caps the home page height and a height the widget asks for', () => {
    expect(sw.sidebarFrame(ref(A, 'tall', { height: 500 }))).toEqual({ src: '/w/tall.html', height: 320 })
    expect(sw.sidebarFrame(ref(A, 'tall', { height: 500 }), 150).height).toBe(150)
    expect(sw.sidebarFrame(ref(A, 'tall'), 9000).height).toBe(sw.SIDEBAR_MAX_HEIGHT)
    expect(sw.sidebarFrame(ref(A, 'tall'), 5).height).toBe(dw.MIN_HEIGHT)
  })

  it('keeps the shelf to its share and leaves the tab list room', () => {
    expect(sw.shelfMaxHeight(1000, 200, 80)).toBe(450)
    expect(sw.shelfMaxHeight(600, 300, 80)).toBe(100)
    // never less than a header row
    expect(sw.shelfMaxHeight(300, 280, 80)).toBe(sw.HEADER_HEIGHT + sw.SHELF_PADDING * 2)
  })

  it('estimates the shelf from open and folded widgets', () => {
    const list = [ref(A, 'a', { height: 120 }), ref(A, 'b')]
    expect(sw.estimateHeight([], [])).toBe(0)
    expect(sw.estimateHeight(list, [`${A}/b`])).toBe(
      sw.SHELF_PADDING * 2 + sw.HEADER_HEIGHT * 2 + 120 + 2 + sw.CARD_GAP
    )
  })
})

describe('folded widgets', () => {
  it('folds, opens, and forgets widgets that left the shelf', () => {
    const list = [ref(A, 'a'), ref(A, 'b')]
    let folded = sw.withFold([], `${A}/a`, true, list)
    folded = sw.withFold(folded, `${A}/b`, true, list)
    expect(folded).toEqual([`${A}/a`, `${A}/b`])
    expect(sw.withFold(folded, `${A}/a`, false, list)).toEqual([`${A}/b`])
    expect(sw.withFold([...folded, `${B}/gone`, 'junk'], `${A}/a`, true, list)).toEqual([`${A}/a`, `${A}/b`])
  })
})
