// What a download's size and the window's progress bar show.
//
// A server can send a file compressed (Content-Encoding: gzip, as Google's download servers do
// for Android Studio). Chromium then saves the file as it was before compressing it, so the
// Content-Length doesn't say how big that will be, and Electron answers 0 for the total until
// the download is done. These rules keep that 0 from showing as "Infinity%" or "0 B".

export interface DownloadSize {
  state: string;
  receivedBytes: number;
  totalBytes: number;
}

/** The download's size, with the total filled in from what arrived once it's done. */
export function sizeOf(d: DownloadSize): DownloadSize {
  const receivedBytes = d.receivedBytes || 0;
  let totalBytes = d.totalBytes || 0;
  if (d.state === 'completed' && totalBytes < receivedBytes)
    totalBytes = receivedBytes;
  return { state: d.state, receivedBytes, totalBytes };
}

/**
 * The value for BrowserWindow.setProgressBar over the downloads still running: -1 for none, a
 * fraction when every total is known, else 2 (indeterminate on Windows, a full bar elsewhere).
 */
export function progressBarValue(active: DownloadSize[]): number {
  if (!active.length) return -1;
  let received = 0;
  let total = 0;
  for (const d of active) {
    if (!d.totalBytes) return 2;
    received += d.receivedBytes || 0;
    total += d.totalBytes;
  }
  return Math.min(1, received / total);
}
