// An Asset's file and pictures for TV mode, through nomad.vault's Assets calls.

declare const nomad: any;

/** The whole file, in the pieces it crosses in. `onPart` hears how much is here (0 to 1). */
export async function readFile(id: string, onPart: (share: number) => void = () => {}): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  let got = 0;
  let size = Infinity;
  while (got < size) {
    const piece = await nomad.vault.assetChunk(id, { start: got });
    if (!piece) throw new Error('This file isn’t on this computer yet. It comes from the device that added it.');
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

let pdfjs: any = null;
export async function loadPdfjs() {
  if (!pdfjs) {
    const url = 'nomad://assets/js/pdf.build.js';
    pdfjs = await import(/* @vite-ignore */ url);
    pdfjs.GlobalWorkerOptions.workerSrc = 'nomad://assets/js/pdf.worker.build.js';
  }
  return pdfjs;
}
