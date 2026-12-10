// Opening the drive terminal (nomad://webterm): which key opens it, where it starts, and its URL.
// Used by the webview preload (~ on a drive page, webview-preload/terminal-key.js), nomad://explorer
// (~ and "Open in Terminal"), the bg side that opens the pane (bg/ui/terminal.ts) and the editor.
// Tests: tests/unit/terminal-open.test.js.

export const TERMINAL_URL = 'nomad://webterm/';

export interface TerminalKeyEvent {
  key: string;
  code?: string;
  shiftKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  repeat?: boolean;
  isComposing?: boolean;
}

// ~ with no other modifier. On a layout where Shift+` is a dead key (US International, ABC –
// Extended on a Mac), the keydown says 'Dead', so the key's place (Backquote) decides it.
export function isTerminalKey(e: TerminalKeyEvent): boolean {
  if (!e || e.ctrlKey || e.metaKey || e.altKey || e.repeat || e.isComposing) return false;
  if (e.key === '~') return true;
  return e.key === 'Dead' && e.code === 'Backquote' && !!e.shiftKey;
}

// A hyper:// address the terminal can start in, without its query or hash; null for anything else.
export function terminalPlace(url: unknown): string | null {
  if (typeof url !== 'string' || !url.startsWith('hyper://')) return null;
  try {
    const u = new URL(url);
    if (!u.host) return null;
    return `hyper://${u.host}${u.pathname || '/'}`;
  } catch {
    return null;
  }
}

// The terminal's address, starting in `at` when it is a hyper:// place.
export function terminalUrl(at?: string | null): string {
  const place = terminalPlace(at);
  return place ? `${TERMINAL_URL}?cwd=${encodeURIComponent(place)}` : TERMINAL_URL;
}

// ~ opens the terminal only on a page of a drive the user can edit (elsewhere it is a key the
// page may want). A Space's own drive (hyper://private/, or its Root Drive by key) is always
// theirs, even where the drive's info doesn't say it is writable.
export function keyOpensTerminalOn({
  url,
  writable,
  isOwnRoot,
}: {
  url: unknown;
  writable?: boolean;
  isOwnRoot?: boolean;
}): boolean {
  const place = terminalPlace(url);
  if (!place) return false;
  if (new URL(place).host === 'private') return true;
  return !!(writable || isOwnRoot);
}

// The key went to a field the user types in (an input, a text area, an editable element or a
// textbox role), from the event's composedPath(): ~ is then a character, not a shortcut.
export function typingIn(path: ArrayLike<any>): boolean {
  for (const el of Array.from(path || [])) {
    if (!el || el.nodeType !== 1) continue;
    if (el.isContentEditable) return true;
    const tag = el.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    const role = el.getAttribute && el.getAttribute('role');
    if (role === 'textbox' || role === 'searchbox' || role === 'combobox') return true;
  }
  return false;
}
