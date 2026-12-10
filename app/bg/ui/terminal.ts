// The drive terminal (nomad://webterm) as a pane of a tab. It opens from Ctrl+` (Developer → Toggle
// Terminal, window-menu.ts), ~ on a page of a drive the user can edit (webview-preload/terminal-key.ts
// → `nomad-terminal:toggle` in tabs/manager.ts), and "Open in Terminal" in a hyper:// page's
// right-click menu (context-menu.ts), nomad://explorer and the editor's files panel (internal
// `nomad.browser.openTerminal`). The pure rules are app/lib/terminal-open.ts.
import type { WebContents } from 'electron';
import * as filesystem from '../filesystem/index';
import { TERMINAL_URL, keyOpensTerminalOn, terminalPlace, terminalUrl } from '../../lib/terminal-open';

interface PaneLike {
  url: string;
  writable?: boolean;
  webContents: WebContents;
  focus(): void;
}

interface TabLike {
  panes: PaneLike[];
  activePane?: PaneLike;
  findPaneByOrigin(url: string): PaneLike | undefined;
  setActivePane(pane: PaneLike): void;
  createPane(opts: { url?: string; setActive?: boolean }): PaneLike;
  removePane(pane: PaneLike): void;
}

export function findTerminal(tab: TabLike): PaneLike | undefined {
  return tab.findPaneByOrigin(TERMINAL_URL);
}

// Open the tab's terminal in `at` (a hyper:// page, file or folder), or bring it forward. An open
// terminal moves there (`cd`); a new one starts there. Without `at` it starts in the page's drive.
export async function openTerminal(tab: TabLike, at?: string | null): Promise<PaneLike> {
  const place = terminalPlace(at);
  const open = findTerminal(tab);
  if (open) {
    tab.setActivePane(open);
    open.focus();
    if (place) {
      await open.webContents
        .executeJavaScript(
          `window.__nomadTerminal ? window.__nomadTerminal.openAt(${JSON.stringify(place)}) : false`
        )
        .catch(() => false);
    }
    return open;
  }
  return tab.createPane({ url: terminalUrl(place), setActive: true });
}

// ~ on a page (webview-preload/terminal-key.ts): open the terminal under a page of a drive the user
// can edit, or close it when it's open. The page's own pane becomes the active one first, so the
// terminal attaches to it and starts in its drive.
export function toggleFromKey(tab: TabLike, pane: PaneLike): boolean {
  const url = String(pane.url || '');
  const ok = keyOpensTerminalOn({
    url,
    writable: pane.writable,
    isOwnRoot: url.startsWith('hyper://') && filesystem.isRootUrl(url),
  });
  if (!ok) return false;
  if (tab.activePane !== pane) tab.setActivePane(pane);
  const open = findTerminal(tab);
  if (open && tab.panes.length > 1) tab.removePane(open);
  else tab.createPane({ url: TERMINAL_URL, setActive: true });
  return true;
}
