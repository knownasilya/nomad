// Dictation on the desktop (app/bg/dictation, ADR-free: CLAUDE.md "Desktop: dictation"): the same
// rules as the phone's, TinyASR's WebAssembly engine, and the downloads it checks.

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { readFileSync, existsSync, mkdtempSync, readdirSync, writeFileSync } from 'fs'
import { createServer } from 'http'
import { createHash } from 'crypto'
import { gzipSync } from 'zlib'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  ENGINES, MAX_PUSH_SAMPLES, audioPiece, filesFor, knownFile, missingFiles, readEvents, rms, totalBytes
} from '../../app/lib/dictation-engine.ts'
import { MODEL_COMMIT, VAD, packById } from '../../app/lib/dictation.ts'
import { createFiles } from '../../app/bg/dictation/files.ts'
import { createEngine } from '../../app/bg/dictation/engine.ts'

const root = new URL('../../', import.meta.url).pathname

describe('shared rules', () => {
  it('keeps app/lib/dictation.ts the same as the phone\'s', () => {
    expect(readFileSync(join(root, 'app/lib/dictation.ts'), 'utf8')).toBe(
      readFileSync(join(root, 'mobile/lib/dictation.ts'), 'utf8')
    )
  })

  it('pins both engines to the models\' commit, with a SHA-256', () => {
    for (const e of ENGINES) {
      expect(e.url).toBe(`https://raw.githubusercontent.com/dkaraush/tinyasr/${MODEL_COMMIT}/web/${e.name}`)
      expect(e.sha256).toMatch(/^[0-9a-f]{64}$/)
      expect(e.gzip).toBe(false)
      expect(knownFile(e.name)).toBe(true)
    }
  })
})

describe('which files a language needs', () => {
  it('asks for the engine this computer runs, Silero VAD and the language\'s model', () => {
    const f = filesFor('en', [], true)
    expect(f.engine.name).toBe('tinyasr-relaxed.wasm')
    expect(filesFor('en', [], false).engine.name).toBe('tinyasr.wasm')
    expect(f.vad.name).toBe(VAD.name)
    expect(f.vad.gzip).toBe(true)
    expect(f.model.name).toBe(`${f.pack.id}.tzf`)
    expect(missingFiles('en', [], true).map(x => x.name)).toEqual([f.engine.name, VAD.name, f.model.name])
    expect(totalBytes(missingFiles('en', [], true))).toBeGreaterThan(1e6)
  })

  it('needs nothing once they are here, and uses a model already here that holds the language', () => {
    const f = filesFor('en', [], true)
    expect(missingFiles('en', [f.engine.name, VAD.name, f.model.name], true)).toEqual([])
    // A model with several languages that holds English is used rather than downloading another.
    const multi = ['enru', 'eu'].map(packById).find(p => p && p.langs.includes('en') && p.id !== f.pack.id)
    if (multi) expect(filesFor('en', [`${multi.id}.tzf`], true).pack.id).toBe(multi.id)
  })

  it('knows only its own plain file names', () => {
    for (const bad of ['../en.tzf', '/etc/passwd', 'en.tzf/x', 'x.tzf', '', null, 3]) expect(knownFile(bad)).toBe(false)
    expect(knownFile(VAD.name)).toBe(true)
  })
})

describe('audio and events from the engine', () => {
  it('takes 16 kHz float pieces only', () => {
    expect(audioPiece(new Float32Array(1600))).toHaveLength(1600)
    expect(audioPiece(new Float32Array(1600).buffer)).toHaveLength(1600)
    expect(audioPiece(new Uint8Array(new Float32Array([0.5, -0.5]).buffer))).toEqual(new Float32Array([0.5, -0.5]))
    expect(audioPiece([0.1, 0.2])).toHaveLength(2)
    expect(audioPiece(new Float32Array(MAX_PUSH_SAMPLES + 1))).toBe(null)
    expect(audioPiece(new Float32Array([NaN]))).toBe(null)
    expect(audioPiece(new Float32Array(0))).toBe(null)
    expect(audioPiece('x')).toBe(null)
    expect(audioPiece(new Uint8Array(3))).toBe(null)
  })

  it('reads the JSON array of events, and nothing else', () => {
    expect(readEvents('[{"type":"partial","words":[]}]')).toHaveLength(1)
    expect(readEvents('{}')).toEqual([])
    expect(readEvents('not json')).toEqual([])
    expect(readEvents('')).toEqual([])
  })

  it('measures the level', () => {
    expect(rms(new Float32Array([0.5, -0.5]))).toBeCloseTo(0.5)
    expect(rms(new Float32Array(0))).toBe(0)
  })
})

describe('downloads', () => {
  let server, base
  const plain = Buffer.from('vad model bytes '.repeat(1000))
  const gz = gzipSync(plain)
  const sha = b => createHash('sha256').update(b).digest('hex')
  beforeAll(async () => {
    server = createServer((req, res) => {
      if (req.url === '/vad.gz') return res.end(gz)
      if (req.url === '/huge') { res.write(Buffer.alloc(gz.length * 3)); return res.end() }
      if (req.url === '/slow') { res.write(gz.subarray(0, 10)); return }
      res.statusCode = 404
      res.end()
    })
    await new Promise(r => server.listen(0, '127.0.0.1', r))
    base = `http://127.0.0.1:${server.address().port}`
  })
  afterAll(() => { server.closeAllConnections?.(); server.close() })
  const file = (url, over = {}) => ({ name: VAD.name, url: base + url, sha256: sha(gz), bytes: gz.length, gzip: true, ...over })

  it('checks the gzipped bytes, unzips them, and keeps no part file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dict-'))
    const files = createFiles(dir, fetch)
    let seen = 0
    await files.download(file('/vad.gz'), r => { seen = r })
    expect(readFileSync(join(dir, VAD.name))).toEqual(plain)
    expect(seen).toBe(gz.length)
    expect(await files.list()).toEqual([VAD.name])
    expect(readdirSync(dir)).toEqual([VAD.name])
    expect((await files.sizes())[VAD.name]).toBe(plain.length)
    await files.remove(VAD.name)
    expect(await files.list()).toEqual([])
  })

  it('throws a file away when its checksum is wrong, or it is too big', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dict-'))
    const files = createFiles(dir, fetch)
    await expect(files.download(file('/vad.gz', { sha256: '0'.repeat(64) }), () => {})).rejects.toThrow(/checksum/)
    await expect(files.download(file('/huge', { gzip: false }), () => {})).rejects.toThrow(/larger/)
    await expect(files.download(file('/missing'), () => {})).rejects.toThrow(/404/)
    expect(readdirSync(dir)).toEqual([])
  })

  it('stops when asked', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dict-'))
    const files = createFiles(dir, fetch)
    const ac = new AbortController()
    const p = files.download(file('/slow'), () => {}, ac.signal)
    setTimeout(() => ac.abort(), 100)
    await expect(p).rejects.toThrow(/stopped/)
    expect(readdirSync(dir)).toEqual([])
  })

  it('never writes outside its folder', () => {
    const files = createFiles(mkdtempSync(join(tmpdir(), 'dict-')), fetch)
    expect(() => files.path('../x.tzf')).toThrow()
  })
})

// The real engine, when this machine has TinyASR's files (DICTATION_TEST_DIR: tinyasr-relaxed.wasm,
// vad.onnx, en.tzf and say.f32, 16 kHz float speech). Skipped otherwise: they are 40 MB.
const testDir = process.env.DICTATION_TEST_DIR
const haveEngine = testDir && ['tinyasr-relaxed.wasm', 'vad.onnx', 'en.tzf', 'say.f32'].every(n => existsSync(join(testDir, n)))
describe.skipIf(!haveEngine)('the TinyASR engine', () => {
  it('turns speech into words', () => {
    const e = createEngine(readFileSync(join(testDir, 'tinyasr-relaxed.wasm')))
    e.load(readFileSync(join(testDir, 'en.tzf')), readFileSync(join(testDir, 'vad.onnx')))
    expect(() => e.start('xx')).toThrow()
    const s = e.start('en')
    const pcm = new Float32Array(readFileSync(join(testDir, 'say.f32')).buffer.slice(0))
    const events = []
    for (let i = 0; i < pcm.length; i += 1600) events.push(...e.push(s, pcm.subarray(i, i + 1600)))
    events.push(...e.finish(s))
    e.free(s)
    const text = events.filter(x => x.type === 'commit').flatMap(x => x.words.map(w => w.text)).join(' ')
    expect(text.toLowerCase()).toMatch(/milk/)
  }, 120000)
})
