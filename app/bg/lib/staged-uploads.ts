import { app } from 'electron';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import b4a from 'b4a';

// A big file a page sends in pieces (Assets, nomad.fs.writeFile with a File). The pieces land in a
// temporary file on this computer, and the last step streams it into a blob core in one go, so a
// core is never held while pieces cross over IPC. An upload belongs to the page that began it and is
// dropped after IDLE_MS without a piece.

export const MAX_PIECE_BYTES = 4 * 1024 * 1024;
const IDLE_MS = 10 * 60 * 1000;
// Uploads one page may have open at once.
const MAX_OPEN = 32;

type Upload<T> = { owner: number | null; file: string; handle: fs.promises.FileHandle; got: number; size: number; timer: any; extra: T };

const ownerOf = (ctx) => ctx?.sender?.id ?? null;

// `folder`: a folder of its own in the computer's temporary files, emptied on first use.
export function createUploads<T>(folder: string) {
  const uploads = new Map<string, Upload<T>>();
  let ready: Promise<string> | null = null;

  function dir() {
    if (!ready) {
      const at = path.join(app.getPath('temp'), folder);
      ready = (async () => {
        // Anything here is left from an earlier run.
        await fs.promises.rm(at, { recursive: true, force: true }).catch(() => {});
        await fs.promises.mkdir(at, { recursive: true });
        return at;
      })();
      ready.catch(() => (ready = null));
    }
    return ready;
  }

  async function drop(id: string) {
    const u = uploads.get(id);
    if (!u) return;
    uploads.delete(id);
    clearTimeout(u.timer);
    await u.handle.close().catch(() => {});
    await fs.promises.rm(u.file, { force: true }).catch(() => {});
  }

  function get(ctx, id): Upload<T> {
    const u = typeof id === 'string' ? uploads.get(id) : null;
    if (!u || u.owner !== ownerOf(ctx)) throw new Error('That upload was stopped. Add the file again.');
    clearTimeout(u.timer);
    u.timer = setTimeout(() => drop(id), IDLE_MS);
    u.timer.unref?.();
    return u;
  }

  return {
    // -> an upload id. `extra` is kept for finish().
    async begin(ctx, size: number, extra: T): Promise<string> {
      if (!Number.isSafeInteger(size) || size < 0) throw new Error('A file needs its size');
      const owner = ownerOf(ctx);
      if ([...uploads.values()].filter((u) => u.owner === owner).length >= MAX_OPEN) throw new Error('Too many files are being added at once');
      const id = crypto.randomBytes(12).toString('hex');
      const file = path.join(await dir(), id);
      const handle = await fs.promises.open(file, 'w');
      uploads.set(id, { owner, file, handle, got: 0, size, timer: null, extra });
      get(ctx, id);
      return id;
    },

    // The next piece, from `start` (the bytes so far). -> the bytes so far.
    async piece(ctx, id, { start, data }: any = {}): Promise<number> {
      const u = get(ctx, id);
      const buf = b4a.isBuffer(data) ? data : b4a.from(data || []);
      if (Number(start) !== u.got) throw new Error('A piece of the file went missing. Add it again.');
      if (buf.length > MAX_PIECE_BYTES || u.got + buf.length > u.size) {
        await drop(id);
        throw new Error('That file changed while it was being added');
      }
      await u.handle.write(buf, 0, buf.length, u.got);
      u.got += buf.length;
      return u.got;
    },

    // Hand the whole file to `use` ({ file, bytes, extra }), then delete it, however that goes.
    async finish<R>(ctx, id, use: (f: { file: string; bytes: number; extra: T }) => Promise<R>): Promise<R> {
      const u = get(ctx, id);
      clearTimeout(u.timer); // a long copy isn't an idle upload
      try {
        await u.handle.close();
        if (u.got !== u.size) throw new Error('Part of the file didn’t arrive. Add it again.');
        return await use({ file: u.file, bytes: u.got, extra: u.extra });
      } finally {
        await drop(id);
      }
    },

    async abort(ctx, id) {
      if (uploads.get(id)?.owner === ownerOf(ctx)) await drop(id);
      return true;
    },
  };
}

// Write chunks into a Node or streamx write stream, waiting when it is full, and end it.
export function pipeChunks(ws, chunks: AsyncIterable<Uint8Array>): Promise<void> {
  return new Promise((resolve, reject) => {
    ws.on('error', reject);
    ws.on('close', resolve);
    (async () => {
      try {
        for await (const chunk of chunks) {
          if (!ws.write(chunk)) await new Promise((r) => ws.once('drain', r));
        }
        ws.end();
      } catch (err) {
        ws.destroy(err);
        reject(err);
      }
    })();
  });
}
