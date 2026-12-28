// The phone's dictation library isn't in the APK (TinyASR is GPL-3.0): the release job builds it
// (mobile/tools/build-dictation-library.mjs), attaches it to the release, and writes its checksums
// into mobile/lib/dictationLibrary.json, which mobile/lib/dictationLibrary.ts reads.

import { describe, it, expect } from 'vitest'
import { gunzipSync, gzipSync } from 'node:zlib'
import { readFileSync } from 'node:fs'
import {
  LIBRARY_ABIS, RELEASES_URL, isLibraryName, libraryAsset, libraryFile, libraryMissing, libraryName, staleLibraries
} from '../../mobile/lib/dictationLibrary.ts'
import { TARGETS, assetName, manifestFor, parseArgs } from '../../mobile/tools/build-dictation-library.mjs'

const SHA = 'ab'.repeat(32)
const manifest = { tag: 'v1.60.0-beta.1', files: { 'arm64-v8a': { sha256: SHA, bytes: 600000 } } }

describe('the downloaded library', () => {
  it('comes from the release the app was built for, named for its checksum', () => {
    const f = libraryFile('arm64-v8a', manifest)
    expect(f).toEqual({
      name: `nomaddictation-${'ab'.repeat(8)}.so`,
      url: `${RELEASES_URL}/v1.60.0-beta.1/nomad-dictation-1.60.0-beta.1-arm64-v8a.so.gz`,
      sha256: SHA,
      bytes: 600000
    })
    expect(RELEASES_URL).toBe('https://github.com/knownasilya/nomad/releases/download')
    // The native side takes plain file names only.
    expect(f.name).toMatch(/^[A-Za-z0-9._-]+$/)
    expect(isLibraryName(f.name)).toBe(true)
  })

  it('is missing on a build with no release, or an ABI it left out', () => {
    expect(libraryFile('arm64-v8a', { tag: null, files: {} })).toBe(null)
    expect(libraryMissing('arm64-v8a', { tag: null, files: {} })).toMatch(/release builds/)
    expect(libraryFile('x86', manifest)).toBe(null)
    expect(libraryMissing('x86', manifest)).toMatch(/processor/)
    expect(libraryMissing(null, manifest)).toMatch(/processor/)
    expect(libraryMissing('arm64-v8a', manifest)).toBe(null)
    expect(libraryFile('arm64-v8a', { tag: 'v1', files: { 'arm64-v8a': { sha256: 'nope', bytes: 1 } } })).toBe(null)
  })

  it('leaves out of the committed manifest any checksum (CI writes them)', () => {
    const committed = JSON.parse(readFileSync(new URL('../../mobile/lib/dictationLibrary.json', import.meta.url), 'utf8'))
    expect(committed).toEqual({ tag: null, files: {} })
  })

  it('removes the libraries an older version downloaded, never a model', () => {
    const keep = libraryName(SHA)
    expect(staleLibraries([keep, `nomaddictation-${'cd'.repeat(8)}.so`, 'silero_vad.onnx', 'en-es-it-pt.tzf'], keep))
      .toEqual([`nomaddictation-${'cd'.repeat(8)}.so`])
  })
})

describe('the build script', () => {
  it('names each asset the way the phone asks for it', () => {
    for (const abi of LIBRARY_ABIS) {
      expect(TARGETS[abi]).toBeTruthy()
      expect(assetName('v1.60.0', abi)).toBe(libraryAsset('v1.60.0', abi))
    }
    expect(Object.keys(TARGETS).sort()).toEqual([...LIBRARY_ABIS].sort())
  })

  it('writes the checksum and size of the gzipped bytes, as the phone checks them', () => {
    const gz = gzipSync(Buffer.from('ELF…'))
    const m = manifestFor('v1.60.0', { 'arm64-v8a': gz })
    expect(m.tag).toBe('v1.60.0')
    expect(m.files['arm64-v8a'].bytes).toBe(gz.length)
    expect(m.files['arm64-v8a'].sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(gunzipSync(gz).toString()).toBe('ELF…')
    expect(libraryFile('arm64-v8a', m).sha256).toBe(m.files['arm64-v8a'].sha256)
  })

  it('reads its arguments', () => {
    expect(parseArgs(['--abis', 'arm64-v8a', '--out', 'd']).abis).toEqual(['arm64-v8a'])
    expect(parseArgs([]).abis).toEqual(Object.keys(TARGETS))
    expect(() => parseArgs(['--abis', 'mips'])).toThrow(/mips/)
    expect(() => parseArgs(['--tag', 'v1'])).toThrow(/together/)
    expect(parseArgs(['--tag', 'v1', '--manifest', 'm.json'])).toMatchObject({ tag: 'v1', manifest: 'm.json' })
  })

  it('is what the release job attaches', () => {
    const yml = readFileSync(new URL('../../.github/workflows/release.yml', import.meta.url), 'utf8')
    expect(yml).toContain('node tools/build-dictation-library.mjs --out dist/dictation --tag "$GITHUB_REF_NAME" --manifest lib/dictationLibrary.json')
    expect(yml).toContain('dist/dictation/nomad-dictation-"$VERSION"-*.so.gz')
    // Before the app is built, so its bundle has the checksums.
    expect(yml.indexOf('build-dictation-library')).toBeLessThan(yml.indexOf('bundleRelease'))
  })
})
