// The mouse's back and forward buttons (MouseEvent.button 3 and 4). Blink goes back or forward on
// their mouseup unless the page calls preventDefault() on it, and many games don't: in GeForce NOW
// the back button worked in the game and also went back in the tab's history, which took the page
// out of the game and its fullscreen (#307). While a page holds the pointer (pointer lock) or has an
// element fullscreen, the buttons are the page's alone; it still gets every event.

export const BACK_BUTTON = 3;
export const FORWARD_BUTTON = 4;

export interface PageHold {
  pointerLocked: boolean;
  fullscreen: boolean;
}

/** Should this button's mouseup keep its default (going back or forward) from running? */
export function pageOwnsNavButton(button: number, hold: PageHold): boolean {
  if (button !== BACK_BUTTON && button !== FORWARD_BUTTON) return false;
  return hold.pointerLocked || hold.fullscreen;
}
