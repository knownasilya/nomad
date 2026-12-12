// The proof behind Family-only drives (shared/family-link.mjs, ADR-0054 §4): two of the user's
// Devices prove their Vault to each other, a member proves their Space, a stranger proves nothing and
// is never sent a key, a lie fails, and a recheck takes away a scope whose key is gone.

import { describe, it, expect, beforeAll } from 'vitest'
import { EventEmitter } from 'events'
import { createRequire } from 'module'
import { pathToFileURL } from 'url'
import path from 'path'
import { createFamilyLink, decodeFrame, encodeFrame, proofMessage, scopeTag, signsForCore, FRAME } from '../../shared/family-link.mjs'

async function loadDep (name) {
  const rq = createRequire(path.join(process.cwd(), 'app', 'package.json'))
  const m = await import(pathToFileURL(rq.resolve(name)).href)
  return m.default ?? m
}

let Protomux, c, b4a, SecretStream, crypto, sodium, Hypercore

beforeAll(async () => {
  ;[Protomux, c, b4a, SecretStream, crypto, sodium] = await Promise.all(
    ['protomux', 'compact-encoding', 'b4a', '@hyperswarm/secret-stream', 'hypercore-crypto', 'sodium-universal'].map(loadDep)
  )
  const rq = createRequire(createRequire(path.join(process.cwd(), 'app', 'package.json')).resolve('corestore'))
  Hypercore = rq('hypercore')
})

const hash = (bytes) => {
  const out = b4a.alloc(32)
  sodium.crypto_generichash(out, bytes)
  return out
}
const hex = (b) => b4a.toString(b, 'hex')
const VAULT = 'aa'.repeat(32)
const OTHER_VAULT = 'bb'.repeat(32)
const LIB = 'cc'.repeat(32)

function fakeSwarm () {
  const swarm = new EventEmitter()
  swarm.connections = new Set()
  swarm.connect = (conn) => { swarm.connections.add(conn); swarm.emit('connection', conn) }
  return swarm
}

const until = async (fn, ms = 3000) => {
  const end = Date.now() + ms
  while (!fn()) {
    if (Date.now() > end) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 10))
  }
}

// A Device with a key pair per scope. `listed`: what its Vault and Libraries list, by scope id.
function device ({ vault = VAULT, spaces = [], listed, lie = false }) {
  const swarm = fakeSwarm()
  const keys = new Map() // scope id -> key pair
  const scopeList = [{ id: 'vault', key: vault }, ...spaces.map((l) => ({ id: 'space:' + l, key: l }))]
  for (const s of scopeList) keys.set(s.id, crypto.keyPair())
  const proofs = []
  const sentFrames = []
  const link = createFamilyLink({
    swarm,
    Protomux,
    c,
    b4a,
    hash,
    randomHex: () => hex(crypto.randomBytes(32)),
    scopes: async () =>
      scopeList.map((s) => {
        const kp = keys.get(s.id)
        return {
          id: s.id,
          key: s.key,
          writerKey: hex(kp.publicKey),
          publicKey: hex(kp.publicKey),
          sign: (m) => hex(crypto.sign(b4a.from(m), lie ? crypto.keyPair().secretKey : kp.secretKey))
        }
      }),
    check: async (scope, key, publicKey, message, sig) => {
      if (!(listed[scope] || new Set()).has(key)) return false
      if (message === null) return true
      return key === publicKey && crypto.verify(b4a.from(message), b4a.from(sig, 'hex'), b4a.from(publicKey, 'hex'))
    },
    onProof: (mux, scope, up, key) => proofs.push({ scope, up, key })
  })
  link.install()
  const addSpace = (lib) => {
    scopeList.push({ id: 'space:' + lib, key: lib })
    keys.set('space:' + lib, crypto.keyPair())
  }
  return { swarm, link, keys, proofs, sentFrames, addSpace, keyOf: (scope) => hex(keys.get(scope).publicKey) }
}

function connect (a, b) {
  const sa = new SecretStream(true)
  const sb = new SecretStream(false)
  sa.rawStream.pipe(sb.rawStream).pipe(sa.rawStream)
  a.swarm.connect(sa)
  b.swarm.connect(sb)
  return { sa, sb }
}

describe('family link', () => {
  it('two Devices of one Vault prove it to each other', async () => {
    const listed = { vault: new Set() }
    const a = device({ listed })
    const b = device({ listed })
    listed.vault.add(a.keyOf('vault')).add(b.keyOf('vault'))
    connect(a, b)
    await until(() => a.proofs.length && b.proofs.length)
    expect(a.proofs[0]).toMatchObject({ scope: 'vault', up: true, key: b.keyOf('vault') })
    expect(b.proofs[0]).toMatchObject({ scope: 'vault', up: true, key: a.keyOf('vault') })
  })

  it('a member proves the Space, and not the Vault', async () => {
    const mine = { vault: new Set(), ['space:' + LIB]: new Set() }
    const theirs = { vault: new Set(), ['space:' + LIB]: new Set() }
    const me = device({ spaces: [LIB], listed: mine })
    const them = device({ vault: OTHER_VAULT, spaces: [LIB], listed: theirs })
    mine.vault.add(me.keyOf('vault'))
    mine['space:' + LIB].add(me.keyOf('space:' + LIB)).add(them.keyOf('space:' + LIB))
    theirs['space:' + LIB].add(me.keyOf('space:' + LIB)).add(them.keyOf('space:' + LIB))
    connect(me, them)
    await until(() => me.proofs.length && them.proofs.length)
    await new Promise((r) => setTimeout(r, 100))
    expect(me.proofs.map((p) => p.scope)).toEqual(['space:' + LIB])
    expect(them.proofs.map((p) => p.scope)).toEqual(['space:' + LIB])
  })

  it('a stranger proves nothing, and is never sent a key', async () => {
    const listed = { vault: new Set() }
    const me = device({ spaces: [LIB], listed })
    listed.vault.add(me.keyOf('vault'))
    const stranger = device({ vault: OTHER_VAULT, listed: { vault: new Set() } })
    // A proof is sent only for a tag both sides showed, and they share none: neither side's check
    // ever runs, so neither ever got the other's keys.
    connect(me, stranger)
    await new Promise((r) => setTimeout(r, 300))
    expect(me.proofs).toEqual([])
    expect(stranger.proofs).toEqual([])
  })

  it('a Device that signs with another key fails', async () => {
    const listed = { vault: new Set() }
    const a = device({ listed })
    const liar = device({ listed, lie: true })
    listed.vault.add(a.keyOf('vault')).add(liar.keyOf('vault'))
    connect(a, liar)
    await until(() => liar.proofs.length)
    await new Promise((r) => setTimeout(r, 150))
    expect(a.proofs).toEqual([]) // the liar's proof failed
    expect(liar.proofs[0]).toMatchObject({ scope: 'vault', up: true })
  })

  it('a key that is no longer listed loses its scope on a recheck', async () => {
    const listed = { vault: new Set() }
    const a = device({ listed })
    const b = device({ listed })
    listed.vault.add(a.keyOf('vault')).add(b.keyOf('vault'))
    connect(a, b)
    await until(() => a.proofs.length)
    listed.vault.delete(b.keyOf('vault'))
    await a.link.recheck()
    expect(a.proofs.at(-1)).toMatchObject({ scope: 'vault', up: false, key: b.keyOf('vault') })
  })

  it('proves a scope this Device joins after connecting', async () => {
    const mine = { vault: new Set(), ['space:' + LIB]: new Set() }
    const me = device({ spaces: [LIB], listed: mine })
    const them = device({ vault: OTHER_VAULT, listed: { vault: new Set() } })
    connect(me, them)
    await new Promise((r) => setTimeout(r, 200))
    expect(me.proofs).toEqual([])
    them.addSpace(LIB)
    mine['space:' + LIB].add(them.keyOf('space:' + LIB))
    await them.link.refresh()
    await until(() => me.proofs.length)
    expect(me.proofs[0]).toMatchObject({ scope: 'space:' + LIB, up: true })
  })
})

describe('frames and keys', () => {
  it('drops malformed frames', () => {
    expect(decodeFrame(b4a, b4a.from('nope'))).toBe(null)
    expect(decodeFrame(b4a, encodeFrame(b4a, { t: FRAME.HELLO, nonce: 'x', tags: [] }))).toBe(null)
    expect(decodeFrame(b4a, encodeFrame(b4a, { t: FRAME.PROOF, tag: 'aa'.repeat(32), key: 'bb'.repeat(32), publicKey: 'cc'.repeat(32), sig: 'z' }))).toBe(null)
    const ok = decodeFrame(b4a, encodeFrame(b4a, { t: FRAME.HELLO, nonce: 'aa'.repeat(32), tags: ['bb'.repeat(32), 'bad'] }))
    expect(ok.tags).toEqual(['bb'.repeat(32)])
  })

  it('binds a proof to its connection and scope', () => {
    expect(proofMessage('n', 'h', 't')).toBe('nomad/family\nn\nh\nt')
    expect(scopeTag({ b4a, hash }, VAULT, 'aa')).not.toBe(scopeTag({ b4a, hash }, VAULT, 'bb'))
    expect(scopeTag({ b4a, hash }, VAULT, 'aa')).not.toBe(scopeTag({ b4a, hash }, LIB, 'aa'))
  })

  it('knows which public key signs for a writer core', async () => {
    const os = await import('os')
    const fs = await import('fs')
    const Corestore = await loadDep('corestore')
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'family-link-'))
    const store = new Corestore(dir)
    try {
      const core = store.get({ name: 'local' })
      await core.ready()
      const pk = hex(core.keyPair.publicKey)
      expect(signsForCore({ b4a, coreKey: Hypercore.key }, hex(core.key), pk)).toBe(true)
      expect(signsForCore({ b4a, coreKey: Hypercore.key }, hex(core.key), hex(crypto.keyPair().publicKey))).toBe(false)
      expect(signsForCore({ b4a, coreKey: Hypercore.key }, pk, pk)).toBe(true) // a legacy core
    } finally {
      await store.close()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
