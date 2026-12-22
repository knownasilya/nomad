// Force Close Tab (the tab's right-click menu, File menu): the tab goes, whatever its pages do.
// The pages aren't asked first (no beforeunload, so no "Leave this site?"), and no step that
// throws keeps the tab open: each step runs on its own and a failure is only logged.

type Warn = (msg: string, err: unknown) => void;

/** A step's name and what it does. */
export type Step = [name: string, run: () => unknown];

/** Run every step, even after one throws. Returns the names of the ones that threw. */
export function runAll(steps: Step[], warn: Warn = console.warn): string[] {
  const failed: string[] = [];
  for (const [name, run] of steps) {
    try {
      run();
    } catch (err) {
      failed.push(name);
      warn(`force close: ${name} failed`, err);
    }
  }
  return failed;
}

interface ClosableContents {
  isDestroyed(): boolean;
  destroy(): void;
}

interface ClosableWindow {
  isDestroyed(): boolean;
  removeBrowserView(view: unknown): void;
}

/** The parts of a Pane that a force close touches. */
export interface ClosablePane {
  destroy(): void;
  browserWindow?: ClosableWindow | null;
  browserView?: { webContents?: ClosableContents } | null;
}

/**
 * End one pane's page now. Its own destroy() runs first (history, live reload, fullscreen); then,
 * whatever that got to, the view comes off the window and the page's webContents is destroyed,
 * which ends the page without running its unload handlers. destroy() waits for a page in
 * fullscreen to leave it before doing this, so a force close doesn't wait for that either.
 */
export function forceDestroyPane(pane: ClosablePane, warn: Warn = console.warn): string[] {
  return runAll(
    [
      ['pane.destroy', () => pane.destroy()],
      [
        'removeBrowserView',
        () => {
          const win = pane.browserWindow;
          if (win && !win.isDestroyed() && pane.browserView) win.removeBrowserView(pane.browserView);
        },
      ],
      [
        'webContents.destroy',
        () => {
          const wc = pane.browserView?.webContents;
          if (wc && !wc.isDestroyed()) wc.destroy();
        },
      ],
    ],
    warn
  );
}
