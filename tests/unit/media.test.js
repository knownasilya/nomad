import { describe, expect, it } from 'vitest'
import {
  coverFileFor,
  driveApp, duration, homeRows, isFinished, isProgress, isStarted, makeProgress, matchSpoken, namedIn, nextAfter, playersText,
  progressPath, progressText, resumeAt, shelfOf, spokenCommand, subtitlesFor, titleOf, toVtt
} from '../../shared/media.mjs'

const time = (at, of) => makeProgress({ id: 'film1', kind: 'time', at, of })

describe('where the user left off', () => {
  it('keeps a small record under the Vault, and only for a real id', () => {
    const p = makeProgress({ id: 'film1', kind: 'time', at: 61.26, of: 6120 }, new Date('2027-01-01T20:00:00Z'))
    expect(p).toEqual({ type: 'nomad/media-progress', id: 'film1', kind: 'time', at: 61.3, of: 6120, updatedAt: '2027-01-01T20:00:00.000Z' })
    expect(isProgress(p)).toBe(true)
    expect(progressPath('film1')).toBe('/.vault/media/film1.json')
    expect(() => progressPath('../spaces/x')).toThrow()
    expect(() => makeProgress({ id: '', at: 1 })).toThrow()
    expect(makeProgress({ id: 'film1', at: NaN, of: -4 }).at).toBe(0)
    expect(time(9000, 6120).at).toBe(6120)
  })

  it('goes on from the middle, and starts again after the end', () => {
    expect(resumeAt(time(3000, 6120))).toBe(3000)
    expect(resumeAt(time(5, 6120))).toBe(0)
    expect(isStarted(time(5, 40))).toBe(true) // a short clip counts sooner
    expect(isFinished(time(6010, 6120))).toBe(true)
    expect(resumeAt(time(6010, 6120))).toBe(0)
    expect(isFinished(makeProgress({ id: 'book1', kind: 'read', at: 99, of: 100 }))).toBe(true)
    expect(resumeAt(null)).toBe(0)
  })

  it('says it in words', () => {
    expect(progressText(time(3060, 6120))).toBe('51 min left')
    expect(progressText(time(6119, 6120))).toBe('Watched')
    expect(progressText(makeProgress({ id: 'book1', kind: 'read', at: 40, of: 100 }))).toBe('40% read')
    expect(progressText(null)).toBe('')
    expect([20, 90, 3600, 6120].map(duration)).toEqual(['20 sec', '2 min', '1 hr', '1 hr 42 min'])
  })
})

describe('names and kinds', () => {
  it('reads a title out of a file name', () => {
    expect(titleOf('The.Long.Ferry.2019.1080p.mp4')).toBe('The Long Ferry')
    expect(titleOf('Lake house, August 2019.mp4')).toBe('Lake house, August 2019')
    expect(titleOf('2012.mp4')).toBe('2012')
    expect(titleOf('IMG_2041.mov')).toBe('IMG 2041')
  })

  it('puts a file on its shelf', () => {
    expect(shelfOf({ kind: 'video' })).toBe('video')
    expect(shelfOf({ kind: 'pdf' })).toBe('read')
    expect(shelfOf({ kind: 'text', name: 'a.srt' })).toBe(null)
    expect(shelfOf({ kind: 'text', name: 'a.txt' })).toBe('read')
    expect(shelfOf({ kind: 'image' })).toBe(null)
  })

  it('finds the subtitles beside a video', () => {
    const film = { id: 'v', name: 'Film.mkv', folder: 'A' }
    const all = [film, { id: '1', name: 'Film.srt', folder: 'A' }, { id: '2', name: 'Film.en.srt', folder: 'A' }, { id: '3', name: 'Filmed.srt', folder: 'A' }, { id: '4', name: 'Film.srt' }]
    expect(subtitlesFor(film, all)).toEqual([{ id: '2', label: 'English' }, { id: '1', label: 'On' }])
    expect(toVtt('\uFEFF1\r\n00:00:01,500 --> 00:00:02,000\r\nHi, you\r\n')).toBe('WEBVTT\n\n1\n00:00:01.500 --> 00:00:02.000\nHi, you\n')
    expect(toVtt('WEBVTT\n\nx')).toBe('WEBVTT\n\nx')
  })

  it('goes on to the next in the folder, by number', () => {
    const ep = (n, folder = 'Show') => ({ id: `e${n}`, kind: 'video', name: `Episode ${n}.mp4`, folder })
    const all = [ep(10), ep(2), ep(1), ep(3, 'Other')]
    expect(nextAfter(ep(1), all).id).toBe('e2')
    expect(nextAfter(ep(2), all).id).toBe('e10')
    expect(nextAfter(ep(10), all)).toBe(null)
    expect(nextAfter(ep(1, ''), [ep(1, ''), ep(2, '')])).toBe(null)
  })

  it('fills the home screen', () => {
    const assets = [{ id: 'aaaa', kind: 'video' }, { id: 'bbbb', kind: 'pdf' }, { id: 'cccc', kind: 'audio' }, { id: 'dddd', kind: 'image' }]
    expect(homeRows(assets, {}).hero.id).toBe('aaaa')
    const p = { bbbb: { kind: 'read', at: 4, of: 10, updatedAt: '2' }, aaaa: { kind: 'time', at: 100, of: 1000, updatedAt: '1' } }
    const rows = homeRows(assets, p)
    expect(rows.hero.id).toBe('bbbb')
    expect(rows.continue.map((a) => a.id)).toEqual(['bbbb', 'aaaa'])
    expect(homeRows([], {}).hero).toBe(null)
  })

  it('reads what a drive says it is for a TV', () => {
    expect(driveApp({ app: { kind: 'game', players: 4, input: 'controller' } })).toEqual({ kind: 'game', players: 4, input: 'controller' })
    expect(driveApp({ app: { kind: 'app', players: 'x' } })).toEqual({ kind: 'app', players: 1, input: 'remote' })
    for (const m of [null, {}, { app: 'game' }, { app: { kind: 'film' } }]) expect(driveApp(m)).toBe(null)
    expect(playersText({ players: 4 })).toBe('1 to 4 players')
  })
})

describe('a picture kept beside a file', () => {
  const pic = (name, folder = '', thumb = true) => ({ id: name, kind: 'image', name, folder, thumb })
  it('is named like the film, or is the album folder’s cover', () => {
    const film = { kind: 'video', name: 'The Ferry.mkv', folder: 'Films' }
    const song = { kind: 'audio', name: '01 Low Tide.flac', folder: 'Roads' }
    const all = [pic('the ferry.jpg', 'Films'), pic('cover.jpg', 'Films'), pic('Cover.PNG', 'Roads'), pic('cover.jpg')]
    expect(coverFileFor(film, all).name).toBe('the ferry.jpg')
    expect(coverFileFor(song, all).name).toBe('Cover.PNG')
    expect(coverFileFor({ ...film, name: 'Other.mkv' }, all)).toBe(null)
    expect(coverFileFor({ ...song, folder: '' }, all)).toBe(null)
    expect(coverFileFor(song, [pic('cover.jpg', 'Roads', false)])).toBe(null)
  })
})

describe('what the user says', () => {
  const at = (s) => spokenCommand(s, { watching: true })
  it('runs what is playing', () => {
    expect(at('Pause.')).toEqual({ do: 'pause' })
    expect(at('Keep reading')).toEqual({ do: 'play' })
    expect(at('Skip thirty seconds.')).toEqual({ do: 'skip', by: 30 })
    expect(at('Go back two minutes')).toEqual({ do: 'skip', by: -120 })
    expect(at('Start over')).toEqual({ do: 'skip', by: -Infinity })
    expect(at('next episode')).toEqual({ do: 'next' })
    expect(at('Go home')).toEqual({ do: 'home' })
    expect(at('Back')).toEqual({ do: 'back' })
  })

  it('opens, goes and finds', () => {
    expect(spokenCommand('Play The Long Ferry')).toEqual({ do: 'open', words: 'the long ferry' })
    expect(spokenCommand('Read me the kitchen garden book out loud')).toMatchObject({ do: 'open' })
    expect(spokenCommand('Show me my music.')).toEqual({ do: 'go', to: 'audio' })
    expect(spokenCommand('Movies')).toEqual({ do: 'go', to: 'video' })
    expect(spokenCommand('Find the salt road')).toEqual({ do: 'search', words: 'the salt road' })
    expect(spokenCommand('salt road')).toEqual({ do: 'search', words: 'salt road', loose: true })
    expect(spokenCommand('Rid me a small kitchen garden.')).toEqual({ do: 'open', words: 'a small kitchen garden' })
    expect(spokenCommand('  ')).toBe(null)
  })

  it('matches names as they were heard', () => {
    const t = ['The Long Ferry', 'Ferry timetable', 'Lake house, August'].map((title) => ({ title }))
    expect(matchSpoken('the long fery', t)[0].title).toBe('The Long Ferry')
    expect(matchSpoken('the long fairy', t)[0].title).toBe('The Long Ferry')
    expect(matchSpoken('lake house', t)[0].title).toBe('Lake house, August')
    expect(matchSpoken('submarine', t)).toEqual([])
    expect(namedIn('hey let us see the long ferry now', t).title).toBe('The Long Ferry')
    expect(namedIn('ferry', t)).toBe(null)
    expect(namedIn('the music please', [{ title: 'Music' }])).toBe(null)
  })
})
