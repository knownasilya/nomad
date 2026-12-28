// The phone's dictation library (modules/nomad-dictation/rust, a JNI bridge over TinyASR) is not in
// the APK: TinyASR is GPL-3.0, and the app stays MIT by downloading it on the user's yes, like the
// speech models and like desktop's engine. The release job builds it for each ABI
// (tools/build-dictation-library.mjs), attaches nomad-dictation-<version>-<abi>.so.gz to the
// GitHub release beside the APK, and writes each file's SHA-256 (of the gzipped bytes) and size into
// dictationLibrary.json before it builds the app. The committed copy has none, so a build made
// anywhere else says dictation needs a release build.

import BUILT from './dictationLibrary.json'

export interface LibraryManifest {
  tag: string | null // the release tag the files are attached to ("v1.60.0")
  files: Record<string, { sha256: string; bytes: number }> // by ABI ("arm64-v8a")
}

export const LIBRARY_ABIS = ['arm64-v8a', 'armeabi-v7a', 'x86_64', 'x86'] as const

export const RELEASES_URL = 'https://github.com/knownasilya/nomad/releases/download'

// The release asset's name for an ABI.
export const libraryAsset = (tag: string, abi: string) => `nomad-dictation-${tag.replace(/^v/, '')}-${abi}.so.gz`

// The file the phone keeps it as is named for its checksum, so an app update that brings the same
// bytes doesn't download it again.
export const libraryName = (sha256: string) => `nomaddictation-${sha256.slice(0, 16).toLowerCase()}.so`

export const isLibraryName = (name: string) => /^nomaddictation-[0-9a-f]{16}\.so$/.test(name)

export interface LibraryFile { name: string; url: string; sha256: string; bytes: number }

// The library for this phone's ABI, or null when this build has none for it.
export function libraryFile (abi: string | null | undefined, m: LibraryManifest = BUILT as LibraryManifest): LibraryFile | null {
  if (!abi || !m.tag) return null
  const f = m.files?.[abi]
  if (!f || !/^[0-9a-f]{64}$/i.test(f.sha256) || !(f.bytes > 0)) return null
  return { name: libraryName(f.sha256), url: `${RELEASES_URL}/${m.tag}/${libraryAsset(m.tag, abi)}`, sha256: f.sha256.toLowerCase(), bytes: f.bytes }
}

// Why dictation can't run on this build or phone, for a person, or null.
export function libraryMissing (abi: string | null | undefined, m: LibraryManifest = BUILT as LibraryManifest): string | null {
  if (libraryFile(abi, m)) return null
  if (!m.tag) return 'Dictation comes with release builds of the app. This build has none.'
  return "Dictation isn't built for this phone's processor."
}

// Libraries an older version of the app downloaded: removed once this one loads.
export const staleLibraries = (installed: string[], keep: string) => installed.filter(n => isLibraryName(n) && n !== keep)
