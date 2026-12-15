// Pure rules for picking several entries in the editor's files panel and acting on them:
// Shift and Cmd/Ctrl clicks, what a delete asks, and where a cut, copy, paste, duplicate or
// drag of several entries writes. The panel is ./com/files-explorer.ts; the writes are main.js.
// Tests: tests/unit/editor-tree-selection.test.js.

import { joinTreePath, parentOf, type TreeRow } from './file-tree';
import {
  keepBothPath,
  moveError,
  moveTarget,
  type ClashChoice,
} from './file-drop';

/** The entry paths in the order the tree shows them. */
export function rowPaths(rows: TreeRow[]): string[] {
  return rows
    .filter((r) => r.kind === 'entry')
    .map((r) => (r as any).entry.path as string);
}

/** Shift+click: every row from `anchor` to `to`, in tree order (just `to` without an anchor). */
export function rangeBetween(
  rows: TreeRow[],
  anchor: string | null,
  to: string,
): string[] {
  const paths = rowPaths(rows);
  const a = anchor ? paths.indexOf(anchor) : -1;
  const b = paths.indexOf(to);
  if (b < 0) return [];
  if (a < 0) return [to];
  return paths.slice(Math.min(a, b), Math.max(a, b) + 1);
}

/** Cmd/Ctrl+click: add `path`, or take it out. */
export function toggled(picked: Iterable<string>, path: string): string[] {
  const out = [...picked];
  const i = out.indexOf(path);
  if (i >= 0) out.splice(i, 1);
  else out.push(path);
  return out;
}

/** Leave out what's inside another picked folder: acting on the folder covers it. */
export function topLevel(paths: string[]): string[] {
  const set = [...new Set(paths)];
  return set.filter(
    (p) => !set.some((q) => q !== p && (q === '/' || p.startsWith(q + '/'))),
  );
}

export type Picked = { path: string; isDir: boolean };

/** What Delete asks. */
export function deleteQuestion(items: Picked[]): string {
  const name = (p: Picked) =>
    (p.path.split('/').pop() || p.path) + (p.isDir ? '/' : '');
  if (items.length === 1) {
    const it = items[0];
    return it.isDir
      ? `Delete the folder “${name(it).slice(0, -1)}” and everything in it?`
      : `Delete “${name(it)}”?`;
  }
  const shown = items.slice(0, 8).map((it) => '  ' + name(it));
  const more = items.length > 8 ? [`  and ${items.length - 8} more`] : [];
  const folders = items.some((it) => it.isDir)
    ? ' Folders go with everything in them.'
    : '';
  return `Delete ${items.length} items?${folders}\n\n${[...shown, ...more].join('\n')}`;
}

/**
 * A copy's name beside the original, as file managers name a duplicate: `app copy.js`,
 * `app copy 2.js`, `css copy` for a folder. `taken` says which paths are used.
 */
export function copyName(
  path: string,
  taken: (path: string) => boolean,
  isDir = false,
): string {
  const folder = parentOf(path);
  const name = path.split('/').pop() || '';
  const dot = isDir ? -1 : name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  for (let n = 1; ; n++) {
    const candidate = joinTreePath(
      folder,
      `${stem} copy${n > 1 ? ' ' + n : ''}${ext}`,
    );
    if (!taken(candidate)) return candidate;
  }
}

export type Transfer = { from: string; to: string; isDir: boolean };
export type TransferClash = Transfer & { existing: string; sameKind: boolean };
export type TransferPlan = {
  transfers: Transfer[];
  clashes: TransferClash[];
  errors: string[];
};

/**
 * Where moving or copying `items` into `toFolder` writes each one. `siblings` are what's in
 * `toFolder` already. A move into the folder an entry is in does nothing; a copy there is a
 * duplicate (`app copy.js`). A name that's taken is a clash the user decides on (`resolveTransfers`).
 */
export function planTransfer(
  items: Picked[],
  toFolder: string,
  mode: 'move' | 'copy',
  siblings: Picked[],
): TransferPlan {
  const byPath = new Map(items.map((it) => [it.path, it]));
  const tops = topLevel(items.map((it) => it.path));
  const there = new Map(
    siblings.map((s) => [(s.path.split('/').pop() || '').toLowerCase(), s]),
  );
  const used = new Set(siblings.map((s) => s.path.toLowerCase()));
  const transfers: Transfer[] = [];
  const clashes: TransferClash[] = [];
  const errors: string[] = [];
  for (const from of tops) {
    const isDir = !!byPath.get(from)?.isDir;
    const error = moveError(from, toFolder);
    if (error === 'same') {
      if (mode === 'move') continue;
      const to = copyName(from, (p) => used.has(p.toLowerCase()), isDir);
      used.add(to.toLowerCase());
      transfers.push({ from, to, isDir });
      continue;
    }
    if (error) {
      errors.push(error);
      continue;
    }
    const to = moveTarget(from, toFolder);
    const name = (to.split('/').pop() || '').toLowerCase();
    const sib = there.get(name);
    if (sib) {
      clashes.push({
        from,
        to: sib.path,
        isDir,
        existing: sib.path,
        sameKind: !!sib.isDir === isDir,
      });
    } else if (used.has(to.toLowerCase())) {
      // two picked entries with one name (from different folders): the second is kept beside it
      const kept = keepBothPath(to, (p) => used.has(p.toLowerCase()), isDir);
      used.add(kept.toLowerCase());
      transfers.push({ from, to: kept, isDir });
    } else {
      used.add(to.toLowerCase());
      transfers.push({ from, to, isDir });
    }
  }
  return { transfers, clashes, errors };
}

/**
 * The transfers once the user chose what to do with the clashes: `replace` writes over (a
 * folder merges into the folder there; a file and a folder never replace each other, they're
 * kept both), `keep` gives each a free name, `skip` leaves them out, `cancel` does nothing.
 */
export function resolveTransfers(
  plan: TransferPlan,
  choice: ClashChoice,
  taken: (path: string) => boolean,
): Transfer[] {
  if (choice === 'cancel') return [];
  const out = [...plan.transfers];
  if (choice === 'skip') return out;
  const used = new Set(out.map((t) => t.to.toLowerCase()));
  const isTaken = (p: string) => used.has(p.toLowerCase()) || taken(p);
  for (const c of plan.clashes) {
    if (choice === 'replace' && c.sameKind) {
      out.push({ from: c.from, to: c.existing, isDir: c.isDir });
      continue;
    }
    const to = keepBothPath(c.existing, isTaken, c.isDir);
    used.add(to.toLowerCase());
    out.push({ from: c.from, to, isDir: c.isDir });
  }
  return out;
}

/** The toast after a move, copy or delete of several. */
export function doneMessage(
  verb: 'Moved' | 'Copied' | 'Deleted',
  count: number,
): string {
  return `${verb} ${count} ${count === 1 ? 'item' : 'items'}`;
}
