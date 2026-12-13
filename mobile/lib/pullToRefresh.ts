// Pull down to reload a page, as in a phone's browser.
//
// The page's own WebView can't tell us when a pull down at its top isn't taken by the page, and
// react-native-webview's pullToRefreshEnabled is iOS only, so PULL_REFRESH_JS watches the touches
// in the page and posts how far the finger has pulled ({ type: 'pull', y, end }). The app draws the
// circle (components/PullIndicator.tsx) and reloads the tab when a pull is let go past the line.
//
// A pull only counts when the page would let the browser have it, the rules Chrome follows:
// - the page is at its top, and every box under the finger that scrolls is at its top too;
// - nothing under the finger keeps its own overscroll (overscroll-behavior other than auto, on the
//   page or on a box that scrolls) or takes touches itself (touch-action without pan-y, a touch
//   handler that calls preventDefault: maps, canvases, games, a page's own pull to refresh);
// - one finger, mostly down, not in a text field, and not zoomed in away from the top.
// The listeners are passive, so they never hold up the page's scrolling.

// Finger travel (dp) a pull needs before letting go reloads. 110 reloaded too easily: a short drag
// down at the top of a page, meant as a scroll, set it off.
export const PULL_TRIGGER = 170
// How far down the circle can go, and where it waits while the page reloads (dp).
export const PULL_MAX_OFFSET = 120
export const PULL_REST_OFFSET = 64
// The circle stays at least this long once a reload starts, so it doesn't flash (ms).
export const PULL_MIN_SPIN = 600
// And at most this long, if the page never says it finished (ms).
export const PULL_MAX_SPIN = 10000

export interface PullMessage {
  y: number // finger travel down from where it touched, in dp (0 when it went back up)
  end: boolean // the finger lifted, or the page took the gesture (then y is 0)
}

// A pull message from a page, checked: the page can post anything.
export function parsePullMessage (msg: unknown): PullMessage | null {
  if (!msg || typeof msg !== 'object') return null
  const m = msg as { type?: unknown; y?: unknown; end?: unknown }
  if (m.type !== 'pull') return null
  const y = typeof m.y === 'number' && Number.isFinite(m.y) ? Math.min(Math.max(m.y, 0), 4000) : 0
  return { y, end: m.end === true }
}

// Where the circle sits for a pull: it follows the finger, slower the further it goes.
export function pullOffset (y: number): number {
  if (!(y > 0)) return 0
  return PULL_MAX_OFFSET * (1 - Math.exp(-y / 220))
}

// 0 to 1, how close the pull is to reloading.
export function pullProgress (y: number): number {
  if (!(y > 0)) return 0
  return Math.min(1, y / PULL_TRIGGER)
}

export function shouldRefresh (y: number): boolean {
  return y >= PULL_TRIGGER
}

// The script in every web page and drive page (injectedJavaScript). A string, not a function's
// source: Hermes keeps none. No regex escapes either, since this is a template string.
export const PULL_REFRESH_JS = `(function(){
  try {
    if (window.__nomadPull) return; window.__nomadPull = true;
    var SLOP = 10;
    var g = null, frame = 0;
    function post(m){ try { window.ReactNativeWebView.postMessage(JSON.stringify(m)); } catch(e){} }
    function pageTop(){
      var se = document.scrollingElement || document.documentElement;
      return Math.max(window.scrollY || window.pageYOffset || 0, se ? se.scrollTop : 0);
    }
    function keepsOverscroll(el){
      if (!el) return false;
      var v = getComputedStyle(el).overscrollBehaviorY;
      return !!v && v !== 'auto';
    }
    function scrolls(cs, el){
      var oy = cs.overflowY;
      return (oy === 'auto' || oy === 'scroll' || oy === 'overlay') && el.scrollHeight > el.clientHeight + 1;
    }
    function typing(el){
      for (; el && el.nodeType === 1; el = el.parentElement) {
        var tag = el.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable) return true;
      }
      return false;
    }
    // Would something under the finger take a pull down?
    function taken(el){
      var root = document.documentElement, body = document.body;
      for (; el && el.nodeType === 1; el = el.parentElement) {
        var cs = getComputedStyle(el);
        var ta = cs.touchAction || 'auto';
        if (ta !== 'auto' && ta !== 'manipulation' && ta.indexOf('pan-y') < 0 && ta.indexOf('pan-down') < 0) return true;
        if (el !== root && el !== body && scrolls(cs, el)) {
          if (el.scrollTop > 0) return true;
          if (keepsOverscroll(el)) return true;
        }
      }
      return keepsOverscroll(root) || keepsOverscroll(body);
    }
    function send(){
      frame = 0;
      if (g && g.state === 'pull') post({ type: 'pull', y: g.y, end: false });
    }
    function drop(){
      if (g && g.state === 'pull') { if (frame) { cancelAnimationFrame(frame); frame = 0; } post({ type: 'pull', y: 0, end: true }); }
      if (g) g.state = 'off';
    }
    window.addEventListener('touchstart', function(e){
      if (g && g.state === 'pull') drop();
      g = null;
      if (e.touches.length !== 1 || e.defaultPrevented) return;
      if (pageTop() > 0) return;
      var vv = window.visualViewport;
      if (vv && vv.offsetTop > 0.5) return;
      var el = e.target && e.target.nodeType === 1 ? e.target : (e.target && e.target.parentElement);
      if (typing(el) || taken(el)) return;
      var t = e.touches[0];
      g = { x: t.clientX, y0: t.clientY, scale: vv ? vv.scale : 1, state: 'wait', y: 0 };
    }, { passive: true });
    window.addEventListener('touchmove', function(e){
      if (!g || g.state === 'off') return;
      if (e.touches.length !== 1 || e.defaultPrevented || pageTop() > 0) { drop(); return; }
      var t = e.touches[0];
      var dx = (t.clientX - g.x) * g.scale, dy = (t.clientY - g.y0) * g.scale;
      if (g.state === 'wait') {
        if (Math.abs(dx) < SLOP && Math.abs(dy) < SLOP) return;
        if (dy <= 0 || Math.abs(dx) * 1.2 > dy) { g.state = 'off'; return; }
        var sel = window.getSelection && window.getSelection();
        if (sel && !sel.isCollapsed && String(sel).length) { g.state = 'off'; return; }
        g.state = 'pull';
      }
      g.y = Math.max(0, dy);
      if (!frame) frame = requestAnimationFrame(send);
    }, { passive: true });
    window.addEventListener('touchend', function(e){
      if (!g || g.state !== 'pull') { g = null; return; }
      if (frame) { cancelAnimationFrame(frame); frame = 0; }
      post({ type: 'pull', y: e.defaultPrevented ? 0 : g.y, end: true });
      g = null;
    }, { passive: true });
    window.addEventListener('touchcancel', function(){ drop(); g = null; }, { passive: true });
  } catch(e){}
})(); true;`

// A list screen's pull to refresh (components/PullRefresh.tsx): runs `run`, and settles once it
// has, but not before `min` (so the circle doesn't flash) and not after `max` (a load that never
// answers doesn't keep it spinning). Never rejects.
export function settleRefresh (run: () => unknown, min = PULL_MIN_SPIN, max = PULL_MAX_SPIN): Promise<void> {
  const started = Date.now()
  const work = Promise.resolve().then(run).then(() => {}, () => {})
  const cap = new Promise<void>((resolve) => setTimeout(resolve, max))
  return Promise.race([work, cap]).then(() => new Promise<void>((resolve) => {
    setTimeout(resolve, Math.max(0, min - (Date.now() - started)))
  }))
}
