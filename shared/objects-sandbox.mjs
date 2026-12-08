// The sandbox a Nomad object's code runs in (shared/objects.mjs): QuickJS compiled to WebAssembly,
// one runtime per object, with no I/O, no timers, no clock and no randomness of its own. The code is
// from a drive, often someone else's, so it never runs in the host's own JavaScript: Node's `vm` is
// not a security boundary, QuickJS's heap is.
//
// Each call gets a budget of work (STEPS, counted by QuickJS's interrupt checks, which come every
// so many bytecode steps, so the same code stops at the same point on every Device), a time limit
// as a last guard (CALL_MS), and the runtime a memory limit (MEMORY_BYTES). Date.now()
// and `new Date()` give the message's time, and Math.random() is seeded from its id, so every Device
// computes the same state from the same messages. State goes in and out as JSON text.
//
// Desktop (app/bg/objects/sandbox.ts) and the phone (mobile/backend/lib/objects.mjs) both use this
// file, each with its own build of the same QuickJS release (quickjs-emscripten 0.32.0, release-sync:
// a .wasm file on desktop, the same WebAssembly inlined on the phone), so a step budget stops at the
// same point on both. The QuickJS module is passed in, so this file imports nothing (Bare runs it).

export const STEPS = 2000
export const CALL_MS = 3000
export const LOAD_MS = 3000
export const MEMORY_BYTES = 64 * 1024 * 1024
export const STACK_BYTES = 1024 * 1024

// Runs inside QuickJS before the object's code. `__mod` is the code's module namespace.
export const PRELUDE = `
const __Date = Date;
let __now = 0;
let __seed = 1;
globalThis.Date = class extends __Date {
  constructor (...a) { if (a.length === 0) super(__now); else super(...a); }
  static now () { return __now; }
};
Math.random = function () {
  __seed = (__seed + 0x6D2B79F5) | 0;
  let t = Math.imul(__seed ^ (__seed >>> 15), 1 | __seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const __def = () => (globalThis.__mod && globalThis.__mod.default) || {};
const __clone = (v) => v === undefined ? null : JSON.parse(JSON.stringify(v));
globalThis.__initial = function () {
  const d = __def();
  __now = 0; __seed = 1;
  const v = typeof d.initial === 'function' ? d.initial() : d.initial;
  return JSON.stringify(v === undefined ? {} : v);
};
globalThis.__actions = function () {
  const a = __def().actions;
  return JSON.stringify(a && typeof a === 'object' ? Object.keys(a).filter((k) => typeof a[k] === 'function') : []);
};
globalThis.__apply = function (stateJson, msgJson, ctxJson) {
  const msg = JSON.parse(msgJson);
  const base = JSON.parse(ctxJson);
  __now = msg.at; __seed = base.seed;
  const actions = __def().actions || {};
  const fn = Object.prototype.hasOwnProperty.call(actions, msg.action) ? actions[msg.action] : null;
  if (typeof fn !== 'function') return JSON.stringify({ error: 'This object has no action “' + msg.action + '”' });
  let state = JSON.parse(stateJson);
  const alarms = [];
  let n = 0;
  const ctx = Object.freeze({
    caller: base.caller, writer: base.writer, at: base.at, id: base.id, seq: base.seq, alarm: base.alarm,
    random: Math.random,
    schedule (at, action, args, key) {
      const when = at instanceof __Date ? at.getTime() : Number(at);
      if (!Number.isSafeInteger(when)) throw new TypeError('schedule(at, …): at is a time in milliseconds');
      if (typeof action !== 'string') throw new TypeError('schedule(…, action): action is a name');
      const k = key === undefined ? base.id + ':' + (n++) : String(key);
      alarms.push({ op: 'set', key: k, at: when, action, args: __clone(args) });
      return k;
    },
    cancel (key) { alarms.push({ op: 'cancel', key: String(key) }); }
  });
  let out;
  try {
    out = fn(state, __clone(msg.args), ctx);
  } catch (e) {
    return JSON.stringify({ error: String((e && e.message) || e) });
  }
  if (out && typeof out.then === 'function') return JSON.stringify({ error: 'An action runs at once: it can’t be async' });
  if (out !== undefined) state = out;
  let text;
  try { text = JSON.stringify(state === undefined ? null : state); } catch (e) { return JSON.stringify({ error: 'The state must be JSON' }); }
  return JSON.stringify({ state: text, alarms });
};
globalThis.__view = function (stateJson, ctxJson) {
  const d = __def();
  const state = JSON.parse(stateJson);
  if (typeof d.view !== 'function') return stateJson;
  const ctx = JSON.parse(ctxJson);
  __now = ctx.at || 0; __seed = 1;
  const v = d.view(state, Object.freeze(ctx));
  return JSON.stringify(v === undefined ? null : v);
};
`;

/**
 * @typedef {object} Sandbox
 * @property {() => string} initial
 * @property {() => string[]} actions
 * @property {(stateJson: string, msg: any, ctx: any) => { state?: string, alarms?: any[], error?: string }} apply
 * @property {(stateJson: string, ctx: any) => string} view
 * @property {() => void} dispose
 */

/**
 * `quickjs()` resolves to a QuickJS WebAssembly module (quickjs-emscripten's QuickJSWASMModule).
 * Returns createSandbox(source, filename), which loads an object's code and throws with the code's
 * own error when it doesn't load.
 * @param {() => Promise<any>} quickjs
 * @returns {(source: string, filename?: string) => Promise<Sandbox>}
 */
export function sandboxFactory (quickjs) {
  return async function createSandbox (source, filename = 'object.js') {
    const QuickJS = await quickjs()
    const rt = QuickJS.newRuntime()
    rt.setMemoryLimit(MEMORY_BYTES)
    rt.setMaxStackSize(STACK_BYTES)
    const vm = rt.newContext()
    let disposed = false

    const within = (ms) => {
      const end = Date.now() + ms
      let steps = 0
      rt.setInterruptHandler(() => ++steps > STEPS || Date.now() > end)
    }

    function evalOrThrow (code, name, opts) {
      const r = vm.evalCode(code, name, opts)
      if (r.error) {
        const err = vm.dump(r.error)
        r.error.dispose()
        throw new Error(typeof err === 'object' && err ? String(err.message || err.name || 'Error') : String(err))
      }
      return r.value
    }

    try {
      within(LOAD_MS)
      evalOrThrow(PRELUDE, 'prelude.js').dispose()
      const mod = evalOrThrow(source, filename, { type: 'module' })
      vm.setProp(vm.global, '__mod', mod)
      mod.dispose()
    } catch (e) {
      vm.dispose()
      rt.dispose()
      throw e
    }

    // Call one of the prelude's functions with string arguments; its answer is a string.
    function call (name, args, ms) {
      if (disposed) throw new Error('The object was closed')
      within(ms)
      const fn = vm.getProp(vm.global, name)
      const handles = args.map((a) => vm.newString(a))
      try {
        const r = vm.callFunction(fn, vm.undefined, ...handles)
        if (r.error) {
          const err = vm.dump(r.error)
          r.error.dispose()
          throw new Error(typeof err === 'object' && err ? String(err.message || 'The object’s code failed') : String(err))
        }
        const out = vm.getString(r.value)
        r.value.dispose()
        return out
      } finally {
        fn.dispose()
        for (const h of handles) h.dispose()
      }
    }

    return {
      initial: () => call('__initial', [], CALL_MS),
      actions: () => JSON.parse(call('__actions', [], CALL_MS)),
      apply (stateJson, msg, ctx) {
        try {
          return JSON.parse(call('__apply', [stateJson, JSON.stringify(msg), JSON.stringify(ctx)], CALL_MS))
        } catch (e) {
          // Out of time or memory, or a stack overflow: the message is refused on every Device alike.
          return { error: String((e && e.message) || e) }
        }
      },
      view: (stateJson, ctx) => call('__view', [stateJson, JSON.stringify(ctx)], CALL_MS),
      dispose () {
        if (disposed) return
        disposed = true
        vm.dispose()
        rt.dispose()
      }
    }
  }
}
