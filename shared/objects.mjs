// Nomad objects (nomad.objects): a durable object that lives in a collaborative drive. Its code is
// the drive's `/objects/<name>.js`; its history is the messages the drive's Writers append; its state
// is those messages folded, in one order, through the code's actions, on every Device that opens it.
// No server holds it: each Device computes the same state from the same messages.
//
// This module is the rules, with no I/O, so they can run anywhere (desktop's bg, the phone's backend,
// tests). objects-runtime.mjs, objects-sandbox.mjs and objects-channel.mjs are the rest, shared by
// desktop (app/bg/objects/) and the phone (mobile/backend/lib/objects.mjs).
//
// Messages
//   One file per message, written by the Writer that sent it:
//     /.objects/<name>/<writerKey>/<seq, 12 digits>-<id>.json
//   { v: 1, object, id, seq, at, writer, action, args, relayed?, alarm?, sig }
//   `sig` signs SIG_CONTEXT + canonical JSON of the rest with the Writer's key, so a message names its
//   real sender whatever path it sits at. `seq` is a Lamport clock: one more than the highest this
//   Device had seen, so a message sorts after everything its sender knew of. The fold orders messages
//   by (seq, at, writer, id), and the first copy of an id wins.
//
// The handler (`/objects/<name>.js`, run in a sandbox with no I/O, clock or randomness of its own):
//   export default {
//     initial: () => ({ ... }),                 // or a plain value
//     actions: { name (state, args, ctx) { ... } },   // change `state` in place, or return a new one;
//                                                     // throw to refuse the message
//     view (state, ctx) { return ... }          // optional: what a reader sees (ctx.caller)
//   }
//   ctx: { caller, writer, at, id, seq, alarm, random(), schedule(at, action, args?, key?), cancel(key) }
//   `caller` is the sending Writer's key, or null for a visitor's message relayed by a Writer and for an
//   alarm. Date.now() and new Date() give the message's `at`; Math.random() is seeded by its id.
//
// Alarms: ctx.schedule() keeps an alarm in the fold (by `key`, replacing one with the same key). When
// one is due, a Writer online with the object appends a message for it: `alarm` names the alarm's
// key and id, `at` is the alarm's time, `caller` is null. The host (the lowest Writer key online with
// the object open) does it first; any other Writer does it after a grace period. A second copy is
// ignored, because the fold applies an alarm message only while that alarm is still pending.

export const VERSION = 1
export const SIG_CONTEXT = 'nomad-object v1\n'
export const LOG_ROOT = '/.objects/'
export const CODE_ROOT = '/objects/'
export const NAME_RE = /^[a-z0-9][a-z0-9-]{0,62}$/
export const ACTION_RE = /^[A-Za-z_$][A-Za-z0-9_$]{0,63}$/
const KEY_RE = /^[0-9a-f]{64}$/
const ID_RE = /^[0-9a-f]{16,64}$/
export const MAX_ARGS_BYTES = 64 * 1024
export const MAX_STATE_BYTES = 4 * 1024 * 1024
export const MAX_CODE_BYTES = 256 * 1024
export const MAX_ALARMS = 1000
// How long past due an alarm waits for the host before any other Writer fires it.
export const ALARM_GRACE_MS = 30 * 1000
const SEQ_DIGITS = 12

export function nameError (name) {
  if (typeof name !== 'string' || !NAME_RE.test(name)) return 'An object’s name is lowercase letters, digits and dashes (up to 63)'
  return null
}

export const codePath = (name) => `${CODE_ROOT}${name}.js`
export const logPrefix = (name) => `${LOG_ROOT}${name}/`

export function messagePath (msg) {
  return `${logPrefix(msg.object)}${msg.writer}/${String(msg.seq).padStart(SEQ_DIGITS, '0')}-${msg.id}.json`
}

// The object a path under LOG_ROOT belongs to, or null.
export function objectOfPath (path) {
  const m = /^\/\.objects\/([a-z0-9][a-z0-9-]{0,62})\//.exec(String(path || ''))
  return m ? m[1] : null
}

// JSON with sorted keys and no spaces, so every Device signs and checks the same bytes.
export function canonical (value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value === undefined ? null : value)
  if (Array.isArray(value)) return '[' + value.map((v) => canonical(v === undefined ? null : v)).join(',') + ']'
  const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort()
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}'
}

// The text a message's signature covers.
export function signedText (msg) {
  const { sig, ...rest } = msg
  return SIG_CONTEXT + canonical(rest)
}

// A message ready to sign. `args` must survive JSON.
export function makeMessage ({ object, id, seq, at, writer, action, args, relayed = false, alarm = null }) {
  const msg = { v: VERSION, object, id, seq, at, writer, action, args: args === undefined ? null : args }
  if (relayed) msg.relayed = true
  if (alarm) msg.alarm = { key: alarm.key, id: alarm.id }
  const err = messageError(msg, { unsigned: true })
  if (err) throw new Error(err)
  return msg
}

export function messageError (msg, { unsigned = false } = {}) {
  if (!msg || typeof msg !== 'object') return 'Not a message'
  if (msg.v !== VERSION) return 'Unknown message version'
  if (nameError(msg.object)) return 'Bad object name'
  if (typeof msg.id !== 'string' || !ID_RE.test(msg.id)) return 'Bad id'
  if (!Number.isSafeInteger(msg.seq) || msg.seq < 1) return 'Bad seq'
  if (!Number.isSafeInteger(msg.at) || msg.at < 0) return 'Bad time'
  if (typeof msg.writer !== 'string' || !KEY_RE.test(msg.writer)) return 'Bad writer'
  if (typeof msg.action !== 'string' || !ACTION_RE.test(msg.action)) return 'Bad action name'
  if (msg.relayed !== undefined && msg.relayed !== true) return 'Bad relayed'
  if (msg.alarm !== undefined) {
    const a = msg.alarm
    if (!a || typeof a.key !== 'string' || !a.key || a.key.length > 128 || typeof a.id !== 'string' || !a.id || a.id.length > 128) return 'Bad alarm'
    if (msg.relayed) return 'An alarm is never relayed'
  }
  let argsText
  try {
    argsText = canonical(msg.args)
  } catch {
    return 'Arguments must be JSON'
  }
  if (argsText.length > MAX_ARGS_BYTES) return 'Arguments are too large'
  if (!unsigned && (typeof msg.sig !== 'string' || !/^[0-9a-f]{128}$/.test(msg.sig))) return 'Bad signature'
  return null
}

export function compareMessages (a, b) {
  if (a.seq !== b.seq) return a.seq - b.seq
  if (a.at !== b.at) return a.at - b.at
  if (a.writer !== b.writer) return a.writer < b.writer ? -1 : 1
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

export function sortMessages (messages) {
  return [...messages].sort(compareMessages)
}

// The seq for this Device's next message: after everything it has seen.
export function nextSeq (messages) {
  let max = 0
  for (const m of messages) if (m.seq > max) max = m.seq
  return max + 1
}

// What the handler sees as ctx (besides the functions the sandbox adds).
export function contextOf (msg) {
  return {
    caller: msg.relayed || msg.alarm ? null : msg.writer,
    writer: !msg.relayed && !msg.alarm,
    at: msg.at,
    id: msg.id,
    seq: msg.seq,
    alarm: msg.alarm ? msg.alarm.key : null
  }
}

// A 32-bit seed from a message id, for Math.random() in the sandbox.
export function seedOf (id) {
  let h = 2166136261
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

// Apply one result's alarm changes to the pending alarms (a Map key -> alarm).
// An op is { op: 'set', key, at, action, args } or { op: 'cancel', key }. A set gets the id
// `<message id>:<n>`, so firing names exactly this scheduling of it.
export function applyAlarmOps (pending, ops, msg) {
  let n = 0
  for (const op of Array.isArray(ops) ? ops : []) {
    if (!op || typeof op.key !== 'string' || !op.key || op.key.length > 128) continue
    if (op.op === 'cancel') {
      pending.delete(op.key)
      continue
    }
    if (op.op !== 'set' || !Number.isSafeInteger(op.at) || typeof op.action !== 'string' || !ACTION_RE.test(op.action)) continue
    if (!pending.has(op.key) && pending.size >= MAX_ALARMS) continue
    pending.set(op.key, { key: op.key, id: `${msg.id}:${n++}`, at: op.at, action: op.action, args: op.args === undefined ? null : op.args })
  }
}

// A folder: feed it messages in order; it keeps the state (as JSON text), the pending alarms and
// what it applied. `run(stateJson, msg, ctx)` runs the action and returns
// { state: json } | { error }, plus `alarms` (ops) on success. `initial` is the initial state's JSON.
export function createFold ({ run, initial }) {
  let state = initial
  const pending = new Map()
  const seen = new Set()
  let last = null
  let applied = 0
  const rejected = []

  // A message that sorts before the last one applied can't be added: fold again from the start.
  function fits (msg) {
    return !last || compareMessages(last, msg) < 0
  }

  function add (msg) {
    if (seen.has(msg.id)) return 'duplicate'
    seen.add(msg.id)
    last = msg
    if (msg.alarm) {
      const a = pending.get(msg.alarm.key)
      if (!a || a.id !== msg.alarm.id) return 'stale'
      pending.delete(msg.alarm.key)
    }
    const out = run(state, msg, contextOf(msg))
    if (!out || out.error !== undefined || typeof out.state !== 'string') {
      rejected.push({ id: msg.id, error: String((out && out.error) || 'The action failed') })
      if (rejected.length > 100) rejected.shift()
      return 'rejected'
    }
    if (out.state.length > MAX_STATE_BYTES) {
      rejected.push({ id: msg.id, error: 'The state grew too large' })
      return 'rejected'
    }
    state = out.state
    applyAlarmOps(pending, out.alarms, msg)
    applied++
    return 'applied'
  }

  return {
    fits,
    add,
    get state () { return state },
    get last () { return last },
    get applied () { return applied },
    get rejected () { return rejected.slice() },
    alarms: () => [...pending.values()].sort((a, b) => a.at - b.at || (a.key < b.key ? -1 : 1)),
    has: (id) => seen.has(id)
  }
}

// Alarms due at `now`. The host takes them as soon as they are due, anyone else after the grace.
export function dueAlarms (alarms, now, { host }) {
  return alarms.filter((a) => a.at <= now - (host ? 0 : ALARM_GRACE_MS))
}

// When this Device should look at the alarms again (ms from now), or null.
export function nextAlarmIn (alarms, now, { host }) {
  let next = null
  for (const a of alarms) {
    const when = a.at + (host ? 0 : ALARM_GRACE_MS) - now
    if (next === null || when < next) next = when
  }
  return next === null ? null : Math.max(0, next)
}

// The host among Writer keys online with the object open: the lowest.
export function pickHost (keys) {
  let host = null
  for (const k of keys) if (typeof k === 'string' && KEY_RE.test(k) && (host === null || k < host)) host = k
  return host
}

// A visitor's call relayed to a Writer: the frame and its checks.
export function relayCallError (call) {
  if (!call || typeof call !== 'object') return 'Bad call'
  if (nameError(call.object)) return 'Bad object name'
  if (typeof call.action !== 'string' || !ACTION_RE.test(call.action)) return 'Bad action name'
  let text
  try {
    text = canonical(call.args === undefined ? null : call.args)
  } catch {
    return 'Arguments must be JSON'
  }
  if (text.length > MAX_ARGS_BYTES) return 'Arguments are too large'
  return null
}

// Relayed calls a Writer takes from one peer: at most RELAY_LIMIT in RELAY_WINDOW_MS.
export const RELAY_LIMIT = 30
export const RELAY_WINDOW_MS = 60 * 1000
export function relayAllowed (times, now) {
  const recent = times.filter((t) => now - t < RELAY_WINDOW_MS)
  return { ok: recent.length < RELAY_LIMIT, times: recent.length < RELAY_LIMIT ? [...recent, now] : recent }
}
