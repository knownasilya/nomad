// Dictation on desktop (the AI Sidebar's microphone): the parts with no I/O. TinyASR runs as its
// own WebAssembly build, downloaded from the same commit as the speech models (lib/dictation.ts) and
// checked against these hashes, the first time the user dictates. It is GPL-3.0, so it is never part
// of the app: like the Linux machine's kernel, it is fetched on the user's say-so. bg/dictation runs
// it in a utility process; the shell window records the microphone at 16 kHz and sends it there.
// Tests: tests/unit/dictation-desktop.test.js.

import { MODEL_COMMIT, PACKS, VAD, packFile, packFor, type ModelFile, type Pack } from './dictation';

export interface EngineFile extends ModelFile {
  /** Gzipped where it comes from (the models), so unzipped as it arrives. The engine isn't. */
  gzip: boolean;
}

const webUrl = (file: string) =>
  `https://raw.githubusercontent.com/dkaraush/tinyasr/${MODEL_COMMIT}/web/${file}`;

/** TinyASR's single-threaded WebAssembly with relaxed SIMD (its int8 dot product), and plain SIMD128. */
export const ENGINES: EngineFile[] = [
  {
    name: 'tinyasr-relaxed.wasm',
    url: webUrl('tinyasr-relaxed.wasm'),
    sha256: '02f5b68c069a71596817992adfdfeb1657e979b39fdb9463c48ecbef7acf1e1d',
    bytes: 881201,
    gzip: false,
  },
  {
    name: 'tinyasr.wasm',
    url: webUrl('tinyasr.wasm'),
    sha256: 'feaf674f85b66ff80243397f3c10f103d5eef92ffae277490601ea45af2eb0e7',
    bytes: 885977,
    gzip: false,
  },
];

/** The 16 kHz mono audio TinyASR reads, sent in 100 ms pieces. */
export const SAMPLE_RATE = 16000;
export const CHUNK_SAMPLES = 1600;
/** A session stops by itself after this long, as on the phone. */
export const MAX_SESSION_MS = 10 * 60 * 1000;
/** The engine's process quits this long after the last session, freeing the model's memory. */
export const IDLE_MS = 3 * 60 * 1000;
/** Most samples one push may carry (a second and a half), so a page can't flood the engine. */
export const MAX_PUSH_SAMPLES = 24000;

const asModel = (f: ModelFile): EngineFile => ({ ...f, gzip: true });

/**
 * The files a language needs, in the order to fetch them: the engine (the one this computer can
 * run: relaxed SIMD if it validates), Silero VAD, then the language's speech model (one already
 * here holds it, if any does).
 */
export function filesFor(
  code: string,
  installed: string[],
  relaxed: boolean
): { engine: EngineFile; vad: EngineFile; pack: Pack; model: EngineFile } | null {
  const ids = installed.filter((n) => n.endsWith('.tzf')).map((n) => n.slice(0, -4));
  const pack = packFor(code, ids);
  if (!pack) return null;
  return {
    engine: relaxed ? ENGINES[0] : ENGINES[1],
    vad: asModel(VAD),
    pack,
    model: asModel(packFile(pack)),
  };
}

/** What still has to be downloaded for a language: [] when it can start at once. */
export function missingFiles(code: string, installed: string[], relaxed: boolean): EngineFile[] {
  const f = filesFor(code, installed, relaxed);
  if (!f) return [];
  return [f.engine, f.vad, f.model].filter((x) => !installed.includes(x.name));
}

/** How many bytes a list of files is. */
export const totalBytes = (files: EngineFile[]) => files.reduce((n, f) => n + f.bytes, 0);

/** Only a plain file name this module knows, never a path. */
export function knownFile(name: unknown): boolean {
  if (typeof name !== 'string' || !/^[A-Za-z0-9._-]+$/.test(name) || name.startsWith('.')) return false;
  if (ENGINES.some((e) => e.name === name) || name === VAD.name) return true;
  return PACKS.some((p) => `${p.id}.tzf` === name);
}

/** The events TinyASR's C API wrote (a JSON array), or none for anything else. */
export function readEvents(json: string): unknown[] {
  try {
    const v = JSON.parse(json || '[]');
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

/** A piece of audio from the page: 16 kHz floats, at most MAX_PUSH_SAMPLES, every sample finite. */
export function audioPiece(pcm: unknown): Float32Array | null {
  let a: Float32Array | null = null;
  if (pcm instanceof Float32Array) a = pcm;
  else if (pcm instanceof ArrayBuffer && pcm.byteLength % 4 === 0) a = new Float32Array(pcm);
  else if (ArrayBuffer.isView(pcm) && pcm.byteLength % 4 === 0)
    a = new Float32Array(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.byteLength));
  else if (Array.isArray(pcm) && pcm.length <= MAX_PUSH_SAMPLES && pcm.every((x) => typeof x === 'number'))
    a = Float32Array.from(pcm);
  if (!a || a.length === 0 || a.length > MAX_PUSH_SAMPLES) return null;
  for (let i = 0; i < a.length; i++) if (!Number.isFinite(a[i])) return null;
  return a;
}

/** Root mean square of a piece of audio, for the button's level ring (lib/dictation.ts levelRing). */
export function rms(pcm: Float32Array): number {
  let s = 0;
  for (let i = 0; i < pcm.length; i++) s += pcm[i] * pcm[i];
  return pcm.length ? Math.sqrt(s / pcm.length) : 0;
}
