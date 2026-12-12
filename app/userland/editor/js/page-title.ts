// The tab title for nomad://editor: "<file> · <drive> · Editor", so a tab says which drive it
// edits and not only which file. The drive is its title, or, with none, "My Private Drive" for
// hyper://private/ and a short key for any other drive; an http(s) page is named by its host.
// With no file open (the drive's root, a folder) it is "<drive> · Editor", and with nothing
// loaded, "Editor". Same shape as My Library's and Notes' tab titles.
// Tests are tests/unit/editor-page-title.test.js.

export const APP_TITLE = 'Editor';

const DRIVE_KEY = /^[0-9a-f]{64}$/i;

function clean(s: unknown): string {
  return String(s ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** A drive key cut to "abcdef..yz", as the tab's site name shows it. */
export function shortKey(key: string): string {
  return DRIVE_KEY.test(key) ? `${key.slice(0, 6)}..${key.slice(-2)}` : key;
}

/** What to call the drive (or site) that `url` is in. `title` is the drive's own title, if any. */
export function driveLabel(url: string, title?: string | null): string {
  const named = clean(title);
  if (named) return named;
  let urlp: URL;
  try {
    urlp = new URL(url);
  } catch {
    return '';
  }
  if (urlp.protocol === 'hyper:') {
    const host = urlp.hostname.split('+')[0]; // drop a "+<version>"
    if (host === 'private') return 'My Private Drive';
    return shortKey(host);
  }
  if (urlp.protocol === 'http:' || urlp.protocol === 'https:') return urlp.host;
  return '';
}

/** The last name in a path, or '' for the root or a folder ("/posts/"). */
export function fileName(path?: string | null): string {
  const p = String(path || '');
  if (!p || p.endsWith('/')) return '';
  return clean(p.split('/').pop());
}

export interface EditorTitleState {
  /** The address the editor has open ('' before the first load). */
  url: string;
  /** The file it shows: the resolved path (the drive's index.html for "/"), else the URL's path. */
  path?: string | null;
  /** The drive's title from getInfo, if any. */
  driveTitle?: string | null;
}

export function editorPageTitle({ url, path, driveTitle }: EditorTitleState): string {
  if (!url) return APP_TITLE;
  return [fileName(path), driveLabel(url, driveTitle), APP_TITLE].filter(Boolean).join(' · ');
}
