// A guest's phone as a game controller (ADR-0066): the one page shared/guest-pads.mjs serves, opened
// from a QR code in whatever browser the phone has. The pad is the phone app's own (lib/gamePad.ts).
// It's on plain http on the home network, so nothing that needs a secure page is here.
// scripts/build-guest-page.mjs puts it in shared/guest-page.mjs.

import { padLayout, padState, samePad, type PadState, type Touch } from '../../../mobile/lib/gamePad';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const TAP_MS = 60; // the shortest press sent: a game looks at its buttons once a frame
const SEND_MS = 33;
const WHY: Record<string, [string, string]> = {
  code: ['This code is over', 'Scan the one on the screen now.'],
  full: ['The game is full', 'Ask someone to leave, then join again.'],
  over: ['Thanks for playing', 'The invitation was closed. Scan a new code to play again.'],
};

const keep = (k: string, v?: string) => {
  try {
    if (v === undefined) return sessionStorage.getItem(k) || '';
    sessionStorage.setItem(k, v);
  } catch {}
  return v || '';
};
const code = location.hash.slice(1);
const me = keep('me') || keep('me', [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, '0')).join(''));

let ws: WebSocket | null = null;
let joined = false;
let ended = false;
let here = false; // the screen knows this phone
let screen = '';
let game = '';

const shake = (ms: number | number[]) => navigator.vibrate?.(ms);

// Joining
// =

const name = $<HTMLInputElement>('name');
name.value = keep('name');
$('card').querySelector('form')!.addEventListener('submit', (e) => {
  e.preventDefault();
  if (ended) return location.reload();
  name.blur();
  keep('name', name.value.trim());
  joined = true;
  // Full screen where a phone allows it: no address bar to press by mistake.
  const el = document.documentElement;
  el.requestFullscreen?.({ navigationUI: 'hide' }).catch(() => {});
  $('card').hidden = true;
  $('pad').hidden = false;
  connect();
  lay();
  words();
});

function connect() {
  const s = new WebSocket(`ws://${location.host}/pad`);
  ws = s;
  s.onopen = () => s.send(JSON.stringify({ t: 'hi', code, me, name: name.value.trim() }));
  s.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.t === 'you') {
      here = true;
      screen = m.screen;
      document.documentElement.style.setProperty('--me', m.color);
      shake(20);
      send(true);
    } else if (m.t === 'game') game = m.title;
    else if (m.t === 'rumble') return void shake(rumble(m.ms, m.strong));
    else if (m.t === 'bye') end(m.why);
    words();
  };
  s.onclose = () => {
    if (ws !== s) return;
    here = false;
    ws = null;
    words();
    if (!ended) setTimeout(() => !ended && !ws && connect(), 1000);
  };
}

function end(why: string) {
  ended = true;
  shake(0);
  const [title, text] = WHY[why] || WHY.over;
  $('title').textContent = title;
  $('text').textContent = text;
  $('ask').hidden = name.hidden = true;
  // The same code can let it in again only when the game was full.
  $('go').hidden = why !== 'full';
  $('go').textContent = 'Try again';
  $('pad').hidden = true;
  $('card').hidden = false;
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
}

// A browser shakes at one strength, so a weak shake is short pulses.
function rumble(ms: number, strong: number) {
  const on = Math.round(4 + 26 * strong);
  if (strong > 0.75 || ms <= on) return Math.round(ms);
  return Array.from({ length: Math.min(100, Math.ceil(ms / 30) * 2 - 1) }, (_, i) => (i % 2 ? 30 - on : on));
}

// What's held
// =

const held = new Map<string, number>();
let stick = { x: 0, y: 0 };
let sentAt = 0;
let sentButtons = '';
let later: any = 0;

function send(now = false) {
  clearTimeout(later);
  const buttons = [...held.keys()];
  const wait = now || buttons.join() !== sentButtons ? 0 : SEND_MS - (Date.now() - sentAt);
  if (wait > 0) return void (later = setTimeout(send, wait));
  sentAt = Date.now();
  sentButtons = buttons.join();
  if (here && ws?.readyState === 1) ws.send(JSON.stringify({ t: 'pad', buttons, ...stick }));
}
setInterval(() => send(true), 1000);

function letGo() {
  fingers.clear();
  held.clear();
  stick = { x: 0, y: 0 };
  now = { buttons: [], x: 0, y: 0 };
  send(true);
  draw();
}
document.addEventListener('visibilitychange', () => document.hidden && letGo());

// The pad
// =

const pad = $('pad');
const turn = $('turn');
const fingers = new Map<number, { from: { x: number; y: number }; at: Touch }>();
let now: PadState = { buttons: [], x: 0, y: 0 };
let W = 0;
let H = 0;
let upright = false;
const spots = new Map<string, HTMLElement>();

// The pad is always on its side; the page may not be.
function lay() {
  const { width, height } = pad.getBoundingClientRect();
  upright = height > width;
  [W, H] = upright ? [height, width] : [width, height];
  turn.style.width = `${W}px`;
  turn.style.height = `${H}px`;
  turn.style.transform = upright ? `translate(${width}px, 0) rotate(90deg)` : '';
  for (const s of padLayout(W, H).spots) {
    let el = spots.get(s.button);
    if (!el) {
      el = document.createElement('div');
      el.className = 'o b';
      el.textContent = s.label;
      turn.append(el);
      spots.set(s.button, el);
    }
    round(el, s, s.r);
    el.style.fontSize = `${s.label.length > 1 ? s.r * 0.5 : s.r * 0.8}px`;
  }
  $('who').style.top = `${H * 0.3}px`;
  letGo();
}
const round = (el: HTMLElement, p: { x: number; y: number }, r: number) => {
  el.style.cssText = `left:${p.x - r}px;top:${p.y - r}px;width:${r * 2}px;height:${r * 2}px;font-size:${el.style.fontSize}`;
};

function draw() {
  const { stick: s } = padLayout(W || 1, H || 1);
  const thumb = [...fingers.values()].find((f) => f.from.x < W * 0.45);
  const at = thumb && (now.x || now.y) ? thumb.from : s;
  round($('base'), at, s.r);
  round($('top'), { x: at.x + now.x * s.r * 0.6, y: at.y + now.y * s.r * 0.6 }, s.r * 0.5);
  for (const [b, el] of spots) el.classList.toggle('on', now.buttons.includes(b));
}

function words() {
  const who = $('who');
  const mine = name.value.trim() || 'You';
  const b = document.createElement('b');
  b.textContent = here ? mine : 'Connecting…';
  const say = !here ? 'Keep this phone on the same Wi-Fi as the screen.' : game ? `Playing ${game}` : `Waiting for a game to open on ${screen}`;
  who.replaceChildren(b, say);
}

const place = (e: PointerEvent): Touch => {
  const r = pad.getBoundingClientRect();
  const x = e.clientX - r.left;
  const y = e.clientY - r.top;
  return { id: e.pointerId, ...(upright ? { x: y, y: r.width - x } : { x, y }) };
};

function read() {
  const next = padState([...fingers.values()].map((f) => f.at), new Map([...fingers].map(([id, f]) => [id, f.from])), W, H);
  if (samePad(now, next)) return;
  const before = now;
  now = next;
  const edge = (p: PadState) => Math.hypot(p.x, p.y) > 0.97;
  if (next.buttons.some((b) => !before.buttons.includes(b))) shake(12);
  else if (edge(next) && !edge(before)) shake(6);
  for (const b of before.buttons) {
    if (next.buttons.includes(b)) continue;
    const at = held.get(b)!;
    const let_ = () => {
      if (held.get(b) === at) held.delete(b);
      send();
    };
    const short = TAP_MS - (Date.now() - at);
    if (short > 0) setTimeout(let_, short);
    else let_();
  }
  for (const b of next.buttons) if (!before.buttons.includes(b)) held.set(b, Date.now());
  stick = { x: next.x, y: next.y };
  send();
  draw();
}

pad.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  pad.setPointerCapture(e.pointerId);
  const at = place(e);
  fingers.set(e.pointerId, { from: at, at });
  read();
});
pad.addEventListener('pointermove', (e) => {
  const f = fingers.get(e.pointerId);
  if (!f) return;
  f.at = place(e);
  read();
});
for (const t of ['pointerup', 'pointercancel'] as const)
  pad.addEventListener(t, (e) => {
    fingers.delete(e.pointerId);
    read();
  });
// iPhones zoom and go back on gestures that touch-action doesn't stop.
pad.addEventListener('touchstart', (e) => e.preventDefault(), { passive: false });
addEventListener('contextmenu', (e) => e.preventDefault());
addEventListener('resize', () => joined && !ended && lay());

if (!code) end('code');
