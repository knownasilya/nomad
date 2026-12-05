// Folders for bookmarks on the phone: a typed copy of shared/bookmark-folders.mjs (the phone's
// screens can't import shared/). tests/unit/bookmark-folders.test.js runs the same cases on both,
// so change them together. A folder is a path on each bookmark ("Work/Docs").

/* eslint-disable @typescript-eslint/no-explicit-any */

export interface FolderView<T> {
  path: string
  name: string
  parent: string
  folders: Array<{ path: string; name: string; count: number }>
  bookmarks: T[]
}

export const MAX_FOLDER_DEPTH = 10;
export const MAX_FOLDER_NAME = 100;

// A folder path tidied: each name trimmed with inner runs of space made one, empty names dropped,
// at most MAX_FOLDER_DEPTH names of MAX_FOLDER_NAME characters. '' is the top level.
export function cleanFolder(path: unknown): string {
  return String(path ?? '')
    .split('/')
    .map((name) => name.replace(/\s+/g, ' ').trim().slice(0, MAX_FOLDER_NAME).trim())
    .filter(Boolean)
    .slice(0, MAX_FOLDER_DEPTH)
    .join('/');
}

// The folder a folder is in ('' at the top), and its own name.
export function parentFolder(path: unknown): string {
  const p = cleanFolder(path);
  const i = p.lastIndexOf('/');
  return i === -1 ? '' : p.slice(0, i);
}

export function folderName(path: unknown): string {
  const p = cleanFolder(path);
  return p.slice(p.lastIndexOf('/') + 1);
}

// Whether `path` is `folder` or inside it.
export function inFolder(path: unknown, folder: unknown): boolean {
  const p = cleanFolder(path);
  const f = cleanFolder(folder);
  if (!f) return true;
  return p === f || p.startsWith(f + '/');
}

// Every folder the bookmarks are in, with the folders above them, sorted.
export function allFolders(bookmarks: Array<{ folder?: string }>): string[] {
  const set = new Set<string>();
  for (const b of bookmarks || []) {
    let p = cleanFolder(b?.folder);
    while (p) {
      set.add(p);
      p = parentFolder(p);
    }
  }
  return [...set].sort(compareFolders);
}

function compareFolders(a: string, b: string): number {
  const x = a.split('/');
  const y = b.split('/');
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const c = x[i].localeCompare(y[i], undefined, { sensitivity: 'base' });
    if (c) return c;
  }
  return x.length - y.length;
}

function byTitle(a: any, b: any): number {
  return String(a.title || a.href || '').localeCompare(String(b.title || b.href || ''), undefined, {
    sensitivity: 'base',
  });
}

// What one folder shows: the folders right inside it, with how many bookmarks each holds in all,
// and its own bookmarks, by title.
//   { path, name, parent, folders: [{ path, name, count }], bookmarks: [...] }
// A folder no bookmark is in shows empty (it was just emptied, or the link is old).
export function folderView<T extends { folder?: string }>(bookmarks: T[], folder = ''): FolderView<T> {
  const path = cleanFolder(folder);
  const counts = new Map<string, number>();
  const own: T[] = [];
  for (const b of bookmarks || []) {
    const f = cleanFolder(b?.folder);
    if (f === path) {
      own.push(b);
      continue;
    }
    if (!inFolder(f, path)) continue;
    const rest = path ? f.slice(path.length + 1) : f;
    const child = (path ? path + '/' : '') + rest.split('/')[0];
    counts.set(child, (counts.get(child) || 0) + 1);
  }
  return {
    path,
    name: folderName(path),
    parent: parentFolder(path),
    folders: [...counts.keys()]
      .sort(compareFolders)
      .map((p) => ({ path: p, name: folderName(p), count: counts.get(p) || 0 })),
    bookmarks: own.sort(byTitle),
  };
}

// The trail to a folder, for a breadcrumb: [{ path: '', name: '' }, { path: 'Work', name: 'Work' }, …].
export function folderTrail(folder: unknown): Array<{ path: string; name: string }> {
  const out = [{ path: '', name: '' }];
  let acc = '';
  for (const name of cleanFolder(folder).split('/').filter(Boolean)) {
    acc = acc ? `${acc}/${name}` : name;
    out.push({ path: acc, name });
  }
  return out;
}

// Why folder `from` can't become `to`, or null.
export function moveFolderError(from: unknown, to: unknown): string | null {
  const f = cleanFolder(from);
  const t = cleanFolder(to);
  if (!f) return 'Pick a folder to move';
  if (!t) return 'Give the folder a name';
  if (t !== f && inFolder(t, f)) return 'A folder can’t go inside itself';
  return null;
}

// The folder a bookmark in `path` ends up in when folder `from` becomes `to` ('' moves its
// contents to the top level); `path` itself when it isn't in `from`.
export function movedFolder(path: unknown, from: unknown, to: unknown): string {
  const p = cleanFolder(path);
  const f = cleanFolder(from);
  const t = cleanFolder(to);
  if (!f || !inFolder(p, f)) return p;
  return cleanFolder(t + p.slice(f.length));
}

// The bookmarks that change when folder `from` becomes `to`: [{ ...bookmark, folder }] with the
// new folder. Removing a folder is moving it into its parent.
export function moveFolderPlan<T extends { folder?: string }>(bookmarks: T[], from: unknown, to: unknown): T[] {
  const out: T[] = [];
  for (const b of bookmarks || []) {
    const before = cleanFolder(b?.folder);
    const after = movedFolder(before, from, to);
    if (after !== before) out.push({ ...b, folder: after });
  }
  return out;
}

export function removeFolderPlan<T extends { folder?: string }>(bookmarks: T[], folder: unknown): T[] {
  const f = cleanFolder(folder);
  if (!f) return [];
  const parent = parentFolder(f);
  const out: T[] = [];
  for (const b of bookmarks || []) {
    const before = cleanFolder(b?.folder);
    if (!inFolder(before, f)) continue;
    // Its own bookmarks go up a level; the folders inside it keep their names under the parent.
    const after = cleanFolder((parent ? parent + '/' : '') + before.slice(f.length + 1));
    out.push({ ...b, folder: after });
  }
  return out;
}
