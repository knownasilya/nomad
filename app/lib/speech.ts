// Reading aloud on desktop (nomad.speech, app/bg/speech): the parts with no I/O. The voice is
// Supertonic 3 (Supertone, OpenRAIL-M licence: free to use, with limits on harmful use), 31
// languages and 10 voices, run on this computer by sherpa-onnx (Apache-2.0). Both are downloaded
// once, on the user's yes, from sherpa-onnx's GitHub release and npm, and checked against these
// hashes; neither ships with the app. Tests: tests/unit/speech.test.js.

import type { EngineFile } from './dictation-engine';

export const ENGINE_VERSION = '2.0.4';

// npm's package for each computer: its download, and the files taken out of it.
const ENGINE: Record<string, { bytes: number; sha256: string; files: string[] }> = {
  'darwin-arm64': {
    bytes: 10822267,
    sha256: 'a282cf279c5e437dc66646508952131da7f98c791bdd7c73f7031dcc406c1be0',
    files: ['sherpa-onnx.node', 'libonnxruntime.dylib', 'libsherpa-onnx-c-api.dylib'],
  },
  'darwin-x64': {
    bytes: 12045255,
    sha256: '59357df99ecbb1ce6a665fd6e848ef8c73336e7c934e8b0078b64dbe2f5df05f',
    files: ['sherpa-onnx.node', 'libonnxruntime.dylib', 'libsherpa-onnx-c-api.dylib'],
  },
  'linux-x64': {
    bytes: 11957555,
    sha256: '12ea991d3532b9f0780071e52d706ff744b3badacd54600652ea667e9a98c7ab',
    files: ['sherpa-onnx.node', 'libonnxruntime.so', 'libsherpa-onnx-c-api.so'],
  },
  'linux-arm64': {
    bytes: 14753238,
    sha256: 'ac29f524c3746ad7f3ec97c5a6ee90fdae5b4bcf74c08aae558f8f89f3d26a19',
    files: ['sherpa-onnx.node', 'libonnxruntime.so', 'libsherpa-onnx-c-api.so'],
  },
  'win32-x64': {
    bytes: 9321134,
    sha256: 'c06fd841b2b3c62b2c4f31b47a5262c4924d30872c2f4b6ba415f8cc40e44cee',
    files: ['sherpa-onnx.node', 'onnxruntime.dll', 'onnxruntime_providers_shared.dll', 'sherpa-onnx-c-api.dll'],
  },
};

export interface SpeechPart extends EngineFile {
  /** The folder it is unpacked into, beside the download. */
  dir: string;
  /** How the archive is packed. */
  pack: 'tgz' | 'tbz2';
  /** The only files taken out of it, by their plain names. */
  files: string[];
}

const MODEL_NAME = 'sherpa-onnx-supertonic-3-tts-int8-2026-05-11';
export const MODEL: SpeechPart = {
  name: `${MODEL_NAME}.tar.bz2`,
  url: `https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/${MODEL_NAME}.tar.bz2`,
  sha256: '82fa96f91c4ef8abaae3a14a3f4153facf88bed821d1f7331cec2700f432c427',
  bytes: 128774318,
  gzip: false,
  dir: 'supertonic-3',
  pack: 'tbz2',
  files: [
    'duration_predictor.int8.onnx',
    'text_encoder.int8.onnx',
    'vector_estimator.int8.onnx',
    'vocoder.int8.onnx',
    'tts.json',
    'unicode_indexer.bin',
    'voice.bin',
    'LICENSE',
  ],
};

/** The engine for a computer (`process.platform`-`process.arch`), or null where there is none. */
export function enginePart(platform: string): SpeechPart | null {
  const e = Object.prototype.hasOwnProperty.call(ENGINE, platform) ? ENGINE[platform] : null;
  if (!e) return null;
  const pkg = `sherpa-onnx-${platform.replace('win32', 'win')}`;
  return {
    name: `${pkg}-${ENGINE_VERSION}.tgz`,
    url: `https://registry.npmjs.org/${pkg}/-/${pkg}-${ENGINE_VERSION}.tgz`,
    sha256: e.sha256,
    bytes: e.bytes,
    gzip: false,
    dir: `engine-${ENGINE_VERSION}`,
    pack: 'tgz',
    files: e.files,
  };
}

/** What a computer needs to read aloud, or null where it can't. */
export function partsFor(platform: string): SpeechPart[] | null {
  const engine = enginePart(platform);
  return engine ? [engine, MODEL] : null;
}

export function knownDownload(name: unknown): boolean {
  return name === MODEL.name || Object.keys(ENGINE).some((p) => enginePart(p)?.name === name);
}

/** The engine's process quits this long after the last sentence, freeing the model's memory. */
export const IDLE_MS = 3 * 60 * 1000;

// Voices and speed
// =

// Supertone's own names for them, in the model's order.
export const VOICES = [
  ...[1, 2, 3, 4, 5].map((n) => ({ id: `F${n}`, name: `Female ${n}` })),
  ...[1, 2, 3, 4, 5].map((n) => ({ id: `M${n}`, name: `Male ${n}` })),
];
export const DEFAULT_VOICE = 'F1';
export const voiceIndex = (id: unknown): number => {
  const i = VOICES.findIndex((v) => v.id === id);
  return i < 0 ? 0 : i;
};

export const SPEEDS = [0.8, 0.9, 1, 1.15, 1.3, 1.5];
export const speedOf = (v: unknown): number => (SPEEDS.includes(Number(v)) ? Number(v) : 1);

// Diffusion steps: 5 is fast and a little flat, 8 is Supertone's own choice for quality.
export const STEPS = 8;
/** The longest piece of text made into speech at once (lib/speech-text.ts cuts at sentences). */
export const MAX_TEXT = 400;

// Languages
// =

export const SPEECH_LANGS = [
  'en', 'ko', 'ja', 'ar', 'bg', 'cs', 'da', 'de', 'el', 'es', 'et', 'fi', 'fr', 'hi', 'hr', 'hu',
  'id', 'it', 'lt', 'lv', 'nl', 'pl', 'pt', 'ro', 'ru', 'sk', 'sl', 'sv', 'tr', 'uk', 'vi',
];
export const speechLang = (v: unknown): string => {
  const code = String(v ?? '').toLowerCase().split(/[-_]/)[0];
  return SPEECH_LANGS.includes(code) ? code : 'en';
};

/** Speech as 16-bit samples, half the size of floats to hand to the page. */
export function toInt16(samples: Float32Array): Int16Array {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const v = Math.max(-1, Math.min(1, samples[i]));
    out[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
  }
  return out;
}
