// Nomad's own film reader, FFmpeg as WebAssembly (app/userland/assets/js/formats/engine/): the files it
// was built for, each made with ffmpeg: a test card and a 440 Hz tone.
import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'
import createFilm from '../../app/userland/assets/js/formats/engine/film.js'
import { createFilmReader } from '../../app/userland/assets/js/formats/engine/reader'

const wasm = fs.readFileSync(path.join(__dirname, '../../app/userland/assets/js/film.wasm'))

async function open (name, { want = 3, read } = {}) {
  const bytes = fs.readFileSync(path.join(__dirname, 'fixtures/films', name))
  let film
  const m = await createFilm({ wasmBinary: wasm, readAt: (...a) => film.readAt(...a) })
  film = createFilmReader(m, read || ((at, n) => bytes.subarray(at, at + n)), bytes.length)
  return { film, info: film.open(want) }
}

function all (film, from) {
  const out = { video: [], audio: [] }
  for (let it; (it = film.next(from));) out[it.kind].push(it)
  return out
}

// How many times a second the sound crosses zero, halved: a tone's pitch.
function pitch (items) {
  let crossings = 0
  let last = 0
  let n = 0
  for (const a of items) {
    for (let i = 0; i < a.data.length / a.channels; i++, n++) {
      if (last < 0 && a.data[i] >= 0) crossings++
      last = a.data[i]
    }
  }
  return crossings / (n / items[0].rate)
}

describe('films FFmpeg reads for Nomad', () => {
  it.each([['old.avi', 'mpeg4', 'mp3'], ['old.wmv', 'wmv2', 'wmav2']])('reads the picture and sound of %s', async (name, video, audio) => {
    const { film, info } = await open(name)
    expect(info.video).toMatchObject({ codec: video, plays: true, width: 160, height: 90 })
    expect(info.audio).toMatchObject({ codec: audio, plays: true })
    expect(info.duration).toBeGreaterThan(1.8)
    film.seek(info.start)
    const got = all(film)
    expect(got.video).toHaveLength(20)
    const times = got.video.map((v) => v.at)
    expect([...times].sort((a, b) => a - b)).toEqual(times)
    expect(got.video[0].data).toHaveLength(160 * 90 * 1.5)
    expect(times[0]).toBeCloseTo(0, 1)
    expect(new Set(got.video[5].data.subarray(0, 160 * 90)).size).toBeGreaterThan(20) // a picture, not one gray
    expect(pitch(got.audio)).toBeGreaterThan(425)
    expect(pitch(got.audio)).toBeLessThan(460)
  })

  it('goes to a place, and gives nothing from before it', async () => {
    const { film, info } = await open('old.avi')
    film.seek(info.start + 1)
    const got = all(film, info.start + 1)
    expect(got.video[0].at).toBeGreaterThan(0.89)
    expect(got.video[0].at).toBeLessThan(1.11)
    film.seek(info.start)
    expect(all(film).video).toHaveLength(20) // and back again
  })

  it('reads DTS sound alone', async () => {
    const { film, info } = await open('dts.mka', { want: 2 })
    expect(info).toMatchObject({ video: null, audio: { codec: 'dts', plays: true } })
    film.seek(0)
    const { audio } = all(film)
    expect(audio[0]).toMatchObject({ rate: 48000, channels: 6 })
  })

  it('says so when the file stops arriving, and when it isn’t a film', async () => {
    await expect(open('old.avi', { read: () => { throw new Error('gone') } })).rejects.toThrow('stopped arriving')
    await expect(open('old.avi', { read: (at, n) => new Uint8Array(n) })).rejects.toThrow('couldn’t be read')
  })
})
