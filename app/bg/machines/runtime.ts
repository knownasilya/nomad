// The Linux machine's runtime on disk (ADR-0050): the unkernel package, downloaded once from the npm
// registry into <userData>/machines/runtime/<version>/ and checked against the hash in rules.ts.
// Nothing is run from it until every file is in place: the folder is renamed in as the last step.

import { app, net } from 'electron';
import { createHash } from 'crypto';
import { gunzipSync } from 'zlib';
import { promises as fs } from 'fs';
import { join, dirname } from 'path';
import { DISTRO, RUNTIME, untar } from './rules';
import { MAIN_ID, machineDir as dirOf, machineDisk } from './machine-list';

export function machinesDir(): string {
  return join(app.getPath('userData'), 'machines');
}

export function runtimeDir(): string {
  return join(machinesDir(), 'runtime', RUNTIME.version);
}

export function runtimeEntry(): string {
  return join(runtimeDir(), 'dist', 'node.mjs');
}

export function distroPath(): string {
  return join(runtimeDir(), DISTRO.file);
}

// A machine's own folder and disk (machine-list.ts): main's are where the one machine's were.
export function machineDir(id: string = MAIN_ID): string {
  return dirOf(machinesDir(), id);
}

export function diskPath(id: string = MAIN_ID): string {
  return machineDisk(machinesDir(), id);
}

export async function isInstalled(): Promise<boolean> {
  try {
    await fs.access(runtimeEntry());
    await fs.access(join(runtimeDir(), 'dist', 'unkernel.wasm'));
    await fs.access(distroPath());
    return true;
  } catch {
    return false;
  }
}

export function checkIntegrity(bytes: Uint8Array, integrity = RUNTIME.integrity): void {
  // 'sha512-<base64>' as npm writes it, or a bare sha256 in hex.
  const dash = integrity.indexOf('-');
  const algo = dash > 0 ? integrity.slice(0, dash) : 'sha256';
  const want = dash > 0 ? integrity.slice(dash + 1) : integrity;
  const got = createHash(algo)
    .update(bytes)
    .digest(dash > 0 ? 'base64' : 'hex');
  if (got !== want)
    throw new Error(
      'The Linux machine’s download didn’t match its expected contents, so it was thrown away'
    );
}

async function download(
  url: string,
  onProgress?: (p: { loaded: number; total: number }) => void,
  signal?: AbortSignal
) {
  let res: Response;
  try {
    res = await net.fetch(url, { signal });
  } catch (err: any) {
    throw new Error(
      `Couldn’t download the Linux machine: ${(err && err.message) || err}. Check your connection and try again.`
    );
  }
  if (!res.ok || !res.body) throw new Error(`Couldn’t download the Linux machine (${res.status})`);
  const total = Number(res.headers.get('content-length')) || 0;
  const parts: Uint8Array[] = [];
  let loaded = 0;
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    loaded += value.length;
    if (onProgress) onProgress({ loaded, total });
  }
  return Buffer.concat(parts);
}

// Unpacks a checked tarball into `dir` (only the files a boot needs).
export async function unpack(
  tgz: Uint8Array,
  dir: string,
  extra: Record<string, Uint8Array> = {}
): Promise<void> {
  const tmp = `${dir}.part`;
  await fs.rm(tmp, { recursive: true, force: true });
  for (const file of untar(gunzipSync(tgz))) {
    if (!RUNTIME.files.test(file.name)) continue;
    const to = join(tmp, file.name.slice('package/'.length));
    await fs.mkdir(dirname(to), { recursive: true });
    await fs.writeFile(to, file.data);
  }
  for (const [name, data] of Object.entries(extra)) await fs.writeFile(join(tmp, name), data);
  await fs.rm(dir, { recursive: true, force: true });
  await fs.mkdir(dirname(dir), { recursive: true });
  await fs.rename(tmp, dir);
}

let installing: Promise<void> | null = null;

export function install(
  onProgress?: (p: { loaded: number; total: number }) => void,
  signal?: AbortSignal
): Promise<void> {
  if (installing) return installing;
  installing = (async () => {
    if (await isInstalled()) return;
    // Two downloads, one progress: the package's size isn't known until it answers.
    const report = (loaded: number, total: number) => onProgress && onProgress({ loaded, total });
    const tgz = await download(
      RUNTIME.tarball,
      (p) => {
        report(p.loaded, (p.total || p.loaded) + DISTRO.bytes);
      },
      signal
    );
    checkIntegrity(tgz);
    const image = await download(
      DISTRO.url,
      (p) => report(tgz.length + p.loaded, tgz.length + DISTRO.bytes),
      signal
    );
    checkIntegrity(image, DISTRO.sha256);
    await unpack(tgz, runtimeDir(), { [DISTRO.file]: image });
  })().finally(() => {
    installing = null;
  });
  return installing;
}

// Everything the machine keeps: the runtime, the distro image and the disk.
export async function removeAll(): Promise<void> {
  await fs.rm(machinesDir(), { recursive: true, force: true });
}

export async function removeDisk(id: string = MAIN_ID): Promise<void> {
  await fs.rm(diskPath(id), { force: true });
}

// A machine that isn't main, deleted: its folder (disk, and containers kept beside it).
export async function removeMachine(id: string): Promise<void> {
  if (id === MAIN_ID) throw new Error('The first machine can be reset, not deleted');
  await fs.rm(machineDir(id), { recursive: true, force: true });
}

export async function diskBytes(root: string = machinesDir()): Promise<number> {
  let total = 0;
  const walk = async (dir: string) => {
    let entries: import('fs').Dirent[] = [];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = join(dir, e.name);
      if (e.isDirectory()) await walk(p);
      else {
        try {
          // A sparse disk image counts what it really uses.
          const st = await fs.stat(p);
          total += Math.min(st.size, (st.blocks || 0) * 512 || st.size);
        } catch {
          /* gone */
        }
      }
    }
  };
  await walk(root);
  return total;
}

// What a disk image really takes (it is sparse), or 0 before it is made.
export async function fileBytes(path: string): Promise<number> {
  try {
    const st = await fs.stat(path);
    return Math.min(st.size, (st.blocks || 0) * 512 || st.size);
  } catch {
    return 0;
  }
}

// How big a machine's disk is (its file's length, not what it uses), or 0 before it is made.
export async function diskSize(id: string = MAIN_ID): Promise<number> {
  try {
    return (await fs.stat(diskPath(id))).size;
  } catch {
    return 0;
  }
}

// What is free on the drive that holds the machine's files (resources.ts limitsFor).
export async function freeBytes(): Promise<number> {
  for (const dir of [machinesDir(), app.getPath('userData')]) {
    try {
      const st = await fs.statfs(dir);
      return Number(st.bavail) * Number(st.bsize);
    } catch {
      /* not made yet: try its parent */
    }
  }
  return Infinity;
}
