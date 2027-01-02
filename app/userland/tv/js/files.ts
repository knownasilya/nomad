// An Asset's file and pictures for TV mode, through nomad.vault's Assets calls.

declare const nomad: any;

/** The whole file, in the pieces it crosses in. `onPart` hears how much is here (0 to 1). */
export async function readFile(id: string, onPart: (share: number) => void = () => {}): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  let got = 0;
  let size = Infinity;
  while (got < size) {
    const piece = await nomad.vault.assetChunk(id, { start: got });
    if (!piece) throw new Error(`This file isn’t on this ${nomad.tv.app ? 'TV' : 'computer'} yet. It comes from the device that added it.`);
    size = piece.size;
    const n = piece.data?.byteLength || 0;
    if (!n && got < size) throw new Error('This file stopped arriving. Try again in a moment.');
    parts.push(new Uint8Array(piece.data));
    got += n;
    onPart(size ? got / size : 1);
  }
  const out = new Uint8Array(got);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

const thumbs = new Map<string, Promise<string>>();

/** A file's thumbnail as a data: URL, or ''. Asked for once. */
export function thumbOf(id: string): Promise<string> {
  let t = thumbs.get(id);
  if (!t) {
    t = nomad.vault.assetData(id, { thumb: true }).then(
      (url: string | null) => {
        if (!url) setTimeout(() => thumbs.delete(id), 10_000); // it may still be on its way
        return url || '';
      },
      () => '',
    );
    thumbs.set(id, t!);
  }
  return t!;
}

const covers = new Map<string, Promise<string>>();
const COVER_TYPES: Record<string, string> = { svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };

/** A game's or app's own picture (its manifest's app.cover) as a blob: URL, or ''. An SVG in an <img> runs nothing. */
export function coverOf(d: { url?: string; id?: string; app?: { cover?: string } | null }): Promise<string> {
  const path = d.app?.cover;
  if (!path) return Promise.resolve('');
  const key = d.url || `new:${d.id}`;
  let c = covers.get(key);
  if (!c) {
    const type = COVER_TYPES[path.split('.').pop()!.toLowerCase()];
    const read = d.url ? (nomad.tv.app ? nomad.tv.app.cover(new URL(d.url).hostname) : nomad.fs.readFile(new URL(path, d.url).href, 'binary')) : nomad.tv.gameCover(d.id);
    c = read.then(
      (data: any) => (data ? URL.createObjectURL(new Blob([data], { type })) : ''),
      () => {
        setTimeout(() => covers.delete(key), 10_000); // it may still be on its way
        return '';
      },
    );
    covers.set(key, c!);
  }
  return c!;
}

let pdfjs: any = null;
export async function loadPdfjs() {
  if (!pdfjs) {
    const url = 'nomad://assets/js/pdf.build.js';
    pdfjs = await import(/* @vite-ignore */ url);
    pdfjs.GlobalWorkerOptions.workerSrc = 'nomad://assets/js/pdf.worker.build.js';
  }
  return pdfjs;
}
