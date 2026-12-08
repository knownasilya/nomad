// One Nomad object open on a Device (shared/objects.mjs has the rules): it reads the object's code
// and messages from its drive, folds them through the code in the sandbox (shared/objects-sandbox.mjs),
// writes this Device's own messages, and fires due alarms. Everything it touches is passed in (`io`),
// so the same file runs on desktop (app/bg/objects/index.ts), on the phone
// (mobile/backend/lib/objects.mjs) and in tests against real Autobases.

import * as O from './objects.mjs'

/**
 * @typedef {object} ObjectIO
 * @property {() => Promise<string | null>} readCode the code's text, or null when there is none
 * @property {() => Promise<Array<{ path: string, text: string }>>} listMessages every message file
 * @property {(path: string, text: string) => Promise<void>} put write one of this Device's messages
 * @property {() => string | null} writerKey this Device's writer key (hex) while it writes the drive, else null
 * @property {(text: string) => string} sign signature (hex) by this Device's writer key
 * @property {(msg: any) => Promise<boolean>} verify a real signature by a key that writes or wrote the drive
 * @property {(fn: () => void) => () => void} onUpdate the drive changed (here or replicated in)
 *
 * @typedef {object} ObjectDeps
 * @property {string} name
 * @property {ObjectIO} io
 * @property {(source: string, filename: string) => Promise<import('./objects-sandbox.mjs').Sandbox>} createSandbox
 * @property {() => boolean} [isHost] this Device is the object's host now (shared/objects-channel.mjs)
 * @property {() => void} [onChange]
 * @property {() => number} [now]
 * @property {() => string} [randomId] 32 hex characters
 *
 * @typedef {object} ObjectInfo
 * @property {string} name
 * @property {boolean} ready
 * @property {string | null} error why the code didn't load
 * @property {boolean} writable
 * @property {boolean} host
 * @property {number} messages
 * @property {number} applied
 * @property {Array<{ key: string, at: number, action: string }>} alarms
 * @property {Array<{ id: string, error: string }>} rejected
 */

const hexId = () => {
  let s = ''
  for (let i = 0; i < 32; i++) s += Math.floor(Math.random() * 16).toString(16)
  return s
}

/**
 * @param {ObjectDeps} deps
 */
export function createObject (deps) {
  const { name, io, createSandbox } = deps
  const now = deps.now || Date.now
  const randomId = deps.randomId || hexId
  const isHost = deps.isHost || (() => true)
  if (O.nameError(name)) throw new Error(O.nameError(name))

  /** @type {string | null} */
  let code = null
  /** @type {import('./objects-sandbox.mjs').Sandbox | null} */
  let sandbox = null
  /** @type {string | null} */
  let loadError = null
  /** @type {ReturnType<typeof O.createFold> | null} */
  let fold = null
  /** @type {any[]} */
  let messages = []; // valid messages, sorted
  const verified = new Set(); // ids whose signature checked out
  /** @type {Promise<any>} */
  let chain = Promise.resolve()
  let alarmTimer = null
  let closed = false
  /** @type {(() => void) | null} */
  let stopUpdates = null
  let version = 0

  /** @type {<T>(fn: () => Promise<T>) => Promise<T>} */
  const serial = (fn) => {
    const p = chain.then(fn, fn)
    chain = p.catch(() => {})
    return p
  }

  function newFold () {
    const sb = sandbox
    return O.createFold({
      initial: sb.initial(),
      run: (stateJson, msg, ctx) => sb.apply(stateJson, msg, { ...ctx, seed: O.seedOf(msg.id) }),
    })
  }

  async function loadCode () {
    const text = await io.readCode()
    if (text === code && (sandbox || loadError)) return false
    code = text
    if (sandbox) sandbox.dispose()
    sandbox = null
    loadError = null
    if (text === null) loadError = `This drive has no ${O.codePath(name)}`
    else if (text.length > O.MAX_CODE_BYTES) loadError = 'The object’s code is too large'
    else {
      try {
        sandbox = await createSandbox(text, O.codePath(name))
        sandbox.initial()
      } catch (e) {
        if (sandbox) sandbox.dispose()
        sandbox = null
        loadError = `The object’s code didn’t load: ${(e && e.message) || e}`
      }
    }
    return true
  }

  async function readMessages () {
    const out = []
    const ids = new Set()
    for (const { path, text } of await io.listMessages()) {
      let msg
      try {
        msg = JSON.parse(text)
      } catch {
        continue
      }
      if (O.messageError(msg) || msg.object !== name || O.messagePath(msg) !== path || ids.has(msg.id)) continue
      if (!verified.has(msg.id)) {
        if (!(await io.verify(msg).catch(() => false))) continue
        verified.add(msg.id)
      }
      ids.add(msg.id)
      out.push(msg)
    }
    return O.sortMessages(out)
  }

  // Read what's new and fold it in: from the start when the code changed or a message arrived that
  // sorts before what was already applied.
  function refresh () {
    return serial(async () => {
      if (closed) return
      const codeChanged = await loadCode()
      const next = await readMessages()
      if (!sandbox) {
        messages = next
        fold = null
      } else if (codeChanged || !fold) {
        fold = newFold()
        for (const m of next) fold.add(m)
      } else {
        const fresh = next.filter((m) => !fold.has(m.id))
        if (fresh.length && fresh.every((m) => fold.fits(m))) {
          for (const m of fresh) fold.add(m)
        } else if (fresh.length) {
          fold = newFold()
          for (const m of next) fold.add(m)
        }
      }
      const changed = codeChanged || next.length !== messages.length
      messages = next
      if (changed) {
        version++
        if (deps.onChange) deps.onChange()
      }
      armAlarms()
    })
  }

  async function append (fields) {
    const writer = io.writerKey()
    if (!writer) throw new Error('This Device doesn’t write this drive')
    const msg = O.makeMessage({ object: name, id: randomId(), seq: O.nextSeq(messages), writer, ...fields })
    msg.sig = io.sign(O.signedText(msg))
    verified.add(msg.id)
    await io.put(O.messagePath(msg), JSON.stringify(msg))
    return msg
  }

  // A Writer's call, or a visitor's relayed by this Writer (`relayed`). Resolves once the message is
  // written and folded: { id, seq, applied, error? }.
  async function call (action, args, { relayed = false } = {}) {
    const err = O.relayCallError({ object: name, action, args })
    if (err) throw new Error(err)
    await refresh()
    if (!sandbox) throw new Error(loadError || 'The object isn’t ready')
    const msg = await serial(() => append({ at: now(), action, args: args === undefined ? null : args, relayed }))
    await refresh()
    const rejected = fold && fold.rejected.find((r) => r.id === msg.id)
    return { id: msg.id, seq: msg.seq, applied: !!fold && fold.has(msg.id) && !rejected, error: rejected ? rejected.error : undefined }
  }

  // What a reader sees: the code's view() of the state, for `caller` (a writer key or null).
  function read (caller = null) {
    if (!sandbox || !fold) return { ready: false, error: loadError, state: null, version }
    const state = JSON.parse(sandbox.view(fold.state, { caller, writer: !!caller, at: now() }))
    return { ready: true, error: null, state, version }
  }

  // Due alarms: the host fires them at once, any other Writer after the grace period.
  function armAlarms () {
    if (alarmTimer) clearTimeout(alarmTimer)
    alarmTimer = null
    if (closed || !fold || !io.writerKey()) return
    const host = isHost()
    const wait = O.nextAlarmIn(fold.alarms(), now(), { host })
    if (wait === null) return
    alarmTimer = setTimeout(() => {
      alarmTimer = null
      fireAlarms().catch(() => {})
    }, Math.min(wait, 2 ** 31 - 1))
    if (alarmTimer.unref) alarmTimer.unref()
  }

  async function fireAlarms () {
    if (closed || !fold || !io.writerKey()) return
    const due = O.dueAlarms(fold.alarms(), now(), { host: isHost() })
    if (!due.length) return armAlarms()
    await serial(async () => {
      for (const a of due) {
        await append({ at: a.at, action: a.action, args: a.args, alarm: { key: a.key, id: a.id } })
      }
    })
    await refresh()
  }

  /** @returns {ObjectInfo} */
  function info () {
    return {
      name,
      ready: !!sandbox && !!fold,
      error: loadError,
      writable: !!io.writerKey(),
      host: !!io.writerKey() && isHost(),
      messages: messages.length,
      applied: fold ? fold.applied : 0,
      alarms: fold ? fold.alarms().map((a) => ({ key: a.key, at: a.at, action: a.action })) : [],
      rejected: fold ? fold.rejected : [],
    }
  }

  async function open () {
    stopUpdates = io.onUpdate(() => {
      refresh().catch(() => {})
    })
    await refresh()
  }

  // For devtools (nomad://objects): every message in fold order with what it did, and the state
  // right after `upTo` (a message id), or now. Folds again from the start on its own copy, so it
  // never touches the live fold. The state is the raw state, not view()'s.
  async function inspect (upTo = null) {
    await refresh()
    const entries = messages.map((m) => ({
      id: m.id,
      seq: m.seq,
      at: m.at,
      writer: m.writer,
      action: m.action,
      args: m.args,
      relayed: !!m.relayed,
      alarm: m.alarm ? m.alarm.key : null,
      outcome: 'unread',
      error: null,
    }))
    if (!sandbox) return { code, error: loadError, actions: [], entries, state: null, alarms: [], upTo: null }
    const f = newFold()
    let state = f.state
    let alarms = f.alarms()
    let stopped = false
    for (let i = 0; i < messages.length; i++) {
      const outcome = f.add(messages[i])
      entries[i].outcome = outcome
      if (outcome === 'rejected') entries[i].error = (f.rejected.find((r) => r.id === messages[i].id) || {}).error || null
      if (!stopped) {
        state = f.state
        alarms = f.alarms()
      }
      if (upTo && messages[i].id === upTo) stopped = true
    }
    let actions = []
    try {
      actions = sandbox.actions()
    } catch {}
    return {
      code,
      error: null,
      actions,
      entries,
      state: JSON.parse(state),
      alarms: alarms.map((a) => ({ key: a.key, at: a.at, action: a.action, args: a.args })),
      upTo: stopped ? upTo : null,
    }
  }

  // Devtools' "Fire now": append the alarm's message at once, as the host would when it's due.
  async function fireAlarm (key) {
    await refresh()
    if (!io.writerKey()) throw new Error('Only a Device that writes this drive can fire an alarm')
    const a = fold?.alarms().find((x) => x.key === key)
    if (!a) throw new Error('No such alarm')
    const msg = await serial(() => append({ at: now(), action: a.action, args: a.args, alarm: { key: a.key, id: a.id } }))
    await refresh()
    const rejected = fold && fold.rejected.find((r) => r.id === msg.id)
    return { id: msg.id, seq: msg.seq, applied: !!fold && fold.has(msg.id) && !rejected, error: rejected ? rejected.error : undefined }
  }

  function close () {
    closed = true
    if (alarmTimer) clearTimeout(alarmTimer)
    alarmTimer = null
    if (stopUpdates) stopUpdates()
    if (sandbox) sandbox.dispose()
    sandbox = null
  }

  return {
    name,
    open,
    refresh,
    call,
    read,
    info,
    inspect,
    fireAlarm,
    close,
    hostChanged: () => armAlarms(),
    fireAlarms,
    get version() {
      return version
    },
  }
}

