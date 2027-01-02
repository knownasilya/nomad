// What happens to a film Chromium can't play by itself: app/userland/assets/js/formats/rules.ts.
import { describe, it, expect } from 'vitest'
import { planFor, codecName } from '../../app/userland/assets/js/formats/rules'

const h264 = { codec: 'avc', plays: true }
const aac = { codec: 'aac', plays: true, reads: true }
const dolby = { codec: 'ac3', plays: false, reads: true }
const dts = { codec: 'dts', plays: false, reads: false }

describe('what to do with a film', () => {
  it('leaves what plays alone', () => {
    for (const container of ['mp4', 'mov', 'mkv', 'webm']) expect(planFor({ container, video: h264, audio: aac })).toEqual({ how: 'direct', note: '' })
    expect(planFor({ container: 'mkv', video: h264, audio: null }).how).toBe('direct')
    expect(planFor({ container: 'mov', video: h264, audio: { codec: 'pcm-s16', plays: false, reads: true } }).how).toBe('direct')
    expect(planFor({ container: '', video: null, audio: aac }).how).toBe('direct') // nothing known: the browser tries
  })
  it('makes Dolby sound into sound that plays', () => {
    expect(planFor({ container: 'mkv', video: h264, audio: dolby })).toEqual({ how: 'convert', sound: 'encode', note: '' })
    expect(planFor({ container: 'ts', video: h264, audio: dolby }).sound).toBe('encode')
  })
  it('rewraps MPEG-TS, keeping sound that plays', () => {
    expect(planFor({ container: 'ts', video: h264, audio: aac })).toEqual({ how: 'convert', sound: 'copy', note: '' })
    expect(planFor({ container: 'ts', video: h264, audio: null }).sound).toBe('none')
  })
  it('says what is missing when the sound can’t be played', () => {
    const mkv = planFor({ container: 'mkv', video: h264, audio: dts })
    expect(mkv.how).toBe('direct')
    expect(mkv.note).toContain('DTS')
    expect(planFor({ container: 'ts', video: h264, audio: dts })).toMatchObject({ how: 'convert', sound: 'none', note: mkv.note })
  })
  it('says why a picture can’t be shown', () => {
    expect(planFor({ container: 'mkv', video: { codec: 'hevc', plays: false }, audio: aac })).toEqual({ how: 'no', note: 'The picture is HEVC (H.265), which this computer can’t show.' })
    expect(planFor({ container: 'mkv', video: { codec: '', plays: false }, audio: aac }).how).toBe('no')
  })
  it('names the codecs the reader has no name for', () => {
    expect(['A_DTS', 'A_DTS/LOSSLESS', 'A_TRUEHD', 'V_MPEG2', 'A_MPEG/L2', null].map(codecName)).toEqual(['dts', 'dts', 'truehd', 'mpeg2', '', ''])
  })
})
