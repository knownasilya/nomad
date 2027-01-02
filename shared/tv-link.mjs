// nomad/shared/tv-link.mjs
//
// Linking a TV to the user's Vault with a short code (ADR-0065). An invite code is too long to type
// with a remote, so it goes the other way: the TV shows a code, the user types it on a computer or
// scans it with a phone (a QR code of linkOf(code)), and the two meet on the DHT. Over that
// connection the computer or phone (`computer` below) hands the TV an ordinary invite, and
// approves the Device that asked for it, so what follows is the pairing every Device goes through
// (ADR-0006).
//
//   TV        shows CODE, announces topic(CODE)
//   computer  the user types CODE: looks up topic(CODE) and connects
//   TV     -> TV { name, key }      key: the Vault writer key it will pair with
//   computer -> INVITE { invite }   and approves that key when it asks
//   computer -> DONE {} or NO { why }
//
// The code is 60 bits, stretched with Argon2id into the topic and a secret key, and every frame is
// sealed with that key and names the connection's Noise handshake. So a DHT node that sees the topic
// can't work out the code while it is on the screen, one who connects without it can read and send
// nothing, and a frame can't be carried to another connection. A code lasts CODE_MS and works once.
//
// Protomux, compact-encoding, b4a and sodium are passed in: desktop (app/bg/hyper/tv-link.ts), the phone
// (mobile/backend/lib/add-tv.mjs) and the phone app on a TV (mobile/backend/lib/tv-link.mjs) run this. Tests: tests/unit/tv-link.test.js.

const PROTOCOL = 'nomad/tv-link';
// No 0, O, 1 or I: read across a room and typed by hand.
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const CODE_LENGTH = 12;
export const CODE_MS = 15 * 60 * 1000;
const SALT = 'nomad/tv-link/v1'; // 16 bytes, Argon2id's salt length
const OPS = 3;
const MEM = 32 * 1024 * 1024; // a TV has little memory
const MAX_FRAME = 4096;
const KEY_RE = /^[0-9a-f]{64}$/;

/** A new code, from `randomBytes(n)`. */
export function makeCode(randomBytes) {
  let out = '';
  for (const b of randomBytes(CODE_LENGTH)) out += ALPHABET[b & 31];
  return out;
}

/** As it is shown: K7QP-2MXD-9RTA. */
export const showCode = (code) => String(code).replace(/(.{4})(?=.)/g, '$1-');

/** What was typed as a code, or null when it can't be one. */
export function readCode(typed) {
  const s = String(typed || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return s.length === CODE_LENGTH && [...s].every((c) => ALPHABET.includes(c)) ? s : null;
}

const LINK_BASE = 'https://nomad.pages.dev/tv/#';

/** What the TV's QR code holds: a page that opens the code in Nomad. The code is in its fragment, which
 * no server sees. */
export const linkOf = (code) => LINK_BASE + readCode(code);

/** The DHT topic and the secret key a code stands for. Takes a moment on purpose. */
export async function keysOf(code, { sodium, b4a }) {
  const out = b4a.alloc(64);
  const args = [out, b4a.from(code), b4a.from(SALT), OPS, MEM, sodium.crypto_pwhash_ALG_ARGON2ID13];
  // With a callback: desktop's sodium-native gives no promise.
  await new Promise((resolve, reject) => sodium.crypto_pwhash_async(...args, (err) => (err ? reject(err) : resolve())));
  return { topic: out.subarray(0, 32), key: out.subarray(32) };
}

/**
 * One side of the meeting, on every connection of `swarm` while it lasts.
 * role              'tv' | 'computer'; a frame from one's own role is dropped
 * hello()           the frame to send on each connection, or null
 * onFrame(f, reply) a frame that was sealed with the code's key
 */
export function createMeeting({ swarm, role, topic, key, hello = () => null, onFrame, lib }) {
  const { Protomux, c, b4a, sodium } = lib;
  const muxes = new Set();
  const channels = new Set();
  let closed = false;

  const hs = (conn) => (conn.handshakeHash ? b4a.toString(conn.handshakeHash, 'hex') : '');

  function seal(conn, frame) {
    const msg = b4a.from(JSON.stringify({ ...frame, from: role, hs: hs(conn) }));
    const nonce = b4a.alloc(sodium.crypto_secretbox_NONCEBYTES);
    sodium.randombytes_buf(nonce);
    const box = b4a.alloc(msg.length + sodium.crypto_secretbox_MACBYTES);
    sodium.crypto_secretbox_easy(box, msg, nonce, key);
    return b4a.concat([nonce, box]);
  }

  function open(conn, buf) {
    const n = sodium.crypto_secretbox_NONCEBYTES;
    if (!buf || buf.length > MAX_FRAME || buf.length < n + sodium.crypto_secretbox_MACBYTES) return null;
    const msg = b4a.alloc(buf.length - n - sodium.crypto_secretbox_MACBYTES);
    if (!sodium.crypto_secretbox_open_easy(msg, buf.subarray(n), buf.subarray(0, n), key)) return null;
    try {
      const f = JSON.parse(b4a.toString(msg));
      return f && f.hs === hs(conn) && f.from !== role ? cleanFrame(f) : null;
    } catch {
      return null;
    }
  }

  function openOn(conn) {
    if (closed) return;
    const mux = Protomux.from(conn);
    // Only one side may have typed the code yet: pairing opens this side again when the other comes.
    if (!muxes.has(mux)) {
      muxes.add(mux);
      mux.pair({ protocol: PROTOCOL, id: topic }, () => openOn(conn));
    }
    const channel = mux.createChannel({
      protocol: PROTOCOL,
      id: topic,
      messages: [
        {
          encoding: c.buffer,
          onmessage: (buf) => {
            const f = closed ? null : open(conn, buf);
            if (f) onFrame(f, (frame) => channel.messages[0].send(seal(conn, frame)));
          },
        },
      ],
      onclose: () => channels.delete(channel),
    });
    if (!channel) return; // open already
    channels.add(channel);
    channel.open();
    const first = hello();
    if (first) channel.messages[0].send(seal(conn, first));
  }

  const onConnection = (conn) => openOn(conn);
  swarm.on('connection', onConnection);
  for (const conn of swarm.connections) openOn(conn);
  const discovery = swarm.join(topic, { server: role === 'tv', client: role !== 'tv' });

  return {
    discovery,
    async close() {
      if (closed) return;
      closed = true;
      swarm.removeListener('connection', onConnection);
      for (const mux of muxes) {
        try {
          mux.unpair({ protocol: PROTOCOL, id: topic });
        } catch {}
      }
      for (const ch of channels) {
        try {
          ch.close();
        } catch {}
      }
      await discovery.destroy().catch(() => {});
    },
  };
}

/**
 * The side the code was typed or scanned on, from start to end. -> { name } once the TV is one of the
 * user's Devices.
 * invite()          makes an invite code
 * expect(key)       approves that Device when it asks; resolves once it's in the Vault
 * forget(key)       stops expecting it
 */
export async function addTv(typed, { swarm, lib, invite, expect, forget, findMs = 45_000, pairMs = 60_000 }) {
  const code = readCode(typed);
  if (!code) throw new Error('That isn’t a TV code. It has 12 letters and numbers.');
  let meeting = null;
  /** @type {any} */
  let timer = 0;
  let found = '';
  try {
    const { topic, key } = await keysOf(code, lib);
    return await new Promise((resolve, reject) => {
      const giveUp = (ms, why) => {
        clearTimeout(timer);
        timer = setTimeout(() => reject(new Error(why)), ms);
      };
      giveUp(findMs, 'No TV with that code answered. Check the code, and that the TV still shows it.');
      meeting = createMeeting({
        swarm,
        role: 'computer',
        topic,
        key,
        lib,
        onFrame: async (f, reply) => {
          if (f.t !== 'tv' || found) return;
          found = f.key;
          giveUp(pairMs, 'The TV was found, but linking didn’t finish. Try again with the code it shows now.');
          try {
            const invited = await invite();
            expect(f.key).then(() => {
              reply({ t: 'done' });
              resolve({ name: f.name });
            }, reject);
            reply({ t: 'invite', invite: invited });
          } catch (err) {
            reject(err);
          }
        },
      });
    });
  } finally {
    clearTimeout(timer);
    if (found) forget(found);
    // The TV's last frame goes out before the channel closes.
    setTimeout(() => meeting?.close(), 1000);
  }
}

function cleanFrame(f) {
  const text = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
  if (f.t === 'tv') return KEY_RE.test(f.key) ? { t: 'tv', key: f.key, name: text(f.name, 60).trim() || 'TV' } : null;
  if (f.t === 'invite') return text(f.invite, 1000) ? { t: 'invite', invite: text(f.invite, 1000) } : null;
  if (f.t === 'done') return { t: 'done' };
  if (f.t === 'no') return { t: 'no', why: text(f.why, 200) };
  return null;
}
