// The AI's writes into a drive as files of any kind (app/bg/ai/drive-write.ts), and the size a
// Draft holds (shared/draft-rules.mjs).

import { describe, it, expect } from 'vitest'
import {
  MAX_PRIOR_BINARY,
  binaryFileText,
  driveWriteArgs,
  isText,
  priorContent,
  settleStagedRun,
} from '../../app/bg/ai/drive-write'
import { MAX_INLINE_STAGED_BYTES, stagedFilePath, stagedSize } from '../../shared/draft-rules.mjs'

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13])
const b64 = (bytes) => Buffer.from(bytes).toString('base64')

describe('writeDriveFile arguments', () => {
  it('takes text as content', () => {
    expect(driveWriteArgs({ path: '/gear.svg', content: '<svg/>' })).toEqual({
      path: '/gear.svg',
      data: '<svg/>',
      binary: false,
      size: 6,
    })
    // An empty file is still a file.
    expect(driveWriteArgs({ path: '/empty.txt', content: '' })).toMatchObject({ data: '', size: 0 })
  })

  it('takes a picture or model as base64, with or without a data: prefix', () => {
    const w = driveWriteArgs({ path: '/gear.png', base64: b64(PNG) })
    expect(w.binary).toBe(true)
    expect(Array.from(w.data)).toEqual(Array.from(PNG))
    expect(w.size).toBe(PNG.length)
    const d = driveWriteArgs({ path: '/gear.png', base64: `data:image/png;base64,${b64(PNG).replace(/(.{4})/g, '$1\n')}` })
    expect(Array.from(d.data)).toEqual(Array.from(PNG))
  })

  it('needs exactly one of content or base64', () => {
    expect(() => driveWriteArgs({ path: '/a' })).toThrow(/exactly one of `content`/)
    expect(() => driveWriteArgs({ path: '/a', content: 'x', base64: 'eA==' })).toThrow(/exactly one/)
    expect(() => driveWriteArgs({ path: '/a', base64: 'not base64!' })).toThrow(/isn’t base64/)
  })

  it('drops a trailing slash and refuses a folder', () => {
    expect(driveWriteArgs({ path: '/posts/a.md/', content: 'x' }).path).toBe('/posts/a.md')
    expect(() => driveWriteArgs({ path: '/', content: 'x' })).toThrow(/full file path/)
    expect(() => driveWriteArgs({ content: 'x' })).toThrow(/full file path/)
  })
})

describe('what a write keeps for its undo', () => {
  it('is null for a new file and the text for a text file', () => {
    expect(priorContent(null)).toBe(null)
    expect(priorContent(Buffer.from('héllo'))).toBe('héllo')
  })

  it('is base64 for a binary file, and only its size past the limit', () => {
    expect(isText(PNG)).toBe(false)
    expect(priorContent(PNG)).toEqual({ base64: b64(PNG) })
    const big = new Uint8Array(MAX_PRIOR_BINARY + 1)
    expect(priorContent(big)).toEqual({ size: MAX_PRIOR_BINARY + 1 })
  })

  it('tells the model a binary file is there instead of showing it', () => {
    expect(binaryFileText('/gear.glb', 1234)).toMatch(/^\/gear\.glb is a binary file \(1234 bytes\)/)
  })
})

describe('what a Linux command left in a Draft', () => {
  it('reports each changed file, and drops a temporary file it made and removed', () => {
    const { written, discard } = settleStagedRun([
      { path: '/gear.png', prior: null, exists: true, published: false },
      { path: '/gear.sculta', prior: Buffer.from('old'), exists: true, published: true },
      { path: '/.gear.tmp', prior: null, exists: false, published: false },
      { path: '/old.txt', prior: Buffer.from('bye'), exists: false, published: true },
    ])
    expect(written).toEqual([
      { path: '/gear.png', priorContent: null },
      { path: '/gear.sculta', priorContent: 'old' },
      { path: '/old.txt', priorContent: 'bye' },
    ])
    expect(discard).toEqual(['/.gear.tmp'])
  })
})

describe('the size a Draft holds', () => {
  it('keeps an inline file small enough for a Vault block', () => {
    // A staged file is about 1.78 times its size in its Vault block, which must stay under 16 MB.
    expect(MAX_INLINE_STAGED_BYTES * 1.78).toBeLessThan(256 ** 3 - 1)
  })
  it('says how big a staged file is without reading it', () => {
    for (const n of [0, 1, 2, 3, 100]) expect(stagedSize({ op: 'put', contentB64: b64(new Uint8Array(n)) })).toBe(n)
    expect(stagedSize({ op: 'put', file: 'a'.repeat(24), size: 9e9 })).toBe(9e9)
    expect(stagedSize({ op: 'del' })).toBe(0)
    expect(stagedSize(null)).toBe(0)
  })
  it('names a big file’s own place, and nothing else', () => {
    expect(stagedFilePath('k', 'a'.repeat(24))).toBe('/.drafts/k/blobs/' + 'a'.repeat(24))
    for (const bad of ['../files/x', '', null, undefined, 5]) expect(stagedFilePath('k', bad)).toBe(null)
  })
})
