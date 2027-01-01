import { describe, expect, it } from 'vitest'
import { execFileSync } from 'child_process'
import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { MAX_TEXT, MODEL, SPEECH_LANGS, VOICES, knownDownload, partsFor, speechLang, speedOf, toInt16, voiceIndex } from '../../app/lib/speech.ts'
import { pdfBlocks, sentencesIn, sentencesOf, spoken, textLanguage, unspoken } from '../../app/lib/speech-text.ts'
import { unpack } from '../../app/bg/speech/install.ts'

describe('the voice and its files', () => {
  it('names one checked download for each computer, and none for others', () => {
    for (const p of ['darwin-arm64', 'darwin-x64', 'linux-x64', 'linux-arm64', 'win32-x64']) {
      const [engine, model] = partsFor(p)
      expect(model).toBe(MODEL)
      expect(engine.url).toMatch(/^https:\/\/registry\.npmjs\.org\/sherpa-onnx-/)
      for (const f of [engine, model]) {
        expect(f.sha256).toMatch(/^[0-9a-f]{64}$/)
        expect(knownDownload(f.name)).toBe(true)
      }
    }
    expect(partsFor('freebsd-x64')).toBe(null)
    expect(partsFor('constructor')).toBe(null)
    expect(knownDownload('../../etc/passwd')).toBe(false)
  })

  it('falls back to what it knows', () => {
    expect(voiceIndex('M2')).toBe(6)
    expect(voiceIndex('nobody')).toBe(0)
    expect(VOICES).toHaveLength(10)
    expect(speedOf('1.3')).toBe(1.3)
    expect(speedOf(40)).toBe(1)
    expect(speechLang('pt-BR')).toBe('pt')
    expect(speechLang('zh')).toBe('en')
    expect([...toInt16(new Float32Array([0, 1, -1, 3]))]).toEqual([0, 32767, -32768, 32767])
  })
})

describe('unpacking', () => {
  // A real archive each way, with a file that isn't wanted and one that tries to get out.
  for (const pack of ['tgz', 'tbz2']) {
    it(`takes only the files it wants out of a ${pack}`, async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nomad-speech-'))
      try {
        const src = path.join(dir, 'src/package')
        fs.mkdirSync(src, { recursive: true })
        const big = crypto.randomBytes(300_000)
        fs.writeFileSync(path.join(src, 'voice.bin'), big)
        fs.writeFileSync(path.join(src, 'tts.json'), '{"a":1}')
        fs.writeFileSync(path.join(src, 'run-me.sh'), 'echo no')
        const archive = path.join(dir, 'a')
        execFileSync('tar', [pack === 'tgz' ? '-czf' : '-cjf', archive, '-C', path.join(dir, 'src'), 'package'])
        const root = path.join(dir, 'out')
        await unpack({ name: 'a', url: '', sha256: '', bytes: 0, gzip: false, dir: 'part', pack, files: ['voice.bin', 'tts.json'] }, archive, root)
        expect(fs.readdirSync(root)).toEqual(['part'])
        expect(fs.readdirSync(path.join(root, 'part')).sort()).toEqual(['tts.json', 'voice.bin'])
        expect(fs.readFileSync(path.join(root, 'part/voice.bin')).equals(big)).toBe(true)
        // An archive without a file it needs is no voice at all.
        await expect(unpack({ name: 'a', url: '', sha256: '', bytes: 0, gzip: false, dir: 'other', pack, files: ['gone.bin'] }, archive, root)).rejects.toThrow()
        expect(fs.existsSync(path.join(root, 'other'))).toBe(false)
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })
  }
})

describe('text to read', () => {
  it('cuts at sentences, and never over what the voice takes', () => {
    expect(sentencesOf('Mr. Okafor knows. Ask him, e.g. on Sunday. Good!')).toEqual(['Mr. Okafor knows.', 'Ask him, e.g. on Sunday.', 'Good!'])
    expect(sentencesOf('  \n ')).toEqual([])
    const long = sentencesOf('word and, another word '.repeat(80))
    expect(long.length).toBeGreaterThan(5)
    for (const s of [...long, ...sentencesOf('x'.repeat(2000))]) expect(s.length).toBeLessThanOrEqual(MAX_TEXT)
    expect(long.join(' ').replace(/\s+/g, ' ')).toBe('word and, another word '.repeat(80).trim())
    expect(sentencesIn([{ text: 'One. Two.', kind: 'p', page: 3 }])).toEqual([{ text: 'One.', block: 0, page: 3 }, { text: 'Two.', block: 0, page: 3 }])
  })

  it('says addresses and footnotes as a person would', () => {
    expect(spoken('• See https://www.example.org/a/b?c=1 for more [12].')).toBe('See example.org for more.')
  })

  it('knows the language', () => {
    expect(textLanguage('The garden is for reading and the rest of it was left to the worms.')).toBe('en')
    expect(textLanguage('Der Garten ist nicht für die Katze, und das ist auch gut so.')).toBe('de')
    expect(textLanguage('Le jardin est pour les enfants et il y a des fleurs dans la cour.')).toBe('fr')
    expect(textLanguage('El jardín es para los niños y las flores que están en la casa.')).toBe('es')
    expect(textLanguage('庭は静かでした。')).toBe('ja')
    expect(textLanguage('정원은 조용했다')).toBe('ko')
    expect(textLanguage('Это не для детей, но они как раз там и были.')).toBe('ru')
    expect(textLanguage('123')).toBe('en')
    for (const l of ['en', 'de', 'ja']) expect(SPEECH_LANGS).toContain(l)
    expect(unspoken('花园里很安静，没有人。')).toBe(true)
    expect(unspoken('庭は静かでした。')).toBe(false)
    expect(unspoken('Quiet.')).toBe(false)
  })
})

describe('a PDF as paragraphs', () => {
  const item = (str, x, y, size = 10) => ({ str, transform: [size, 0, 0, size, x, y], width: str.length * size * 0.5, height: size })
  const page = (n, lines) => [item('My Book', 200, 780, 8), ...lines, item(String(n), 300, 20, 8)]
  const line = (s) => s.padEnd(80, ' ').slice(0, 80).trimEnd()

  it('joins lines, words cut in two, and a paragraph over a page; leaves out heads and page numbers', () => {
    const full = 'x'.repeat(60)
    const blocks = pdfBlocks([
      page(1, [item('Chapter One', 50, 740, 20), item(line(`The first line ${full}`), 50, 700), item(line(`is cut in the mid-`), 50, 686), item('dle of a word and goes', 50, 672)]),
      page(2, [item('over the page.', 50, 700), item('A new one.', 50, 660)]),
      page(3, [item('Last.', 50, 700)])
    ])
    expect(blocks).toEqual([
      { text: 'Chapter One', kind: 'h', page: 1 },
      { text: `The first line ${full} is cut in the middle of a word and goes over the page.`, kind: 'p', page: 1 },
      { text: 'A new one.', kind: 'p', page: 2 },
      { text: 'Last.', kind: 'p', page: 3 }
    ])
  })

  it('puts a space between pieces that are apart, and none between ones that touch', () => {
    const [b] = pdfBlocks([[item('Good', 50, 700), item('soil', 78, 700), item('s', 98, 700)]])
    expect(b.text).toBe('Good soils')
    expect(pdfBlocks([[], []])).toEqual([])
  })
})
