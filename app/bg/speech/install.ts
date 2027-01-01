// Unpacks what reading aloud downloads (lib/speech.ts): the engine's .tgz from npm and the voice
// model's .tar.bz2. Runs in the speech process (worker.ts), since the model takes some seconds.
// Only the files a part lists are written, by their plain names, into a folder that gets its real
// name once all of them are there.

import { createWriteStream, promises as fs, readFileSync } from 'fs';
import { join } from 'path';
import { gunzipSync } from 'zlib';
import { bunzip2 } from '../../lib/bunzip2';
import type { SpeechPart } from '../../lib/speech';

const text = (b: Uint8Array, from: number, len: number) =>
  Buffer.from(b.subarray(from, from + len)).toString('latin1').split('\0')[0];

/** The files of a tar that comes in pieces: `write(name)` says where one's bytes go, or null. */
export async function untar(
  pieces: Iterable<Uint8Array>,
  write: (name: string) => ((data: Uint8Array) => Promise<void> | void) | null,
) {
  let head = new Uint8Array(0); // part of a header, until its 512 bytes are here
  let body = 0; // bytes of the file still to come
  let pad = 0;
  let out: ReturnType<typeof write> = null;
  for (let piece of pieces) {
    while (piece.length) {
      if (body) {
        const n = Math.min(body, piece.length);
        if (out) await out(piece.subarray(0, n));
        body -= n;
        piece = piece.subarray(n);
      } else if (pad) {
        const n = Math.min(pad, piece.length);
        pad -= n;
        piece = piece.subarray(n);
      } else {
        const n = Math.min(512 - head.length, piece.length);
        const more = new Uint8Array(head.length + n);
        more.set(head);
        more.set(piece.subarray(0, n), head.length);
        head = more;
        piece = piece.subarray(n);
        if (head.length < 512) continue;
        const name = text(head, 0, 100);
        const size = parseInt(text(head, 124, 12).trim() || '0', 8);
        const type = text(head, 156, 1);
        head = new Uint8Array(0);
        if (!name) continue;
        if (!Number.isFinite(size) || size < 0) throw new Error('The archive is damaged');
        out = type === '' || type === '0' ? write(name) : null;
        body = size;
        pad = (512 - (size % 512)) % 512;
      }
    }
  }
  if (body || head.length) throw new Error('The archive is cut short');
}

/** Unpack `part`, downloaded to `archive`, as the folder `root`/`part.dir`. */
export async function unpack(part: SpeechPart, archive: string, root: string) {
  const dir = join(root, part.dir);
  const tmp = `${dir}.part`;
  await fs.rm(tmp, { recursive: true, force: true });
  await fs.mkdir(tmp, { recursive: true });
  try {
    const packed = readFileSync(archive);
    const pieces = part.pack === 'tgz' ? [new Uint8Array(gunzipSync(packed))] : bunzip2(packed);
    const open = new Map<string, ReturnType<typeof createWriteStream>>();
    await untar(pieces, (name) => {
      const base = name.split('/').pop() || '';
      if (!part.files.includes(base) || open.has(base)) return null;
      const stream = createWriteStream(join(tmp, base));
      open.set(base, stream);
      return (data) => new Promise<void>((ok, no) => stream.write(data, (err) => (err ? no(err) : ok())));
    });
    await Promise.all([...open.values()].map((s) => new Promise<void>((ok, no) => s.end((err?: any) => (err ? no(err) : ok())))));
    for (const f of part.files) if (!open.has(f)) throw new Error(`The archive has no ${f}`);
    await fs.rm(dir, { recursive: true, force: true });
    await fs.rename(tmp, dir);
  } catch (err) {
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
}
