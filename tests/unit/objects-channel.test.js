// The network side of a Nomad object (app/bg/objects/channel.ts): Writers prove themselves on the
// object's channel, the lowest Writer online is the host, and a Device that doesn't write the drive
// relays its calls to a Writer, which appends them. Real Autobases over corestore stream pairs.

import { describe, it, expect, beforeAll } from 'vitest'
import { createRequire } from 'module'
import { pathToFileURL } from 'url'
import { EventEmitter } from 'events'
import path from 'path'
import os from 'os'
import fs from 'fs'
import { createFsCore, AUTOBASE_OPTS } from '../../shared/fs-core.mjs'
import * as O from '../../shared/objects.mjs'
import { createObjectChannel, channelId } from '../../app/bg/objects/channel.ts'

let Autobase, Hyperbee, Corestore, b4a
let open, apply

async function loadAppDep (name) {
  const rq = createRequire(path.join(process.cwd(), 'app', 'package.json'))
  const m = await import(pathToFileURL(rq.resolve(name)).href)
  return m.default ?? m
}

beforeAll(async () => {
  ;[Autobase, Hyperbee, Corestore, b4a] = await Promise.all(['autobase', 'hyperbee', 'corestore', 'b4a'].map(loadAppDep))
  ;({ open, apply } = createFsCore({ Hyperbee, b4a }))
})

async function until (fn, ms = 10000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await fn()) return
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error('timed out')
}

const hex = (b) => b4a.toString(b, 'hex')
const swarmOf = (conn) => Object.assign(new EventEmitter(), { connections: new Set([conn]) })

describe('object channel', () => {
  it('names the channel by drive and object', () => {
    expect(hex(channelId('ab'.repeat(32), 'bakery'))).not.toBe(hex(channelId('ab'.repeat(32), 'other')))
    expect(channelId('ab'.repeat(32), 'bakery')).toHaveLength(32)
  })

  it('elects the Writer host and relays a visitor’s call to it', { timeout: 30000 }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'objects-channel-'))
    const sa = new Corestore(path.join(dir, 'a'))
    const sc = new Corestore(path.join(dir, 'c'))
    const A = new Autobase(sa.namespace('a'), null, { ...AUTOBASE_OPTS, open, apply })
    await A.ready()
    const C = new Autobase(sc, A.key, { ...AUTOBASE_OPTS, open, apply })
    await C.ready()
    const s1 = sa.replicate(true)
    const s2 = sc.replicate(false)
    s1.pipe(s2).pipe(s1)
    await A.append({ op: 'put', path: '/x', metadata: { mtime: 0, ctime: 0 }, value: '' })
    await A.update()
    const calls = []
    const drive = hex(A.key)
    const a = createObjectChannel({
      driveKey: drive,
      name: 'bakery',
      swarm: swarmOf(s1.noiseStream),
      store: sa,
      base: () => A,
      myWriterKey: () => hex(A.local.key),
      onCall: async (action, args) => {
        calls.push([action, args])
        return { id: 'f'.repeat(32), applied: true }
      },
      onPeersChanged: () => {}
    })
    let changed = 0
    const c = createObjectChannel({
      driveKey: drive,
      name: 'bakery',
      swarm: swarmOf(s2.noiseStream),
      store: sc,
      base: () => C,
      myWriterKey: () => null,
      onCall: async () => { throw new Error('not a writer') },
      onPeersChanged: () => { changed++ }
    })
    try {
      await until(() => c.writersOnline().length === 1)
      expect(c.writersOnline()).toEqual([hex(A.local.key)])
      expect(changed).toBeGreaterThan(0)
      expect(a.isHost()).toBe(true)
      expect(c.isHost()).toBe(false)
      expect(a.writersOnline()).toEqual([hex(A.local.key)])

      await expect(c.relay('order', { item: 'bread', qty: 1 })).resolves.toEqual({ id: 'f'.repeat(32), applied: true })
      expect(calls).toEqual([['order', { item: 'bread', qty: 1 }]])
      await expect(c.relay('bad name', null)).rejects.toThrow(/action/)
      // A visitor can't take relayed calls.
      await expect(a.relay('order', null)).rejects.toThrow(/No one who writes/)

      for (let i = 1; i < O.RELAY_LIMIT; i++) await c.relay('order', { i })
      await expect(c.relay('order', {})).rejects.toThrow(/Too many/)
    } finally {
      a.close()
      c.close()
      for (const s of [s1, s2]) s.destroy()
      await Promise.all([A.close(), C.close()])
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
  // Protomux refuses an open nobody asked for. A Device that opens the object while already
  // connected to one that has it open (a page opened later, a kept object at start) must still pair.
  it('pairs when one Device opens the object long after the other', { timeout: 30000 }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'objects-channel-late-'))
    const sa = new Corestore(path.join(dir, 'a'))
    const sc = new Corestore(path.join(dir, 'c'))
    const A = new Autobase(sa.namespace('a'), null, { ...AUTOBASE_OPTS, open, apply })
    await A.ready()
    const C = new Autobase(sc, A.key, { ...AUTOBASE_OPTS, open, apply })
    await C.ready()
    const s1 = sa.replicate(true)
    const s2 = sc.replicate(false)
    s1.pipe(s2).pipe(s1)
    await A.append({ op: 'put', path: '/x', metadata: { mtime: 0, ctime: 0 }, value: '' })
    await A.update()
    await until(async () => (await C.update(), C.view.core.length > 0))
    const drive = hex(A.key)
    const base = { driveKey: drive, name: 'bakery', onPeersChanged: () => {} }
    const a = createObjectChannel({ ...base, swarm: swarmOf(s1.noiseStream), store: sa, base: () => A, myWriterKey: () => hex(A.local.key), onCall: async () => 'taken' })
    await new Promise((r) => setTimeout(r, 500))
    const c = createObjectChannel({ ...base, swarm: swarmOf(s2.noiseStream), store: sc, base: () => C, myWriterKey: () => null, onCall: async () => null })
    try {
      await until(() => c.writersOnline().length === 1)
      await expect(c.relay('order', {})).resolves.toBe('taken')
    } finally {
      a.close()
      c.close()
      for (const s of [s1, s2]) s.destroy()
      await Promise.all([A.close(), C.close()])
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
