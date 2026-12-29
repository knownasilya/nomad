// nomad/shared/sealed-sync-engine.mjs
//
// Runs the sealed sync (shared/sealed-sync.mjs) for one Device: publishes its box, gets the sync keys
// sealed to it, hands them to the user's other Devices, makes new keys when a Device is removed,
// and merges logins, Never sites, passkeys and Secrets both ways. Desktop runs it from
// app/bg/lib/sealed-sync.ts. A phone runs it with `scope: 'logins'`: it asks for the logins key
// only, merges logins and Never sites, and never makes, replaces or hands on a key.
//
// deps:
//   crypto              cryptoFromSodium(sodium) from sealed-sync.mjs
//   vault               the Vault's records: { read(path), list(prefix) -> [{ path, value }],
//                         put(path, obj), del(path) }
//   me()                -> hex | null    this Device's Vault key
//   devices()           -> [hex | { key, platform }]   every Device the Vault lists (a record with a
//                         phone's platform never gets the full key)
//   scope?              'all' (default, a computer) | 'logins' (a phone)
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
  const scope = deps.scope === 'logins' ? 'logins' : 'all';
  const passive = scope === 'logins';
  const collections = passive ? [] : (deps.collections || []).filter((c) => S.COLLECTIONS.includes(c.kind));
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
    const deviceRecs = (await deps.devices()).map((d) => (typeof d === 'string' ? { key: d } : d || {}));
    const devices = deviceRecs.map((d) => d.key).filter(S.isHex64);
    const phones = new Set(deviceRecs.filter((d) => S.isPhonePlatform(d.platform)).map((d) => d.key));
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
    // A Device once listed as a phone stays one here, even if its Vault record later says
    // otherwise: any Vault writer can rewrite records, and the full key must never reach a phone.
    const seenPhones = Array.isArray(state.phones) ? state.phones.filter(S.isHex64) : [];
    for (const d of seenPhones) if (devices.includes(d)) phones.add(d);
    const keptPhones = [...phones].filter((d) => devices.includes(d)).sort();
    if (keptPhones.join() !== seenPhones.slice().sort().join()) {
      state.phones = keptPhones;
      await deps.state.save(state);
    }

    const ownBox = await vault.read(S.boxPath(me));
    if (!S.isBox(ownBox) || ownBox.box !== state.box.publicKey || ownBox.scope !== scope) {
      await vault.put(S.boxPath(me), S.makeBox({ device: me, box: state.box.publicKey, scope }, now()));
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
      if (passive && rec.scope !== 'logins') continue; // a phone never keeps the full key
      const key = S.openKey(rec, box, crypto);
      if (!key) continue;
      state.keys[rec.keyId] = { key: await keystore.wrap(key), scope: rec.scope };
      changed = true;
      log.info('Sealed sync: got a sync key', { keyId: rec.keyId, scope: rec.scope });
    }
    const held = new Map(); // keyId -> { key, scope }
    for (const [keyId, entry] of Object.entries(state.keys)) {
      try {
        if (!entry || typeof entry !== 'object' || !S.SCOPES.includes(entry.scope)) continue;
        if (passive && entry.scope !== 'logins') continue;
        const key = await keystore.unwrap(entry.key);
        if (key.length === 32 && S.keyIdOf(key, crypto) === keyId) held.set(keyId, { key, scope: entry.scope });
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
    const plan = S.keyPlan({ me, devices, current, held: [...held.keys()], keyHolders, scope });
    if (plan.action === 'wait') {
      return { state: 'waiting', computers: 0, at: null };
    }
    if (plan.action === 'create' || plan.action === 'rotate') {
      const full = S.newKey(crypto);
      const logins = S.newKey(crypto);
      // Kept here before they are named in the Vault, so a crash can't leave a key nobody holds.
      state.keys[full.keyId] = { key: await keystore.wrap(full.key), scope: 'all' };
      state.keys[logins.keyId] = { key: await keystore.wrap(logins.key), scope: 'logins' };
      await deps.state.save(state);
      held.set(full.keyId, { key: full.key, scope: 'all' });
      held.set(logins.keyId, { key: logins.key, scope: 'logins' });
      current = S.makeCurrent({ keyId: full.keyId, loginsKeyId: logins.keyId, by: me }, now());
      await vault.put(S.CURRENT_PATH, current);
      log.info(plan.action === 'rotate' ? 'Sealed sync: new keys after a Device left' : 'Sealed sync: made the sync keys', {
        keyId: full.keyId,
        removed: plan.removed.length,
      });
    }
    if (plan.removed.length && (plan.action === 'rotate' || plan.action === 'create')) {
      for (const device of plan.removed) {
        for (const keyId of keyHolders[device] || []) await vault.del(S.keyPath(device, keyId));
        await vault.del(S.boxPath(device)).catch(() => {});
      }
    }
    // The current key of each scope this Device holds: { all?, logins }.
    const keys = {};
    for (const sc of S.SCOPES) {
      const id = S.currentKeyId(current, sc);
      const h = held.get(id);
      if (h && h.scope === sc) keys[sc] = { keyId: id, key: h.key };
    }
    if (!keys.logins || (!passive && !keys.all)) return { state: 'waiting', computers: 0, at: null };

    // Seal them to every other Device that has a box: the logins key to all, the full key only
    // to computers. A phone hands nothing on.
    // Only a box at its own Device's path: one that names another Device is ignored.
    const boxes = (await vault.list(S.BOXES_PREFIX))
      .filter((r) => S.isBox(r.value) && r.path === S.boxPath(r.value.device))
      .map((r) => r.value);
    if (!passive) {
      for (const sc of S.SCOPES) {
        const k = keys[sc];
        for (const t of S.sealTargets({ me, devices, boxes, keyRecords, keyId: k.keyId, scope: sc, phones })) {
          await vault.put(
            S.keyPath(t.device, k.keyId),
            S.sealKey({ key: k.key, keyId: k.keyId, scope: sc, device: t.device, box: t.box, by: me }, crypto, now())
          );
          log.info('Sealed sync: sealed a sync key to a Device', { device: t.device.slice(0, 8), scope: sc });
        }
      }
    }

    // The items. Each opens only with a key of its own scope. Those under an older key this
    // Device holds move to the current key of their scope first.
    const currentItems = new Map(); // id -> item
    const older = []; // { path, item }
    for (const { path, value } of await vault.list(S.ITEMS_PREFIX)) {
      const id = S.parseItemPath(path);
      if (!id || !S.isItemRecord(value)) continue;
      const h = held.get(value.keyId);
      if (!h) continue;
      const item = S.openItem(value, id, h.key, crypto);
      if (!item || S.itemScope(item) !== h.scope) continue;
      if (value.keyId === keys[h.scope]?.keyId) currentItems.set(id, item);
      else older.push({ path, item });
    }
    for (const { path, item } of older) {
      const k = keys[S.itemScope(item)];
      if (!k || !S.cleanItem(item)) continue;
      const id = S.itemIdOf(item, k.key, crypto);
      const have = currentItems.get(id);
      if (!have || newer(item, have)) {
        const sealed = S.sealItem(item, k, crypto);
        await vault.put(S.itemPath(sealed.id), sealed.rec);
        currentItems.set(sealed.id, item);
      }
      await vault.del(path);
    }
    const key = keys.logins;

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
      const tag = (it) => S.contentTag(it, keys.all.key, crypto);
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
        const sealed = S.sealItem(item, keys.all, crypto);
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

    // Who shares the passwords: every listed Device with the logins key (phones too).
    const holders = new Set(
      keyRecords.filter((r) => r.keyId === key.keyId).map((r) => r.device)
    );
    holders.add(current.by); // the Device that made the keys holds them without a record
    if (!passive) for (const t of S.sealTargets({ me, devices, boxes, keyRecords, keyId: key.keyId, scope: 'logins', phones })) holders.add(t.device);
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
