// nomad.peersockets on the phone (mobile/backend/lib/peersockets.mjs) speaks desktop's wire
// (app/bg/web-apis/bg/peersockets.ts): the same Protomux protocol and channel id, the same two
// messages, and desktop's Writer proof (app/bg/hyper/writer-proof.js). One side here is the phone's
// rooms; the other is a channel built the way desktop's Room builds it, over real Autobases
// replicating on a corestore stream pair.
//
// Deps load from app/node_modules (the repo root has none, see fs-core.mjs header).

import { describe, it, expect, beforeAll } from 'vitest'
import { createRequire } from 'module'
import { pathToFileURL } from 'url'
import { createHash } from 'crypto'
import path from 'path'
import os from 'os'
import fs from 'fs'
import { createFsCore, AUTOBASE_OPTS } from '../../shared/fs-core.mjs'
import { makeWriterProof, decodeWriterProof, verifyWriterProof } from '../../app/bg/hyper/writer-proof.js'
import { createPeersockets } from '../../mobile/backend/lib/peersockets.mjs'

let Autobase, Hyperbee, Corestore, Protomux, c, b4a, hcrypto
let open, apply

async function loadAppDep (name) {
  const rq = createRequire(path.join(process.cwd(), 'app', 'package.json'))
  const m = await import(pathToFileURL(rq.resolve(name)).href)
  return m.default ?? m
}

beforeAll(async () => {
  ;[Autobase, Hyperbee, Corestore, Protomux, c, b4a, hcrypto] = await Promise.all(
    ['autobase', 'hyperbee', 'corestore', 'protomux', 'compact-encoding', 'b4a', 'hypercore-crypto'].map(loadAppDep)
  )
  ;({ open, apply } = createFsCore({ Hyperbee, b4a }))
})

const hex = (b) => b4a.toString(b, 'hex')
const sha256 = (buf) => createHash('sha256').update(buf).digest()
// Desktop's _roomId.
const desktopRoomId = (driveKey, topic) => createHash('sha256').update(driveKey).update('/').update(topic).digest()

async function until (fn, ms = 10000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await fn()) return
    await new Promise((r) => setTimeout(r, 10))
  }
  throw new Error('timed out')
}

// A = the phone (made the drive), B = desktop (added as a writer). One connection between them.
async function withPair (fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mobile-peersockets-'))
  const sa = new Corestore(path.join(dir, 'a'))
  const sb = new Corestore(path.join(dir, 'b'))
  const A = new Autobase(sa.namespace('a'), null, { ...AUTOBASE_OPTS, open, apply })
  await A.ready()
  const B = new Autobase(sb, A.key, { ...AUTOBASE_OPTS, open, apply })
  await B.ready()
  const s1 = sa.replicate(true)
  const s2 = sb.replicate(false)
  s1.pipe(s2).pipe(s1)
  await A.append({ addWriter: hex(B.local.key) })
  await A.update()
  await until(async () => (await B.update(), B.writable))
  const events = []
  const phone = createPeersockets({
    swarm: { connections: new Set([s1.noiseStream]), on () {} },
    store: sa,
    getBase: (k) => (k === hex(A.key) ? A : null),
    emit: (e) => events.push(e),
    deps: { Protomux, c, b4a, crypto: hcrypto, sha256 }
  })
  try {
    await fn({ A, B, sa, sb, phone, events, conn: { a: s1.noiseStream, b: s2.noiseStream } })
  } finally {
    for (const s of [s1, s2]) s.destroy()
    await Promise.all([A.close(), B.close()])
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

// A peersocket channel built as desktop's Room builds it.
function desktopRoom ({ base, store, conn, topic }) {
  const id = desktopRoomId(base.key, topic)
  const got = { opened: false, messages: [], writerKey: null }
  const channel = Protomux.from(conn).createChannel({
    protocol: 'nomad/peersocket',
    id,
    messages: [
      { encoding: c.buffer, onmessage (data) { got.messages.push(b4a.toString(data)) } },
      {
        encoding: c.buffer,
        async onmessage (data) {
          got.writerKey = await verifyWriterProof({ base, store, roomId: id, handshakeHash: conn.handshakeHash, proof: decodeWriterProof(data) })
        }
      }
    ],
    onopen () {
      got.opened = true
      const proof = makeWriterProof(base, id, conn.handshakeHash)
      channel.messages[1].send(b4a.from(JSON.stringify(proof)))
    }
  })
  channel.open()
  return { got, send: (text) => channel.messages[0].send(b4a.from(text)) }
}

describe('phone peersockets', () => {
  it('uses desktop’s channel id', async () => {
    const phone = createPeersockets({ swarm: { connections: new Set(), on () {} }, store: null, getBase: () => null, emit () {}, deps: { Protomux, c, b4a, crypto: hcrypto, sha256 } })
    const key = 'ab'.repeat(32)
    expect(hex(phone.roomIdFor(key, 'chat'))).toBe(hex(desktopRoomId(b4a.from(key, 'hex'), 'chat')))
    expect(hex(phone.roomIdFor(key, 'é/x'))).toBe(hex(desktopRoomId(b4a.from(key, 'hex'), 'é/x')))
  })

  it('talks to a desktop peer: join, writer proofs both ways, messages both ways', async () => {
    await withPair(async ({ A, B, sa, sb, phone, events, conn }) => {
      const desk = desktopRoom({ base: B, store: sb, conn: conn.b, topic: 'chat' })
      const page = 'tab_1_1:abc:t1'
      const joined = phone.join({ driveKey: hex(A.key), conn: page, topic: 'chat' })
      expect(joined.peers).toEqual([])
      const peerId = hex(conn.a.remotePublicKey)

      await until(() => events.some((e) => e.kind === 'join'))
      expect(events.find((e) => e.kind === 'join')).toEqual({ conn: page, kind: 'join', topic: 'chat', peerId })
      // Desktop proved it writes the drive; the phone checked it.
      await until(() => events.some((e) => e.kind === 'writer'))
      expect(events.find((e) => e.kind === 'writer')).toMatchObject({ peerId, writerKey: hex(B.local.key) })
      // The phone proved it too, and desktop's verifier took it.
      await until(() => desk.got.writerKey)
      expect(desk.got.writerKey).toBe(hex(A.local.key))

      desk.send('hello phone')
      await until(() => events.some((e) => e.kind === 'message'))
      const m = events.find((e) => e.kind === 'message')
      expect(m).toMatchObject({ conn: page, topic: 'chat', peerId, writerKey: hex(B.local.key) })
      expect(b4a.toString(b4a.from(m.data, 'base64'))).toBe('hello phone')

      expect(phone.send({ conn: page, topic: 'chat', peerId, data: b4a.toString(b4a.from('hello desktop'), 'base64') })).toBe(true)
      await until(() => desk.got.messages.length)
      expect(desk.got.messages).toEqual(['hello desktop'])

      // A second page on the same drive and topic learns the peer already there.
      const again = phone.join({ driveKey: hex(A.key), conn: 'tab_2_1:def:t1', topic: 'chat' })
      expect(again.peers).toEqual([{ peerId, writerKey: hex(B.local.key) }])
    })
  })

  it('a peer on another topic never reaches the page', async () => {
    await withPair(async ({ A, B, sb, phone, events, conn }) => {
      const desk = desktopRoom({ base: B, store: sb, conn: conn.b, topic: 'other' })
      phone.join({ driveKey: hex(A.key), conn: 'tab_1_1:abc:t1', topic: 'chat' })
      await new Promise((r) => setTimeout(r, 300))
      expect(desk.got.opened).toBe(false)
      expect(events).toEqual([])
    })
  })

  it('closes a page’s topics, and the room with its last page', async () => {
    await withPair(async ({ A, phone }) => {
      const key = hex(A.key)
      phone.join({ driveKey: key, conn: 'tab_1_1:abc:t1', topic: 'chat' })
      phone.join({ driveKey: key, conn: 'tab_1_1:abc:t2', topic: 'draw' })
      phone.join({ driveKey: key, conn: 'tab_2_1:xyz:t1', topic: 'chat' })
      expect(phone.rooms.size).toBe(2)
      phone.closeTab({ prefix: 'tab_1_1:' })
      expect(phone.rooms.size).toBe(1)
      expect(() => phone.send({ conn: 'tab_1_1:abc:t1', topic: 'chat', peerId: 'x', data: '' })).toThrow(/Join/)
      phone.leave({ conn: 'tab_2_1:xyz:t1', topic: 'chat' })
      expect(phone.rooms.size).toBe(0)
    })
  })

  it('refuses a page without a drive, a bad id or topic, and big messages', async () => {
    await withPair(async ({ A, phone }) => {
      const key = hex(A.key)
      await expect(phone.handle({ action: 'join', driveKey: '', conn: 'tab_1:a:t1', topic: 'x' })).rejects.toThrow(/drive page/)
      await expect(phone.handle({ action: 'join', driveKey: key, conn: 'bad id', topic: 'x' })).rejects.toThrow(/page id/)
      await expect(phone.handle({ action: 'join', driveKey: key, conn: 'tab_1:a:t1', topic: '' })).rejects.toThrow(/topic/)
      await expect(phone.handle({ action: 'nope' })).rejects.toThrow(/Unknown/)
      phone.join({ driveKey: key, conn: 'tab_1:a:t1', topic: 'x' })
      const big = b4a.toString(b4a.alloc(1024 * 1024 + 1), 'base64')
      expect(() => phone.send({ conn: 'tab_1:a:t1', topic: 'x', peerId: 'p', data: big })).toThrow(/too large/)
    })
  })
})
