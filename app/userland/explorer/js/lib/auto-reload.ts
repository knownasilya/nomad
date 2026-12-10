// Auto-reload for the Explorer's side panel (Settings → "Reload the side panel when the file
// changes"). When it's on, the Explorer watches the one file the side panel shows (the selected
// file, or the file that's open when nothing is selected) and refreshes the panel when that file
// changes on the drive: another tab, the editor, the AI, a Job, or another writer of the drive.
//
// Folder listings already reload on their own (main.js `watchStream`); this covers files.

/** localStorage key (through config.js `getGlobalSavedConfig`): '1' is on. Off by default. */
export const AUTO_RELOAD_SETTING = 'auto-reload-preview';

/** How long to wait after a change for more of them, so a burst of writes reloads once. */
export const RELOAD_DELAY_MS = 300;

interface Stat {
  isFile(): boolean;
  isDirectory(): boolean;
}

/** What the side panel shows: an item of the listing, or the open location. */
export interface PreviewItem {
  realPath?: string;
  stat?: Stat;
  drive?: { url?: string } | null;
}

export interface WatchTarget {
  driveUrl: string;
  path: string;
  /** Same key, same file: following it again changes nothing. */
  key: string;
}

/** The file the side panel shows, or null when it shows no one file. */
export function previewTarget(
  selection: PreviewItem[] | undefined,
  location: PreviewItem | undefined,
): WatchTarget | null {
  const sel = selection || [];
  if (sel.length > 1) return null; // "N items selected": nothing to reload
  const item = sel.length === 1 ? sel[0] : location;
  if (!item || !item.stat || !item.stat.isFile()) return null;
  const driveUrl = item.drive && item.drive.url;
  const path = item.realPath;
  if (!driveUrl || !path) return null;
  if (path.endsWith('.view')) return null; // a query: its results are folders' files, not this one
  return { driveUrl, path, key: driveUrl.replace(/\/+$/, '') + path };
}

/** The bit of `nomad.fs.drive(url).watch(path)` this needs. */
export interface ChangeStream {
  addEventListener(type: string, cb: (...args: any[]) => void): void;
  close(): void;
}

export type WatchFn = (driveUrl: string, path: string) => ChangeStream;

/**
 * Keeps one watch open on the file the side panel shows. Call `follow()` after every render with
 * the current target (or null to stop); it reopens the watch only when the file changes.
 */
export class PreviewWatcher {
  private current: WatchTarget | null = null;
  private stream: ChangeStream | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private watch: WatchFn,
    private onChange: (target: WatchTarget) => void,
    private delayMs: number = RELOAD_DELAY_MS,
  ) {}

  get following(): WatchTarget | null {
    return this.current;
  }

  follow(target: WatchTarget | null): void {
    if ((target && target.key) === (this.current && this.current.key)) return;
    this.close();
    if (!target) return;
    this.current = target;
    let stream: ChangeStream;
    try {
      stream = this.watch(target.driveUrl, target.path);
    } catch {
      return; // can't watch this drive (gone, no permission): the panel just doesn't reload
    }
    this.stream = stream;
    stream.addEventListener('changed', () => this.changed(target));
    stream.addEventListener('error', () => {});
  }

  close(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.stream) {
      try {
        this.stream.close();
      } catch {}
    }
    this.stream = null;
    this.current = null;
  }

  private changed(target: WatchTarget): void {
    if (this.current !== target) return; // a late event from a file we've stopped following
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.current === target) this.onChange(target);
    }, this.delayMs);
  }
}

/** A media file's address with a cache-buster, so a reload fetches its new bytes. */
export function freshUrl(url: string, version: number | undefined): string {
  if (!version) return url;
  return url + (url.includes('?') ? '&' : '?') + 'v=' + version;
}
