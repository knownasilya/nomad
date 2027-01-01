// Dictation's files on this computer, <userData>/dictation/: TinyASR's WebAssembly, Silero VAD and
// the speech models, each downloaded once, checked against the SHA-256 in lib/dictation.ts or
// lib/dictation-engine.ts (of the bytes as they come, gzipped for the models) and unzipped as it
// arrives. A half-done download is a `.part` file, never read. `fetch` is passed in (Electron's
// net.fetch in index.ts), so tests run it against a local server. Reading aloud (bg/speech) keeps its
// downloads with this too, and passes its own `known`.

import { createHash } from 'crypto';
import { createWriteStream, promises as fs } from 'fs';
import { join } from 'path';
import { Readable, Transform } from 'stream';
import { pipeline } from 'stream/promises';
import { createGunzip } from 'zlib';
import { knownFile, type EngineFile } from '../../lib/dictation-engine';

type Fetch = (url: string, init?: { signal?: AbortSignal }) => Promise<Response>;

export interface Files {
  dir: string;
  path(name: string): string;
  /** The finished files here (no `.part`). */
  list(): Promise<string[]>;
  download(f: EngineFile, progress: (received: number, total: number) => void, signal?: AbortSignal): Promise<void>;
  remove(name: string): Promise<void>;
  sizes(): Promise<Record<string, number>>;
}

export function createFiles(dir: string, fetchFn: Fetch, known: (name: unknown) => boolean = knownFile): Files {
  const path = (name: string) => {
    if (!known(name)) throw new Error('Not a dictation file');
    return join(dir, name);
  };

  async function list(): Promise<string[]> {
    try {
      return (await fs.readdir(dir)).filter((n) => !n.endsWith('.part') && known(n));
    } catch {
      return [];
    }
  }

  async function download(
    f: EngineFile,
    progress: (received: number, total: number) => void,
    signal?: AbortSignal
  ) {
    const target = path(f.name);
    if (
      await fs
        .stat(target)
        .then((s) => s.isFile())
        .catch(() => false)
    )
      return;
    await fs.mkdir(dir, { recursive: true });
    const part = `${target}.part`;
    try {
      const res = await fetchFn(f.url, { signal });
      if (!res.ok || !res.body) throw new Error(`The model server answered ${res.status}`);
      const total = Number(res.headers.get('content-length')) || f.bytes;
      const hash = createHash('sha256');
      let received = 0;
      let last = 0;
      const count = new Transform({
        transform(chunk, _enc, cb) {
          received += chunk.length;
          if (received > f.bytes * 2) return cb(new Error('The download is larger than it should be'));
          hash.update(chunk);
          const now = Date.now();
          if (now - last > 250) {
            last = now;
            progress(received, total);
          }
          cb(null, chunk);
        },
      });
      const body = Readable.fromWeb(res.body as any, { signal } as any);
      if (f.gzip) await pipeline(body, count, createGunzip(), createWriteStream(part), { signal });
      else await pipeline(body, count, createWriteStream(part), { signal });
      if (hash.digest('hex') !== f.sha256.toLowerCase())
        throw new Error('The downloaded file didn’t match its checksum');
      await fs.rename(part, target);
      progress(received, total);
    } catch (err: any) {
      await fs.rm(part, { force: true }).catch(() => {});
      if (signal?.aborted) throw new Error('Download stopped');
      throw err;
    }
  }

  async function remove(name: string) {
    await fs.rm(path(name), { force: true });
  }

  async function sizes() {
    const out: Record<string, number> = {};
    for (const n of await list()) {
      out[n] = await fs
        .stat(join(dir, n))
        .then((s) => s.size)
        .catch(() => 0);
    }
    return out;
  }

  return { dir, path, list, download, remove, sizes };
}
