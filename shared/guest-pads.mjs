// nomad/shared/guest-pads.mjs
//
// Guests' phones as game controllers (ADR-0066). TV mode shows a QR code; a guest's phone opens it in
// any browser, on the same Wi-Fi, and becomes one more controller for the game in front. No app and no
// account: a guest proves nothing but that they saw the code.
//
// So this is the one server Nomad opens to the network, and it's kept to that: it runs only while
// players are invited, answers only addresses of a home network, serves one page (shared/guest-page.mjs)
// and takes one kind of message, a controller's state, from someone who has the code. What to do with
// it is the caller's: a guest's presses may go to a game and nowhere else.
//
//   guest -> here   { t: 'hi', code, me, name }   the code from the address, and an id the page keeps, so a
//                                                 phone that drops out comes back as itself
//                   { t: 'pad', buttons, x, y }   everything held, on each change and every second
//   here -> guest   { t: 'you', color, screen } · { t: 'game', title }  '' while no game is in front
//                   { t: 'rumble', ms, strong } · { t: 'bye', why }
//
// Plain sockets and a WebSocket written out by hand, because it runs in Node (app/bg/ui/guest-pads.ts)
// and on a TV's Bare worklet (mobile/backend/backend.mjs), whose HTTP server turns some browsers away.
// `net` is node:net or bare-tcp, and `b4a` the package. Tests: tests/unit/guest-pads.test.js.

import { PAD_BUTTONS, PAD_SILENT_MS, newlyPressed, padFrame } from './remote-pad.mjs';

export const MAX_GUESTS = 8;
export const IDLE_MS = 10 * 60 * 1000; // nobody connected for this long ends the invitation
const GONE_MS = 10 * 1000; // a phone says something every second
const MAX_HEAD = 8 * 1024;
const MAX_MESSAGE = 1024;
const MAX_SOCKETS = 32;
const WRONG_CODES = 10; // then the code has to be made again

export const GUEST_COLORS = Object.freeze(['#4dabf7', '#ff8787', '#69db7c', '#ffd43b', '#da77f2', '#ffa94d', '#3bc9db', '#f783ac']);

/** Whether an address is one of a home network's own. */
export function isHomeAddress(address) {
  const a = String(address || '').replace(/^::ffff:/i, '');
  return /^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a) && /^\d+\.\d+\.\d+\.\d+$/.test(a);
}

/** This device's address on the home network, from os.networkInterfaces(), or ''. */
export function homeAddress(interfaces) {
  const found = [];
  for (const [name, list] of Object.entries(interfaces || {})) {
    for (const i of list || []) {
      const v4 = i.family === 'IPv4' || i.family === 4;
      if (!v4 || i.internal || !isHomeAddress(i.address) || /^(127|169\.254)\./.test(i.address)) continue;
      // A virtual network's address is no good to a phone.
      const made = /docker|br-|veth|virbr|vmnet|vbox|virtual|vethernet|wsl|tun|tap|utun|tailscale|zt|wg/i.test(name);
      const rank = (made ? 10 : 0) + (i.address.startsWith('192.168.') ? 0 : i.address.startsWith('10.') ? 1 : 2);
      found.push({ address: i.address, rank });
    }
  }
  return found.sort((a, b) => a.rank - b.rank)[0]?.address || '';
}

const cleanName = (v) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 20) : ''); // oxlint-disable-line no-control-regex

/**
 * net, b4a     node:net or bare-tcp, and the package for bytes
 * page         the controller page's HTML
 * interfaces() os.networkInterfaces()
 * random(n)    n random bytes as hex
 * screen()     what this screen is called, for the guest's page
 * emit(event)  { kind: 'pad', id, name, pad, pressed } | { kind: 'gone', id } | { kind: 'changed' }
 */
export function createGuestPads({ net, b4a, page, interfaces, random, screen = () => 'the TV', emit, now = () => Date.now(), host = '0.0.0.0', address = null }) {
  let server = null;
  let url = '';
  let code = '';
  let wrong = 0;
  let quietSince = 0;
  let game = '';
  let clock = null;
  let starting = null;
  const sockets = new Set();
  const guests = new Map(); // id -> { id, name, color, socket, pad, at }

  const say = (socket, m) => socket.write(frame(1, b4a.from(JSON.stringify(m))));

  function state() {
    return {
      on: !!server,
      url,
      players: [...guests.values()].map(({ id, name, color, socket }) => ({ id, name, color, here: !!socket })),
    };
  }

  async function start() {
    if (server) return state();
    starting ||= open().finally(() => (starting = null));
    await starting;
    return state();
  }

  async function open() {
    const at = address || homeAddress(interfaces());
    if (!at) throw new Error('This device isn’t on a home network, so phones can’t reach it. Connect it to your Wi-Fi.');
    code = random(3); // short enough to type: WRONG_CODES guesses at 16 million is nobody's way in
    wrong = 0;
    const s = net.createServer((socket) => onSocket(socket));
    await new Promise((resolve, reject) => {
      s.on('error', reject);
      s.listen(0, host, resolve);
    });
    server = s;
    url = `http://${at}:${s.address().port}/#${code}`;
    quietSince = now();
    clock = setInterval(tick, 1000);
    emit({ kind: 'changed' });
  }

  function stop(why = 'over') {
    if (!server) return;
    clearInterval(clock);
    const s = server;
    server = null;
    url = code = '';
    for (const g of guests.values()) {
      if (g.socket) say(g.socket, { t: 'bye', why });
      emit({ kind: 'gone', id: g.id });
    }
    guests.clear();
    s.close();
    for (const socket of sockets) socket.end();
    const left = [...sockets];
    setTimeout(() => left.forEach((x) => x.destroy()), 500);
    emit({ kind: 'changed' });
  }

  function tick() {
    const t = now();
    for (const g of guests.values()) {
      if (g.socket && t - g.at > GONE_MS) g.socket.destroy();
      else if (t - g.at > PAD_SILENT_MS && (g.pad.buttons.length || g.pad.x || g.pad.y)) give(g, padFrame());
    }
    if ([...guests.values()].some((g) => g.socket)) quietSince = t;
    else if (t - quietSince > IDLE_MS) stop();
  }

  function give(g, pad) {
    const pressed = newlyPressed(g.pad.buttons, pad.buttons);
    g.pad = pad;
    emit({ kind: 'pad', id: g.id, name: g.name, pad, pressed });
  }

  // One connection
  // =

  function onSocket(socket) {
    socket.on('error', () => socket.destroy());
    if (!server || sockets.size >= MAX_SOCKETS || !isHomeAddress(socket.remoteAddress)) return void socket.destroy();
    sockets.add(socket);
    socket.setNoDelay?.(true);
    let got = b4a.alloc(0);
    let guest = null;
    let talking = false; // a WebSocket now
    const late = setTimeout(() => guest || socket.destroy(), 15_000);
    socket.on('close', () => {
      clearTimeout(late);
      sockets.delete(socket);
      if (!guest || guest.socket !== socket) return;
      guest.socket = null;
      // It keeps its place for when the phone comes back, and holds nothing meanwhile.
      guest.pad = padFrame();
      emit({ kind: 'gone', id: guest.id });
      emit({ kind: 'changed' });
    });
    socket.on('data', (data) => {
      got = b4a.concat([got, data]);
      if (!talking) {
        const end = b4a.toString(got.subarray(0, MAX_HEAD), 'latin1').indexOf('\r\n\r\n');
        if (end < 0) return void (got.length > MAX_HEAD && socket.destroy());
        const head = b4a.toString(got.subarray(0, end), 'latin1');
        got = got.subarray(end + 4);
        if (!(talking = answer(socket, head))) return;
      }
      for (let f; (f = readFrame(got)); ) {
        if (f.bad) return void socket.destroy();
        got = got.subarray(f.size);
        if (f.op === 8) return void socket.end();
        if (f.op === 9) socket.write(frame(10, f.data));
        if (f.op !== 1) continue;
        let m = null;
        try {
          m = JSON.parse(b4a.toString(f.data, 'utf8'));
        } catch {}
        if (!m || typeof m !== 'object') return void socket.destroy();
        if (m.t === 'hi' && !guest) {
          guest = greet(socket, m);
          if (!guest) return;
        } else if (m.t === 'pad' && guest?.socket === socket) {
          guest.at = now();
          const pad = padFrame({ buttons: Array.isArray(m.buttons) ? PAD_BUTTONS.filter((b) => b !== 'home' && m.buttons.includes(b)) : [], x: m.x, y: m.y });
          if (JSON.stringify(pad) !== JSON.stringify(guest.pad)) give(guest, pad);
        }
      }
    });
  }

  // The page, or the start of a WebSocket. -> whether it is one.
  function answer(socket, head) {
    const [first, ...lines] = head.split('\r\n');
    const headers = Object.fromEntries(lines.map((l) => [l.slice(0, l.indexOf(':')).trim().toLowerCase(), l.slice(l.indexOf(':') + 1).trim()]));
    const [method, path] = first.split(' ');
    const at = url.slice(0, url.indexOf('/#'));
    // By its address only: a name that points here would be another site's page asking.
    const ours = `http://${headers.host}` === at;
    if (ours && method === 'GET' && path === '/pad' && /websocket/i.test(headers.upgrade || '') && headers['sec-websocket-key'] && headers.origin === at) {
      const accept = b4a.toString(b4a.from(sha1(b4a.from(headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'))), 'base64');
      socket.write(b4a.from(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`));
      return true;
    }
    const ok = ours && method === 'GET' && path.split('?')[0] === '/';
    const body = b4a.from(ok ? page : 'Not here');
    socket.write(
      b4a.from(
        `HTTP/1.1 ${ok ? '200 OK' : '404 Not Found'}\r\nContent-Type: text/${ok ? 'html' : 'plain'}; charset=utf-8\r\nContent-Length: ${body.length}\r\n` +
          'Cache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nX-Frame-Options: DENY\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\n\r\n',
      ),
    );
    socket.write(body);
    socket.end();
    return false;
  }

  function greet(socket, m) {
    const refuse = (why) => {
      say(socket, { t: 'bye', why });
      socket.end();
      return null;
    };
    if (m.code !== code || !/^[0-9a-f]{16,64}$/.test(String(m.me))) {
      if (++wrong >= WRONG_CODES) setTimeout(stop); // someone is guessing
      return refuse('code');
    }
    const id = `guest:${m.me}`;
    let g = guests.get(id);
    if (!g) {
      // Full: someone who left gives up their place.
      if (guests.size >= MAX_GUESTS) {
        const gone = [...guests.values()].find((x) => !x.socket);
        if (!gone) return refuse('full');
        guests.delete(gone.id);
      }
      const used = new Set([...guests.values()].map((x) => x.color));
      g = { id, name: '', color: GUEST_COLORS.find((c) => !used.has(c)), socket: null, pad: padFrame(), at: 0 };
      guests.set(id, g);
    }
    const before = g.socket;
    g.socket = socket;
    g.at = now();
    g.name = cleanName(m.name) || g.name || 'Guest';
    before?.destroy();
    say(socket, { t: 'you', color: g.color, screen: screen() });
    say(socket, { t: 'game', title: game });
    give(g, padFrame());
    emit({ kind: 'changed' });
    return g;
  }

  return {
    start,
    stop,
    state,
    /** The game in front, or '' when there is none. */
    setGame(title) {
      if (title === game) return;
      game = title;
      for (const g of guests.values()) if (g.socket) say(g.socket, { t: 'game', title });
    },
    /** What everyone holds, again, for a page that just came in front. */
    again() {
      for (const g of guests.values()) if (g.socket) emit({ kind: 'pad', id: g.id, name: g.name, pad: g.pad, pressed: [] });
    },
    rumble(id, ms, strong) {
      const g = guests.get(id);
      if (!g?.socket) return false;
      say(g.socket, { t: 'rumble', ms: Math.max(0, Math.min(2000, Number(ms) || 0)), strong: Math.max(0, Math.min(1, Number(strong) || 0)) });
      return true;
    },
  };
}

// WebSocket frames (RFC 6455): short text ones, which is all either side sends
// =

function frame(op, data) {
  const head = data.length < 126 ? [0x80 | op, data.length] : [0x80 | op, 126, data.length >> 8, data.length & 255];
  const out = new Uint8Array(head.length + data.length);
  out.set(head);
  out.set(data, head.length);
  return out;
}

/** The first frame in `b`: { op, data, size }, { bad } for one no guest's page sends, or null when it isn't all here. */
export function readFrame(b) {
  if (b.length < 2) return null;
  const op = b[0] & 15;
  let length = b[1] & 127;
  let at = 2;
  if (!(b[0] & 0x80) || !(b[1] & 0x80) || b[0] & 0x70 || length === 127) return { bad: true };
  if (length === 126) {
    if (b.length < 4) return null;
    length = b[2] * 256 + b[3];
    at = 4;
  }
  if (length > MAX_MESSAGE) return { bad: true };
  if (b.length < at + 4 + length) return null;
  const data = new Uint8Array(length);
  for (let i = 0; i < length; i++) data[i] = b[at + 4 + i] ^ b[at + (i & 3)];
  return { op, data, size: at + 4 + length };
}

// Only for a WebSocket's greeting, which asks for it. Bare has no crypto of its own.
export function sha1(bytes) {
  const length = bytes.length;
  const m = new Uint8Array((((length + 8) >> 6) + 1) * 64);
  m.set(bytes);
  m[length] = 0x80;
  for (let i = 0; i < 4; i++) m[m.length - 1 - i] = ((length * 8) >>> (i * 8)) & 255;
  const h = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0];
  const w = Array.from({ length: 80 });
  const turn = (v, n) => (v << n) | (v >>> (32 - n));
  for (let at = 0; at < m.length; at += 64) {
    for (let i = 0; i < 80; i++) {
      const p = at + i * 4;
      w[i] = i < 16 ? (m[p] << 24) | (m[p + 1] << 16) | (m[p + 2] << 8) | m[p + 3] : turn(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
    }
    let [a, b, c, d, e] = h;
    for (let i = 0; i < 80; i++) {
      const [f, k] =
        i < 20 ? [(b & c) | (~b & d), 0x5a827999] : i < 40 ? [b ^ c ^ d, 0x6ed9eba1] : i < 60 ? [(b & c) | (b & d) | (c & d), 0x8f1bbcdc] : [b ^ c ^ d, 0xca62c1d6];
      const t = (turn(a, 5) + f + e + k + w[i]) | 0;
      e = d;
      d = c;
      c = turn(b, 30);
      b = a;
      a = t;
    }
    [a, b, c, d, e].forEach((v, i) => (h[i] = (h[i] + v) | 0));
  }
  return Uint8Array.from(h.flatMap((v) => [24, 16, 8, 0].map((s) => (v >>> s) & 255)));
}
