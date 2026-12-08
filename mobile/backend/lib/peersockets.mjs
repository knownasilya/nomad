// nomad.peersockets for drive pages on the phone: per-topic messages over the swarm connections,
// on the same wire as desktop (app/bg/web-apis/bg/peersockets.ts), so a phone and a computer with the
// same drive open talk to each other.
//
// Wire (keep equal to desktop's):
// - Protomux protocol 'nomad/peersocket', channel id sha256(driveKey ‖ '/' ‖ topic).
// - Message 0: the page's bytes. Message 1: a Writer proof (ADR-0025 §5), JSON
//   { writerKey, signature } where signature signs roomId ‖ handshakeHash with the drive's writer
//   key pair. A verified proof gives the peer's messages their `writerKey`.
//
// The page's drive comes from the tab the app opened (lib/types.ts NOMAD_SHIM posts only the topic),
// never from what the page says. Each page instance is a `conn` (the app's id for the tab's shim);
// its rooms close when the app says the page went away (closeConn).
//
// Everything is passed in, so this runs under Node in tests: no bare imports here.

const PROTOCOL = 'nomad/peersocket'
const KEY_RE = /^[0-9a-f]{64}$/
const CONN_RE = /^[A-Za-z0-9:_-]{1,80}$/
const MAX_TOPIC = 256
const MAX_MESSAGE = 1024 * 1024

/**
 * swarm      the backend's Hyperswarm (connections, 'connection' events)
 * store      its Corestore, to read a writer core's signer
 * getBase(keyHex) -> the drive's open Autobase (to prove this phone writes it, and check peers),
 *            or null
 * emit(event) to the app: { conn, kind: 'join'|'leave'|'writer'|'message', topic?, peerId,
 *            writerKey?, data? (base64) }
 * deps       { Protomux, c, b4a, crypto (hypercore-crypto), sha256(buf) -> buf }
 */
export function createPeersockets ({ swarm, store, getBase, emit, deps }) {
  const { Protomux, c, b4a, crypto, sha256 } = deps
  const rooms = new Map() // roomIdHex -> Room
  const watchers = new Set() // conn ids that called watch()
  const peerOf = (conn) => (conn && conn.remotePublicKey ? b4a.toString(conn.remotePublicKey, 'hex') : null)

  function roomIdFor (driveKeyHex, topic) {
    return sha256(b4a.concat([b4a.from(driveKeyHex, 'hex'), b4a.from('/'), b4a.from(String(topic))]))
  }

  // --- Writer proofs (desktop: app/bg/hyper/writer-proof.js) --------------------------------------

  function makeProof (base, roomId, handshakeHash) {
    const kp = base && base.local && base.local.keyPair
    if (!base || !base.writable || !kp || !kp.secretKey || !handshakeHash) return null
    const signature = crypto.sign(b4a.concat([roomId, handshakeHash]), kp.secretKey)
    return { writerKey: b4a.toString(base.local.key, 'hex'), signature: b4a.toString(signature, 'hex') }
  }

  function decodeProof (buf) {
    try {
      const o = JSON.parse(b4a.toString(buf))
      if (o && KEY_RE.test(o.writerKey) && /^[0-9a-f]{128}$/.test(o.signature)) return o
    } catch {}
    return null
  }

  async function signerOf (writerKeyHex) {
    const core = store.get({ key: b4a.from(writerKeyHex, 'hex') })
    try {
      await core.ready()
      const end = Date.now() + 3000
      while (!core.manifest && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 25))
      const signer = core.manifest && core.manifest.signers && core.manifest.signers[0]
      return signer && signer.publicKey ? signer.publicKey : b4a.from(writerKeyHex, 'hex')
    } finally {
      await core.close().catch(() => {})
    }
  }

  async function isWriter (base, key) {
    if (b4a.equals(key, base.key)) return true
    if (!base.system) return false
    const info = await base.system.get(key)
    return !!info && !info.isRemoved
  }

  async function verifyProof (base, roomId, handshakeHash, proof) {
    if (!base || !proof || !handshakeHash) return null
    try {
      const ok = crypto.verify(b4a.concat([roomId, handshakeHash]), b4a.from(proof.signature, 'hex'), await signerOf(proof.writerKey))
      if (!ok) return null
      const key = b4a.from(proof.writerKey, 'hex')
      if (await isWriter(base, key)) return proof.writerKey
      await base.update()
      return (await isWriter(base, key)) ? proof.writerKey : null
    } catch {
      return null
    }
  }

  // --- Rooms ----------------------------------------------------------------------------------------

  class Room {
    constructor (driveKey, topic) {
      this.driveKey = driveKey
      this.topic = topic
      this.id = roomIdFor(driveKey, topic)
      this.idHex = b4a.toString(this.id, 'hex')
      this.conns = new Set() // page instances in this room
      this.peers = new Map() // peerId -> { channel, msg, proof, conn, writerKey, proofSent, open }
    }

    push (kind, detail) {
      for (const conn of this.conns) emit({ conn, kind, topic: this.topic, ...detail })
    }

    sendProof (peer) {
      if (peer.proofSent) return
      const proof = makeProof(getBase(this.driveKey), this.id, peer.conn.handshakeHash)
      if (!proof) return
      peer.proofSent = true
      peer.proof.send(b4a.from(JSON.stringify(proof)))
    }

    async onProof (peerId, data) {
      const peer = this.peers.get(peerId)
      if (!peer) return
      const writerKey = await verifyProof(getBase(this.driveKey), this.id, peer.conn.handshakeHash, decodeProof(data))
      if (!writerKey || this.peers.get(peerId) !== peer) return
      peer.writerKey = writerKey
      this.push('writer', { peerId, writerKey })
    }

    openOnConn (conn) {
      const peerId = peerOf(conn)
      if (!peerId || this.peers.has(peerId)) return
      let mux
      try {
        mux = Protomux.from(conn)
      } catch {
        return
      }
      const room = this
      const channel = mux.createChannel({
        protocol: PROTOCOL,
        id: this.id,
        messages: [
          {
            encoding: c.buffer,
            onmessage (data) {
              const peer = room.peers.get(peerId)
              room.push('message', { peerId, writerKey: (peer && peer.writerKey) || null, data: b4a.toString(data, 'base64') })
            }
          },
          {
            encoding: c.buffer,
            onmessage (data) { room.onProof(peerId, data).catch(() => {}) }
          }
        ],
        onopen () {
          const peer = room.peers.get(peerId)
          if (!peer) return
          peer.open = true
          room.push('join', { peerId })
          room.sendProof(peer)
        },
        onclose () {
          const peer = room.peers.get(peerId)
          room.peers.delete(peerId)
          if (peer && peer.open) room.push('leave', { peerId })
        }
      })
      if (!channel) return
      this.peers.set(peerId, { channel, msg: channel.messages[0], proof: channel.messages[1], conn, writerKey: null, proofSent: false, open: false })
      channel.open()
    }

    sendTo (peerId, data) {
      const peer = this.peers.get(peerId)
      if (!peer || !peer.open) return false
      this.sendProof(peer)
      peer.msg.send(data)
      return true
    }

    close () {
      for (const peer of this.peers.values()) {
        try { peer.channel.close() } catch {}
      }
      this.peers.clear()
      rooms.delete(this.idHex)
    }
  }

  let listening = false
  function listen () {
    if (listening) return
    listening = true
    swarm.on('connection', (conn) => {
      try {
        for (const room of rooms.values()) room.openOnConn(conn)
        const peerId = peerOf(conn)
        if (!peerId) return
        for (const w of watchers) emit({ conn: w, kind: 'join', peerId, watch: true })
        conn.on('close', () => {
          for (const w of watchers) emit({ conn: w, kind: 'leave', peerId, watch: true })
        })
      } catch {}
    })
  }

  const roomKey = (conn, topic) => conn + '\n' + topic
  const joined = new Map() // conn + topic -> Room

  function check (driveKey, conn, topic) {
    if (!KEY_RE.test(String(driveKey || ''))) throw new Error('nomad.peersockets works on a drive page')
    if (!CONN_RE.test(String(conn || ''))) throw new Error('Bad page id')
    if (topic !== undefined && (typeof topic !== 'string' || !topic || topic.length > MAX_TOPIC)) throw new Error('A topic is a string')
  }

  // A page joins a topic. Returns the peers already there, so the page gets a 'join' (and 'writer')
  // for each, as desktop does for a second tab.
  function join ({ driveKey, conn, topic }) {
    check(driveKey, conn, topic)
    listen()
    const id = b4a.toString(roomIdFor(driveKey, topic), 'hex')
    let room = rooms.get(id)
    if (!room) {
      room = new Room(driveKey, topic)
      rooms.set(id, room)
    }
    room.conns.add(conn)
    joined.set(roomKey(conn, topic), room)
    for (const c of swarm.connections) room.openOnConn(c)
    const present = []
    for (const [peerId, peer] of room.peers) {
      if (peer.open) present.push({ peerId, writerKey: peer.writerKey || null })
    }
    return { peers: present }
  }

  function send ({ conn, topic, peerId, data }) {
    const room = joined.get(roomKey(conn, topic))
    if (!room) throw new Error('Join the topic first')
    const buf = b4a.from(String(data || ''), 'base64')
    if (buf.byteLength > MAX_MESSAGE) throw new Error('Message too large')
    return room.sendTo(String(peerId), buf)
  }

  function leave ({ conn, topic }) {
    const key = roomKey(conn, topic)
    const room = joined.get(key)
    if (!room) return false
    joined.delete(key)
    room.conns.delete(conn)
    if (!room.conns.size) room.close()
    return true
  }

  // Every swarm connection, like desktop's watch(): the ones open now, then as they come and go.
  function watch ({ conn }) {
    if (!CONN_RE.test(String(conn || ''))) throw new Error('Bad page id')
    listen()
    watchers.add(conn)
    const peers = []
    for (const c of swarm.connections) {
      const peerId = peerOf(c)
      if (peerId) peers.push(peerId)
    }
    return { peers }
  }

  // The page went away (navigated, reloaded, its tab closed): drop everything it joined.
  function closeConn ({ conn }) {
    watchers.delete(conn)
    for (const [key, room] of [...joined]) {
      if (!key.startsWith(conn + '\n')) continue
      joined.delete(key)
      room.conns.delete(conn)
      if (!room.conns.size) room.close()
    }
    return true
  }

  // Close every page of a tab: its conns all start with `${prefix}`.
  function closeTab ({ prefix }) {
    const p = String(prefix || '')
    if (!p) return false
    const conns = new Set([...watchers].filter((x) => x.startsWith(p)))
    for (const key of joined.keys()) {
      const conn = key.split('\n')[0]
      if (conn.startsWith(p)) conns.add(conn)
    }
    for (const conn of conns) closeConn({ conn })
    return true
  }

  async function handle (msg) {
    switch (msg && msg.action) {
      case 'join': return join(msg)
      case 'send': return send(msg)
      case 'leave': return leave(msg)
      case 'watch': return watch(msg)
      case 'close': return closeConn(msg)
      case 'closeTab': return closeTab(msg)
    }
    throw new Error('Unknown peersockets action')
  }

  return { handle, join, send, leave, watch, closeConn, closeTab, roomIdFor, rooms }
}
