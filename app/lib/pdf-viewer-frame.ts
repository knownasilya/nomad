// Chromium's PDF viewer is a page of frames inside the tab: the PDF's own document embeds the
// viewer (a chrome-extension:// frame, Electron's only extension), and the viewer embeds the frame
// the pages are drawn in, which has the PDF's URL. Tabs run the webview preload in every frame
// (nodeIntegrationInSubFrames), so it runs in those two as well. Nomad has nothing to add there, and
// touching localStorage in the pages' frame as it starts (util-deprecate does, as readable-stream
// loads) leaves that frame empty: the viewer showed its toolbar and no pages.

/** What a frame knows about itself as its preload starts (its `location`). */
export interface FrameLocation {
  protocol: string;
  /** The origins of the frame's parents, nearest first (Chromium's `location.ancestorOrigins`). */
  ancestorOrigins?: ArrayLike<string> | null;
}

/** The frame is the PDF viewer or a frame the viewer embeds. */
export function isPdfViewerFrame(loc: FrameLocation): boolean {
  if (loc.protocol === 'chrome-extension:') return true;
  const parent = loc.ancestorOrigins?.[0];
  return typeof parent === 'string' && parent.startsWith('chrome-extension://');
}
