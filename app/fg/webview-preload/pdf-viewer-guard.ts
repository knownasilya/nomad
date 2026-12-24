import { isPdfViewerFrame } from '../../lib/pdf-viewer-frame';

// Imported first by index.js, so it runs before any other module of the preload loads.
// In Chromium's PDF viewer (app/lib/pdf-viewer-frame.ts) the preload sets nothing up, and a module
// that reads localStorage as it loads finds none: localStorage is hidden in this isolated world only,
// so the viewer and the page keep theirs.

export const IN_PDF_VIEWER = isPdfViewerFrame(window.location);

if (IN_PDF_VIEWER) {
  try {
    Object.defineProperty(window, 'localStorage', { value: null, configurable: true });
  } catch {}
}
