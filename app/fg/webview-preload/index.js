// First, before any module that touches localStorage as it loads (pdf-viewer-guard.ts).
import { IN_PDF_VIEWER } from './pdf-viewer-guard';
import { ipcRenderer } from 'electron';
import { setup as setupWebAPIs } from '../../bg/web-apis/fg';
import { setupModelContext } from './model-context';
import { setupHighlights } from './highlights';
import { setupMods } from './mods';
import { setupPageControl } from './page-control';
import { setupTerminalKey } from './terminal-key';
import { setupMouseNav } from './mouse-nav';
import { setupSwipeNav } from './swipe-nav';
import { setupPhoneRemote } from './phone-remote';
import { setupPasswords } from './passwords';
import { setupPasskeys } from './passkeys';
import { setupNotifications } from './notifications';
import { setup as setupPrompt } from './prompt';
import { setup as setupExecuteJavascript } from './execute-javascript';
import setupExitFullScreenHackfix from './exit-full-screen-hackfix';
// import readableStreamAsyncIteratorPolyfill from './readable-stream-async-iterator-polyfill'
import windowOpenCloseHackfix from './window-open-close-hackfix';
import resizeHackfix from './resize-hackfix';

// Nothing in Chromium's PDF viewer: its frames are the browser's own, not the page's.
if (!IN_PDF_VIEWER) {
  // HACKS
  setupExitFullScreenHackfix();
  // readableStreamAsyncIteratorPolyfill()
  windowOpenCloseHackfix();
  resizeHackfix();

  // First, so a Mod's styles are in before the page paints.
  setupMods();
  setupWebAPIs();
  setupModelContext();
  setupHighlights();
  setupPageControl();
  setupTerminalKey();
  setupMouseNav();
  setupSwipeNav();
  setupPhoneRemote();
  setupPasswords();
  setupPasskeys();
  setupNotifications();
  setupPrompt();
  setupExecuteJavascript();

  window.addEventListener('focus', (e) => {
    // track focus
    ipcRenderer.send('NOMAD_WC_FOCUSED');
  });
}
