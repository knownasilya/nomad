// Asking a page whether it wants to stay before Nomad closes its tab or moves it to another
// Space. Chromium's own check (on navigation, `will-prevent-unload`) can't be run without
// unloading the page, so Nomad dispatches the event itself and must ask the way Chrome does:
//
// - The event is a real BeforeUnloadEvent (`document.createEvent`), not a plain Event. On a
//   plain Event, `returnValue` is the old boolean alias for "not canceled", so a page that
//   writes `e.returnValue = ''` (or `undefined`) to say "nothing to save", as YouTube's watch
//   page does, reads as canceling it, and every YouTube tab asked "Leave this site?" on close.
//   On a BeforeUnloadEvent it is a string, and a handler's returned text counts too.
// - The page wants to stay when a handler called preventDefault() or left a non-empty
//   returnValue.
// - Only a page the user has interacted with may ask (sticky user activation), as in Chrome,
//   so a page can't hold its tab open on a whim.

/** What the page answered, from `BEFORE_UNLOAD_PROBE`. */
export type BeforeUnloadAnswer = {
  active: boolean;
  prevented: boolean;
  returnValue: unknown;
};

/** Run in the page with `executeJavaScript`; resolves to a `BeforeUnloadAnswer`. */
export const BEFORE_UNLOAD_PROBE = `(function () {
  var e = document.createEvent('BeforeUnloadEvent')
  e.initEvent('beforeunload', false, true)
  window.dispatchEvent(e)
  var ua = navigator.userActivation
  return {
    active: ua ? ua.hasBeenActive : true,
    prevented: e.defaultPrevented,
    returnValue: typeof e.returnValue === 'string' ? e.returnValue : ''
  }
})()`;

/** Whether to ask the user "Leave this site?". Anything but a clear answer is a no. */
export function wantsToStay(answer: unknown): boolean {
  if (!answer || typeof answer !== 'object') return false;
  const a = answer as Partial<BeforeUnloadAnswer>;
  if (a.active !== true) return false;
  return a.prevented === true || (typeof a.returnValue === 'string' && a.returnValue !== '');
}
