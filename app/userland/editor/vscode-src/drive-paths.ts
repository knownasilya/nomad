// Pure rules for the VS Code editor (nomad://editor/vscode/): where the drive sits in VS Code's
// file system, how a drive URL maps to a file there and back, and what changed in a folder.
// Tests: tests/unit/editor-vscode.test.js.

/** VS Code sees the drive's files under file:///drive. */
export const DRIVE_ROOT = '/drive';

/** The drive path ('/css/a.css') of a VS Code file path ('/drive/css/a.css'), or null outside it. */
export function drivePath(vscodePath: string): string | null {
  if (vscodePath === DRIVE_ROOT || vscodePath === DRIVE_ROOT + '/') return '/';
  if (!vscodePath.startsWith(DRIVE_ROOT + '/')) return null;
  return vscodePath.slice(DRIVE_ROOT.length).replace(/\/+$/, '') || '/';
}

export function parentPath(path: string): string {
  const i = path.lastIndexOf('/');
  return i <= 0 ? '/' : path.slice(0, i);
}

export function childPath(dir: string, name: string): string {
  return (dir === '/' ? '' : dir) + '/' + name;
}

/** Is `path` the folder `dir` or inside it? */
export function isInside(path: string, dir: string): boolean {
  return dir === '/' || path === dir || path.startsWith(dir + '/');
}

/** Names added to and removed from a folder between two listings. */
export function listingChanges<T>(before: Map<string, T>, now: Map<string, T>): { added: string[]; removed: string[] } {
  const added = [...now.keys()].filter((n) => !before.has(n) || before.get(n) !== now.get(n));
  const removed = [...before.keys()].filter((n) => !now.has(n) || before.get(n) !== now.get(n));
  return { added, removed };
}

/**
 * What the page was opened on: `?url=hyper://<key>/css/a.css` gives the drive's origin and the
 * file to open (null for the drive itself or a folder, which only shows the explorer).
 */
export function parseTarget(search: string): { origin: string; path: string | null } | null {
  const raw = new URLSearchParams(search).get('url');
  if (!raw) return null;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== 'hyper:') return null;
  const origin = `hyper://${u.host}/`;
  const path = decodeURIComponent(u.pathname || '/');
  return { origin, path: path === '/' || path.endsWith('/') ? null : path };
}

/** The drive URL of a VS Code file, for View file, Open in Terminal and the tab title. */
export function driveUrl(origin: string, vscodePath: string): string | null {
  const path = drivePath(vscodePath);
  if (path == null) return null;
  return origin.replace(/\/$/, '') + path.split('/').map(encodeURIComponent).join('/');
}

/** The editor tab's title: `<file> · <drive> · Editor`, leaving out what isn't there. */
export function pageTitle(file: string | null, drive: string | null): string {
  return [file, drive, 'Editor'].filter(Boolean).join(' · ');
}

/** A file name for the workspace, from the drive's title (VS Code shows it as the workspace's name). */
export function workspaceName(title: string | null | undefined): string {
  const name = String(title || '').replace(/[\\/:*?"<>|\x00-\x1f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
  return name || 'Drive';
}
