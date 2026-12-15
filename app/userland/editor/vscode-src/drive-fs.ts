// A drive as VS Code's file system. The workbench sees the drive at file:///drive (DRIVE_ROOT), so
// VS Code's own TypeScript, search and explorer treat it as ordinary files, and every read and
// write goes through nomad.fs: a write in Draft Mode stages in the Draft, reads follow `draft`.
// Path rules are ./drive-paths.ts.

import {
  FileChangeType,
  FileSystemProviderCapabilities,
  FileSystemProviderError,
  FileSystemProviderErrorCode,
  FileType,
  type IFileChange,
  type IFileDeleteOptions,
  type IFileOverwriteOptions,
  type IFileSystemProviderWithFileReadWriteCapability,
  type IFileWriteOptions,
  type IStat,
  type IWatchOptions,
} from '@codingame/monaco-vscode-files-service-override';
import * as vscode from 'vscode';
import { DRIVE_ROOT, childPath, drivePath, isInside, listingChanges, parentPath } from './drive-paths';

declare const nomad: any;

type Uri = vscode.Uri;

function notFound(path: string) {
  return FileSystemProviderError.create(`${path} not found`, FileSystemProviderErrorCode.FileNotFound);
}

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64 || '');
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToB64(bytes: Uint8Array): string {
  let bin = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) bin += String.fromCharCode(...bytes.subarray(i, i + step));
  return btoa(bin);
}

class Emitter<T> {
  private listeners = new Set<(e: T) => void>();
  event = (listener: (e: T) => void) => {
    this.listeners.add(listener);
    return { dispose: () => this.listeners.delete(listener) };
  };
  fire(e: T) {
    for (const l of [...this.listeners]) l(e);
  }
}

export class DriveFileSystem implements IFileSystemProviderWithFileReadWriteCapability {
  readonly capabilities = FileSystemProviderCapabilities.FileReadWrite | FileSystemProviderCapabilities.PathCaseSensitive;
  private changes = new Emitter<readonly IFileChange[]>();
  readonly onDidChangeFile = this.changes.event as any;
  readonly onDidChangeCapabilities = new Emitter<void>().event as any;

  readonly drive: any;
  /** Read the Draft over the published drive (Draft Mode is on). */
  draft = false;
  readOnly = false;
  /** Folders made here that hold no file yet: a drive has no empty folders. */
  private emptyFolders = new Set<string>();
  /** What VS Code has looked at, to tell it what changed when the drive does. */
  private seenDirs = new Map<string, Map<string, FileType>>();
  private seenFiles = new Map<string, string>();
  private watcher: any = null;
  private refreshing: Promise<void> | null = null;

  constructor(readonly origin: string) {
    this.drive = nomad.fs.drive(origin);
  }

  private opts() {
    return { draft: this.draft };
  }

  private uri(path: string): Uri {
    return vscode.Uri.file(DRIVE_ROOT + (path === '/' ? '' : path));
  }

  private mine(resource: Uri): string {
    const path = drivePath(resource.path);
    if (path == null) throw notFound(resource.path);
    return path;
  }

  private assertWritable() {
    if (this.readOnly) throw FileSystemProviderError.create('This drive is read-only', FileSystemProviderErrorCode.NoPermissions);
  }

  async stat(resource: Uri): Promise<IStat> {
    const path = this.mine(resource);
    if (path === '/' || this.emptyFolders.has(path)) return { type: FileType.Directory, ctime: 0, mtime: 0, size: 0 };
    const st = await this.drive.stat(path, this.opts()).catch(() => null);
    if (!st) throw notFound(path);
    const isDir = typeof st.isDirectory === 'function' ? st.isDirectory() : !!st.isDir;
    const mtime = +new Date(st.mtime || 0) || 0;
    const stat: IStat = {
      type: isDir ? FileType.Directory : FileType.File,
      ctime: +new Date(st.ctime || st.mtime || 0) || 0,
      mtime,
      size: st.size || 0,
    };
    if (!isDir) this.seenFiles.set(path, `${mtime}:${stat.size}`);
    return stat;
  }

  async readdir(resource: Uri): Promise<[string, FileType][]> {
    const path = this.mine(resource);
    const list: any[] = await this.drive.readdir(path, { ...this.opts(), includeStats: true }).catch(() => {
      if (path === '/' || this.emptyFolders.has(path)) return [];
      throw notFound(path);
    });
    const out = new Map<string, FileType>();
    for (const it of list) {
      const isDir = !!(it.stat?.mount || it.stat?.isDirectory?.());
      out.set(it.name, isDir ? FileType.Directory : FileType.File);
    }
    for (const folder of this.emptyFolders) {
      if (parentPath(folder) === path) out.set(folder.split('/').pop()!, FileType.Directory);
    }
    this.seenDirs.set(path, out);
    return [...out];
  }

  async readFile(resource: Uri): Promise<Uint8Array> {
    const path = this.mine(resource);
    const b64 = await this.drive.readFile(path, { ...this.opts(), encoding: 'base64' }).catch(() => null);
    if (b64 == null) throw notFound(path);
    return b64ToBytes(b64);
  }

  async writeFile(resource: Uri, content: Uint8Array, opts: IFileWriteOptions): Promise<void> {
    this.assertWritable();
    const path = this.mine(resource);
    const exists = await this.drive.stat(path, this.opts()).then(
      () => true,
      () => false
    );
    if (!exists && !opts.create) throw notFound(path);
    if (exists && !opts.overwrite)
      throw FileSystemProviderError.create(`${path} already exists`, FileSystemProviderErrorCode.FileExists);
    await this.drive.writeFile(path, bytesToB64(content), { encoding: 'base64' });
    this.forgetEmptyAbove(path);
    this.changes.fire([{ type: exists ? FileChangeType.UPDATED : FileChangeType.ADDED, resource: this.uri(path) } as any]);
  }

  async mkdir(resource: Uri): Promise<void> {
    this.assertWritable();
    const path = this.mine(resource);
    await this.drive.mkdir(path).catch(() => {});
    this.emptyFolders.add(path);
    this.changes.fire([{ type: FileChangeType.ADDED, resource: this.uri(path) } as any]);
  }

  async delete(resource: Uri, _opts: IFileDeleteOptions): Promise<void> {
    this.assertWritable();
    const path = this.mine(resource);
    for (const f of [...this.emptyFolders]) if (isInside(f, path)) this.emptyFolders.delete(f);
    const st = await this.drive.stat(path, this.opts()).catch(() => null);
    if (st) {
      const isDir = typeof st.isDirectory === 'function' ? st.isDirectory() : false;
      if (isDir) await this.drive.rmdir(path, { recursive: true });
      else await this.drive.unlink(path);
    }
    this.changes.fire([{ type: FileChangeType.DELETED, resource: this.uri(path) } as any]);
  }

  async rename(from: Uri, to: Uri, opts: IFileOverwriteOptions): Promise<void> {
    this.assertWritable();
    const a = this.mine(from);
    const b = this.mine(to);
    const target = await this.drive.stat(b, this.opts()).catch(() => null);
    if (target && !opts.overwrite && a.toLowerCase() !== b.toLowerCase())
      throw FileSystemProviderError.create(`${b} already exists`, FileSystemProviderErrorCode.FileExists);
    const st = await this.drive.stat(a, this.opts()).catch(() => null);
    const isDir = this.emptyFolders.has(a) || (st && typeof st.isDirectory === 'function' && st.isDirectory());
    if (isDir) {
      // a drive's rename takes one file: move each file under the folder
      const entries: any[] = st ? await this.drive.list(a, { recursive: true }) : [];
      const files = entries.map((e) => (typeof e === 'string' ? e : e.key)).filter((p) => p && p.startsWith(a + '/'));
      for (const file of files) await this.drive.rename(file, b + file.slice(a.length));
      for (const f of [...this.emptyFolders]) {
        if (isInside(f, a)) {
          this.emptyFolders.delete(f);
          this.emptyFolders.add(b + f.slice(a.length));
        }
      }
      if (!files.length) this.emptyFolders.add(b);
      if (st) await this.drive.rmdir(a, { recursive: true }).catch(() => {});
    } else {
      if (!st) throw notFound(a);
      await this.drive.rename(a, b);
      this.forgetEmptyAbove(b);
    }
    this.changes.fire([
      { type: FileChangeType.DELETED, resource: this.uri(a) },
      { type: FileChangeType.ADDED, resource: this.uri(b) },
    ] as any);
  }

  watch(_resource: Uri, _opts: IWatchOptions) {
    // one watch on the whole drive covers every request
    if (!this.watcher) {
      let first = true;
      this.watcher = this.drive.watch(() => {
        // the stream fires once as it starts
        if (first) {
          first = false;
          return;
        }
        this.refresh();
      });
    }
    return { dispose: () => {} };
  }

  /** The drive changed (another device, the AI, Publish): tell VS Code which paths did. */
  refresh(): Promise<void> {
    if (this.refreshing) return this.refreshing;
    this.refreshing = (async () => {
      const events: IFileChange[] = [];
      for (const [dir, before] of [...this.seenDirs]) {
        let now: Map<string, FileType>;
        try {
          now = new Map(await this.readdir(this.uri(dir)));
        } catch {
          this.seenDirs.delete(dir);
          continue;
        }
        const { added, removed } = listingChanges(before, now);
        for (const name of added) events.push({ type: FileChangeType.ADDED, resource: this.uri(childPath(dir, name)) } as any);
        for (const name of removed) events.push({ type: FileChangeType.DELETED, resource: this.uri(childPath(dir, name)) } as any);
      }
      for (const [file, before] of [...this.seenFiles]) {
        const st = await this.drive.stat(file, this.opts()).catch(() => null);
        if (!st) {
          this.seenFiles.delete(file);
          continue;
        }
        const now = `${+new Date(st.mtime || 0) || 0}:${st.size || 0}`;
        if (now !== before) {
          this.seenFiles.set(file, now);
          events.push({ type: FileChangeType.UPDATED, resource: this.uri(file) } as any);
        }
      }
      if (events.length) this.changes.fire(events);
    })().finally(() => (this.refreshing = null));
    return this.refreshing;
  }

  /** Something outside VS Code (the AI) wrote this file: open editors re-read it. */
  changed(path: string) {
    this.changes.fire([{ type: FileChangeType.UPDATED, resource: this.uri(path) } as any]);
  }

  private forgetEmptyAbove(path: string) {
    for (const f of [...this.emptyFolders]) if (isInside(path, f)) this.emptyFolders.delete(f);
  }

  dispose() {
    try {
      this.watcher?.close?.();
    } catch {}
  }
}
