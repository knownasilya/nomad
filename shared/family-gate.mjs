// nomad/shared/family-gate.mjs
//
// The replication gate for Family-only drives (ADR-0054 §3). A Family-only drive's cores are sent
// only over connections proven to be family for one of the drive's scopes (shared/family-link.mjs);
// every other core replicates as before.
//
// Corestore sends a core over a connection only through `core.replicator.attachTo(muxer)`: for its
// own opens (streamTracker.attachAll), for a new connection (replicate), and for the other side's
// ask by discovery key (_attachMaybe). The gate watches every core the store opens and wraps that one
// method. A Family-only core attaches only to a proven muxer; on any other the attach is held, and
// runs if the connection proves itself later. tests/unit/family-gate.test.js runs it against real
// Corestores, so a Corestore or Hypercore upgrade that moves this choke point fails there.
//
// Which cores are a drive's: `trackStore(drive, store)` wraps the store a drive opens on, so every
// core opened through it is recorded for that drive (by key or manifest at once, by name once it is
// ready). While a name-opened core isn't placed yet, the gate holds every core it can't place.
//
// No bare imports: desktop (app/bg/hyper/family-gate.ts) and the phone's backend
// (mobile/backend/lib/family.mjs) inject b4a and the discovery-key function. Runs on Bare.

function noop(..._args) {}

const WRAPPED = Symbol.for('nomad.familyGate.wrapped');
const TRACKED = Symbol.for('nomad.familyGate.tracked');
export const PENDING_MS = 10_000;

/**
 * @param {{
 *   b4a: any,
 *   discoveryKey: (key: Uint8Array) => Uint8Array,
 *   log?: (...args: any[]) => void,
 * }} deps
 */
export function createFamilyGate({ b4a, discoveryKey, log = noop }) {
  const hex = (buf) => b4a.toString(buf, 'hex');

  const coreDrive = new Map(); // discovery key hex -> drive key hex
  const driveCores = new Map(); // drive key hex -> Set<discovery key hex>
  const family = new Map(); // drive key hex -> Set<scope id>, only Family-only drives
  const proven = new Map(); // muxer -> Set<scope id>
  const cores = new Map(); // discovery key hex -> the store's core (lib/core), as seen
  const held = new Map(); // core -> Set<muxer>
  const originals = new WeakMap(); // core -> the replicator's own attachTo
  const listeners = new Set();
  let pending = 0; // name-opened cores of tracked drives not placed yet
  let store = null;

  // --- Install on a Corestore ---

  function install(corestore) {
    if (store) return;
    store = corestore;
    store.watch((core) => wrap(core));
    // Cores opened before the gate was installed (none, when it is installed at start).
    for (const core of store.cores || []) wrap(core);
  }

  function wrap(core) {
    if (!core || !core.replicator || core[WRAPPED]) return;
    core[WRAPPED] = true;
    const rep = core.replicator;
    const orig = rep.attachTo.bind(rep);
    originals.set(core, orig);
    if (core.discoveryKey) cores.set(hex(core.discoveryKey), core);
    rep.attachTo = (muxer) => decide(core, muxer);
  }

  // Attach `core` to `muxer` now, or hold it.
  function decide(core, muxer) {
    const orig = originals.get(core);
    if (!orig) return;
    if (allows(core, muxer)) return orig(muxer);
    hold(core, muxer);
  }

  function allows(core, muxer) {
    if (!core.discoveryKey) return pending === 0;
    const dk = hex(core.discoveryKey);
    cores.set(dk, core);
    const drive = coreDrive.get(dk);
    if (!drive) return pending === 0;
    const scopes = family.get(drive);
    if (!scopes) return true;
    const mine = proven.get(muxer);
    if (!mine) return false;
    for (const s of scopes) if (mine.has(s)) return true;
    return false;
  }

  function hold(core, muxer) {
    let set = held.get(core);
    if (!set) held.set(core, (set = new Set()));
    if (set.has(muxer)) return;
    set.add(muxer);
    const stream = muxer && muxer.stream;
    if (stream && typeof stream.once === 'function') {
      stream.once('close', () => {
        const s = held.get(core);
        if (s) {
          s.delete(muxer);
          if (!s.size) held.delete(core);
        }
        proven.delete(muxer);
      });
    }
  }

  // Run every held attach that is allowed now.
  function release() {
    for (const [core, muxers] of Array.from(held)) {
      if (core.closed || core.closing) {
        held.delete(core);
        continue;
      }
      for (const muxer of Array.from(muxers)) {
        if (muxer.stream && muxer.stream.destroyed) {
          muxers.delete(muxer);
          continue;
        }
        if (!allows(core, muxer)) continue;
        muxers.delete(muxer);
        try {
          originals.get(core)(muxer);
        } catch (err) {
          log('family gate: attach failed', err && err.message);
        }
      }
      if (!muxers.size) held.delete(core);
    }
  }

  // Take `drive`'s cores off every muxer that may not have them now, closing their channels, and
  // hold them there in case the connection proves itself later.
  function cut(drive) {
    for (const dk of driveCores.get(drive) || []) {
      const core = cores.get(dk);
      if (!core || core.closed || !core.replicator) continue;
      const rep = core.replicator;
      for (const muxer of Array.from(rep._attached || [])) {
        if (allows(core, muxer)) continue;
        for (const peer of Array.from(rep.peers || [])) {
          if (peer.protomux !== muxer) continue;
          try {
            peer.channel.close();
          } catch {}
        }
        try {
          rep.detachFrom(muxer);
        } catch {}
        hold(core, muxer);
      }
    }
  }

  // --- Which cores are a drive's ---

  function addCore(drive, dk) {
    if (!drive || !dk) return;
    const prev = coreDrive.get(dk);
    if (prev === drive) return;
    coreDrive.set(dk, drive);
    let set = driveCores.get(drive);
    if (!set) driveCores.set(drive, (set = new Set()));
    set.add(dk);
    if (family.has(drive)) {
      changed(drive);
      cut(drive);
    }
  }

  // Wrap `target` (a Corestore or one of its sessions) so every core opened through it is `drive`'s.
  // `drive` may be a function, for a drive whose key is known only after it opens (a new drive):
  // cores opened before then are kept and placed once it returns a key.
  function trackStore(drive, target) {
    if (!target || target[TRACKED]) return target;
    const keyOf = typeof drive === 'function' ? drive : () => drive;
    const early = [];
    const place = (dk) => {
      const k = keyOf();
      if (k) addCore(k, dk);
      else early.push(dk);
    };
    const flush = () => {
      const k = keyOf();
      if (!k) return;
      while (early.length) addCore(k, early.shift());
    };
    return new Proxy(target, {
      get(t, prop) {
        if (prop === TRACKED) return true;
        if (prop === 'get') {
          return (opts) => {
            const session = t.get(opts);
            record(session, place);
            return session;
          };
        }
        if (prop === 'session' || prop === 'namespace') {
          return (...args) => {
            flush();
            return trackStore(drive, t[prop](...args));
          };
        }
        if (prop === 'flushFamilyCores') return flush;
        const v = Reflect.get(t, prop, t);
        return typeof v === 'function' ? v.bind(t) : v;
      },
    });
  }

  function record(session, place) {
    const dk = session && (session.discoveryKey || (session.core && session.core.discoveryKey));
    if (dk) return place(hex(dk));
    pending++;
    let settled = false;
    // A core that never opens (an exclusive lock another base holds) must not hold every other
    // core forever: after PENDING_MS it stops counting, and is placed if it opens later.
    const timer = setTimeout(() => settle(false), PENDING_MS);
    if (timer && typeof timer.unref === 'function') timer.unref();
    const settle = (opened) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        pending--;
      }
      try {
        if (opened && session.discoveryKey) place(hex(session.discoveryKey));
      } catch {}
      if (pending === 0) release();
    };
    Promise.resolve()
      .then(() => session.ready())
      .then(
        () => settle(true),
        () => settle(false)
      );
  }

  // --- Which drives are Family-only, and which connections are family ---

  // `scopes`: the scope ids whose proven connections may have the drive, or null when it is not
  // Family-only. The drive's bootstrap core is always its own.
  function setFamily(drive, scopes) {
    if (!drive) return;
    addCore(drive, hex(discoveryKey(b4a.from(drive, 'hex'))));
    const next = scopes && scopes.length ? new Set(scopes) : null;
    const prev = family.get(drive);
    if (!next) {
      if (!prev) return;
      family.delete(drive);
      changed(drive);
      release();
      return;
    }
    if (prev && prev.size === next.size && [...next].every((s) => prev.has(s))) return;
    family.set(drive, next);
    changed(drive);
    cut(drive);
    release();
  }

  function prove(muxer, scope) {
    let set = proven.get(muxer);
    if (!set) proven.set(muxer, (set = new Set()));
    if (set.has(scope)) return;
    set.add(scope);
    release();
  }

  function unprove(muxer, scope) {
    const set = proven.get(muxer);
    if (!set || !set.delete(scope)) return;
    for (const drive of family.keys()) cut(drive);
  }

  // --- What the runtime keeps on disk ---

  // { [drive]: { scopes: [...], cores: [...] } } for the Family-only drives.
  function snapshot() {
    const out = {};
    for (const [drive, scopes] of family) {
      out[drive] = { scopes: [...scopes], cores: [...(driveCores.get(drive) || [])] };
    }
    return out;
  }

  // Put back what snapshot() gave, before anything opens, so a stranger who asks for a core by its
  // discovery key after a restart is held before the drive is even opened.
  function restore(saved) {
    if (!saved || typeof saved !== 'object') return;
    for (const [drive, v] of Object.entries(saved)) {
      if (!/^[0-9a-f]{64}$/.test(drive) || !v || !Array.isArray(v.scopes)) continue;
      for (const dk of Array.isArray(v.cores) ? v.cores : []) {
        if (typeof dk === 'string' && /^[0-9a-f]{64}$/.test(dk)) addCore(drive, dk);
      }
      setFamily(
        drive,
        v.scopes.filter((s) => typeof s === 'string')
      );
    }
  }

  function onChange(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  function changed(drive) {
    for (const fn of listeners) {
      try {
        fn(drive);
      } catch {}
    }
  }

  return {
    install,
    trackStore,
    addCore,
    setFamily,
    prove,
    unprove,
    snapshot,
    restore,
    onChange,
    isFamily: (drive) => family.has(drive),
    familyDrives: () => [...family.keys()],
    scopesOf: (muxer) => [...(proven.get(muxer) || [])],
    coresOf: (drive) => [...(driveCores.get(drive) || [])],
    heldCount: () => [...held.values()].reduce((n, s) => n + s.size, 0),
  };
}
