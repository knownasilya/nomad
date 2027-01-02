// What film.wasm gives, as pictures and sound the browser takes. Pure but for the module it is handed,
// so it runs in Node too: tests/unit/film-engine.test.js.

import { cueText, isPicture, isText } from './cues';

export interface Opened {
  start: number; // the file's first timestamp
  duration: number;
  video: { codec: string; plays: boolean; width: number; height: number; shape: number; fps: number } | null; // shape: of a pixel
  audio: { codec: string; plays: boolean } | null;
}
export type Item =
  | { kind: 'video'; at: number; data: Uint8Array; width: number; height: number; format: 'I420' | 'I422' | 'I444'; fullRange: boolean }
  | { kind: 'audio'; at: number; data: Float32Array; rate: number; channels: number };

export interface Sub {
  n: number;
  codec: string;
  language: string;
  title: string;
  forced: boolean;
  picture: boolean;
}
export interface SubPicture {
  x: number;
  y: number;
  width: number;
  height: number;
  data: Uint8ClampedArray; // RGBA
}
// length 0: until the next one. No pictures: what shows goes.
export type Cue =
  | { kind: 'text'; at: number; length: number; text: string }
  | { kind: 'picture'; at: number; length: number; width: number; height: number; pictures: SubPicture[] };

const SHAPES = ['I420', 'I422', 'I444'] as const;
const STOPPED = -29; // FFmpeg's EIO, in Emscripten's numbers

export function createFilmReader(m: any, read: (at: number, length: number) => Uint8Array, size: number) {
  let failed: unknown = null;
  let sound = -1; // where the next sound should start
  let fps = 25;
  let shown = -Infinity; // the last picture's time

  const check = (code: number) => {
    if (failed) throw new Error('This file stopped arriving. It comes from the device that added it, so that one needs to be on.');
    if (code < 0) throw new Error(code === STOPPED ? 'This file stopped arriving.' : 'This film couldn’t be read.');
    return code;
  };

  let codec = ''; // of the subtitles being read

  return {
    /** What the module calls for bytes: how many it got, 0 at the end, -1 when it can't. */
    readAt(to: number, length: number, at: number): number {
      try {
        const got = read(at, Math.min(length, size - at));
        m.HEAPU8.set(got, to);
        return got.length;
      } catch (err) {
        failed = err;
        return -1;
      }
    },
    /** want: 1 the picture, 2 the sound, 3 both. */
    open(want: number): Opened {
      check(m._film_open(size, want));
      const codec = (kind: number) => m.UTF8ToString(m._film_codec(kind)) as string;
      fps = m._film_fps();
      const has = { video: codec(0), audio: codec(1) };
      return {
        start: m._film_start(),
        duration: m._film_duration(),
        video: has.video
          ? { codec: has.video, plays: !!m._film_plays(0), width: m._film_width(), height: m._film_height(), shape: m._film_pixel_shape(), fps }
          : null,
        audio: has.audio ? { codec: has.audio, plays: !!m._film_plays(1) } : null,
      };
    },
    /** The subtitles in the file, the ones that can be shown. */
    openSubs(): Sub[] {
      check(m._film_open(size, 4));
      const out: Sub[] = [];
      for (let n = 0; n < 200; n++) {
        const codec = m.UTF8ToString(m._film_sub_codec(n)) as string;
        if (!codec) break;
        if (!isText(codec) && !isPicture(codec)) continue;
        out.push({ n, codec, language: m.UTF8ToString(m._film_sub_language(n)), title: m.UTF8ToString(m._film_sub_title(n)), forced: !!m._film_sub_forced(n), picture: isPicture(codec) });
      }
      return out;
    },
    startSub(n: number, at: number) {
      failed = null;
      codec = m.UTF8ToString(m._film_sub_codec(n));
      if (m._film_sub_start(n, at) === -1) throw new Error('These subtitles couldn’t be read.');
    },
    /** The next cues, at least `seconds` of the film further on. -> where that is, Infinity at the end. */
    nextCues(seconds: number): { cues: Cue[]; to: number } {
      const cues: Cue[] = [];
      let first = NaN;
      for (;;) {
        const kind = check(m._film_sub_next());
        if (!kind) return { cues, to: Infinity };
        const at: number = m._film_sub_from();
        const length: number = m._film_sub_length();
        if (Number.isNaN(first)) first = at;
        if (kind === 1) {
          const p = m._film_sub_bytes();
          const text = cueText(codec, m.HEAPU8.slice(p, p + m._film_sub_size()));
          if (text) cues.push({ kind: 'text', at, length, text });
        } else if (kind === 2) {
          const pictures: SubPicture[] = [];
          for (let i = 0; i < m._film_sub_pictures(); i++) {
            const [x, y, width, height] = [0, 1, 2, 3].map((w) => m._film_sub_box(i, w));
            if (!width || !height) continue;
            const p = m._film_sub_rgba(i);
            pictures.push({ x, y, width, height, data: new Uint8ClampedArray(m.HEAPU8.slice(p, p + width * height * 4).buffer) });
          }
          cues.push({ kind: 'picture', at, length, width: m._film_sub_width(), height: m._film_sub_height(), pictures });
        }
        if (at - first >= seconds || cues.length >= 100) return { cues, to: at };
      }
    },
    seek(at: number) {
      failed = null;
      // A little early: the pictures just after a key picture can need the one before it.
      m._film_seek(at - 3 / fps);
      sound = -1;
      shown = -Infinity;
    },
    /** The next picture or sound that ends after `from`, or null at the end. */
    next(from = -Infinity): Item | null {
      for (;;) {
        const kind = check(m._film_next());
        if (!kind) return null;
        let at: number = m._film_time();
        if (kind === 2) {
          const rate = m._film_rate();
          const n = m._film_samples();
          const channels = m._film_channels();
          if (!n || !rate) continue;
          // Times in these files are rounded; sound that only follows on must not click.
          if (sound >= 0 && Math.abs(at - sound) < 0.08) at = sound;
          sound = at + n / rate;
          if (sound <= from) continue;
          const p = m._film_sound() >> 2;
          return { kind: 'audio', at, data: m.HEAPF32.slice(p, p + n * channels), rate, channels };
        }
        if (at <= shown) at = shown + 1 / fps; // an old AVI can give two pictures one time
        shown = at;
        if (at + 1 / fps <= from) continue;
        const format = SHAPES[m._film_shape()];
        if (!format) continue;
        const width = m._film_frame_width();
        const height = m._film_frame_height();
        const cw = format === 'I444' ? width : (width + 1) >> 1;
        const ch = format === 'I420' ? (height + 1) >> 1 : height;
        const data = new Uint8Array(width * height + 2 * cw * ch);
        let to = 0;
        for (let i = 0; i < 3; i++) {
          const w = i ? cw : width;
          const h = i ? ch : height;
          const stride = m._film_stride(i);
          let row = m._film_plane(i);
          for (let y = 0; y < h; y++, row += stride, to += w) data.set(m.HEAPU8.subarray(row, row + w), to);
        }
        return { kind: 'video', at, data, width, height, format, fullRange: !!m._film_full_range() };
      }
    },
  };
}
