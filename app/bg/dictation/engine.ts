// TinyASR's WebAssembly (its C API, include/tinyasr.h at the commit in lib/dictation.ts): load a
// speech model with Silero VAD, then sessions that take 16 kHz audio and give back events. No I/O:
// worker.ts hands it the bytes. Results are JSON text owned by the object they came from.

import { readEvents } from '../../lib/dictation-engine';

type Exports = {
  memory: WebAssembly.Memory;
  tinyasr_alloc(n: number): number;
  tinyasr_dealloc(p: number, n: number): void;
  tinyasr_clock(): number;
  tinyasr_load(asr: number, asrLen: number, vad: number, vadLen: number, err: number, errLen: number): number;
  tinyasr_free(m: number): void;
  tinyasr_session_new(m: number, lang: number, clock: number, beam: number, lowCpu: number, err: number, errLen: number): number;
  tinyasr_session_push(s: number, pcm: number, n: number): number;
  tinyasr_session_finish(s: number): number;
  tinyasr_session_free(s: number): void;
};

const ERR = 512;

export interface Engine {
  /** Load a model (its .tzf bytes) with Silero VAD; frees the one loaded before. */
  load(asr: Uint8Array, vad: Uint8Array): void;
  loaded(): boolean;
  /** A new session for one language; returns its handle. */
  start(lang: string): number;
  push(session: number, pcm: Float32Array): unknown[];
  finish(session: number): unknown[];
  free(session: number): void;
}

export function createEngine(wasm: Uint8Array | ArrayBuffer, now: () => number = () => performance.now() / 1000): Engine {
  const mod = new WebAssembly.Module(wasm as BufferSource);
  const x = new WebAssembly.Instance(mod, { env: { now } }).exports as unknown as Exports;
  let models = 0;
  const bytes = () => new Uint8Array(x.memory.buffer);

  const put = (b: Uint8Array): [number, number] => {
    const p = x.tinyasr_alloc(b.length);
    if (!p) throw new Error('Not enough memory for dictation');
    bytes().set(b, p);
    return [p, b.length];
  };
  const text = (p: number): string => {
    if (!p) return '';
    const m = bytes();
    let e = p;
    while (m[e]) e++;
    return new TextDecoder().decode(m.subarray(p, e));
  };
  const withErr = <T>(f: (err: number) => T): [T, string] => {
    const err = x.tinyasr_alloc(ERR);
    bytes()[err] = 0;
    try {
      const r = f(err);
      return [r, text(err)];
    } finally {
      x.tinyasr_dealloc(err, ERR);
    }
  };

  return {
    load(asr, vad) {
      if (models) x.tinyasr_free(models);
      models = 0;
      const a = put(asr);
      const v = put(vad);
      try {
        const [m, err] = withErr((e) => x.tinyasr_load(a[0], a[1], v[0], v[1], e, ERR));
        if (!m) throw new Error(err || 'The speech model didn’t load');
        models = m;
      } finally {
        // The library copies what it keeps.
        x.tinyasr_dealloc(a[0], a[1]);
        x.tinyasr_dealloc(v[0], v[1]);
      }
    },
    loaded: () => models !== 0,
    start(lang) {
      if (!models) throw new Error('No speech model loaded');
      const l = put(new TextEncoder().encode(`${lang}\0`));
      try {
        const [s, err] = withErr((e) => x.tinyasr_session_new(models, l[0], x.tinyasr_clock(), 0, 0, e, ERR));
        if (!s) throw new Error(err || 'Dictation didn’t start');
        return s;
      } finally {
        x.tinyasr_dealloc(l[0], l[1]);
      }
    },
    push(s, pcm) {
      const n = pcm.length * 4;
      const p = x.tinyasr_alloc(n);
      if (!p) throw new Error('Not enough memory for dictation');
      try {
        new Float32Array(x.memory.buffer, p, pcm.length).set(pcm);
        return readEvents(text(x.tinyasr_session_push(s, p, pcm.length)));
      } finally {
        x.tinyasr_dealloc(p, n);
      }
    },
    finish: (s) => readEvents(text(x.tinyasr_session_finish(s))),
    free: (s) => x.tinyasr_session_free(s),
  };
}
