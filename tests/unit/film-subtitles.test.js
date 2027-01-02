// The subtitles kept inside a film (app/userland/assets/js/formats/): reading them out of an MKV, and
// their words as WebVTT.
import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'
import createFilm from '../../app/userland/assets/js/formats/engine/film.js'
import { createFilmReader } from '../../app/userland/assets/js/formats/engine/reader'
import { cueText, subtitleName } from '../../app/userland/assets/js/formats/engine/cues'

const bytes = (s) => new TextEncoder().encode(s)

describe('a subtitle’s words', () => {
  it('keeps SubRip’s slanted and bold words and nothing else', () => {
    expect(cueText('subrip', bytes('<I>Hi</I> <font color="red">Tom & Ann</font>\r\n{\\an8}2 < 3'))).toBe('<i>Hi</i> Tom &amp; Ann\n2 &lt; 3')
  })
  it('reads ASS lines, commas and all', () => {
    expect(cueText('ass', bytes('0,0,Default,,0,0,0,,{\\i1\\pos(3,4)}Well, yes{\\i0}\\Nand no'))).toBe('<i>Well, yes</i>\nand no')
    expect(cueText('ass', bytes('0,0,Default,,0,0,0,,{\\b1}Loud'))).toBe('<b>Loud</b>')
    expect(cueText('ass', bytes('0,0,Default,,0,0,0,,{\\p1}m 0 0 l 1 1'))).toBe('')
  })
  it('reads an MP4’s, and nothing a page would take for markup', () => {
    const t = bytes('a <b> c')
    expect(cueText('mov_text', new Uint8Array([0, t.length, ...t, 9, 9, 9]))).toBe('a &lt;b&gt; c')
  })
  it('names them for a menu', () => {
    expect(subtitleName({ language: 'eng', title: '' }, 0)).toBe('English')
    expect(subtitleName({ language: 'spa', title: 'Signs' }, 1)).toBe('Spanish (Signs)')
    expect(subtitleName({ language: 'eng', title: 'English SDH' }, 1)).toBe('English SDH')
    expect(subtitleName({ language: 'fre', title: '', forced: true }, 1)).toBe('French (Forced)')
    expect(subtitleName({ language: '', title: '' }, 2)).toBe('Subtitles 3')
  })
})

describe('the subtitles in an MKV', async () => {
  const file = fs.readFileSync(path.join(__dirname, 'fixtures/films/subs.mkv'))
  const wasmBinary = fs.readFileSync(path.join(__dirname, '../../app/userland/assets/js/film.wasm'))
  let film
  const m = await createFilm({ wasmBinary, readAt: (...a) => film.readAt(...a) })
  film = createFilmReader(m, (at, n) => file.subarray(at, at + n), file.length)
  const subs = film.openSubs()
  const all = (n, at = 0) => {
    film.startSub(n, at)
    const out = []
    for (;;) {
      const { cues, to } = film.nextCues(5)
      out.push(...cues)
      if (to === Infinity) return out
    }
  }

  it('lists them', () => {
    expect(subs.map((s) => [s.codec, s.language, s.title, s.picture])).toEqual([
      ['subrip', 'eng', '', false],
      ['ass', 'spa', 'Signs', false],
      ['hdmv_pgs_subtitle', '', '', true]
    ])
  })
  it('reads the words and their times', () => {
    const want = [{ kind: 'text', at: 1, length: 3, text: 'Hello <i>there</i>\nsecond line' }, { kind: 'text', at: 20.5, length: 2.5, text: 'At twenty' }]
    expect(all(0).slice(0, 2)).toEqual(want)
    expect(all(1).slice(0, 2)).toEqual(want)
  })
  it('reads the pictures, where they go and when they go away', () => {
    const got = all(2)
    expect(got.map((c) => [c.at, c.pictures.length])).toEqual([[0, 1], [3, 0], [19, 1], [22, 0]])
    expect(got[0]).toMatchObject({ width: 640, height: 360 })
    const [p] = got[0].pictures
    expect([p.x, p.y, p.width, p.height]).toEqual([170, 300, 300, 40])
    expect(p.data[3]).toBe(255) // the black edge
    expect(p.data[0]).toBeLessThan(40)
    expect(p.data[50 * 4]).toBeGreaterThan(240) // the white middle
  })
})
