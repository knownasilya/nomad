// nomad/shared/family-link.mjs
//
// The proof behind Family-only drives (ADR-0054 §4): one Protomux channel per swarm connection,
// protocol `nomad/family`, on which each side shows, once, that it is one of the user's Devices or
// a current member's Device. The gate (shared/family-gate.mjs) then sends that connection the
// Family-only drives of every scope it proved.
//
//   HELLO { nonce, tags }               on open, both ways, and again when this Device's scopes change
//   PROOF { tag, key, publicKey, sig }  for each tag both sides showed: `key` is this Device's writer
//                                       key in that scope, `sig` its signature over
//                                       proofMessage(nonce, handshake hash, tag)
//
// A tag is hash('nomad/family' ‖ scope key ‖ handshake hash): a stranger can't tell which Vault or
// Space it is for, and it means nothing on another connection. A proof is sent only for a tag the
// other side showed too, so a stranger never learns a Device's keys. Proofs are one-way: each side
// decides for itself what it sends.
//
// No bare imports: each runtime injects Protomux, compact-encoding, b4a, a hash and its own scopes
// and checks. Desktop: app/bg/hyper/family.ts. The phone and the Peer: mobile/backend/lib/family.mjs.
// Tests: tests/unit/family-link.test.js.

export const FAMILY_PROTOCOL = 'nomad/family';
export const FRAME = Object.freeze({ HELLO: 'hello', PROOF: 'proof' });

const PAIRED_FLAG = '_nomadFamilyPaired';
const KEY_RE = /^[0-9a-f]{64}$/;
const SIG_RE = /^[0-9a-f]{128}$/;
const MAX_FRAME = 64 * 1024;
const MAX_TAGS = 64;

function noop(..._args) {}

// What a Device signs. The protocol name keeps it from passing as another protocol's proof, the
// handshake hash keeps it on this connection, and the tag names the scope.
export function proofMessage(nonceHex, handshakeHex, tagHex) {
  return `${FAMILY_PROTOCOL}\n${nonceHex}\n${handshakeHex || ''}\n${tagHex}`;
}

/** The tag for `scopeKey` (hex) on a connection with `handshakeHex`. `hash(bytes) -> bytes`. */
export function scopeTag({ b4a, hash }, scopeKey, handshakeHex) {
  return b4a.toString(
    hash(
      b4a.concat([
        b4a.from(FAMILY_PROTOCOL),
        b4a.from(scopeKey, 'hex'),
        b4a.from(handshakeHex || '', 'hex'),
      ])
    ),
    'hex'
  );
}

export function encodeFrame(b4a, frame) {
  return b4a.from(JSON.stringify(frame));
}

// The frame, or null when it's malformed. Bad bytes never break the channel.
export function decodeFrame(b4a, buf) {
  try {
    if (!buf || buf.length > MAX_FRAME) return null;
    const f = JSON.parse(b4a.toString(buf));
    if (!f || typeof f !== 'object') return null;
    if (f.t === FRAME.HELLO) {
      if (typeof f.nonce !== 'string' || !KEY_RE.test(f.nonce) || !Array.isArray(f.tags))
        return null;
      return {
        t: f.t,
        nonce: f.nonce,
        tags: f.tags.filter((x) => typeof x === 'string' && KEY_RE.test(x)).slice(0, MAX_TAGS),
      };
    }
    if (f.t === FRAME.PROOF) {
      if (![f.tag, f.key, f.publicKey].every((x) => typeof x === 'string' && KEY_RE.test(x)))
        return null;
      if (typeof f.sig !== 'string' || !SIG_RE.test(f.sig)) return null;
      return { t: f.t, tag: f.tag, key: f.key, publicKey: f.publicKey, sig: f.sig };
    }
    return null; // a newer Device's frame
  } catch {
    return null;
  }
}

/**
 * @param {{
 *   swarm: any, Protomux: any, c: any, b4a: any,
 *   hash: (bytes: Uint8Array) => Uint8Array,
 *   randomHex: () => string,
 *   scopes: () => Promise<Array<{ id: string, key: string, writerKey: string, publicKey: string, sign: (message: string) => Promise<string> | string }>>,
 *   check: (scopeId: string, key: string, publicKey: string, message: string, sigHex: string) => Promise<boolean>,
 *   onProof?: (muxer: any, scopeId: string, up: boolean, key?: string) => void,
 *   log?: (...args: any[]) => void,
 * }} deps
 *
 * scopes()  this Device's scopes now: `id` ('vault' or 'space:<library key>'), the scope's key (the
 *           Vault's or the Library's), this Device's writer key in it, that key's signing public key,
 *           and a signer.
 * check()   whether `key` may prove scope `scopeId` now (a listed Device, Peer or member) and
 *           `sigHex` is `publicKey`'s signature over `message` with `publicKey` giving `key`. On a
 *           recheck `message` is null: only whether the key is still listed.
 * onProof() a connection proved a scope (up), or lost it when check() said no on a recheck.
 */
export function createFamilyLink({
  swarm,
  Protomux,
  c,
  b4a,
  hash,
  randomHex,
  scopes,
  check,
  onProof = noop,
  log = noop,
}) {
  const peers = new Set(); // every open channel's state
  let installed = false;

  function install() {
    if (!swarm) return;
    if (!installed) {
      installed = true;
      swarm.on('connection', (conn) => openOnConn(conn));
    }
    for (const conn of swarm.connections || []) openOnConn(conn);
  }

  // MUST NOT throw: runs inside the swarm 'connection' emitter, shared with replication.
  function openOnConn(conn) {
    try {
      const mux = Protomux.from(conn);
      if (!mux[PAIRED_FLAG]) {
        mux[PAIRED_FLAG] = true;
        mux.pair({ protocol: FAMILY_PROTOCOL }, () => openChannel(mux, conn));
      }
      openChannel(mux, conn);
    } catch (err) {
      log('family link: open failed', err && err.message);
    }
  }

  function openChannel(mux, conn) {
    const hs = conn && conn.handshakeHash ? b4a.toString(conn.handshakeHash, 'hex') : '';
    const peer = {
      mux,
      hs,
      channel: null,
      nonce: randomHex(),
      remoteNonce: null,
      remoteTags: new Set(),
      mine: new Map(), // tag -> scope, as last sent
      sent: new Set(), // tags this side sent a proof for
      proven: new Map(), // scope id -> { key, publicKey }
    };
    const channel = mux.createChannel({
      protocol: FAMILY_PROTOCOL,
      messages: [
        {
          encoding: c.buffer,
          onmessage(buf) {
            onMessage(peer, buf).catch((err) =>
              log('family link: frame failed', err && err.message)
            );
          },
        },
      ],
      onopen() {
        hello(peer).catch((err) => log('family link: hello failed', err && err.message));
      },
      onclose() {
        peers.delete(peer);
        for (const scope of peer.proven.keys()) onProof(peer.mux, scope, false);
        peer.proven.clear();
      },
    });
    if (!channel) return; // already open on this muxer
    peer.channel = channel;
    peers.add(peer);
    channel.open();
  }

  function send(peer, frame) {
    try {
      peer.channel.messages[0].send(encodeFrame(b4a, frame));
    } catch {}
  }

  async function hello(peer) {
    const list = await scopes();
    peer.mine = new Map();
    for (const s of list) {
      if (!s || !KEY_RE.test(s.key || '')) continue;
      peer.mine.set(scopeTag({ b4a, hash }, s.key, peer.hs), s);
    }
    send(peer, { t: FRAME.HELLO, nonce: peer.nonce, tags: [...peer.mine.keys()] });
    await answer(peer);
  }

  // Prove each scope both sides showed, once.
  async function answer(peer) {
    if (!peer.remoteNonce) return;
    for (const [tag, s] of peer.mine) {
      if (!peer.remoteTags.has(tag) || peer.sent.has(tag)) continue;
      if (!s.writerKey || !s.publicKey) continue;
      peer.sent.add(tag);
      const sig = await s.sign(proofMessage(peer.remoteNonce, peer.hs, tag));
      if (sig) send(peer, { t: FRAME.PROOF, tag, key: s.writerKey, publicKey: s.publicKey, sig });
    }
  }

  async function onMessage(peer, buf) {
    const f = decodeFrame(b4a, buf);
    if (!f) return;
    if (f.t === FRAME.HELLO) {
      if (peer.remoteNonce && peer.remoteNonce !== f.nonce) peer.sent.clear();
      peer.remoteNonce = f.nonce;
      peer.remoteTags = new Set(f.tags);
      return answer(peer);
    }
    if (f.t === FRAME.PROOF) {
      const s = peer.mine.get(f.tag);
      if (!s || f.key === s.writerKey) return; // not a scope of mine, or my own key back
      if (peer.proven.has(s.id)) return;
      const ok = await check(
        s.id,
        f.key,
        f.publicKey,
        proofMessage(peer.nonce, peer.hs, f.tag),
        f.sig
      ).catch(() => false);
      if (!ok) {
        log('family link: a proof failed', s.id.slice(0, 14), f.key.slice(0, 8));
        return;
      }
      peer.proven.set(s.id, { key: f.key, publicKey: f.publicKey });
      onProof(peer.mux, s.id, true, f.key);
    }
  }

  // This Device's scopes changed (it joined or left a Space): show the other side the new tags.
  async function refresh() {
    for (const peer of peers) {
      hello(peer).catch((err) => log('family link: hello failed', err && err.message));
    }
  }

  // The Vault or a Library changed: every proven connection is checked again, and one whose key is
  // no longer listed loses the scope.
  async function recheck() {
    for (const peer of peers) {
      for (const [scope, { key }] of Array.from(peer.proven)) {
        const still = await check(scope, key, null, null, null).catch(() => false);
        if (still) continue;
        peer.proven.delete(scope);
        onProof(peer.mux, scope, false, key);
      }
    }
  }

  function proven() {
    const out = [];
    for (const peer of peers) for (const [scope, { key }] of peer.proven) out.push({ scope, key });
    return out;
  }

  function reset() {
    for (const peer of Array.from(peers)) {
      try {
        peer.channel.close();
      } catch {}
    }
    peers.clear();
  }

  return { install, refresh, recheck, proven, reset };
}

/**
 * Whether `publicKey` (hex) signs for writer core `key` (hex): the core's default manifest (one
 * ed25519 signer, `manifestVersion`) gives `key`, or a legacy core whose key is the public key.
 * `coreKey(manifest) -> bytes` is Hypercore.key.
 */
export function signsForCore({ b4a, coreKey }, key, publicKey, manifestVersions = [1, 0]) {
  if (!KEY_RE.test(key || '') || !KEY_RE.test(publicKey || '')) return false;
  if (key === publicKey) return true;
  const pk = b4a.from(publicKey, 'hex');
  for (const version of manifestVersions) {
    try {
      const k = coreKey({ version, signers: [{ publicKey: pk }] });
      if (k && b4a.toString(k, 'hex') === key) return true;
    } catch {}
  }
  return false;
}
