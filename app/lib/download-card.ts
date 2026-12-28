// What the shell window shows of the downloads while the user stays on their page: the card above
// the Space switcher in the tab sidebar, and the download button left of the AI button when the
// sidebar isn't showing (fg/shell-window/download-card.js, navbar.js). bg/ui/downloads.ts keeps the
// list; these rules only read it.

export interface DownloadView {
  id: string;
  name?: string;
  url?: string;
  state: string; // 'progressing' | 'completed' | 'cancelled' | 'interrupted'
  isPaused?: boolean;
  receivedBytes?: number;
  totalBytes?: number; // 0 while the size isn't known
  downloadSpeed?: number; // bytes a second
  startTime?: number; // seconds since the epoch
  dismissed?: boolean;
  // Saved straight into Assets ("Save Link to Assets"): there's no file of its own to open.
  toAssets?: boolean;
  asset?: { state: 'adding' | 'added' | 'failed'; id?: string; error?: string; spaceName?: string | null } | null;
  folder?: string; // the folder it was saved in, '~' for home ('' when it went straight to Assets)
}

/** How many downloads the card lists before it says "N more". */
export const CARD_MAX = 3;

/**
 * Whether the user should see `d` on the card or the button: it has a name (the user picked where
 * to save it; before that the save prompt is still open, and a prompt the user cancelled leaves a
 * download with none) and they haven't dismissed it.
 */
export function isShown(d: DownloadView): boolean {
  return !!d && !!d.name && !d.dismissed;
}

/** The card's downloads, newest first, and how many more are left off. */
export function cardDownloads(
  list: DownloadView[],
  max = CARD_MAX
): { shown: DownloadView[]; more: number } {
  const all = (list || [])
    .filter(isShown)
    .sort((a, b) => (b.startTime || 0) - (a.startTime || 0));
  return { shown: all.slice(0, max), more: Math.max(0, all.length - max) };
}

/** A size as people read it: 0 B, 512 B, 12 KB, 3.4 MB, 1.2 GB. */
export function formatBytes(n: number): string {
  n = Math.max(0, Number(n) || 0);
  if (n < 1024) return `${Math.round(n)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 10 ? Math.round(v) : Math.round(v * 10) / 10} ${units[i]}`;
}

/** "1.4 / 40 MB" (one unit when both share it, to fit a narrow sidebar), else "900 KB / 2 MB". */
export function sizePair(received: number, total: number): string {
  const a = formatBytes(received);
  const b = formatBytes(total);
  const unitA = a.split(' ')[1];
  return unitA === b.split(' ')[1] ? `${a.split(' ')[0]} / ${b}` : `${a} / ${b}`;
}

/** 0 to 1 while running with a known size, else null (a bar that moves without an end). */
export function fractionOf(d: DownloadView): number | null {
  if (d.state === 'completed') return 1;
  if (!d.totalBytes) return null;
  return Math.min(1, Math.max(0, (d.receivedBytes || 0) / d.totalBytes));
}

/** The line under a download's name. */
export function statusLine(d: DownloadView): string {
  const asset = d.asset;
  if (asset?.state === 'adding') return 'Adding to Assets…';
  if (asset?.state === 'added') return d.toAssets ? 'Saved to Assets' : 'Added to Assets';
  if (asset?.state === 'failed') return asset.error || 'Couldn’t add it to Assets';
  const received = d.receivedBytes || 0;
  if (d.state === 'progressing') {
    const sizes = d.totalBytes ? sizePair(received, d.totalBytes) : formatBytes(received);
    if (d.isPaused) return `Paused · ${sizes}`;
    const speed = d.downloadSpeed ? ` · ${formatBytes(d.downloadSpeed)}/s` : '';
    return sizes + speed;
  }
  if (d.state === 'completed') return `Done · ${formatBytes(d.totalBytes || received)}`;
  if (d.state === 'cancelled') return 'Cancelled';
  return 'Failed';
}

export type DownloadAction = 'open' | 'folder' | 'assets' | 'openAsset' | 'downloads';

/**
 * What a click on the download does (`main`), and the buttons beside it. A finished file opens; its
 * folder button shows it in Finder or the file manager; Add to Assets copies it into the Space's
 * Assets. One saved straight to Assets opens there instead. Anything else (still running, failed)
 * opens the Downloads page, which can pause, resume and cancel.
 */
export function actionsOf(d: DownloadView): { main: DownloadAction; buttons: DownloadAction[] } {
  const added = d.asset?.state === 'added' && d.asset.id;
  if (d.toAssets && added) return { main: 'openAsset', buttons: [] };
  if (d.state !== 'completed' || d.toAssets) return { main: 'downloads', buttons: [] };
  const buttons: DownloadAction[] = ['folder'];
  if (!d.asset || d.asset.state === 'failed') buttons.push('assets');
  return { main: 'open', buttons };
}

/** The tooltip for `d`'s main click. */
export function mainTitle(d: DownloadView): string {
  const { main } = actionsOf(d);
  if (main === 'open') return `Open ${d.name}`;
  if (main === 'openAsset') return `Open ${d.name} in Assets`;
  return 'Show in Downloads';
}

/**
 * The navbar's download button: shown while a download runs or one the user hasn't seen finished,
 * with how far the running ones are (null when a size isn't known) and its tooltip.
 */
export function navButton(list: DownloadView[]): {
  show: boolean;
  running: number;
  fraction: number | null;
  failed: boolean;
  title: string;
} {
  const shown = (list || []).filter(isShown);
  const running = shown.filter((d) => d.state === 'progressing');
  let fraction: number | null = null;
  if (running.length && running.every((d) => d.totalBytes)) {
    const got = running.reduce((n, d) => n + (d.receivedBytes || 0), 0);
    const total = running.reduce((n, d) => n + (d.totalBytes || 0), 0);
    fraction = Math.min(1, got / total);
  }
  const failed =
    !running.length && shown.some((d) => d.state === 'interrupted' || d.asset?.state === 'failed');
  let title = 'Downloads';
  if (running.length === 1) title = `Downloading ${running[0].name}`;
  else if (running.length > 1) title = `Downloading ${running.length} files`;
  else if (shown.length === 1) title = `${shown[0].name}: ${statusLine(shown[0])}`;
  else if (shown.length > 1) title = `${shown.length} downloads`;
  return { show: shown.length > 0, running: running.length, fraction, failed, title };
}

/** The ids the navbar's button marks seen when it opens the Downloads page: every finished one. */
export function seenOnOpen(list: DownloadView[]): string[] {
  return (list || [])
    .filter((d) => isShown(d) && d.state !== 'progressing' && d.asset?.state !== 'adding')
    .map((d) => d.id);
}

/** `list` with `d` put in by id (an update or a new download), newest first. */
export function patchList(list: DownloadView[], d: DownloadView): DownloadView[] {
  if (!d?.id) return list || [];
  const out = (list || []).slice();
  const i = out.findIndex((x) => x.id === d.id);
  if (i === -1) out.unshift(d);
  else out[i] = { ...out[i], ...d };
  return out;
}

/**
 * Whether the page menu offers "Save … to Assets" for `url`: a file Nomad can download itself
 * (http, https, hyper, or a data: URL). A blob: URL only lives in its page, and nomad:// and
 * file:// are already on this computer.
 */
export function canSaveToAssets(url: string): boolean {
  return /^(https?|hyper|data):/i.test(String(url || ''));
}
