// Opens a film from Assets for a <video> element, for nomad://assets and TV mode: as it is when the
// browser can play it, and through formats.build.js (./formats/) when it can't.

import type { Subtitles } from './formats/subtitles';

declare const nomad: any;

export type { Subtitles };

let formats: Promise<any> | null = null;
function loadFormats() {
  const url = 'nomad://assets/js/formats.build.js';
  formats ||= import(/* @vite-ignore */ url);
  formats.catch(() => (formats = null));
  return formats;
}

export interface OpenFilm {
  url: string;
  note: string; // what's missing, such as the sound, or ''
  /** The subtitles kept inside it, or null: shown on `el`, a Blu-ray's or DVD's pictures on `canvas()`. */
  subtitles(canvas: () => HTMLCanvasElement | null): Promise<Subtitles | null>;
  close(): void;
}

// Files that can hold subtitles of their own.
const HOLDS_SUBTITLES = new Set(['mkv', 'webm', 'mp4', 'mov']);

/** -> what `el` should play. Throws with what to tell the user when it can't be played here. */
export async function openFilm(id: string, streamUrl: string, el: HTMLVideoElement, failed: (why: string) => void): Promise<OpenFilm> {
  let film: any = null;
  try {
    const { FilmFile } = await loadFormats();
    film = await FilmFile.open(id, streamUrl);
  } catch {
    return { url: streamUrl, note: '', subtitles: async () => null, close() {} }; // not one it knows: the browser may
  }
  const { container } = film;
  const subtitles = (offset: () => number) => async (canvas: () => HTMLCanvasElement | null) =>
    HOLDS_SUBTITLES.has(container) ? (await loadFormats()).Subtitles.open(id, streamUrl, el, canvas, offset) : null;
  const { how, note } = film.plan;
  if (how === 'convert') {
    const p = film.play(el, failed);
    return { url: p.url, note, subtitles: subtitles(p.offset), close: () => (p.close(), film.close()) };
  }
  film.close();
  if (how === 'no') throw new Error(note);
  return { url: streamUrl, note, subtitles: subtitles(() => 0), close() {} };
}

/** A picture from a film the browser can't open, `side` px at most, or null. */
export async function filmFrame(id: string, side: number) {
  const { FilmFile } = await loadFormats();
  const st = await nomad.vault.assetStream(id);
  if (!st?.url) return null;
  let film: any = null;
  try {
    film = await FilmFile.open(id, st.url);
    return await film.frame(side);
  } finally {
    film?.close();
    nomad.vault.endAssetStream(st.url.split('/').pop())?.catch?.(() => {});
  }
}
