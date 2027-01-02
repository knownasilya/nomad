// What a song's own tags give: shared/media-tags.mjs. The fixtures are 0.2 s of a tone, tagged by ffmpeg.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { readTags, pictureType } from '../../shared/media-tags.mjs'

const song = (name) => fs.readFileSync(path.join(__dirname, 'fixtures/songs', name))
const reader = (b) => {
  const r = async (start, length) => { r.got += Math.max(0, Math.min(length, b.length - start)); return new Uint8Array(b.subarray(start, start + length)) }
  r.got = 0
  return r
}

describe('a song’s tags', () => {
  for (const name of ['id3v23.mp3', 'id3v24.mp3', 'song.flac', 'song.m4a']) {
    it(`reads the title, artist, album and cover of ${name}`, async () => {
      const t = await readTags(reader(song(name)))
      expect([t.title, t.artist, t.album]).toEqual(['Été', 'Ana', 'Roads'])
      expect(t.picture.mime).toBe('image/jpeg')
      expect([...t.picture.data.slice(-2)]).toEqual([0xff, 0xd9]) // all of the JPEG
    })
  }

  it('reads Ogg comments, and a cover in them that runs over pages', async () => {
    expect(await readTags(reader(song('song.opus')))).toEqual({ title: 'Été', artist: 'Ana', album: 'Roads', picture: null })
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(90000, 7)])
    const be = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b }
    const le = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b }
    const pic = Buffer.concat([be(3), be(10), Buffer.from('image/jpeg'), be(0), Buffer.alloc(16), be(jpeg.length), jpeg])
    const lines = ['TITLE=Long', 'METADATA_BLOCK_PICTURE=' + pic.toString('base64')].map((s) => Buffer.from(s))
    const body = Buffer.concat([Buffer.from('OpusTags'), le(0), le(lines.length), ...lines.flatMap((l) => [le(l.length), l])])
    const page = (lacing, data) => Buffer.concat([Buffer.from('OggS'), Buffer.alloc(22), Buffer.from([lacing.length, ...lacing]), data])
    const pages = [page([8], Buffer.from('OpusHead'))]
    for (let at = 0; at <= body.length; at += 255 * 255) {
      const part = body.subarray(at, at + 255 * 255)
      const full = Math.floor(part.length / 255)
      pages.push(page(full === 255 ? Array(255).fill(255) : [...Array(full).fill(255), part.length % 255], part))
    }
    expect(pages.length).toBe(3)
    const t = await readTags(reader(Buffer.concat(pages)))
    expect(t.title).toBe('Long')
    expect(Buffer.from(t.picture.data).equals(jpeg)).toBe(true)
  })

  it('reads the tags only, not the song', async () => {
    const big = Buffer.concat([song('id3v24.mp3'), Buffer.alloc(5e6)])
    const r = reader(big)
    await readTags(r)
    expect(r.got).toBeLessThan(5000)
  })

  it('keeps quiet about a file cut short, sizes that lie, and what isn’t a song', async () => {
    const empty = { title: '', artist: '', album: '', picture: null }
    expect(await readTags(reader(Buffer.from('hello there, this is text')))).toEqual(empty)
    expect(await readTags(reader(Buffer.alloc(0)))).toEqual(empty)
    for (const name of ['id3v23.mp3', 'song.flac', 'song.m4a', 'song.opus']) {
      const whole = song(name)
      for (let n = 0; n < whole.length; n += 37) await readTags(reader(whole.subarray(0, n)))
      for (let at = 4; at < 600 && at < whole.length; at += 3) {
        const bad = Buffer.from(whole)
        bad.fill(0xff, at, at + 4)
        await readTags(reader(bad))
      }
    }
  })

  it('draws only a picture, whatever the tag calls it', () => {
    expect(pictureType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg">'))).toBe('')
    expect(pictureType(Buffer.from([0x89, 0x50, 0x4e, 0x47]))).toBe('image/png')
  })
})
