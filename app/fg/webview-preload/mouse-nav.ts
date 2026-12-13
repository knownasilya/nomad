import { pageOwnsNavButton } from '../../lib/mouse-nav';

// The mouse's back and forward buttons don't go back or forward while the page holds the pointer
// or is fullscreen (a game uses them): see app/lib/mouse-nav.ts. The page's own listeners still see
// the events; only the browser's default action is stopped.
export function setupMouseNav() {
  window.addEventListener(
    'mouseup',
    (e) => {
      const hold = { pointerLocked: !!document.pointerLockElement, fullscreen: !!document.fullscreenElement };
      if (pageOwnsNavButton(e.button, hold)) e.preventDefault();
    },
    true
  );
}
