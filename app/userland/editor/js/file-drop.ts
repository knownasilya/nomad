// Pure rules for dropping files into the editor and dragging entries around its files panel:
// where a drop lands, what each dropped file is called in the drive, which names are already
// taken, what opens afterwards, and which moves make sense.
// The DOM side is drop-import.ts; tests are tests/unit/editor-file-drop.test.js.

import { joinTreePath, parentOf } from './file-tree';

/** The drag type a files panel row carries (its drive path), so a drop knows it's a move. */
export const TREE_DRAG_TYPE = 'application/x-nomad-editor-path';

/** Is something being dragged in from outside (the OS, another app)? */
export function isFileDrag(types: readonly string[] | null | undefined): boolean {
  return !!types && Array.from(types).includes('Files');
}

/** Is it one of the files panel's own rows? */
export function isTreeDrag(types: readonly string[] | null | undefined): boolean {
  return !!types && Array.from(types).includes(TREE_DRAG_TYPE);
}

/** The folder a drop on a row adds to: the folder itself, or the folder a file is in. */
export function dropFolderFor(entry: { path: string; isDir: boolean } | null | undefined): string {
  if (!entry) return '/';
  return entry.isDir ? entry.path : parentOf(entry.path);
}

/**
 * A dropped file's path inside the folder it's dropped into. `rel` is its path from what was
 * dropped (`photo.png`, or `site/css/main.css` for a dropped folder). Parts a drive can't hold
 * (empty, `.`, `..`) are dropped and backslashes become `_`, so a drop never climbs out of its
 * folder. Returns null when nothing is left.
 */
export function dropPath(folder: string, rel: string): string | null {
  const parts = String(rel || '')
    .split('/')
    .map((p) => p.replace(/[\\\0]/g, '_').trim())
    .filter((p) => p && p !== '.' && p !== '..');
  if (!parts.length) return null;
  return joinTreePath(folder || '/', parts.join('/'));
}

export type DropWrite = { rel: string; path: string };
export type DropPlan = { writes: DropWrite[]; replaces: string[]; skipped: string[] };

/**
 * What a drop writes. `exists` says whether a drive path already has a file; those go in
 * `replaces` (the editor asks before writing them). The same path twice keeps the last one.
 */
export function planDrop(folder: string, rels: string[], exists: (path: string) => boolean): DropPlan {
  const byPath = new Map<string, DropWrite>();
  const skipped: string[] = [];
  for (const rel of rels) {
    const path = dropPath(folder, rel);
    if (!path) {
      skipped.push(rel);
      continue;
    }
    byPath.delete(path);
    byPath.set(path, { rel, path });
  }
  const writes = [...byPath.values()];
  const replaces = writes.filter((w) => exists(w.path)).map((w) => w.path);
  return { writes, replaces, skipped };
}

/** The question asked before a drop writes over files that are already there. */
export function replaceQuestion(replaces: string[]): string {
  const names = replaces.map((p) => p.split('/').pop());
  if (replaces.length === 1) return `${names[0]} is already in ${parentOf(replaces[0])}. Replace it?`;
  const shown = names.slice(0, 5).join(', ') + (names.length > 5 ? `, and ${names.length - 5} more` : '');
  return `${replaces.length} files are already there (${shown}). Replace them?\n\nCancel adds only the new files.`;
}

/** The toast after a drop or import. */
export function addedMessage(count: number, folder: string): string {
  if (!count) return 'No files added';
  return `Added ${count} ${count === 1 ? 'file' : 'files'} to ${folder === '/' ? 'the drive' : folder}`;
}

/**
 * Which file to open after a drop onto the editor: the first one that the editor can edit as
 * text (`isBinary` says which it can't), else the first one, so a dropped image shows too.
 * Nothing opens when a whole folder came in with more than one file.
 */
export function fileToOpen(paths: string[], isBinary: (name: string) => boolean, fromFolder = false): string | null {
  if (!paths.length || (fromFolder && paths.length > 1)) return null;
  return paths.find((p) => !isBinary(p.split('/').pop() || '')) || paths[0];
}

/**
 * Why `from` can't move into `toFolder`, or null when it can. 'same' means it's already
 * there (nothing to do). `siblings` are the names in the target folder.
 */
export function moveError(from: string, toFolder: string, siblings: string[]): string | null {
  if (!from || from === '/') return 'That can’t be moved';
  if (parentOf(from) === toFolder) return 'same';
  if (toFolder === from || toFolder.startsWith(from + '/')) return 'A folder can’t go inside itself';
  const name = from.split('/').pop()!;
  if (siblings.some((s) => s.toLowerCase() === name.toLowerCase())) return `${name} is already in ${toFolder}`;
  return null;
}

/** Where `from` ends up when moved into `toFolder`. */
export function moveTarget(from: string, toFolder: string): string {
  return joinTreePath(toFolder, from.split('/').pop()!);
}

/**
 * The path to write when a panel row is dropped into the code: relative to the open file's
 * folder (`./util.js`, `../img/logo.png`), or the drive path when nothing is open.
 */
export function relativePath(fromFile: string | null | undefined, to: string): string {
  if (!fromFile) return to;
  const fromParts = parentOf(fromFile).split('/').filter(Boolean);
  const toParts = to.split('/').filter(Boolean);
  let i = 0;
  while (i < fromParts.length && i < toParts.length - 1 && fromParts[i] === toParts[i]) i++;
  const up = fromParts.length - i;
  const rest = toParts.slice(i).join('/');
  return up ? '../'.repeat(up) + rest : './' + rest;
}
