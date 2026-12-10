import { ipcRenderer } from 'electron';
import { isTerminalKey, typingIn } from '../../lib/terminal-open';

// ~ on a page of a drive the user can edit opens the drive terminal under it, or closes it (as
// Developer → Toggle Terminal, Ctrl+`, does). Not while typing in a field, and only on hyper://
// pages: bg checks that the drive is the user's to edit (bg/ui/terminal.ts `toggleFromKey`).
export function setupTerminalKey() {
  if (location.protocol !== 'hyper:') return;
  window.addEventListener(
    'keydown',
    (e) => {
      if (!isTerminalKey(e)) return;
      if (e.defaultPrevented || typingIn(e.composedPath())) return;
      ipcRenderer.send('nomad-terminal:toggle');
    },
    true
  );
}
