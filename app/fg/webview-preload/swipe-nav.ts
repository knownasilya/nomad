import { ipcRenderer } from 'electron';
import {
  GESTURE_GAP_MS,
  type SwipeDir,
  dirOf,
  endSwipe,
  newSwipe,
  stepSwipe,
  swipeProgress
} from '../../lib/swipe-nav';

// Two-finger swipe on a touchpad goes back or forward (rules in app/lib/swipe-nav.ts). An arrow in
// a circle slides in from the side while the fingers move, and fills once letting go would go.
// bg answers whether the tab can go each way and does the going (tabs/manager.ts), so the page
// never learns either. The arrow is in a closed shadow root.
export function setupSwipeNav() {
  if (window.top !== window) return;
  let state = newSwipe();
  let can = { back: false, forward: false };
  let endTimer: ReturnType<typeof setTimeout> | null = null;
  let host: HTMLElement | null = null;
  let circle: HTMLElement | null = null;

  const ask = () => {
    ipcRenderer
      .invoke('nomad-swipe-nav:can')
      .then((res) => {
        can = { back: !!res?.back, forward: !!res?.forward };
      })
      .catch(() => {});
  };

  // Something under the pointer that scrolls toward that side (back: content to the left).
  const scrolls = (target: EventTarget | null, dir: SwipeDir) => {
    let el = target instanceof Element ? target : null;
    for (; el; el = el.parentElement) {
      const cs = getComputedStyle(el);
      const root = el === document.scrollingElement || el === document.documentElement || el === document.body;
      const ox = cs.overflowX;
      const scrollable = root ? ox !== 'hidden' && ox !== 'clip' : ox === 'auto' || ox === 'scroll' || ox === 'overlay';
      if (scrollable && el.scrollWidth > el.clientWidth + 1) {
        if (dir === 'back' ? el.scrollLeft > 0 : el.scrollLeft + el.clientWidth < el.scrollWidth - 1) return true;
      }
      if (cs.overscrollBehaviorX && cs.overscrollBehaviorX !== 'auto') return true;
    }
    const se = document.scrollingElement;
    if (se && se.scrollWidth > se.clientWidth + 1) {
      if (dir === 'back' ? window.scrollX > 0 : window.scrollX + se.clientWidth < se.scrollWidth - 1) return true;
    }
    return false;
  };

  const draw = () => {
    const dir = state.phase === 'swipe' ? dirOf(state.total) : null;
    if (!dir) {
      if (circle) circle.style.opacity = '0';
      return;
    }
    if (!host) {
      host = document.createElement('div');
      host.style.cssText = 'all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483647';
      const root = host.attachShadow({ mode: 'closed' });
      root.innerHTML = `<style>
        .c{position:fixed;top:50%;width:44px;height:44px;margin-top:-22px;border-radius:50%;
          display:flex;align-items:center;justify-content:center;opacity:0;
          background:#fff;color:#444;box-shadow:0 1px 6px rgba(0,0,0,.3);transition:opacity .12s, background .12s}
        .c.ready{background:#2864dc;color:#fff}
        @media (prefers-color-scheme: dark){.c{background:#333;color:#ddd}}
        svg{width:20px;height:20px}
      </style><div class="c"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"
        stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7"/></svg></div>`;
      circle = root.querySelector('.c');
    }
    if (!host.isConnected) document.documentElement.appendChild(host);
    const p = swipeProgress(state.total);
    const c = circle!;
    const x = -44 + p * 70;
    c.style.left = dir === 'back' ? `${x}px` : '';
    c.style.right = dir === 'forward' ? `${x}px` : '';
    c.style.transform = dir === 'forward' ? 'scaleX(-1)' : '';
    c.style.opacity = String(Math.min(1, p * 1.5));
    c.classList.toggle('ready', p >= 1);
  };

  const end = () => {
    endTimer = null;
    const go = endSwipe(state);
    state = { ...state, phase: 'done', total: 0 };
    draw();
    if (go) ipcRenderer.send('nomad-swipe-nav:go', go);
  };

  window.addEventListener(
    'wheel',
    (e) => {
      const at = e.timeStamp;
      if (at - state.last > GESTURE_GAP_MS) ask();
      state = stepSwipe(
        state,
        {
          deltaX: e.deltaX,
          deltaY: e.deltaY,
          deltaMode: e.deltaMode,
          shiftKey: e.shiftKey,
          ctrlKey: e.ctrlKey,
          defaultPrevented: e.defaultPrevented
        },
        at,
        { scrolls: (dir) => scrolls(e.target, dir), can }
      );
      if (state.phase !== 'swipe') {
        if (circle) draw();
        return;
      }
      draw();
      if (endTimer) clearTimeout(endTimer);
      endTimer = setTimeout(end, GESTURE_GAP_MS);
    },
    { passive: true }
  );
}
