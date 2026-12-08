// Pure rules for moving around a drive in the editor: which strings in a file name another file
// (imports, src/href, url(), Markdown links), where they point, and how Quick Open ranks files.
// No Monaco or nomad.* here, so tests/unit/editor-navigation.test.js runs it as it is.

export type LinkKind = 'js' | 'html' | 'css' | 'markdown';

/** A string in the text that names a file: `start`/`end` are offsets of the spec itself. */
export type FileLink = { start: number; end: number; spec: string; kind: LinkKind };

// Each pattern captures the spec as its group named `spec`.
const JS_PATTERNS = [
  // import x from './a.js'; export { y } from './b.js'; import './c.js' (spans lines)
  /\b(?:import|export)\s+(?:type\s+)?(?:[\w*{}\s,$]+?\s+from\s+)?(['"])(?<spec>[^'"\n]+)\1/g,
  // import('./a.js'), importScripts('./w.js'), new Worker('./w.js'), new URL('./x', import.meta.url)
  /\b(?:import|importScripts|Worker|SharedWorker|URL)\s*\(\s*(['"])(?<spec>[^'"\n]+)\1/g,
];
const HTML_PATTERNS = [/\b(?:src|href|action|poster)\s*=\s*(["'])(?<spec>[^"'\n]+)\1/gi];
const CSS_PATTERNS = [
  /@import\s+(['"])(?<spec>[^'"\n]+)\1/g,
  /\burl\(\s*(['"]?)(?<spec>[^'")\s]+)\1\s*\)/g,
];
const MARKDOWN_PATTERNS = [
  /\]\(\s*<(?<spec>[^>\n]+)>/g, // [a](<path with spaces.md>)
  /\]\(\s*(?<spec>[^)\s<>]+)(?:\s+"[^"]*")?\s*\)/g,
];

function collect(text: string, patterns: RegExp[], kind: LinkKind, out: FileLink[]) {
  for (const re of patterns) {
    const withIndices = new RegExp(re.source, re.flags.includes('d') ? re.flags : re.flags + 'd');
    for (const m of text.matchAll(withIndices)) {
      const at = m.indices?.groups?.spec;
      const spec = m.groups?.spec;
      if (!at || !spec) continue;
      out.push({ start: at[0], end: at[1], spec, kind });
    }
  }
}

/** Every string in `text` that may name another file, in order, without overlaps. */
export function findFileLinks(text: string, languageId: string): FileLink[] {
  const out: FileLink[] = [];
  switch (languageId) {
    case 'javascript':
    case 'typescript':
      collect(text, JS_PATTERNS, 'js', out);
      break;
    case 'html':
      collect(text, HTML_PATTERNS, 'html', out);
      collect(text, JS_PATTERNS, 'js', out); // inline <script type="module">
      collect(text, CSS_PATTERNS, 'css', out); // inline <style>
      break;
    case 'css':
    case 'scss':
    case 'less':
      collect(text, CSS_PATTERNS, 'css', out);
      break;
    case 'markdown':
      collect(text, MARKDOWN_PATTERNS, 'markdown', out);
      collect(text, HTML_PATTERNS, 'html', out);
      break;
  }
  out.sort((a, b) => a.start - b.start);
  return out.filter((l, i) => i === 0 || l.start >= out[i - 1].end);
}

/** The link under an offset, if any. */
export function linkAt(links: FileLink[], offset: number): FileLink | undefined {
  return links.find((l) => offset >= l.start && offset <= l.end);
}

function normalizePath(path: string): string {
  const parts: string[] = [];
  for (const part of path.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  return '/' + parts.join('/') + (path.endsWith('/') && parts.length ? '/' : '');
}

function dirname(path: string): string {
  return path.slice(0, path.lastIndexOf('/') + 1) || '/';
}

/**
 * Where a spec points, as a URL the editor can open: a path in this drive (`origin` is
 * `hyper://<key>/`), or another drive's hyper:// URL. Null for anything the editor can't open
 * (http links, packages, data:, mailto:, an anchor on the same page).
 */
export function resolveSpec(spec: string, fromPath: string, origin: string, kind: LinkKind): string | null {
  let s = spec.trim();
  if (!s || s.startsWith('#') || s.startsWith('//')) return null;
  if (/^hyper:\/\//i.test(s)) {
    try {
      const u = new URL(s);
      return `hyper://${u.host}${u.pathname}`;
    } catch {
      return null;
    }
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return null; // http:, data:, mailto:, javascript:, node:, …
  s = s.replace(/[?#].*$/, '');
  if (!s) return null;
  if (s.includes('${') || s.includes('{{')) return null; // a template, not a path
  // In JavaScript a bare name ('lit', '@scope/pkg') is a package; elsewhere it's a relative path.
  if (kind === 'js' && !s.startsWith('.') && !s.startsWith('/')) return null;
  let path: string;
  try {
    path = normalizePath(s.startsWith('/') ? decodeURI(s) : dirname(fromPath) + decodeURI(s));
  } catch {
    return null;
  }
  return origin.replace(/\/$/, '') + path;
}

/** Files a JavaScript import may mean, in the order a bundler tries them. */
export function candidatePaths(path: string, kind: LinkKind): string[] {
  if (kind !== 'js') return [path];
  const out = [path];
  const ext = /\.[^/.]+$/.exec(path)?.[0];
  if (!ext) {
    for (const e of ['.js', '.ts', '.mjs', '.jsx', '.tsx', '.json']) out.push(path + e);
    for (const e of ['/index.js', '/index.ts', '/index.mjs']) out.push(path.replace(/\/$/, '') + e);
  } else if (/^\.(m|c)?js$/.test(ext)) {
    // TypeScript sources import their siblings as .js
    const stem = path.slice(0, -ext.length);
    out.push(stem + ext.replace('js', 'ts'), stem + '.tsx');
  }
  return out;
}

/** The first candidate the drive has, else the spec's own path (the editor offers to create it). */
export function pickExisting(paths: string[], has: (path: string) => boolean): string {
  return paths.find((p) => has(p)) || paths[0];
}

// --- Drive files the language service should know ---

export const CODE_FILE = /\.(?:m|c)?[jt]sx?$/i;
export const MAX_CODE_FILES = 400;
export const MAX_CODE_FILE_BYTES = 256 * 1024;

/** Which listed paths to load as background models: code files, not hidden or vendored. */
export function codeFilesToLoad(paths: string[], max = MAX_CODE_FILES): string[] {
  return paths
    .filter((p) => CODE_FILE.test(p) && !/(^|\/)(?:\.|node_modules\/)/.test(p))
    .sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b))
    .slice(0, max);
}

/** Paths worth listing in Quick Open: every file, minus Nomad's own hidden data. */
export function openablePaths(paths: string[]): string[] {
  return paths.filter((p) => !/(^|\/)\.(?:data|ui|drafts)\//.test(p) && !p.endsWith('/')).sort();
}

// --- Quick Open ranking ---

export type FileMatch = { path: string; score: number; positions: number[] };

const SEPARATOR = /[/._\-\s]/;

/**
 * Fuzzy match: every character of `query`, in order, ignoring case. Matches in the file name, at
 * the start of a word, and in a row score higher. Null when the query doesn't match.
 */
export function fuzzyMatch(query: string, path: string): FileMatch | null {
  const q = query.toLowerCase().replace(/\s+/g, '');
  if (!q) return { path, score: 0, positions: [] };
  const p = path.toLowerCase();
  const nameStart = path.lastIndexOf('/') + 1;
  const isWordStart = (j: number) => j === 0 || SEPARATOR.test(p[j - 1]);
  const greedy = (from: number, preferWordStart: boolean): number[] | null => {
    const positions: number[] = [];
    let i = from;
    for (const ch of q) {
      let at = p.indexOf(ch, i);
      if (at === -1) return null;
      const follows = positions.length && at === positions[positions.length - 1] + 1;
      if (preferWordStart && !follows && !isWordStart(at)) {
        for (let j = at + 1; j < p.length; j++) {
          if (p[j] === ch && isWordStart(j)) {
            at = j;
            break;
          }
        }
      }
      positions.push(at);
      i = at + 1;
    }
    return positions;
  };
  const scoreOf = (positions: number[]) => {
    let score = 0;
    positions.forEach((pos, k) => {
      score += 1;
      if (pos >= nameStart) score += 2;
      if (isWordStart(pos)) score += 3;
      if (k && pos === positions[k - 1] + 1) score += 4;
    });
    return score;
  };
  // The file name alone first, then the whole path; with and without jumping to word starts.
  let best: number[] | null = null;
  let score = -Infinity;
  for (const tried of [greedy(nameStart, true), greedy(nameStart, false), greedy(0, true), greedy(0, false)]) {
    if (!tried) continue;
    const s = scoreOf(tried);
    if (s > score) {
      best = tried;
      score = s;
    }
  }
  if (!best) return null;
  const positions = best;
  if (p.slice(nameStart).startsWith(q)) score += 10;
  score -= path.length / 100; // shorter paths first on a tie
  return { path, score, positions };
}

/** Files matching `query`, best first. An empty query keeps `paths` in order (recent first). */
export function rankFiles(query: string, paths: string[], limit = 50): FileMatch[] {
  const out: FileMatch[] = [];
  for (const path of paths) {
    const m = fuzzyMatch(query, path);
    if (m) out.push(m);
  }
  if (query.trim()) out.sort((a, b) => b.score - a.score);
  return out.slice(0, limit);
}

/** Recent files first, then the rest, without the file that's open. */
export function quickOpenOrder(paths: string[], recent: string[], current: string): string[] {
  const set = new Set(paths);
  const head = recent.filter((p) => p !== current && set.has(p));
  const seen = new Set(head);
  return [...head, ...paths.filter((p) => p !== current && !seen.has(p))];
}

// --- Back and forward between files ---

export type NavPlace = { url: string; line: number; column: number };

/** A browser-style history of places the editor jumped from, capped at `max`. */
export class NavHistory {
  back: NavPlace[] = [];
  forward: NavPlace[] = [];
  constructor(public max = 50) {}

  /** Before a jump: remember where we were. */
  push(place: NavPlace) {
    const last = this.back[this.back.length - 1];
    if (last && last.url === place.url && last.line === place.line) return;
    this.back.push(place);
    if (this.back.length > this.max) this.back.shift();
    this.forward = [];
  }

  goBack(current: NavPlace): NavPlace | undefined {
    const to = this.back.pop();
    if (to) this.forward.push(current);
    return to;
  }

  goForward(current: NavPlace): NavPlace | undefined {
    const to = this.forward.pop();
    if (to) this.back.push(current);
    return to;
  }
}
