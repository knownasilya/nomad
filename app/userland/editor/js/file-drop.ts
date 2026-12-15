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

/** What to do with files a drop or a move would write over. */
export type ClashChoice = 'replace' | 'keep' | 'skip' | 'cancel';

/**
 * A free name beside `path` for "Keep both", the way Finder does it: `photo 2.png`,
 * `photo 3.png`, … (`notes 2` for a folder or a name with no extension, `.env 2` for a dotfile).
 * `taken` says whether a path is already used, case ignored by the caller if it wants.
 */
export function keepBothPath(path: string, taken: (path: string) => boolean, isDir = false): string {
  const folder = parentOf(path);
  const name = path.split('/').pop() || '';
  const dot = isDir ? -1 : name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  for (let n = 2; ; n++) {
    const candidate = joinTreePath(folder, `${stem} ${n}${ext}`);
    if (!taken(candidate)) return candidate;
  }
}

/**
 * The writes a drop makes once the user chose what to do with the files already there:
 * `replace` writes over them, `skip` leaves them out (the new files still go in), `keep` gives
 * each a free name beside it (`taken` says which paths are used in the drive), `cancel` writes
 * nothing.
 */
export function resolveDrop(plan: DropPlan, choice: ClashChoice, taken: (path: string) => boolean): DropWrite[] {
  if (choice === 'cancel') return [];
  if (choice === 'replace' || !plan.replaces.length) return plan.writes;
  const clash = new Set(plan.replaces);
  if (choice === 'skip') return plan.writes.filter((w) => !clash.has(w.path));
  const used = new Set(plan.writes.map((w) => w.path.toLowerCase()));
  const isTaken = (p: string) => used.has(p.toLowerCase()) || taken(p);
  return plan.writes.map((w) => {
    if (!clash.has(w.path)) return w;
    const path = keepBothPath(w.path, isTaken);
    used.add(path.toLowerCase());
    return { rel: w.rel, path };
  });
}

export type ClashPrompt = {
  title: string;
  body: string;
  names: string[];
  more: number;
  replace: string | null;
  skip: string;
};

/**
 * What the prompt says when a drop or a move would write over what's there. `clashes` are the
 * drive paths already taken; `adding` is how many files come in all together (so Skip can say
 * whether the rest still go in). A moved folder onto a folder merges (`folder`), and a file
 * can't replace a folder or the other way round (`canReplace` false).
 */
export function clashPrompt(
  clashes: string[],
  {
    adding = clashes.length,
    folder = false,
    canReplace = true,
    noun = 'files',
    where = 'this drive',
  }: { adding?: number; folder?: boolean; canReplace?: boolean; noun?: string; where?: string } = {}
): ClashPrompt {
  const names = clashes.map((p) => p.split('/').pop() || p);
  const shown = names.slice(0, 6);
  const more = names.length - shown.length;
  const others = adding - clashes.length;
  const skip = others > 0 ? `Skip ${clashes.length === 1 ? 'it' : 'these'}` : 'Skip';
  if (clashes.length === 1) {
    const where = parentOf(clashes[0]);
    const place = where === '/' ? 'the top of this drive' : where;
    return {
      title: folder ? `Merge “${names[0]}”?` : canReplace ? `Replace “${names[0]}”?` : `“${names[0]}” is already there`,
      body: folder
        ? `A folder named “${names[0]}” is already in ${place}. Merging moves the files in, replacing any with the same names.`
        : canReplace
          ? `A file named “${names[0]}” is already in ${place}. Replacing it writes over what’s there.`
          : `Something named “${names[0]}” is already in ${place}. A file and a folder can’t replace each other, but you can keep both.`,
      names: [],
      more: 0,
      replace: canReplace ? (folder ? 'Merge' : 'Replace') : null,
      skip,
    };
  }
  return {
    title: `Replace ${clashes.length} ${noun}?`,
    body:
      `${clashes.length} of the ${adding} ${noun} are already in ${where}. Replacing writes over them` +
      (folder ? ' (a folder merges, and a file and a folder are kept both).' : '.') +
      (others > 0 ? ` The other ${others === 1 ? 'one goes' : others + ' go'} in either way.` : ''),
    names: shown,
    more,
    replace: canReplace ? 'Replace all' : null,
    skip,
  };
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
 * there (nothing to do). A name already in the folder isn't an error: see `moveClash`.
 */
export function moveError(from: string, toFolder: string): string | null {
  if (!from || from === '/') return 'That can’t be moved';
  if (parentOf(from) === toFolder) return 'same';
  if (toFolder === from || toFolder.startsWith(from + '/')) return 'A folder can’t go inside itself';
  return null;
}

/** The name in `toFolder` that moving `from` there would meet (`siblings` are its names), or null. */
export function moveClash(from: string, siblings: string[]): string | null {
  const name = (from.split('/').pop() || '').toLowerCase();
  return siblings.find((s) => s.toLowerCase() === name) ?? null;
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
