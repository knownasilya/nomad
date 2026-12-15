// Pure rules for the VS Code editor's File Details, Fork, the preview beside it and the AI sidebar's hooks
// (window.__nomadAiHost, the same four the classic editor answers). Tests:
// tests/unit/editor-vscode.test.js.

/** What the AI sidebar tells the model about the editor (as the classic editor says it). */
export function agentContext(origin: string, openFile: string | null, readOnly: boolean): string {
  const lines = [
    `You are editing the Nomad drive at ${origin}`,
    openFile
      ? `The file currently open in the editor is ${openFile} — when the user says "this file" or "the current file", they mean ${openFile}.`
      : `No single file is open; search for listDriveFiles and execute it to see what exists before writing. Never write to a directory or "/" — always target a full file path (e.g. /index.html).`,
    `Find readDriveFile, listDriveFiles, and writeDriveFile with search, then execute them using absolute file paths (e.g. ${openFile || '/index.html'}) in THIS drive. Ignore any instruction about location.href.`,
    readOnly ? `This drive is READ-ONLY — you cannot write to it.` : '',
  ];
  return lines.filter(Boolean).join('\n');
}

/** The question before the assistant runs while files have unsaved changes. */
export function saveBeforeAgentQuestion(names: string[]): string {
  if (names.length === 1) return `Save ${names[0]} before the assistant runs? It may change the file you're editing.`;
  return `Save ${names.length} unsaved files before the assistant runs? It may change the files you're editing.`;
}

export function formatBytes(n: number): string {
  if (!(n >= 0)) return '';
  if (n < 1024) return `${n} byte${n === 1 ? '' : 's'}`;
  const units = ['KB', 'MB', 'GB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 10 ? Math.round(v) : Math.round(v * 10) / 10} ${units[i]}`;
}

function formatTime(t: unknown, locale?: string): string {
  const d = new Date(t as any);
  if (!+d) return '';
  return d.toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' });
}

export type DetailRow = { label: string; value: string };

/** The read-only facts about a file: its size, when it changed and was made, and if it runs. */
export function detailRows(stat: any, locale?: string): DetailRow[] {
  if (!stat) return [];
  const rows: DetailRow[] = [{ label: 'Size', value: formatBytes(Number(stat.size) || 0) }];
  const modified = formatTime(stat.mtime, locale);
  const created = formatTime(stat.ctime, locale);
  if (modified) rows.push({ label: 'Modified', value: modified });
  if (created && created !== modified) rows.push({ label: 'Created', value: created });
  if ((Number(stat.mode) & 0o111) !== 0) rows.push({ label: 'Executable', value: 'Yes' });
  return rows;
}

/** A file's own key/value metadata, as the classic editor showed it (without `type`). */
export function metadataEntries(stat: any): [string, string][] {
  const md = stat && typeof stat.metadata === 'object' && stat.metadata ? stat.metadata : {};
  return Object.entries(md)
    .filter(([k]) => k !== 'type')
    .map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)] as [string, string])
    .sort(([a], [b]) => a.localeCompare(b));
}

/** A metadata key a user typed, or why it can't be one. */
export function metadataKeyError(key: string, existing: string[]): string | null {
  const k = key.trim();
  if (!k) return 'Type a name for the field';
  if (k === 'type') return '“type” is kept by the drive';
  if (/\s/.test(k)) return 'A field name has no spaces';
  if (existing.includes(k)) return `“${k}” is already there`;
  return null;
}

/** Where the editor goes after a fork: the same file in the new drive. */
export function forkedUrl(newDrive: string | { url?: string } | null | undefined, openPath: string | null): string | null {
  const raw = typeof newDrive === 'string' ? newDrive : newDrive?.url;
  if (!raw) return null;
  const base = raw.replace(/\/?$/, '/');
  const path = openPath && openPath !== '/' ? openPath.replace(/^\/+/, '') : '';
  return base + path.split('/').map(encodeURIComponent).join('/');
}

// --- The preview beside the editor (the classic editor's two panes) ---

// Files the browser shows as they are: previewing one shows that file. Any other file (a script, a
// stylesheet, data) is shown through the page it belongs to.
const SHOWN_AS_IS = /\.(html?|md|markdown|txt|svg|png|jpe?g|gif|webp|avif|pdf|mp4|webm|mp3)$/i;

const fileUrl = (origin: string, path: string) =>
  origin.replace(/\/$/, '') + path.split('/').map(encodeURIComponent).join('/');

/**
 * Where Preview Beside points the pane: the open file when the browser shows it as it is, else the
 * page already open beside the editor when it's on this drive, else the drive's home page.
 */
export function previewUrl(origin: string, openPath: string | null, paneUrl?: string | null): string {
  if (openPath && openPath !== '/' && SHOWN_AS_IS.test(openPath)) return fileUrl(origin, openPath);
  if (paneUrl && paneUrl.startsWith(origin)) return paneUrl;
  return origin;
}

/**
 * The files of this drive that could be the page at `url`, best first, so the editor can open the
 * source of a page the preview went to. [] for a page on another drive.
 */
export function pageFileCandidates(origin: string, url: string): string[] {
  if (!url || !url.startsWith(origin)) return [];
  let path: string;
  try {
    path = decodeURIComponent(new URL(url).pathname || '/');
  } catch {
    return [];
  }
  if (path.endsWith('/')) return ['index.html', 'index.htm', 'index.md'].map((f) => path + f);
  if (/\.[^/]+$/.test(path)) return [path];
  return [path, path + '.html', path + '/index.html'];
}

// The VS Code setting that opens Preview Beside as the editor opens (on unless the user turns it
// off), and whether to: never when a page is already attached (the editor was opened beside it).
export const PREVIEW_ON_OPEN = 'nomad.preview.openOnStart';

export function previewOnOpen(setting: unknown, hasPane: boolean): boolean {
  return setting !== false && !hasPane;
}
