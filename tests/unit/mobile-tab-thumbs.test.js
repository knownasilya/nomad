// The phone's tab grid keeps each tab's thumbnail on disk (mobile/lib/tabThumbs.ts): what the kept
// index may hold, what a new capture replaces, and what goes when its tab does.

import { describe, it, expect } from 'vitest'
import { parseThumbIndex, thumbFileName, withThumb, keepThumbs, strayFiles, validTabId, MAX_THUMBS } from '../../mobile/lib/tabThumbs.ts'

const entry = (file, at = 1, aspect = 0.5) => ({ file, aspect, at })

describe('thumbFileName', () => {
  it('names a capture by its tab and time, so each capture is a new file', () => {
    expect(thumbFileName('tab_1', 1000)).toBe('tab_1-rs.jpg')
    expect(thumbFileName('tab_1', 1001)).not.toBe(thumbFileName('tab_1', 1000))
  })
})

describe('validTabId', () => {
  it('takes plain names only', () => {
    expect(validTabId('tab_mfx1_3_12345')).toBe(true)
    for (const bad of ['', '../x', 'a/b', 'a.b', 'x'.repeat(65), 7, null]) expect(validTabId(bad)).toBe(false)
  })
})

describe('parseThumbIndex', () => {
  it('reads back what was kept', () => {
    const index = { tab_1: entry('tab_1-a.jpg', 5), tab_2: entry('tab_2-b.jpg', 6, 0.75) }
    expect(parseThumbIndex(JSON.stringify(index))).toEqual(index)
  })

  it('leaves out paths, odd shapes and junk', () => {
    expect(parseThumbIndex(null)).toEqual({})
    expect(parseThumbIndex('nope')).toEqual({})
    expect(parseThumbIndex('[]')).toEqual({})
    const raw = JSON.stringify({
      ok: entry('ok-1.jpg'),
      '../up': entry('up-1.jpg'),
      path: entry('../../etc/passwd.jpg'),
      png: entry('png-1.png'),
      flat: entry('flat-1.jpg', 1, 0),
      noTime: { file: 'noTime-1.jpg', aspect: 1 },
      str: 'x'
    })
    expect(parseThumbIndex(raw)).toEqual({ ok: entry('ok-1.jpg') })
  })

  it('keeps only the newest MAX_THUMBS', () => {
    const many = {}
    for (let i = 0; i < MAX_THUMBS + 5; i++) many[`t${i}`] = entry(`t${i}-x.jpg`, i)
    const kept = parseThumbIndex(JSON.stringify(many))
    expect(Object.keys(kept)).toHaveLength(MAX_THUMBS)
    expect(kept.t0).toBeUndefined()
    expect(kept[`t${MAX_THUMBS + 4}`]).toBeTruthy()
  })
})

describe('withThumb', () => {
  it("replaces the tab's last capture and drops its file", () => {
    const { index, drop } = withThumb({ a: entry('a-1.jpg', 1), b: entry('b-1.jpg', 1) }, 'a', entry('a-2.jpg', 2))
    expect(index).toEqual({ a: entry('a-2.jpg', 2), b: entry('b-1.jpg', 1) })
    expect(drop).toEqual(['a-1.jpg'])
  })

  it('pushes out the oldest past the limit', () => {
    const { index, drop } = withThumb({ a: entry('a-1.jpg', 1), b: entry('b-1.jpg', 5) }, 'c', entry('c-1.jpg', 9), 2)
    expect(Object.keys(index).sort()).toEqual(['b', 'c'])
    expect(drop).toEqual(['a-1.jpg'])
  })
})

describe('keepThumbs', () => {
  it("forgets the tabs that aren't there any more", () => {
    const start = { a: entry('a-1.jpg'), b: entry('b-1.jpg'), c: entry('c-1.jpg') }
    const out = keepThumbs(start, ['a', 'c', 'z'])
    expect(out.index).toEqual({ a: entry('a-1.jpg'), c: entry('c-1.jpg') })
    expect(out.drop).toEqual(['b-1.jpg'])
    expect(out.gone).toEqual(['b'])
  })

  it('changes nothing when every tab is still there', () => {
    const start = { a: entry('a-1.jpg') }
    expect(keepThumbs(start, new Set(['a']))).toEqual({ index: start, drop: [], gone: [] })
  })
})

describe('strayFiles', () => {
  it('lists our files that no entry names, and nothing else', () => {
    const index = { a: entry('a-2.jpg') }
    expect(strayFiles(index, ['a-1.jpg', 'a-2.jpg', 'notes.txt', 'b-1.jpg'])).toEqual(['a-1.jpg', 'b-1.jpg'])
  })
})
