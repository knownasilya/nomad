// The picture of a video or a song kept in Assets, made from a little of the file wherever it is: a
// frame a moment in, or the cover in the song's own tags. For nomad://assets and TV mode.

import { readTags } from '../../../../shared/media-tags.mjs';
import { filmFrame } from './film';
import { SIDE, drawThumb, picture, toBase64 } from './thumbs.js';

declare const nomad: any;

export class NotHere extends Error {}

/** A song's title, artist, album and cover. Reads the tags only. */
export async function songTags(id: string) {
  let size = Infinity;
  const tags = await readTags(async (start, length) => {
    const parts: Uint8Array[] = [];
    let got = 0;
    while (got < length && start + got < size) {
      const piece = await nomad.vault.assetChunk(id, { start: start + got, length: length - got });
      if (!piece) throw new NotHere('Not on this computer yet');
      size = piece.size;
      if (!piece.data?.byteLength) break;
      parts.push(new Uint8Array(piece.data));
      got += piece.data.byteLength;
    }
    if (parts.length === 1) return parts[0];
    const out = new Uint8Array(got);
    let at = 0;
    for (const p of parts) {
      out.set(p, at);
      at += p.length;
    }
    return out;
  });
  if (size === Infinity) throw new NotHere('Not on this computer yet'); // readTags keeps quiet about a failed read
  return tags;
}

/** The cover in a song's file as a JPEG thumbnail, or null. */
export async function coverThumb(tags: { picture: { mime: string; data: Uint8Array } | null }): Promise<Blob | null> {
  if (!tags.picture) return null;
  const pic = await picture(new Blob([tags.picture.data as any], { type: tags.picture.mime }));
  try {
    return await drawThumb(pic.source, pic.width, pic.height);
  } finally {
    pic.close?.();
  }
}

/** A frame of the video at `url`, and its size and length. */
export async function frameOf(url: string) {
  const v = document.createElement('video');
  try {
    v.crossOrigin = 'anonymous'; // TV mode is another origin than the stream: without it the frame can't be read
    v.muted = true;
    v.preload = 'auto';
    v.src = url;
    await once(v, 'loadeddata');
    if (!v.videoWidth) throw new Error('no picture this computer can show');
    v.currentTime = Math.min(1, (v.duration || 0) / 3);
    await once(v, 'seeked');
    const blob = await drawThumb(v, v.videoWidth, v.videoHeight);
    return { width: v.videoWidth, height: v.videoHeight, duration: Number.isFinite(v.duration) ? v.duration : 0, blob };
  } finally {
    v.removeAttribute('src'); // stops what it was still reading
    v.load();
  }
}

/** The thumbnail of a video or song in Assets as base64, or '' when it has none to give. */
export async function mediaThumb(a: { id: string; kind: string }): Promise<string> {
  if (a.kind === 'audio') {
    const blob = await coverThumb(await songTags(a.id));
    return blob ? toBase64(blob) : '';
  }
  // A frame needs a little of the film, so it plays from a stream, never read whole.
  const st = await nomad.vault.assetStream(a.id);
  if (!st?.url) throw new NotHere('Not on this computer yet');
  try {
    return await toBase64((await frameOf(st.url)).blob);
  } catch (err) {
    // One the browser can't open (MPEG-TS): a frame from the file itself.
    const frame = await filmFrame(a.id, SIDE).catch(() => null);
    if (!frame) throw err;
    return await toBase64(await drawThumb(frame as any, frame.width, frame.height));
  } finally {
    nomad.vault.endAssetStream(st.url.split('/').pop()).catch(() => {});
  }
}

function once(node: HTMLMediaElement, event: string, ms = 8000) {
  return new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timed out')), ms);
    node.addEventListener(event, () => (clearTimeout(t), resolve()), { once: true });
    node.addEventListener('error', () => (clearTimeout(t), reject(new Error('can’t read it'))), { once: true });
  });
}
