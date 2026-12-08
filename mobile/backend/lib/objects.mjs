// nomad.objects for drive pages on the phone (ADR-0052 amendment 2): the same object as desktop's,
// run by the same files. shared/objects-runtime.mjs reads, folds and writes; the code runs in
// shared/objects-sandbox.mjs on QuickJS (the same release as desktop's, WebAssembly inlined, see
// objects-quickjs.mjs); shared/objects-channel.mjs is the `nomad/object` Protomux channel, so a
// phone that doesn't write the drive relays its calls to a computer that does, and a phone that
// writes it takes a visitor's calls and fires alarms like desktop.
//
// The page's drive comes from its tab (lib/objectsBridge.ts), never from the page. An object opens
// the first time a page of its drive asks for it and stays open while the backend runs; the phone
// keeps no list of objects to open at start (desktop's objects.json), since its backend stops soon
// after the app leaves the screen.
//
// A tab leaving its drive closes the drive's Autobase (DriveManager.release), so every read goes
// through getBase(), which opens it again, and the update listener follows the base it gets.
//
// Everything is passed in, so this runs under Node in tests: no bare imports here.

import * as O from '../../../shared/objects.mjs'
import { createObject } from '../../../shared/objects-runtime.mjs'
import { createObjectChannel } from '../../../shared/objects-channel.mjs'
import { writerProofs } from '../../../shared/writer-proof.mjs'

const KEY_RE = /^[0-9a-f]{64}$/

/**
 * swarm, store     the backend's Hyperswarm and Corestore
 * getBase(keyHex)  -> Promise<the drive's open Autobase> (opening it again if a tab closed it)
 * peekBase(keyHex) -> the drive's Autobase if it is open now, or null
 * readFile(base, path) -> Promise<bytes | null>
 * putInline(base, path, text) -> Promise<void>   append a small inline record and update
 * createSandbox(source, filename) -> Promise<Sandbox>
 * emit({ drive, name, version })   an object's state or info changed
 * lib              { Protomux, c, b4a, crypto (hypercore-crypto), sha256(buf) -> buf, randomHex(bytes) }
 */
export function createPhoneObjects ({ swarm, store, getBase, peekBase, readFile, putInline, createSandbox, emit, lib }) {
  const { b4a, crypto } = lib
  const proofs = writerProofs({ b4a, crypto })
  const hex = (b) => b4a.toString(b, 'hex')
  const open = new Map() // drive/name -> Promise<entry>
  const signers = new Map() // writer key -> its signing key

  async function signerOf (writer) {
    let k = signers.get(writer)
    if (!k) {
      k = await proofs.writerSignerKey(store, writer)
      signers.set(writer, k)
    }
    return k
  }

  // A key that writes or wrote the drive: its creator, or any key its writer set ever had.
  async function everWriter (base, writer) {
    const key = b4a.from(writer, 'hex')
    if (b4a.equals(key, base.key)) return true
    if (!base.system) return false
    return !!(await base.system.get(key))
  }

  const writerKeyOf = (base) => (base && base.writable && base.local && base.local.keyPair && base.local.keyPair.secretKey ? hex(base.local.key) : null)

  function ioFor (drive, name) {
    let attached = null // the base the update listener is on
    let listener = null
    let timer = null
    let onChange = null

    const on = () => {
      if (timer) return
      timer = setTimeout(() => {
        timer = null
        if (onChange) onChange()
      }, 150)
    }
    function follow (base) {
      if (!onChange || base === attached) return
      if (attached) attached.removeListener('update', listener)
      attached = base
      listener = on
      base.on('update', listener)
    }
    async function current () {
      const base = await getBase(drive)
      if (!base) throw new Error('This drive isn’t open on this phone')
      follow(base)
      return base
    }
    const now = () => peekBase(drive) || attached

    return {
      async readCode () {
        const buf = await readFile(await current(), O.codePath(name))
        return buf ? b4a.toString(buf) : null
      },
      async listMessages () {
        const base = await current()
        const prefix = O.logPrefix(name)
        const out = []
        for await (const node of base.view.createReadStream({ gte: prefix, lt: prefix + '￿' })) {
          if (!node.value || !node.key.endsWith('.json')) continue
          const buf = await readFile(base, node.key).catch(() => null)
          if (buf) out.push({ path: node.key, text: b4a.toString(buf) })
        }
        return out
      },
      async put (path, text) {
        await putInline(await current(), path, text)
      },
      writerKey: () => writerKeyOf(now()),
      sign (text) {
        const base = now()
        return hex(crypto.sign(b4a.from(text), base.local.keyPair.secretKey))
      },
      async verify (msg) {
        const base = await current()
        if (!(await everWriter(base, msg.writer))) return false
        return crypto.verify(b4a.from(O.signedText(msg)), b4a.from(msg.sig, 'hex'), await signerOf(msg.writer))
      },
      // Whether the update listener is on the drive's open base (not one a tab closed since).
      following: () => !!attached && attached === peekBase(drive) && !attached.closing,
      onUpdate (fn) {
        onChange = fn
        const base = peekBase(drive)
        if (base) follow(base)
        return () => {
          onChange = null
          if (attached) attached.removeListener('update', listener)
          attached = null
          if (timer) clearTimeout(timer)
          timer = null
        }
      }
    }
  }

  async function load (drive, name) {
    const base = await getBase(drive)
    if (!base) throw new Error('nomad.objects needs a collaborative drive')
    const io = ioFor(drive, name)
    let object = null
    const entry = { drive, name, io, object: null, channel: null, writable: !!io.writerKey() }
    const channel = createObjectChannel({
      driveKey: drive,
      name,
      swarm,
      store,
      base: () => peekBase(drive),
      myWriterKey: io.writerKey,
      onCall: (action, args) => object.call(action, args, { relayed: true }),
      onPeersChanged: () => {
        if (object) object.hostChanged()
        emit({ drive, name, version: object ? object.version : 0 })
      },
      lib: { ...lib, proofs }
    })
    object = createObject({
      name,
      io,
      createSandbox,
      isHost: () => channel.isHost(),
      onChange: () => {
        const writable = !!io.writerKey()
        if (writable && !entry.writable) channel.writableChanged()
        entry.writable = writable
        emit({ drive, name, version: object.version })
      }
    })
    entry.object = object
    entry.channel = channel
    await object.open()
    return entry
  }

  function check (drive, name) {
    if (!KEY_RE.test(String(drive || ''))) throw new Error('nomad.objects works on a collaborative drive’s own pages')
    const err = O.nameError(name)
    if (err) throw new Error(err)
  }

  // The object, opened once.
  function get (drive, name) {
    try {
      check(drive, name)
    } catch (err) {
      return Promise.reject(err)
    }
    const k = `${drive}/${name}`
    let p = open.get(k)
    if (!p) {
      p = load(drive, name)
      open.set(k, p)
      p.catch(() => open.delete(k))
    }
    return p
  }

  // A page's call: this phone appends it when it writes the drive, else a Writer online does.
  async function call ({ driveKey, name, action, args }) {
    const o = await get(driveKey, String(name))
    if (o.object.info().writable) return o.object.call(String(action), args === undefined ? null : args)
    return o.channel.relay(String(action), args === undefined ? null : args)
  }

  async function read ({ driveKey, name }) {
    const o = await get(driveKey, String(name))
    // Its tab closed the base since: open it again and read what came in meanwhile.
    if (!o.io.following()) await o.object.refresh()
    return o.object.read(writerKeyOf(peekBase(driveKey)))
  }

  async function info ({ driveKey, name }) {
    const o = await get(driveKey, String(name))
    return { drive: driveKey, ...o.object.info(), peers: o.channel.peers().length, writersOnline: o.channel.writersOnline().length }
  }

  // A page listens for 'change': open the object so its events start.
  async function watch ({ driveKey, name }) {
    const o = await get(driveKey, String(name))
    return { version: o.object.version }
  }

  async function handle (msg) {
    switch (msg && msg.op) {
      case 'read': return read(msg)
      case 'call': return call(msg)
      case 'info': return info(msg)
      case 'watch': return watch(msg)
    }
    throw new Error('Unknown objects action')
  }

  async function closeAll () {
    for (const p of open.values()) {
      const o = await p.catch(() => null)
      if (!o) continue
      o.object.close()
      o.channel.close()
    }
    open.clear()
  }

  return { handle, get, call, read, info, watch, closeAll }
}
