// A drive's files for the Linux machine (ADR-0050): the calls machine-worker.ts sends for a mount,
// answered with nomad.fs. `api` is the fs facade bound to the page that started the run, so the
// machine can do in a drive exactly what that page can. A failure is thrown with an errno name
// (`code`), which the machine's program sees.
//
// With `draft`, the mount is the drive's Draft (ADR-0012): reads see the Draft over the published
// drive, and every change stages there, any kind of file, until the user publishes or discards it.
// `onChange` hears each path a run changes, once, with its bytes before the first change (null: no
// file), so the AI can tell the user what is waiting in the Draft and undo it.

import { drivePath, MAX_FILE_BYTES } from './rules';

export interface DriveApi {
  stat(url: string, opts?: any): Promise<any>;
  readdir(url: string, opts?: any): Promise<any[]>;
  readFile(url: string, opts?: any): Promise<any>;
  writeFile(url: string, data: any, opts?: any): Promise<any>;
  unlink(url: string, opts?: any): Promise<any>;
  rmdir(url: string, opts?: any): Promise<any>;
  rename(src: string, dst: string, opts?: any): Promise<any>;
}

function errno(code: string, message?: string) {
  const err: any = new Error(message || code);
  err.code = code;
  return err;
}

function isDir(st: any): boolean {
  if (!st) return false;
  if (typeof st.isDirectory === 'function') return !!st.isDirectory();
  return (Number(st.mode) & 0o170000) === 0o040000;
}

// What an fs error is to a program: the errno it would get from a disk.
export function errnoOf(err: any): string {
  const code = err && typeof err.code === 'string' ? err.code : '';
  if (/^E[A-Z]+$/.test(code)) return code;
  const text = `${(err && err.name) || ''} ${(err && err.message) || ''}`;
  if (/not ?found|no such|does not exist/i.test(text)) return 'ENOENT';
  if (/permission|not allowed|read-?only|can.t write|cannot write|not writable|denied/i.test(text))
    return 'EACCES';
  if (/too large|too big/i.test(text)) return 'EFBIG';
  return 'EIO';
}

export interface DriveOpsOptions {
  readOnly?: boolean;
  draft?: boolean;
  onChange?: (path: string, prior: Uint8Array | null) => void;
}

export function createDriveOps(
  api: DriveApi,
  key: string,
  { readOnly = false, draft = false, onChange }: DriveOpsOptions = {}
) {
  // An Autobase drive keeps no empty folders, so a mkdir is remembered here until a file lands in it.
  const madeDirs = new Set<string>();
  // Reads of the published drive, or of the Draft over it; writes live (the drive decides), or staged.
  const readOpts = { draft };
  const writeOpts = draft ? { draft: true } : {};
  const url = (path: string) => {
    const p = drivePath(path);
    if (p == null) throw errno('ENOENT');
    return `hyper://${key}${p.split('/').map(encodeURIComponent).join('/')}`;
  };
  const mayWrite = () => {
    if (readOnly) throw errno('EROFS');
  };
  const stat = async (path: string) => {
    const p = drivePath(path);
    if (p == null) throw errno('ENOENT');
    if (p === '/') return { dir: true, size: 0, mtime: 0, ctime: 0 };
    const st = await api.stat(url(p), readOpts).catch(() => null);
    if (!st) {
      if (madeDirs.has(p)) return { dir: true, size: 0, mtime: 0, ctime: 0 };
      throw errno('ENOENT');
    }
    const dir = isDir(st);
    return {
      dir,
      size: dir ? 0 : Number(st.size) || 0,
      mtime: Number(st.mtime) || 0,
      ctime: Number(st.ctime) || 0,
    };
  };

  const readBytes = async (path: string): Promise<Uint8Array | null> => {
    const data = await api.readFile(url(path), { encoding: 'binary', ...readOpts });
    if (data == null) return null;
    return typeof data === 'string' ? new Uint8Array(Buffer.from(data, 'utf8')) : new Uint8Array(data);
  };
  // The first change to each path reads what was there, before anything changes it; later changes
  // wait for that read.
  const firstTouch = new Map<string, Promise<void>>();
  const touch = (path: string) => {
    if (!onChange) return undefined;
    const p = drivePath(path);
    if (p == null) return undefined;
    let pending = firstTouch.get(p);
    if (!pending) {
      pending = (async () => {
        const st = await stat(p).catch(() => null);
        const prior = st && !st.dir ? await readBytes(p).catch(() => null) : null;
        onChange(p, prior);
      })();
      firstTouch.set(p, pending);
    }
    return pending;
  };

  // Move every file under folder `a` to the same place under `b`.
  const moveTree = async (a: string, b: string): Promise<void> => {
    const list = await api.readdir(url(a), { includeStats: true, ...readOpts }).catch(() => []);
    for (const e of list) {
      if (!e || typeof e.name !== 'string' || !e.name || e.name.includes('/')) continue;
      const from = `${a}/${e.name}`;
      const to = `${b}/${e.name}`;
      if (isDir(e.stat)) {
        await moveTree(from, to);
        continue;
      }
      await touch(from);
      await touch(to);
      await api.rename(url(from), url(to), writeOpts);
    }
  };

  const ops: Record<string, (...args: any[]) => Promise<any>> = {
    stat,
    async readdir(path: string) {
      const p = drivePath(path);
      if (p == null) throw errno('ENOENT');
      if (p !== '/') {
        const st = await stat(p);
        if (!st.dir) throw errno('ENOTDIR');
      }
      const list = await api.readdir(url(p), { includeStats: true, ...readOpts }).catch(() => []);
      const out = new Map<string, boolean>();
      for (const e of list) {
        if (!e || typeof e.name !== 'string' || !e.name || e.name.includes('/')) continue;
        out.set(e.name, isDir(e.stat));
      }
      const pre = p === '/' ? '/' : p + '/';
      for (const d of madeDirs) {
        if (d.startsWith(pre) && !d.slice(pre.length).includes('/'))
          out.set(d.slice(pre.length), true);
      }
      return [...out].map(([name, dir]) => ({ name, dir }));
    },
    async read(path: string) {
      const st = await stat(path);
      if (st.dir) throw errno('EISDIR');
      if (st.size > MAX_FILE_BYTES) throw errno('EFBIG');
      const data = await readBytes(path);
      if (data == null) throw errno('ENOENT');
      return data;
    },
    async write(path: string, data: Uint8Array) {
      mayWrite();
      if (data.length > MAX_FILE_BYTES) throw errno('EFBIG');
      const target = url(path);
      await touch(path);
      await api.writeFile(target, Buffer.from(data), { encoding: 'binary', ...writeOpts });
      // The folders above it exist now.
      const parts = drivePath(path)!.split('/');
      for (let i = 2; i < parts.length; i++) madeDirs.delete(parts.slice(0, i).join('/'));
    },
    async create(path: string) {
      mayWrite();
      const have = await stat(path).catch(() => null);
      if (have) throw errno('EEXIST');
      await ops.write(path, new Uint8Array(0));
    },
    async mkdir(path: string) {
      mayWrite();
      const have = await stat(path).catch(() => null);
      if (have) throw errno('EEXIST');
      madeDirs.add(drivePath(path)!);
    },
    async remove(path: string, dir: boolean) {
      mayWrite();
      const st = await stat(path);
      const p = drivePath(path)!;
      if (dir) {
        if (!st.dir) throw errno('ENOTDIR');
        if ((await ops.readdir(path)).length) throw errno('ENOTEMPTY');
        madeDirs.delete(p);
        return;
      }
      if (st.dir) throw errno('EISDIR');
      await touch(path);
      await api.unlink(url(path), writeOpts);
    },
    async rename(from: string, to: string) {
      mayWrite();
      const st = await stat(from);
      const a = drivePath(from)!;
      const b = drivePath(to)!;
      if (st.dir && madeDirs.has(a)) {
        madeDirs.delete(a);
        madeDirs.add(b);
        if (!(await api.readdir(url(a), readOpts).catch(() => [])).length) return;
      }
      if (st.dir) {
        // A folder's files move one by one, so each is a change the Draft (and the undo) sees.
        if (draft || onChange) {
          await moveTree(a, b);
          return;
        }
      } else {
        await touch(a);
        await touch(b);
      }
      await api.rename(url(a), url(b), writeOpts);
    },
  };

  // The one entry point: an op by name, its failure as an errno.
  return async function call(
    op: string,
    args: any[]
  ): Promise<{ ok: true; value: any } | { ok: false; code: string; message: string }> {
    const fn = Object.prototype.hasOwnProperty.call(ops, op) ? ops[op] : null;
    if (!fn) return { ok: false, code: 'ENOSYS', message: `no ${op}` };
    try {
      return {
        ok: true,
        value: await fn(...(Array.isArray(args) ? args : [])),
      };
    } catch (err: any) {
      return {
        ok: false,
        code: errnoOf(err),
        message: (err && err.message) || String(err),
      };
    }
  };
}
