// Swipe sideways across a page to go back or forward (#281).
//
// Android's own back gesture comes from the screen's edge (or the back button), and there is no
// forward gesture at all. So SWIPE_NAV_JS watches the touches in the page, like PULL_REFRESH_JS
// (lib/pullToRefresh.ts), and posts how far a sideways swipe has gone ({ type: 'swipe', x, end }).
// The app draws an arrow at the side (components/SwipeIndicator.tsx) and steps the tab when a swipe
// is let go past the line. A finger moving right goes back, left goes forward.
//
// A swipe only counts when the page wouldn't take it:
// - one finger, mostly sideways, not in a text field, no text selected, not zoomed in;
// - nothing under the finger scrolls that way (a carousel, a wide table, the page), keeps its own
//   overscroll (overscroll-behavior-x), or takes touches itself (touch-action without pan-x, a
//   touch handler that calls preventDefault: maps, games, a page's own swipes).
// The listeners are passive. Settings → Browser turns it off (hb:swipe-nav).

import AsyncStorage from '@react-native-async-storage/async-storage'
import { useCallback, useEffect, useState } from 'react'

// Finger travel (dp) a swipe needs before letting go steps the tab.
export const SWIPE_TRIGGER = 120
// How far in from the side the arrow can come (dp).
export const SWIPE_MAX_OFFSET = 72

export type SwipeDir = 'back' | 'forward'

export interface SwipeMessage {
  x: number // finger travel sideways, in dp: above 0 to the right (back)
  end: boolean // the finger lifted, or the page took the gesture (then x is 0)
}

// A swipe message from a page, checked: the page can post anything.
export function parseSwipeMessage (msg: unknown): SwipeMessage | null {
  if (!msg || typeof msg !== 'object') return null
  const m = msg as { type?: unknown; x?: unknown; end?: unknown }
  if (m.type !== 'swipe') return null
  const x = typeof m.x === 'number' && Number.isFinite(m.x) ? Math.min(Math.max(m.x, -4000), 4000) : 0
  return { x, end: m.end === true }
}

export function swipeDir (x: number): SwipeDir | null {
  return x > 0 ? 'back' : x < 0 ? 'forward' : null
}

// 0 to 1, how close the swipe is to stepping.
export function swipeProgress (x: number): number {
  return Math.min(1, Math.abs(x) / SWIPE_TRIGGER)
}

// Where the arrow sits: it follows the finger, slower the further it goes.
export function swipeOffset (x: number): number {
  const a = Math.abs(x)
  return a > 0 ? SWIPE_MAX_OFFSET * (1 - Math.exp(-a / 110)) : 0
}

// Where a swipe let go goes: back, forward, or nowhere (short, or no page that way).
export function swipeTarget (x: number, can: { back: boolean, forward: boolean }): SwipeDir | null {
  const dir = swipeDir(x)
  if (!dir || Math.abs(x) < SWIPE_TRIGGER) return null
  return can[dir] ? dir : null
}

const SWIPE_NAV_KEY = 'hb:swipe-nav'
let swipeOn = true
let loaded = false
const listeners = new Set<(on: boolean) => void>()

export function swipeNavOn (): boolean { return swipeOn }

// The Settings switch, and anything that needs to follow it.
export function useSwipeNavSetting (): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(swipeOn)
  useEffect(() => {
    listeners.add(setOn)
    if (!loaded) {
      loaded = true
      AsyncStorage.getItem(SWIPE_NAV_KEY).then((v) => {
        swipeOn = v !== '0'
        listeners.forEach((fn) => fn(swipeOn))
      }).catch(() => {})
    }
    return () => { listeners.delete(setOn) }
  }, [])
  const set = useCallback((next: boolean) => {
    swipeOn = next
    listeners.forEach((fn) => fn(next))
    AsyncStorage.setItem(SWIPE_NAV_KEY, next ? '1' : '0').catch(() => {})
  }, [])
  return [on, set]
}

// The script in every web page and drive page (injectedJavaScript). A string, not a function's
// source: Hermes keeps none. No regex escapes either, since this is a template string.
export const SWIPE_NAV_JS = `(function(){
  try {
    if (window.__nomadSwipe) return; window.__nomadSwipe = true;
    var SLOP = 12;
    var g = null, frame = 0;
    function post(m){ try { window.ReactNativeWebView.postMessage(JSON.stringify(m)); } catch(e){} }
    function typing(el){
      for (; el && el.nodeType === 1; el = el.parentElement) {
        var tag = el.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable) return true;
      }
      return false;
    }
    // Would something under the finger take a swipe that way (back: finger right, content left)?
    function taken(el, back){
      var root = document.documentElement, body = document.body;
      for (; el && el.nodeType === 1; el = el.parentElement) {
        var cs = getComputedStyle(el);
        var ta = cs.touchAction || 'auto';
        if (ta !== 'auto' && ta !== 'manipulation' && ta.indexOf('pan-x') < 0 && ta.indexOf(back ? 'pan-right' : 'pan-left') < 0) return true;
        var ob = cs.overscrollBehaviorX;
        if (ob && ob !== 'auto') return true;
        if (el !== root && el !== body) {
          var ox = cs.overflowX;
          if ((ox === 'auto' || ox === 'scroll' || ox === 'overlay') && el.scrollWidth > el.clientWidth + 1) {
            if (back ? el.scrollLeft > 0 : el.scrollLeft + el.clientWidth < el.scrollWidth - 1) return true;
          }
        }
      }
      var se = document.scrollingElement || root;
      if (se && se.scrollWidth > se.clientWidth + 1) {
        var sx = window.scrollX || window.pageXOffset || 0;
        if (back ? sx > 0 : sx + se.clientWidth < se.scrollWidth - 1) return true;
      }
      return false;
    }
    function send(){
      frame = 0;
      if (g && g.state === 'swipe') post({ type: 'swipe', x: g.x, end: false });
    }
    function drop(){
      if (g && g.state === 'swipe') { if (frame) { cancelAnimationFrame(frame); frame = 0; } post({ type: 'swipe', x: 0, end: true }); }
      if (g) g.state = 'off';
    }
    window.addEventListener('touchstart', function(e){
      if (g && g.state === 'swipe') drop();
      g = null;
      if (e.touches.length !== 1 || e.defaultPrevented) return;
      var vv = window.visualViewport;
      if (vv && vv.scale > 1.01) return;
      var el = e.target && e.target.nodeType === 1 ? e.target : (e.target && e.target.parentElement);
      if (typing(el)) return;
      var t = e.touches[0];
      g = { x0: t.clientX, y0: t.clientY, el: el, state: 'wait', x: 0 };
    }, { passive: true });
    window.addEventListener('touchmove', function(e){
      if (!g || g.state === 'off') return;
      if (e.touches.length !== 1 || e.defaultPrevented) { drop(); return; }
      var t = e.touches[0];
      var dx = t.clientX - g.x0, dy = t.clientY - g.y0;
      if (g.state === 'wait') {
        if (Math.abs(dx) < SLOP && Math.abs(dy) < SLOP) return;
        if (Math.abs(dx) < Math.abs(dy) * 2) { g.state = 'off'; return; }
        var sel = window.getSelection && window.getSelection();
        if (sel && !sel.isCollapsed && String(sel).length) { g.state = 'off'; return; }
        if (taken(g.el, dx > 0)) { g.state = 'off'; return; }
        g.state = 'swipe'; g.x0 = t.clientX - (dx > 0 ? SLOP : -SLOP);
        dx = t.clientX - g.x0;
      }
      g.x = dx;
      if (!frame) frame = requestAnimationFrame(send);
    }, { passive: true });
    window.addEventListener('touchend', function(e){
      if (!g || g.state !== 'swipe') { g = null; return; }
      if (frame) { cancelAnimationFrame(frame); frame = 0; }
      post({ type: 'swipe', x: e.defaultPrevented ? 0 : g.x, end: true });
      g = null;
    }, { passive: true });
    window.addEventListener('touchcancel', function(){ drop(); g = null; }, { passive: true });
  } catch(e){}
})(); true;`
