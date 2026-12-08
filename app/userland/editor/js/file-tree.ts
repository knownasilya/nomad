// Pure rules for the editor's files panel tree (com/files-explorer.ts): which rows show, in what
// order and depth, where a new file goes, and which names are allowed.
// Tests: tests/unit/editor-file-tree.test.js.

export type TreeEntry = { name: string; path: string; isDir: boolean };

/** What the inline field is doing, and where. */
export type TreeEdit =
  | { mode: 'new-file' | 'new-folder'; parent: string; value: string; error?: string }
  | { mode: 'rename'; parent: string; path: string; isDir: boolean; value: string; error?: string };

export type TreeRow =
  | { kind: 'entry'; entry: TreeEntry; depth: number; expanded: boolean; loading: boolean; editing: boolean }
  | { kind: 'new'; parent: string; depth: number; isDir: boolean }
  | { kind: 'empty'; parent: string; depth: number };

export function parentOf(path: string): string {
  const i = path.replace(/\/$/, '').lastIndexOf('/');
  return i <= 0 ? '/' : path.slice(0, i);
}

export function joinTreePath(dir: string, name: string): string {
  return (dir === '/' ? '' : dir.replace(/\/$/, '')) + '/' + name;
}

/** The folders above a path, outermost first: `/a/b/c.js` → `['/a', '/a/b']`. */
export function ancestors(path: string): string[] {
  const parts = path.split('/').filter(Boolean);
  const out: string[] = [];
  for (let i = 1; i < parts.length; i++) out.push('/' + parts.slice(0, i).join('/'));
  return out;
}

/** Folders first, then by name, the way a file manager sorts. */
export function sortEntries<T extends TreeEntry>(entries: T[]): T[] {
  return [...entries].sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  });
}

/**
 * The rows to draw: each loaded folder's entries under it, indented, for every expanded folder.
 * The inline field for a new file or folder is the first row of its folder.
 */
export function treeRows(
  root: string,
  children: Map<string, TreeEntry[]>,
  expanded: Set<string>,
  loading: Set<string>,
  edit: TreeEdit | null
): TreeRow[] {
  const rows: TreeRow[] = [];
  const walk = (dir: string, depth: number) => {
    if (edit && edit.mode !== 'rename' && edit.parent === dir) {
      rows.push({ kind: 'new', parent: dir, depth, isDir: edit.mode === 'new-folder' });
    }
    const list = children.get(dir);
    if (list && !list.length && !(edit && edit.mode !== 'rename' && edit.parent === dir) && dir !== root) {
      rows.push({ kind: 'empty', parent: dir, depth });
    }
    for (const entry of list || []) {
      const open = entry.isDir && expanded.has(entry.path);
      rows.push({
        kind: 'entry',
        entry,
        depth,
        expanded: open,
        loading: open && loading.has(entry.path),
        editing: !!edit && edit.mode === 'rename' && edit.path === entry.path,
      });
      if (open) walk(entry.path, depth + 1);
    }
  };
  walk(root, 0);
  return rows;
}

/** Where New File / New Folder from the panel's header goes: the chosen folder, else the open file's. */
export function targetFolder(focusedDir: string | null, openFilePath: string | null): string {
  if (focusedDir) return focusedDir;
  if (openFilePath) return parentOf(openFilePath);
  return '/';
}

/**
 * Why a name can't be used, or null when it's fine. `siblings` are the names already in the
 * folder; `current` is the item's own name when renaming. A name may hold `/` to make folders
 * on the way (`js/util.js`), but no empty part, `.` or `..`.
 */
export function nameError(name: string, siblings: string[], current?: string): string | null {
  const n = name.trim();
  if (!n) return 'Type a name';
  if (n.startsWith('/')) return 'A name can’t start with /';
  const parts = n.replace(/\/$/, '').split('/');
  if (parts.some((p) => !p)) return 'A name can’t have an empty part between slashes';
  if (parts.some((p) => p === '.' || p === '..')) return 'A name can’t be . or ..';
  if (/[\\\0]/.test(n)) return 'A name can’t have a backslash';
  const first = parts[0];
  if (first !== current && siblings.some((s) => s.toLowerCase() === first.toLowerCase()) && parts.length === 1) {
    return `${first} is already here`;
  }
  return null;
}

/** The next or previous row a key moves to. */
export function moveFocus(rows: TreeRow[], fromPath: string | null, step: 1 | -1): string | null {
  const paths = rows.filter((r) => r.kind === 'entry').map((r) => (r as any).entry.path as string);
  if (!paths.length) return null;
  const i = fromPath ? paths.indexOf(fromPath) : -1;
  if (i === -1) return step === 1 ? paths[0] : paths[paths.length - 1];
  return paths[Math.min(paths.length - 1, Math.max(0, i + step))];
}
