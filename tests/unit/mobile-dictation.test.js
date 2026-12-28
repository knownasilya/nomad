// Dictation on the phone (mobile/lib/dictation.ts): which TinyASR model holds a language, where
// it downloads from, and how the recognizer's words become text in a field.

import { describe, it, expect } from 'vitest'
import {
  EMPTY_TRANSCRIPT, LANGUAGES, MODEL_COMMIT, PACKS, VAD, applyEvents, dictationLanguage, languageForLocale, levelRing,
  megabytes, packById, packFile, packFor, spliceDictation, transcriptText, wordsText
} from '../../mobile/lib/dictation.ts'

const w = (text, join = false) => ({ text, start: 0, end: 0, join })

describe('packs and languages', () => {
  it('pins every file to one commit with a SHA-256', () => {
    expect(MODEL_COMMIT).toMatch(/^[0-9a-f]{40}$/)
    for (const f of [VAD, ...PACKS.map(packFile)]) {
      expect(f.url).toBe(`https://raw.githubusercontent.com/dkaraush/tinyasr/${MODEL_COMMIT}/models/${f.name}.gz`)
      expect(f.sha256).toMatch(/^[0-9a-f]{64}$/)
      expect(f.bytes).toBeGreaterThan(1e6)
      // The native side takes plain file names only.
      expect(f.name).toMatch(/^[A-Za-z0-9._-]+$/)
    }
  })

  it("offers each language with a pack that has it", () => {
    const codes = new Set()
    for (const l of LANGUAGES) {
      expect(codes.has(l.code)).toBe(false)
      codes.add(l.code)
      const p = packById(l.pack)
      expect(p, l.code).toBeTruthy()
      expect(p.langs.map(c => c.toLowerCase())).toContain(l.code.toLowerCase())
    }
    // Every pack holds a language that is offered (en-fa, en-km and uz are never a language's
    // own download, but serve English once on the phone).
    for (const p of PACKS) expect(LANGUAGES.some(l => p.langs.some(c => c.toLowerCase() === l.code.toLowerCase())), p.id).toBe(true)
  })

  it('reads device locales', () => {
    expect(languageForLocale('en-US')).toBe('en')
    expect(languageForLocale('ru_RU')).toBe('ru')
    expect(languageForLocale('zh-CN')).toBe('zh-Hans')
    expect(languageForLocale('zh-Hant-HK')).toBe('zh-Hant')
    expect(languageForLocale('zh-TW')).toBe('zh-Hant')
    expect(languageForLocale('nb-NO')).toBe('no-Bokmål')
    expect(languageForLocale('nn')).toBe('no-Nynorsk')
    expect(languageForLocale('sr-Latn-RS')).toBe('sr_latn')
    expect(languageForLocale('sr-RS')).toBe('sr')
    expect(languageForLocale('uz-Cyrl')).toBe('uz-Cyrl')
    expect(languageForLocale('iw-IL')).toBe('he')
    expect(languageForLocale('xx-YY')).toBe(null)
    expect(languageForLocale('')).toBe(null)
    expect(languageForLocale(undefined)).toBe(null)
  })

  it('dictates in the picked language, else the first device language it has, else English', () => {
    expect(dictationLanguage('ru', ['en-US'])).toBe('ru')
    expect(dictationLanguage('RU', [])).toBe('ru')
    expect(dictationLanguage(null, ['xx-YY', 'de-DE', 'en-US'])).toBe('de')
    expect(dictationLanguage('klingon', ['fr-FR'])).toBe('fr')
    expect(dictationLanguage(null, [])).toBe('en')
  })

  it("uses a pack already on the phone before downloading the language's own", () => {
    expect(packFor('en').id).toBe('en-es-it-pt')
    expect(packFor('ru').id).toBe('en-ru-uk')
    expect(packFor('en', ['en-ru-uk']).id).toBe('en-ru-uk')
    expect(packFor('en', ['fr-de', 'en-fa']).id).toBe('en-fa')
    expect(packFor('ru', ['en-es-it-pt']).id).toBe('en-ru-uk')
    expect(packFor('zh-hant').id).toBe('zh')
    expect(packFor('nope')).toBe(undefined)
  })

  it('says sizes in megabytes', () => {
    expect(megabytes(32201841)).toBe('32 MB')
    expect(megabytes(10)).toBe('1 MB')
  })
})

describe('words to text', () => {
  it('spaces words, joins join words and keeps paragraph breaks', () => {
    expect(wordsText([w('Hello,'), w('world.')])).toBe('Hello, world.')
    expect(wordsText([w('你'), w('好', true), w('。', true)])).toBe('你好。')
    expect(wordsText([w('One.'), w('\n\n', true), w('Two.')])).toBe('One.\n\nTwo.')
    expect(wordsText([w('So'), w('then...')], false)).toBe('So then')
    expect(wordsText([w('So'), w('then...')])).toBe('So then...')
    expect(wordsText([])).toBe('')
  })

  it('applies commits, partials and a replace', () => {
    let t = applyEvents(EMPTY_TRANSCRIPT, JSON.stringify([{ type: 'partial', open: [w('Remind')], tail: [w('me')] }]))
    expect(transcriptText(t)).toBe('Remind me')
    t = applyEvents(t, [{ type: 'partial', open: [w('Remind'), w('me'), w('to')], tail: [] }, { type: 'eou', at: 1, p: 0.2 }])
    expect(transcriptText(t)).toBe('Remind me to')
    t = applyEvents(t, [{ type: 'commit', words: [w('Remind'), w('me'), w('to'), w('call.')] }])
    expect(t.partial).toEqual([])
    t = applyEvents(t, [{ type: 'partial', open: [], tail: [w('Then...')] }])
    expect(transcriptText(t)).toBe('Remind me to call. Then')
    t = applyEvents(t, [{ type: 'replace', words: [w('Remind me to call.')] }])
    expect(transcriptText(t, true)).toBe('Remind me to call.')
  })

  it('ignores what it cannot read', () => {
    expect(applyEvents(EMPTY_TRANSCRIPT, 'not json')).toBe(EMPTY_TRANSCRIPT)
    expect(applyEvents(EMPTY_TRANSCRIPT, { type: 'commit' })).toBe(EMPTY_TRANSCRIPT)
    expect(applyEvents(EMPTY_TRANSCRIPT, [null, { type: 'commit', words: [{ nope: 1 }] }, { type: 'x' }])).toEqual(EMPTY_TRANSCRIPT)
  })
})

describe('spliceDictation', () => {
  it('appends to an empty or typed field', () => {
    expect(spliceDictation('', null, 'Hello.')).toEqual({ value: 'Hello.', cursor: 6 })
    expect(spliceDictation('Note:', null, 'buy milk')).toEqual({ value: 'Note: buy milk', cursor: 14 })
    expect(spliceDictation('Note: ', null, 'buy milk')).toEqual({ value: 'Note: buy milk', cursor: 14 })
  })

  it('goes in at the cursor, replacing a selection', () => {
    expect(spliceDictation('Buy and eggs', { start: 4, end: 4 }, 'milk')).toEqual({ value: 'Buy milk and eggs', cursor: 8 })
    expect(spliceDictation('Buy XX.', { start: 4, end: 6 }, 'milk')).toEqual({ value: 'Buy milk.', cursor: 8 })
    expect(spliceDictation('abc', { start: 99, end: 120 }, 'd')).toEqual({ value: 'abc d', cursor: 5 })
  })

  it('takes nothing said back out', () => {
    expect(spliceDictation('Keep this', null, '')).toEqual({ value: 'Keep this', cursor: 9 })
  })
})

describe('levelRing', () => {
  it('stays in 0..1 and shows quiet speech', () => {
    expect(levelRing(0)).toBe(0)
    expect(levelRing(-1)).toBe(0)
    expect(levelRing(0.02)).toBeGreaterThan(0.3)
    expect(levelRing(5)).toBe(1)
  })
})
