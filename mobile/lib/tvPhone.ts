// The user's phone as the remote of a TV running this app (ADR-0064, ADR-0065), in the page on the TV:
// what backend/lib/remote-screen.mjs hears from the phone. Desktop's is
// app/fg/webview-preload/phone-remote.ts. To nomad.input the phone is one more controller
// (window.__nomadPads, lib/inputShim.ts), so TV mode and games take it; volume works the page's
// players, and what is typed goes into the field in use, which the page names for the phone to show.
//
// A string, because Hermes keeps no function source.

// Before INPUT_SHIM, which takes __nomadPads as it loads.
export const TV_PHONE_JS = `(function(){
  if (window.__tvPhone) return;
  var extra = window.__nomadPads = { pads: [] };
  var post = function(m){ window.ReactNativeWebView.postMessage(JSON.stringify(m)); };
  var motor = function(id){ return { playEffect: function(kind, o){ o = o || {}; post({ type: 'tv-rumble', id: id, ms: o.duration, strong: Math.max(o.strongMagnitude || 0, o.weakMagnitude || 0) }); return Promise.resolve(); } }; };
  var put = function(pads){ extra.pads = pads; if (extra.wake) extra.wake(); };
  var field = function(){
    var el = document.activeElement;
    while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement;
    if (!el || el.disabled || el.readOnly) return null;
    return el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && /^(text|search|url|email|tel|number|password|)$/i.test(el.type)) ? el : null;
  };
  var last = '';
  var tell = function(anew){
    if (anew === true) last = '';
    var el = field(), secret = !!el && el.type === 'password';
    var m = { type: 'tv-screen', title: document.title, field: el ? { label: el.getAttribute('aria-label') || el.placeholder || '', text: secret ? '' : el.value, secret: secret } : null };
    var json = JSON.stringify(m);
    if (json !== last) { last = json; post(m); }
  };
  var soon = 0;
  var tellSoon = function(){ clearTimeout(soon); soon = setTimeout(tell, 80); };
  ['focusin', 'focusout', 'input'].forEach(function(t){ document.addEventListener(t, tellSoon, true); });
  document.addEventListener('DOMContentLoaded', function(){
    tellSoon();
    new MutationObserver(tellSoon).observe(document.head, { childList: true, subtree: true, characterData: true });
  });
  // A page that takes no controllers gets its direction pad as keys, and Play works its player.
  var KEYS = { up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight', ok: 'Enter' };
  var button = function(b){
    var m = document.querySelector('video,audio'), el = field() || document.activeElement || document.body;
    if (b === 'play' && m) return m.paused ? m.play().catch(function(){}) : m.pause();
    if (!KEYS[b]) return;
    var go = ['keydown', 'keyup'].map(function(t){ return el.dispatchEvent(new KeyboardEvent(t, { key: KEYS[b], code: KEYS[b], bubbles: true, cancelable: true, composed: true })); });
    if (b === 'ok' && go[0] && el !== document.body && !field()) el.click();
  };
  window.__tvPhone = {
    pad: function(p, pressed){
      p.vibrationActuator = motor(p.id);
      if (!extra.used) (pressed || []).forEach(button);
      put(extra.pads.filter(function(x){ return x.id !== p.id; }).concat(p));
    },
    gone: function(id){ put(extra.pads.filter(function(x){ return x.id !== id; })); },
    volume: function(by){
      document.querySelectorAll('video,audio').forEach(function(m){ m.volume = Math.max(0, Math.min(1, Math.round((m.volume + by) * 100) / 100)); if (by > 0) m.muted = false; });
    },
    text: function(text, done){
      var el = field();
      if (!el) return;
      if (el.value !== text) {
        Object.getOwnPropertyDescriptor(el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value').set.call(el, text);
        el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertReplacementText', data: text }));
      }
      if (done) ['keydown', 'keyup'].forEach(function(t){ el.dispatchEvent(new KeyboardEvent(t, { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true, composed: true })); });
    },
    again: tell
  };
})();true;`

export type TvPhoneEvent =
  | { kind: 'pad'; id: string; pad: unknown; pressed: string[] }
  | { kind: 'gone'; id: string }
  | { kind: 'text'; text: string; done: boolean }
  | { kind: 'volume'; by: number }

/** What to run in the page on screen for an event, or '' for one that isn't the page's. */
export function tvPhoneScript (e: { kind: string } | TvPhoneEvent): string {
  const call = (name: string, ...args: unknown[]) => `window.__tvPhone&&window.__tvPhone.${name}(${args.map((a) => scriptJson(a)).join(',')});true;`
  const ev = e as TvPhoneEvent
  if (ev.kind === 'pad') return call('pad', ev.pad, ev.pressed)
  if (ev.kind === 'gone') return call('gone', ev.id)
  if (ev.kind === 'text') return call('text', ev.text, ev.done)
  if (ev.kind === 'volume') return call('volume', ev.by)
  return ''
}

/** JSON as a script may hold it. */
export const scriptJson = (v: unknown): string =>
  (JSON.stringify(v ?? null)).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')
