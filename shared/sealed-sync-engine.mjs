// nomad/shared/sealed-sync-engine.mjs
//
// Runs the sealed sync (shared/sealed-sync.mjs) for one Device: publishes its box, gets the sync key
// sealed to it, hands the key to the user's other Devices, makes a new key when a Device is
// removed, and merges logins, Never sites, passkeys and Secrets both ways. Desktop runs it from
// app/bg/lib/sealed-sync.ts; the phone can run it as it is once it keeps any of them.
//
// deps:
//   crypto              cryptoFromSodium(sodium) from sealed-sync.mjs
//   vault               the Vault's records: { read(path), list(prefix) -> [{ path, value }],
//                         put(path, obj), del(path) }
//   me()                -> hex | null    this Device's Vault key
//   devices()           -> [hex]         every Device the Vault lists
//   local               this Device's passwords:
//     list()            -> [{ origin, username, createdAt, updatedAt, lastUsedAt }]
//     never()           -> [origin]
//     password(origin, username) -> string | null
//     apply({ upserts, removes, used, neverAdd, neverRemove })   upserts carry their password
//   collections?        [{ kind, list() -> [{ name, data, stamp }], apply({ upserts: [item], removes: [name] }) }]
//                       passkeys and Secrets (kinds in COLLECTIONS), with what they hold in `data`
//   keystore            { wrap(bytes) -> string, unwrap(string) -> Uint8Array }  this Device's keychain
//   state               { load() -> object | null, save(object) }   kept beside the passwords
//   vaultId()           -> string        the Vault this Device is in (a new Vault starts over)
//   now?()              -> ISO string
//   log?                { info, warn }

import * as S from './sealed-sync.mjs';
import { toHex, fromHex } from './inbox.mjs';

const STATE_VERSION = 1;

export function createSealedSync(deps) {
  const { crypto, vault, local, keystore } = deps;
  const collections = (deps.collections || []).filter((c) => S.COLLECTIONS.includes(c.kind));
  const now = deps.now || (() => new Date().toISOString());
  const log = deps.log || { info() {}, warn() {} };

  let running = null;
  let again = false;
  let status = { state: 'starting', computers: 0, at: null };

  /** Run once; a call while one runs makes one more run after it. */
  function run() {
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      try {
        do {
          again = false;
          try {
            status = await round();
          } catch (e) {
            log.warn('Sealed sync failed', { error: String(e?.message || e) });
            status = { ...status, state: 'error', error: String(e?.message || e) };
          }
        } while (again);
      } finally {
        running = null;
      }
      return status;
    })();
    return running;
  }

  async function freshState(vaultId) {
    const kp = crypto.boxKeyPair();
    return {
      v: STATE_VERSION,
      vault: vaultId,
      box: { publicKey: toHex(kp.publicKey), secretKey: await keystore.wrap(kp.secretKey) },
      keys: {},
      base: null,
    };
  }

  async function round() {
    const me = await deps.me();
    const vaultId = await deps.vaultId();
    if (!me || !vaultId) return { state: 'no-vault', computers: 0, at: null };
    const devices = (await deps.devices()).filter(S.isHex64);
    let state = await deps.state.load();
    if (!devices.includes(me)) {
      // Listed once (it holds a key for this Vault) and not now: the user removed this Device.
      const removed = state?.vault === vaultId && Object.keys(state?.keys || {}).length > 0;
      return { state: removed ? 'removed' : 'not-ready', computers: 0, at: null };
    }

    if (!state || state.v !== STATE_VERSION || state.vault !== vaultId || !state.box) {
      state = await freshState(vaultId);
      await deps.state.save(state);
    }

    // This Device's box. One the keychain can't open any more is replaced: the others seal again.
    let box;
    try {
      box = { publicKey: fromHex(state.box.publicKey), secretKey: await keystore.unwrap(state.box.secretKey) };
      if (box.secretKey.length !== 32) throw new Error('Not a box key');
    } catch {
      log.warn('Sealed sync: this keychain can’t open its box, making a new one');
      state = { ...(await freshState(vaultId)), base: state.base };
      await deps.state.save(state);
      box = { publicKey: fromHex(state.box.publicKey), secretKey: await keystore.unwrap(state.box.secretKey) };
    }
    const ownBox = await vault.read(S.boxPath(me));
    if (!S.isBox(ownBox) || ownBox.box !== state.box.publicKey) {
      await vault.put(S.boxPath(me), S.makeBox({ device: me, box: state.box.publicKey }, now()));
    }

    // The keys sealed to this box, and who holds which.
    const keyRecords = [];
    const keyHolders = {};
    for (const { path, value } of await vault.list(S.KEYS_PREFIX)) {
      const p = S.parseKeyPath(path);
      if (!p || !S.isKeyRecord(value) || value.device !== p.device || value.keyId !== p.keyId) continue;
      keyRecords.push(value);
      (keyHolders[p.device] ||= []).push(p.keyId);
    }
    let changed = false;
    for (const rec of keyRecords) {
      if (rec.device !== me || state.keys[rec.keyId]) continue;
      const key = S.openKey(rec, box, crypto);
      if (!key) continue;
      state.keys[rec.keyId] = await keystore.wrap(key);
      changed = true;
      log.info('Sealed sync: got the sync key', { keyId: rec.keyId });
    }
    const held = new Map();
    for (const [keyId, wrapped] of Object.entries(state.keys)) {
      try {
        const key = await keystore.unwrap(wrapped);
        if (key.length === 32 && S.keyIdOf(key, crypto) === keyId) held.set(keyId, key);
      } catch {}
    }
    for (const keyId of Object.keys(state.keys)) {
      if (!held.has(keyId)) {
        delete state.keys[keyId];
        changed = true;
      }
    }
    if (changed) await deps.state.save(state);

    // Which key.
    let current = await vault.read(S.CURRENT_PATH);
    if (!S.isCurrent(current)) current = null;
    const plan = S.keyPlan({ me, devices, current, held: [...held.keys()], keyHolders });
    if (plan.action === 'wait') {
      return { state: 'waiting', computers: 0, at: null };
    }
    if (plan.action === 'create' || plan.action === 'rotate') {
      const k = S.newKey(crypto);
      // Kept here before it is named in the Vault, so a crash can't leave a key nobody holds.
      state.keys[k.keyId] = await keystore.wrap(k.key);
      await deps.state.save(state);
      held.set(k.keyId, k.key);
      current = S.makeCurrent({ keyId: k.keyId, by: me }, now());
      await vault.put(S.CURRENT_PATH, current);
      log.info(plan.action === 'rotate' ? 'Sealed sync: new key after a Device left' : 'Sealed sync: made the sync key', {
        keyId: k.keyId,
        removed: plan.removed.length,
      });
    }
    if (plan.removed.length && (plan.action === 'rotate' || plan.action === 'create')) {
      for (const device of plan.removed) {
        for (const keyId of keyHolders[device] || []) await vault.del(S.keyPath(device, keyId));
        await vault.del(S.boxPath(device)).catch(() => {});
      }
    }
    const key = { keyId: current.keyId, key: held.get(current.keyId) };

    // Seal it to every other Device that has a box.
    // Only a box at its own Device's path: one that names another Device is ignored.
    const boxes = (await vault.list(S.BOXES_PREFIX))
      .filter((r) => S.isBox(r.value) && r.path === S.boxPath(r.value.device))
      .map((r) => r.value);
    for (const t of S.sealTargets({ me, devices, boxes, keyRecords, keyId: key.keyId })) {
      await vault.put(
        S.keyPath(t.device, key.keyId),
        S.sealKey({ key: key.key, keyId: key.keyId, device: t.device, box: t.box, by: me }, crypto, now())
      );
      log.info('Sealed sync: sealed the sync key to a Device', { device: t.device.slice(0, 8) });
    }

    // The items. Those under an older key this Device holds move to the current one first.
    const currentItems = new Map(); // id -> item
    const older = []; // { path, item }
    for (const { path, value } of await vault.list(S.ITEMS_PREFIX)) {
      const id = S.parseItemPath(path);
      if (!id || !S.isItemRecord(value)) continue;
      const k = held.get(value.keyId);
      if (!k) continue;
      const item = S.openItem(value, id, k, crypto);
      if (!item) continue;
      if (value.keyId === key.keyId) currentItems.set(id, item);
      else older.push({ path, item });
    }
    for (const { path, item } of older) {
      if (!S.cleanItem(item)) continue;
      const id = S.itemIdOf(item, key.key, crypto);
      const have = currentItems.get(id);
      if (!have || newer(item, have)) {
        const sealed = S.sealItem(item, key, crypto);
        await vault.put(S.itemPath(sealed.id), sealed.rec);
        currentItems.set(sealed.id, item);
      }
      await vault.del(path);
    }

    // The merge.
    const localLogins = await local.list();
    const m = S.mergePlan({
      local: localLogins,
      localNever: await local.never(),
      remote: [...currentItems.values()],
      base: state.base,
      now: now(),
      pwTag: (pw) => S.passwordTag(pw, key.key, crypto),
    });
    for (const t of m.ties) {
      const pw = await local.password(t.origin, t.username);
      const l = localLogins.find((x) => x.origin === t.origin && x.username === t.username);
      const r = t.remote;
      const settled = pw === null ? 'pull' : S.settleTie(pw, r.password);
      if (settled === 'pull') m.pull.push({ ...r, lastUsedAt: laterIso(r.lastUsedAt, l?.lastUsedAt) });
      else if (settled === 'push') m.push.push({ origin: t.origin, username: t.username });
      else if (l && after(l.lastUsedAt, r.lastUsedAt)) m.push.push({ origin: t.origin, username: t.username });
      else if (l && after(r.lastUsedAt, l.lastUsedAt)) m.used.push({ origin: t.origin, username: t.username, lastUsedAt: r.lastUsedAt });
    }
    if (m.pull.length || m.remove.length || m.used.length || m.neverAdd.length || m.neverRemove.length) {
      await local.apply({
        upserts: m.pull,
        removes: m.remove,
        used: m.used,
        neverAdd: m.neverAdd,
        neverRemove: m.neverRemove,
      });
    }
    let wrote = 0;
    for (const p of m.push) {
      let item = p;
      if (!p.kind) {
        const l = localLogins.find((x) => x.origin === p.origin && x.username === p.username);
        const pw = l ? await local.password(p.origin, p.username) : null;
        if (!l || pw === null) continue; // a password this keychain can't open stays here
        item = S.loginItem(l, pw);
      }
      const sealed = S.sealItem(item, key, crypto);
      const have = currentItems.get(sealed.id);
      if (have && S.sameItem(have, item)) continue;
      await vault.put(S.itemPath(sealed.id), sealed.rec);
      currentItems.set(sealed.id, item);
      wrote++;
    }
    // What both sides now agree on, with each password's tag (see mergePlan's pwTag).
    const agreed = new Map();
    for (const it of currentItems.values()) {
      if (it.kind === 'login' && !it.deleted) agreed.set(`${it.origin}\n${it.username}`, it.password);
    }
    for (const [k, b] of Object.entries(m.base.logins)) {
      const pw = agreed.get(k);
      if (pw !== undefined) b.pw = S.passwordTag(pw, key.key, crypto);
    }
    // Passkeys and Secrets.
    const collectionBase = {};
    let pulled = m.pull.length;
    let removed = m.remove.length;
    for (const c of collections) {
      const tag = (it) => S.contentTag(it, key.key, crypto);
      const cp = S.collectionPlan({
        kind: c.kind,
        local: (await c.list()).filter((x) => x && typeof x.name === 'string'),
        remote: [...currentItems.values()].filter((it) => it.kind === c.kind),
        base: state.base?.collections?.[c.kind] || null,
        tag,
        now: now(),
      });
      if (cp.pull.length || cp.remove.length) await c.apply({ upserts: cp.pull, removes: cp.remove });
      for (const item of cp.push) {
        if (!S.cleanItem(item)) continue; // too big, or not one: it stays here
        const sealed = S.sealItem(item, key, crypto);
        await vault.put(S.itemPath(sealed.id), sealed.rec);
        currentItems.set(sealed.id, item);
        wrote++;
      }
      collectionBase[c.kind] = cp.base;
      pulled += cp.pull.length;
      removed += cp.remove.length;
    }
    state.base = { ...m.base, collections: collectionBase };
    await deps.state.save(state);
    if (wrote || pulled || removed) log.info('Sealed sync: merged', { wrote, pulled, removed });

    const holders = new Set(
      keyRecords.filter((r) => r.keyId === key.keyId).map((r) => r.device)
    );
    for (const t of S.sealTargets({ me, devices, boxes, keyRecords, keyId: key.keyId })) holders.add(t.device);
    const computers = devices.filter((d) => d !== me && holders.has(d)).length;
    return { state: 'on', computers, at: now() };
  }

  return {
    run,
    status: () => status,
  };
}

const ms = (s) => Date.parse(s || 0) || 0;
const after = (a, b) => ms(a) > ms(b);
const laterIso = (a, b) => (after(b, a) ? b : a) || null;
const stamp = (it) => (it.kind === 'never' ? it.at : it.stamp || it.updatedAt);
const newer = (a, b) => ms(stamp(a)) > ms(stamp(b));
