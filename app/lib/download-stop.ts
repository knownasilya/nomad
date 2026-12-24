// What the top bar's Stop button stops when a download is running.
//
// A link to a file the browser doesn't show starts a download, and the tab's own load ends at
// once, so its Stop button turned back into Reload while the file kept coming. The tab a download
// came from keeps Stop until it ends, and so does the Downloads page, where a new download takes
// the user: Stop there ends every download still running.

export const DOWNLOADS_PAGE = 'nomad://library/downloads';

export interface RunningDownload {
  id: string;
  /** The file's name, as far as it's known yet */
  name: string;
  /** The webContents id of the page that started it, or null */
  sourceId: number | null;
}

export interface DownloadStop {
  ids: string[];
  /** The button's tooltip */
  title: string;
}

export function isDownloadsPage(url: string): boolean {
  return typeof url === 'string' && url.startsWith(DOWNLOADS_PAGE);
}

/** The running downloads the Stop button of the page `pageId` at `url` ends, or null for none. */
export function downloadsToStop(
  running: RunningDownload[],
  pageId: number,
  url: string
): DownloadStop | null {
  const mine = isDownloadsPage(url) ? running : running.filter((d) => d.sourceId === pageId);
  if (!mine.length) return null;
  const title =
    mine.length === 1
      ? mine[0].name
        ? `Stop downloading ${mine[0].name}`
        : 'Stop downloading'
      : `Stop ${mine.length} downloads`;
  return { ids: mine.map((d) => d.id), title };
}
