#!/usr/bin/env node
// Builds the phone's dictation library (modules/nomad-dictation/rust, JNI over TinyASR, GPL-3.0)
// for Android, apart from the app: the APK doesn't carry it, the phone downloads it on the user's
// yes (lib/dictationLibrary.ts). Each ABI's library is gzipped into --out as
// nomad-dictation-<version>-<abi>.so.gz, the name the phone asks the release for.
//
//   node tools/build-dictation-library.mjs --abis arm64-v8a,armeabi-v7a,x86_64,x86 --out dist \
//     [--tag v1.60.0 --manifest lib/dictationLibrary.json]
//
// With --tag and --manifest it also writes each file's SHA-256 and size there, so the app built
// next knows what to download. It needs Rust (the Android targets are added with rustup) and the
// NDK: React Native's under ANDROID_HOME/ndk, else ANDROID_NDK_HOME.

import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir, platform } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'

const HERE = dirname(fileURLToPath(import.meta.url))
const MOBILE = resolve(HERE, '..')
const CRATE = join(MOBILE, 'modules/nomad-dictation/rust')

// Rust's target, and the prefix of the NDK's clang wrapper (armv7a, not armv7), for each ABI.
export const TARGETS = {
  'arm64-v8a': { triple: 'aarch64-linux-android', clang: 'aarch64-linux-android' },
  'armeabi-v7a': { triple: 'armv7-linux-androideabi', clang: 'armv7a-linux-androideabi' },
  x86_64: { triple: 'x86_64-linux-android', clang: 'x86_64-linux-android' },
  x86: { triple: 'i686-linux-android', clang: 'i686-linux-android' }
}

// The app's minSdkVersion: the library must load on every phone the app installs on.
export const API_LEVEL = 24

export const assetName = (tag, abi) => `nomad-dictation-${String(tag).replace(/^v/, '')}-${abi}.so.gz`

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex')

// The manifest lib/dictationLibrary.ts reads, from the gzipped files by ABI.
export function manifestFor (tag, gzipped) {
  const files = {}
  for (const [abi, buf] of Object.entries(gzipped)) files[abi] = { sha256: sha256(buf), bytes: buf.length }
  return { tag, files }
}

export function parseArgs (argv) {
  const out = { abis: Object.keys(TARGETS), out: 'dist/dictation', tag: null, manifest: null }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    const v = () => {
      const next = argv[++i]
      if (next == null) throw new Error(`${a} needs a value`)
      return next
    }
    if (a === '--abis') out.abis = v().split(',').map(s => s.trim()).filter(Boolean)
    else if (a === '--out') out.out = v()
    else if (a === '--tag') out.tag = v()
    else if (a === '--manifest') out.manifest = v()
    else throw new Error(`Unknown argument ${a}`)
  }
  for (const abi of out.abis) if (!TARGETS[abi]) throw new Error(`No Rust target for the ABI ${abi}`)
  if (!!out.tag !== !!out.manifest) throw new Error('--tag and --manifest go together')
  return out
}

// React Native's NDK under ANDROID_HOME (the one CI installs), else ANDROID_NDK_HOME.
function ndkDir () {
  const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT
  const toml = join(MOBILE, 'node_modules/react-native/gradle/libs.versions.toml')
  const v = existsSync(toml) ? readFileSync(toml, 'utf8').match(/^ndkVersion = "([0-9.]+)"/m)?.[1] : null
  if (sdk && v && existsSync(join(sdk, 'ndk', v))) return join(sdk, 'ndk', v)
  const env = process.env.ANDROID_NDK_HOME || process.env.ANDROID_NDK_ROOT
  if (env && existsSync(env)) return env
  throw new Error(`No NDK: install NDK ${v ?? ''} under ANDROID_HOME/ndk, or set ANDROID_NDK_HOME`)
}

function tool (name) {
  const f = join(process.env.CARGO_HOME || join(homedir(), '.cargo'), 'bin', name)
  return existsSync(f) ? f : name
}

function run (cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { stdio: 'inherit', ...opts })
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed (${r.error?.message ?? `exit ${r.status}`})`)
}

function build ({ abis, out, tag, manifest }) {
  const host = platform() === 'darwin' ? 'darwin-x86_64' : platform() === 'win32' ? 'windows-x86_64' : 'linux-x86_64'
  const bin = join(ndkDir(), 'toolchains/llvm/prebuilt', host, 'bin')
  if (!existsSync(bin)) throw new Error(`No NDK toolchain at ${bin}`)
  const triples = abis.map(a => TARGETS[a].triple)
  const rustup = spawnSync(tool('rustup'), ['target', 'add', ...triples], { stdio: 'inherit' })
  if (rustup.status !== 0) console.warn("Couldn't add the Rust targets with rustup; building with what is installed")
  const targetDir = join(CRATE, 'target')
  mkdirSync(out, { recursive: true })
  const gzipped = {}
  for (const abi of abis) {
    const { triple, clang } = TARGETS[abi]
    const cc = join(bin, `${clang}${API_LEVEL}-clang${platform() === 'win32' ? '.cmd' : ''}`)
    const key = triple.replace(/-/g, '_')
    run(tool('cargo'), ['build', '--release', '--locked', '--target', triple, '--target-dir', targetDir], {
      cwd: CRATE,
      env: {
        ...process.env,
        [`CARGO_TARGET_${key.toUpperCase()}_LINKER`]: cc,
        [`CC_${key}`]: cc,
        [`AR_${key}`]: join(bin, `llvm-ar${platform() === 'win32' ? '.exe' : ''}`)
      }
    })
    const so = readFileSync(join(targetDir, triple, 'release', 'libnomaddictation.so'))
    // mtime 0 and no name in the header, so the same library gzips to the same bytes.
    const gz = gzipSync(so, { level: 9 })
    gz.writeUInt32LE(0, 4)
    gzipped[abi] = gz
    const name = assetName(tag ?? 'dev', abi)
    writeFileSync(join(out, name), gz)
    console.log(`${name}: ${so.length} bytes, ${gz.length} gzipped, sha256 ${sha256(gz)}`)
  }
  if (manifest) {
    writeFileSync(manifest, JSON.stringify(manifestFor(tag, gzipped), null, 2) + '\n')
    console.log(`Wrote ${manifest}`)
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    build(parseArgs(process.argv.slice(2)))
  } catch (e) {
    console.error(`Dictation library: ${e.message}`)
    process.exit(1)
  }
}
