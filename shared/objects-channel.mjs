// The network side of one Nomad object, on desktop (app/bg/objects/channel.ts) and the phone
// (mobile/backend/lib/objects.mjs): a Protomux channel `nomad/object` on every swarm connection,
// with id sha256('nomad-object\n' ‖ driveKey ‖ '/' ‖ name), so only Devices with the same object open
// pair. It carries three frames, each JSON:
//   0  PROOF  a Writer proof (ADR-0025 §5, bg/hyper/writer-proof.js), bound to this channel and connection
//   1  CALL   { rid, action, args }    a visitor asks a Writer to append its call
//   2  RESULT { rid, ok, value?, error? }
// Proofs say which online peers write the drive: the host is the lowest Writer key among them and
// this Device (shared/objects.mjs pickHost). A Device that doesn't write the drive relays its calls
// to the lowest Writer online, which appends them as `relayed` (caller null), at most RELAY_LIMIT a
// minute from one peer.

// Protomux, compact-encoding, b4a, sha256, random bytes and the Writer proofs (desktop's
// app/bg/hyper/writer-proof.js or shared/writer-proof.mjs, the same frame) are passed in as `lib`, so
// this file imports only the rules (Bare runs it).

import * as O from './objects.mjs'

const PROTOCOL = 'nomad/object'
const CALL_TIMEOUT_MS = 15000

// The channel id is sha256 of this text.
export function channelIdText (driveKeyHex, name) {
  return `nomad-object\n${driveKeyHex}/${name}`
}

/**
 * @typedef {object} ChannelDeps
 * @property {string} driveKey
 * @property {string} name
 * @property {any} swarm connections + 'connection' events
 * @property {any} store
 * @property {() => any} base the drive's Autobase
 * @property {() => string | null} myWriterKey
 * @property {(action: string, args: any) => Promise<any>} onCall a visitor's call, appended by this Writer
 * @property {() => void} onPeersChanged
 * @property {() => number} [now]
 * @property {{ Protomux: any, c: any, b4a: any, sha256: (buf: any) => any, randomHex: (bytes: number) => string, proofs: { makeWriterProof: Function, decodeWriterProof: Function, verifyWriterProof: Function } }} lib
 */

/**
 * @param {ChannelDeps} deps
 */
export function createObjectChannel (deps) {
  const { swarm } = deps
  const { Protomux, c, b4a, proofs, randomHex } = deps.lib
  const now = deps.now || Date.now
  const id = deps.lib.sha256(b4a.from(channelIdText(deps.driveKey, deps.name)))
  /** @type {Map<string, { channel: any, conn: any, writerKey: string | null, proofSent: boolean, open: boolean, calls: number[] }>} */
  const peers = new Map()
  /** @type {Map<string, { resolve: (v: any) => void, reject: (e: Error) => void, timer: any }>} */
  const waiting = new Map()
  let closed = false

  const peerIdOf = (conn) => (conn && conn.remotePublicKey ? b4a.toString(conn.remotePublicKey, 'hex') : null)
  const send = (peer, i, obj) => peer.channel.messages[i].send(b4a.from(JSON.stringify(obj)))
  const parse = (buf) => {
    try {
      return JSON.parse(b4a.toString(buf))
    } catch {
      return null
    }
  }

  function sendProof (peer) {
    if (peer.proofSent || !peer.open) return
    const proof = proofs.makeWriterProof(deps.base(), id, peer.conn.handshakeHash)
    if (!proof) return
    peer.proofSent = true
    send(peer, 0, proof)
  }

  async function onProof (peerId, buf) {
    const peer = peers.get(peerId)
    if (!peer) return
    const writerKey = await proofs.verifyWriterProof({
      base: deps.base(),
      store: deps.store,
      roomId: id,
      handshakeHash: peer.conn.handshakeHash,
      proof: proofs.decodeWriterProof(buf),
    })
    if (!writerKey || peers.get(peerId) !== peer) return
    peer.writerKey = writerKey
    deps.onPeersChanged()
  }

  async function onCall (peerId, buf) {
    const peer = peers.get(peerId)
    const frame = parse(buf)
    if (!peer || !frame || typeof frame.rid !== 'string' || frame.rid.length > 64) return
    const reply = (r) => {
      try {
        send(peer, 2, { rid: frame.rid, ...r })
      } catch {}
    }
    if (!deps.myWriterKey()) return reply({ ok: false, error: 'This Device doesn’t write the drive' })
    const err = O.relayCallError({ object: deps.name, action: frame.action, args: frame.args })
    if (err) return reply({ ok: false, error: err })
    const allowed = O.relayAllowed(peer.calls, now())
    peer.calls = allowed.times
    if (!allowed.ok) return reply({ ok: false, error: 'Too many calls; try again in a minute' })
    try {
      reply({ ok: true, value: await deps.onCall(frame.action, frame.args) })
    } catch (e) {
      reply({ ok: false, error: String((e && e.message) || e) })
    }
  }

  function onResult (buf) {
    const frame = parse(buf)
    const w = frame && waiting.get(frame.rid)
    if (!w) return
    waiting.delete(frame.rid)
    clearTimeout(w.timer)
    if (frame.ok) w.resolve(frame.value)
    else w.reject(new Error(String(frame.error || 'The call failed')))
  }

  // Every connection's mux this channel is paired on (see openOn).
  const paired = new Set()

  function openOn (conn) {
    const peerId = peerIdOf(conn)
    if (closed || !peerId || peers.has(peerId)) return
    let mux
    try {
      mux = Protomux.from(conn)
    } catch {
      return
    }
    // A peer that opens the object after this side did (a page opened it later, or the connection
    // came first) finds no channel left here: Protomux refuses an open nobody asked for, which closes
    // the channel on both sides. Pairing opens this side again when the peer's open arrives.
    if (!paired.has(mux)) {
      paired.add(mux)
      mux.pair({ protocol: PROTOCOL, id }, () => openOn(conn))
    }
    const channel = mux.createChannel({
      protocol: PROTOCOL,
      id,
      messages: [
        { encoding: c.buffer, onmessage: (buf) => onProof(peerId, buf).catch(() => {}) },
        { encoding: c.buffer, onmessage: (buf) => onCall(peerId, buf).catch(() => {}) },
        { encoding: c.buffer, onmessage: (buf) => onResult(buf) },
      ],
      onopen() {
        const peer = peers.get(peerId)
        if (!peer) return
        peer.open = true
        sendProof(peer)
      },
      onclose() {
        const was = peers.get(peerId)
        const had = was && was.writerKey
        peers.delete(peerId)
        if (had) deps.onPeersChanged()
      },
    })
    if (!channel) return
    peers.set(peerId, { channel, conn, writerKey: null, proofSent: false, open: false, calls: [] })
    channel.open()
  }

  const onConnection = (conn) => openOn(conn)
  swarm.on('connection', onConnection)
  for (const conn of swarm.connections) openOn(conn)

  // Writer keys online with this object open (proven), this Device's included.
  function writersOnline () {
    const keys = new Set()
    const mine = deps.myWriterKey()
    if (mine) keys.add(mine)
    for (const p of peers.values()) if (p.writerKey) keys.add(p.writerKey)
    return [...keys]
  }

  function isHost () {
    const mine = deps.myWriterKey()
    return !!mine && O.pickHost(writersOnline()) === mine
  }

  // A visitor's call: to the lowest Writer online.
  /** @returns {Promise<any>} */
  function relay (action, args) {
    const writers = [...peers.values()].filter((p) => p.writerKey && p.open).sort((a, b) => (a.writerKey < b.writerKey ? -1 : 1))
    if (!writers.length) return Promise.reject(new Error('No one who writes this drive is online to take the call'))
    const rid = randomHex(12)
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        waiting.delete(rid)
        reject(new Error('The call timed out'))
      }, CALL_TIMEOUT_MS)
      waiting.set(rid, { resolve, reject, timer })
      try {
        send(writers[0], 1, { rid, action, args: args === undefined ? null : args })
      } catch (e) {
        waiting.delete(rid)
        clearTimeout(timer)
        reject(e)
      }
    })
  }

  // This Device became a Writer: prove it to everyone.
  function writableChanged () {
    for (const p of peers.values()) sendProof(p)
  }

  function close () {
    closed = true
    if (swarm.removeListener) swarm.removeListener('connection', onConnection)
    for (const mux of paired) {
      try {
        mux.unpair({ protocol: PROTOCOL, id })
      } catch {}
    }
    paired.clear()
    for (const p of peers.values()) {
      try {
        p.channel.close()
      } catch {}
    }
    peers.clear()
    for (const w of waiting.values()) {
      clearTimeout(w.timer)
      w.reject(new Error('The object was closed'))
    }
    waiting.clear()
  }

  return {
    isHost,
    writersOnline,
    relay,
    writableChanged,
    close,
    peers: () => [...peers.entries()].filter(([, p]) => p.open).map(([peerId, p]) => ({ peerId, writerKey: p.writerKey })),
  }
}
