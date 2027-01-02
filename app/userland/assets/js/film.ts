// Opens a film from Assets for a <video> element, for nomad://assets and TV mode: as it is when the
// browser can play it, and through formats.build.js (./formats/) when it can't.

declare const nomad: any;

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
  close(): void;
}

/** -> what `el` should play. Throws with what to tell the user when it can't be played here. */
export async function openFilm(id: string, streamUrl: string, el: HTMLVideoElement, failed: (why: string) => void): Promise<OpenFilm> {
  let film: any = null;
  try {
    const { FilmFile } = await loadFormats();
    film = await FilmFile.open(id);
  } catch {
    return { url: streamUrl, note: '', close() {} }; // not one it knows: the browser may
  }
  const { how, note } = film.plan;
  if (how === 'convert') {
    const p = film.play(el, failed);
    return { url: p.url, note, close: () => (p.close(), film.close()) };
  }
  film.close();
  if (how === 'no') throw new Error(note);
  return { url: streamUrl, note, close() {} };
}

/** A picture from a film the browser can't open, `side` px at most, or null. */
export async function filmFrame(id: string, side: number) {
  const { FilmFile } = await loadFormats();
  const film = await FilmFile.open(id);
  try {
    return await film.frame(side);
  } finally {
    film.close();
  }
}
