// Runs film.wasm (./film.c, FFmpeg) in a worker of its own: it opens a film at an address that answers
// Range requests and hands back pictures and sound in small batches, when asked for. ./index.ts starts
// it. scripts/build.js bundles this to ../../film-engine.build.js.

import createFilm from './film.js';
import { createFilmReader, type Item } from './reader';

const post = (self as any).postMessage.bind(self);
const PIECE = 1024 * 1024;
const KEEP = 24; // pieces

// Blocking reads, a piece at a time: FFmpeg asks for bytes in the middle of its work, and only a worker
// may wait for them like this.
function readerOf(url: string, size: number) {
  const pieces = new Map<number, Uint8Array>();
  const piece = (n: number) => {
    let p = pieces.get(n);
    if (p) pieces.delete(n);
    else {
      const from = n * PIECE;
      const x = new XMLHttpRequest();
      x.open('GET', url, false);
      x.responseType = 'arraybuffer';
      x.setRequestHeader('Range', `bytes=${from}-${Math.min(size, from + PIECE) - 1}`);
      x.send();
      if (x.status !== 206 && x.status !== 200) throw new Error(`status ${x.status}`);
      p = new Uint8Array(x.response);
      if (x.status === 200 && p.length > PIECE) p = p.slice(from, from + PIECE);
      if (pieces.size >= KEEP) pieces.delete(pieces.keys().next().value!);
    }
    pieces.set(n, p); // the newest is last
    return p;
  };
  return (at: number, length: number) => {
    const n = Math.floor(at / PIECE);
    const from = at - n * PIECE;
    return piece(n).subarray(from, from + length);
  };
}

let film: ReturnType<typeof createFilmReader> | null = null;

self.onmessage = async (e: MessageEvent) => {
  const { id, op, ...m } = e.data;
  try {
    let result: unknown = null;
    const give: Transferable[] = [];
    if (op === 'open') {
      film = createFilmReader(await createFilm({ wasmBinary: m.wasm, readAt: (...a: any) => film!.readAt(...(a as [number, number, number])) }), readerOf(m.url, m.size), m.size);
      result = m.want === 4 ? film.openSubs() : film.open(m.want);
    } else if (op === 'seek') film!.seek(m.at);
    else if (op === 'next') {
      const items: Item[] = [];
      let pictures = 0;
      let end = false;
      while (pictures < 6 && items.length < 40) {
        const it = film!.next(m.from);
        if (!it) {
          end = true;
          break;
        }
        if (it.kind === 'video') pictures++;
        items.push(it);
        give.push(it.data.buffer as ArrayBuffer);
      }
      result = { items, end };
    }
    else if (op === 'startSub') film!.startSub(m.n, m.at);
    else if (op === 'nextCues') result = film!.nextCues(m.seconds);
    post({ id, result }, give);
  } catch (err: any) {
    post({ id, error: String(err?.message || err) });
  }
};
