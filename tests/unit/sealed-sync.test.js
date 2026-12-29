// Saved passwords synced between the user's computers (ADR-0056 amendment, 2026-12-28):
// shared/sealed-sync.mjs (records, crypto, merge) and shared/sealed-sync-engine.mjs, run for
// several Devices over one in-memory Vault.
import { describe, it, expect, beforeAll } from 'vitest';
import { createRequire } from 'module';
import path from 'path';
import * as S from '../../shared/sealed-sync.mjs';
import { createSealedSync } from '../../shared/sealed-sync-engine.mjs';

let crypto;
beforeAll(() => {
  const rq = createRequire(path.join(process.cwd(), 'app', 'package.json'));
  crypto = S.cryptoFromSodium(rq('sodium-universal'));
});

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);
const C = 'c'.repeat(64);
const PHONE = 'f'.repeat(64);

// One Vault every Device reads and writes, as Autobase's linearised view gives them.
function memVault() {
  const recs = new Map();
  return {
    recs,
    read: async (p) => (recs.has(p) ? JSON.parse(recs.get(p)) : null),
    list: async (prefix) =>
      [...recs.keys()]
        .filter((p) => p.startsWith(prefix))
        .sort()
        .map((p) => ({ path: p, value: JSON.parse(recs.get(p)) })),
    put: async (p, obj) => void recs.set(p, JSON.stringify(obj)),
    del: async (p) => void recs.delete(p),
  };
}

// One computer: its password store, keychain and state file.
function device(me, vault, devices, clock, opts = {}) {
  const logins = new Map(); // origin\nusername -> login with password
  const never = new Set();
  let state = null;
  const secrets = new Map(); // name -> { data, stamp }
  const keychainSecret = `${me.slice(0, 4)}:`;
  const dev = {
    me,
    logins,
    never,
    secrets,
    keychainBroken: false,
    save(origin, username, password, at = clock.now()) {
      const k = `${origin}\n${username}`;
      const old = logins.get(k);
      logins.set(k, { origin, username, password, createdAt: old?.createdAt || at, updatedAt: at, lastUsedAt: old?.lastUsedAt || null });
    },
    remove(origin, username) {
      logins.delete(`${origin}\n${username}`);
    },
    pw(origin, username) {
      return logins.get(`${origin}\n${username}`)?.password ?? null;
    },
    state: () => state,
  };
  dev.sync = createSealedSync({
    crypto,
    vault,
    me: async () => me,
    devices: async () => devices(),
    vaultId: async () => 'vault-1',
    scope: opts.scope,
    collections: [
      {
        kind: 'secret',
        list: async () => [...secrets].map(([name, v]) => ({ name, data: v.data, stamp: v.stamp })),
        apply: async ({ upserts, removes }) => {
          for (const it of upserts) secrets.set(it.name, { data: it.data, stamp: it.stamp });
          for (const n of removes) secrets.delete(n);
        },
      },
    ],
    now: () => clock.now(),
    local: {
      list: async () => [...logins.values()].map(({ password, ...l }) => l),
      never: async () => [...never],
      password: async (o, u) => dev.pw(o, u),
      apply: async ({ upserts, removes, used, neverAdd, neverRemove }) => {
        for (const u of upserts) {
          logins.set(`${u.origin}\n${u.username}`, {
            origin: u.origin,
            username: u.username,
            password: u.password,
            createdAt: u.createdAt,
            updatedAt: u.updatedAt,
            lastUsedAt: u.lastUsedAt || null,
          });
        }
        for (const r of removes) logins.delete(`${r.origin}\n${r.username}`);
        for (const u of used) {
          const l = logins.get(`${u.origin}\n${u.username}`);
          if (l) l.lastUsedAt = u.lastUsedAt;
        }
        for (const o of neverAdd) never.add(o);
        for (const o of neverRemove) never.delete(o);
      },
    },
    // A stand-in keychain: tagged, so another computer's (or a broken one) can't open it.
    keystore: {
      wrap: async (bytes) => keychainSecret + S.toBase64(bytes),
      unwrap: async (s) => {
        if (dev.keychainBroken || !s.startsWith(keychainSecret)) throw new Error('keychain');
        return S.fromBase64(s.slice(keychainSecret.length));
      },
    },
    state: { load: async () => (state ? JSON.parse(JSON.stringify(state)) : null), save: async (s) => void (state = JSON.parse(JSON.stringify(s))) },
  });
  return dev;
}

function world(ids, { phones = [] } = {}) {
  const vault = memVault();
  let t = Date.parse('2026-12-28T10:00:00.000Z');
  const clock = { now: () => new Date((t += 1000)).toISOString() };
  const listed = { ids: [...ids] };
  // The Vault's Device records: a phone's says so.
  const records = () => listed.ids.map((key) => ({ key, platform: phones.includes(key) ? 'mobile' : 'desktop' }));
  const devs = Object.fromEntries(
    ids.map((id) => [id, device(id, vault, records, clock, { scope: phones.includes(id) ? 'logins' : 'all' })])
  );
  const settle = async (order = ids, rounds = 4) => {
    for (let i = 0; i < rounds; i++) for (const id of order) if (listed.ids.includes(id)) await devs[id].sync.run();
  };
  return { vault, clock, listed, devs, settle, phones };
}

const GH = 'https://github.com';
const EX = 'https://example.com';

describe('records and crypto', () => {
  it('base64 round-trips every length, without btoa', () => {
    for (let n = 0; n < 40; n++) {
      const b = crypto.randomBytes(n);
      const s = S.toBase64(b);
      expect(s).toBe(Buffer.from(b).toString('base64'));
      expect([...S.fromBase64(s)]).toEqual([...b]);
    }
    expect(() => S.fromBase64('a$b')).toThrow();
  });

  it('seals an item so only the key opens it, at its own path only', () => {
    const k = S.newKey(crypto);
    const item = { kind: 'login', origin: GH, username: 'ilya', password: 'hunter2', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-02T00:00:00.000Z', lastUsedAt: null };
    const { id, rec } = S.sealItem(item, k, crypto);
    expect(JSON.stringify(rec)).not.toContain('hunter2');
    expect(JSON.stringify(rec)).not.toContain('github');
    expect(JSON.stringify(rec)).not.toContain('ilya');
    expect(S.openItem(rec, id, k.key, crypto)).toEqual(item);
    expect(S.openItem(rec, id, S.newKey(crypto).key, crypto)).toBe(null);
    // Moved to another item's path: refused.
    const other = S.sealItem({ ...item, username: 'someone' }, k, crypto);
    expect(S.openItem(rec, other.id, k.key, crypto)).toBe(null);
    // Changed bytes: refused.
    const bad = { ...rec, data: S.toBase64(S.fromBase64(rec.data).map((x, i) => (i === 3 ? x ^ 1 : x))) };
    expect(S.openItem(bad, id, k.key, crypto)).toBe(null);
  });

  it('names the same login the same on every computer, and differently under another key', () => {
    const k = S.newKey(crypto);
    const a = S.itemIdOf({ kind: 'login', origin: GH, username: 'ilya' }, k.key, crypto);
    expect(S.itemIdOf({ kind: 'login', origin: GH, username: 'ilya' }, k.key, crypto)).toBe(a);
    expect(S.itemIdOf({ kind: 'login', origin: GH, username: 'Ilya' }, k.key, crypto)).not.toBe(a);
    expect(S.itemIdOf({ kind: 'never', origin: GH }, k.key, crypto)).not.toBe(a);
    expect(S.itemIdOf({ kind: 'login', origin: GH, username: 'ilya' }, S.newKey(crypto).key, crypto)).not.toBe(a);
  });

  it('seals the key to one box', () => {
    const k = S.newKey(crypto);
    const box = crypto.boxKeyPair();
    const other = crypto.boxKeyPair();
    const rec = S.sealKey({ ...k, scope: 'all', device: B, box: Buffer.from(box.publicKey).toString('hex'), by: A }, crypto);
    expect([...S.openKey(rec, box, crypto)]).toEqual([...k.key]);
    expect(S.openKey(rec, other, crypto)).toBe(null);
    expect(S.openKey({ ...rec, keyId: S.newKey(crypto).keyId }, box, crypto)).toBe(null);
  });

  it('refuses items that aren’t logins or Never sites', () => {
    expect(S.cleanItem({ kind: 'login', origin: 'nomad://library', username: '', password: 'x', updatedAt: '2026-12-01T00:00:00Z' })).toBe(null);
    expect(S.cleanItem({ kind: 'login', origin: GH, username: '', password: '', updatedAt: '2026-12-01T00:00:00Z' })).toBe(null);
    expect(S.cleanItem({ kind: 'login', origin: GH, username: '', deleted: true, updatedAt: '2026-12-01T00:00:00Z' })).toEqual({
      kind: 'login', origin: GH, username: '', deleted: true, updatedAt: '2026-12-01T00:00:00Z',
    });
    expect(S.cleanItem({ kind: 'never', origin: GH, on: 'yes', at: '2026-12-01T00:00:00Z' })).toBe(null);
  });
});

describe('keyPlan', () => {
  const K1 = '1'.repeat(32);
  const L1 = '2'.repeat(32);
  const cur = (keyId, by) => ({ keyId, loginsKeyId: L1, by });
  it('makes the first key, uses a held one, waits for a live holder', () => {
    expect(S.keyPlan({ me: A, devices: [A, B], current: null, held: [], keyHolders: {} }).action).toBe('create');
    expect(S.keyPlan({ me: A, devices: [A, B], current: cur(K1, A), held: [K1, L1], keyHolders: { [B]: [K1] } }).action).toBe('use');
    expect(S.keyPlan({ me: B, devices: [A, B], current: cur(K1, A), held: [], keyHolders: {} }).action).toBe('wait');
  });
  it('rotates when a Device that had the key is gone', () => {
    const p = S.keyPlan({ me: A, devices: [A], current: cur(K1, A), held: [K1, L1], keyHolders: { [B]: [K1, L1] } });
    expect(p).toEqual({ action: 'rotate', removed: [B] });
  });
  it('a phone only ever waits for the logins key, and never makes or replaces one', () => {
    expect(S.keyPlan({ me: PHONE, devices: [PHONE], current: null, held: [], keyHolders: {}, scope: 'logins' }).action).toBe('wait');
    expect(S.keyPlan({ me: PHONE, devices: [PHONE, A], current: cur(K1, A), held: [L1], keyHolders: { [B]: [K1, L1] }, scope: 'logins' }).action).toBe('use');
    expect(S.keyPlan({ me: PHONE, devices: [PHONE], current: cur(K1, A), held: [], keyHolders: {}, scope: 'logins' }).action).toBe('wait');
  });
  it('a computer without the full key waits for it, even with the logins key', () => {
    expect(S.keyPlan({ me: B, devices: [A, B], current: cur(K1, A), held: [L1], keyHolders: { [A]: [K1, L1] } }).action).toBe('wait');
  });
  it('starts over when every holder of the key is gone', () => {
    expect(S.keyPlan({ me: C, devices: [C], current: cur(K1, A), held: [], keyHolders: { [B]: [K1] } }).action).toBe('create');
  });
});

describe('two computers', () => {
  it('the first makes the key, hands it to the second, and they share every login both ways', async () => {
    const w = world([A, B]);
    w.devs[A].save(GH, 'ilya', 'gh-pass');
    w.devs[B].save(EX, 'me@example.com', 'ex-pass');
    await w.settle();
    for (const d of [A, B]) {
      expect(w.devs[d].pw(GH, 'ilya')).toBe('gh-pass');
      expect(w.devs[d].pw(EX, 'me@example.com')).toBe('ex-pass');
      expect(w.devs[d].sync.status()).toMatchObject({ state: 'on', computers: 1 });
    }
    // Nothing in the Vault shows a password, a site or a username.
    const dump = JSON.stringify([...w.vault.recs.values()]);
    for (const s of ['gh-pass', 'ex-pass', 'github', 'example', 'ilya']) expect(dump).not.toContain(s);
  });

  it('a change, a deletion and a Never site reach the other computer', async () => {
    const w = world([A, B]);
    w.devs[A].save(GH, 'ilya', 'one');
    await w.settle();
    w.devs[B].save(GH, 'ilya', 'two');
    await w.settle();
    expect(w.devs[A].pw(GH, 'ilya')).toBe('two');
    w.devs[A].remove(GH, 'ilya');
    w.devs[A].never.add(EX);
    await w.settle();
    expect(w.devs[B].pw(GH, 'ilya')).toBe(null);
    expect([...w.devs[B].never]).toEqual([EX]);
    w.devs[B].never.delete(EX);
    await w.settle();
    expect([...w.devs[A].never]).toEqual([]);
    // Saved again after the deletion: back on both.
    w.devs[B].save(GH, 'ilya', 'three');
    await w.settle();
    expect(w.devs[A].pw(GH, 'ilya')).toBe('three');
  });

  it('the newer of two edits made apart wins on both', async () => {
    const w = world([A, B]);
    w.devs[A].save(GH, 'ilya', 'start');
    await w.settle();
    w.devs[A].save(GH, 'ilya', 'from-a', '2026-12-28T12:00:00.000Z');
    w.devs[B].save(GH, 'ilya', 'from-b', '2026-12-28T12:00:05.000Z');
    await w.settle();
    expect(w.devs[A].pw(GH, 'ilya')).toBe('from-b');
    expect(w.devs[B].pw(GH, 'ilya')).toBe('from-b');
  });

  it('the same import on both computers with different passwords ends the same on both', async () => {
    const w = world([A, B]);
    const at = '2026-01-01T00:00:00.000Z';
    w.devs[A].save(GH, 'ilya', 'aaa', at);
    w.devs[B].save(GH, 'ilya', 'zzz', at);
    await w.settle();
    expect(w.devs[A].pw(GH, 'ilya')).toBe(w.devs[B].pw(GH, 'ilya'));
  });

  it('a later "last filled" travels without counting as a change', async () => {
    const w = world([A, B]);
    w.devs[A].save(GH, 'ilya', 'p');
    await w.settle();
    const updatedAt = w.devs[A].logins.get(`${GH}\nilya`).updatedAt;
    w.devs[A].logins.get(`${GH}\nilya`).lastUsedAt = '2026-12-28T15:00:00.000Z';
    await w.settle();
    expect(w.devs[B].logins.get(`${GH}\nilya`)).toMatchObject({ updatedAt, lastUsedAt: '2026-12-28T15:00:00.000Z' });
  });

  it('settles: once in step, a sync writes nothing', async () => {
    const w = world([A, B]);
    w.devs[A].save(GH, 'ilya', 'p');
    w.devs[B].never.add(EX);
    await w.settle();
    const before = JSON.stringify([...w.vault.recs]);
    await w.settle();
    expect(JSON.stringify([...w.vault.recs])).toBe(before);
  });

  it('both computers making a key at once still end on one, with everything', async () => {
    const w = world([A, B]);
    w.devs[A].save(GH, 'ilya', 'a');
    w.devs[B].save(EX, 'me', 'b');
    // Each runs before seeing the other's key: two keys, then one current wins.
    await Promise.all([w.devs[A].sync.run(), w.devs[B].sync.run()]);
    await w.settle();
    const current = await w.vault.read(S.CURRENT_PATH);
    const items = await w.vault.list(S.ITEMS_PREFIX);
    expect(items.every((r) => [current.keyId, current.loginsKeyId].includes(r.value.keyId))).toBe(true);
    for (const d of [A, B]) {
      expect(w.devs[d].pw(GH, 'ilya')).toBe('a');
      expect(w.devs[d].pw(EX, 'me')).toBe('b');
    }
  });

  it('waits while the computer that has the key is away, then catches up', async () => {
    const w = world([A, B]);
    w.devs[A].save(GH, 'ilya', 'p');
    await w.devs[A].sync.run(); // A made the key before B published a box
    w.devs[B].save(EX, 'me', 'q');
    await w.devs[B].sync.run();
    expect(w.devs[B].sync.status().state).toBe('waiting');
    expect(w.devs[B].pw(GH, 'ilya')).toBe(null);
    await w.settle([A, B]);
    expect(w.devs[B].pw(GH, 'ilya')).toBe('p');
    expect(w.devs[A].pw(EX, 'me')).toBe('q');
  });
});

describe('who gets the key', () => {
  it('a Device with no box (the phone today, a Peer) gets nothing', async () => {
    const w = world([A, B, PHONE]);
    w.devs[A].save(GH, 'ilya', 'p');
    await w.settle([A, B]);
    expect([...w.vault.recs.keys()].some((p) => p.includes(PHONE))).toBe(false);
  });

  it('a box filed under another Device’s path gets no key', async () => {
    const w = world([A, B, PHONE]);
    w.devs[A].save(GH, 'ilya', 'p');
    await w.settle([A]);
    // A box naming PHONE, written where B's box goes: the key isn't sealed to it.
    const kp = crypto.boxKeyPair();
    await w.vault.put(S.boxPath(B), S.makeBox({ device: PHONE, box: Buffer.from(kp.publicKey).toString('hex') }));
    await w.settle([A]);
    expect([...w.vault.recs.keys()].some((p) => p.startsWith(S.KEYS_PREFIX + PHONE))).toBe(false);
  });

  it('a removed computer gets a new key it can’t open; the rest move to it', async () => {
    const w = world([A, B, C]);
    w.devs[A].save(GH, 'ilya', 'before');
    await w.settle();
    const old = await w.vault.read(S.CURRENT_PATH);
    const oldKey = old.keyId;
    expect(w.devs[C].pw(GH, 'ilya')).toBe('before');
    w.listed.ids = [A, B]; // Settings → Devices → Remove C
    await w.settle([A, B]);
    const current = await w.vault.read(S.CURRENT_PATH);
    expect(current.keyId).not.toBe(oldKey);
    expect(current.loginsKeyId).not.toBe(old.loginsKeyId);
    expect([...w.vault.recs.keys()].some((p) => p.includes(C))).toBe(false);
    w.devs[B].save(EX, 'me', 'after');
    await w.settle([A, B]);
    expect(w.devs[A].pw(EX, 'me')).toBe('after');
    // C, still holding the old key and the Vault, can't open anything written since.
    const items = await w.vault.list(S.ITEMS_PREFIX);
    expect(items.every((r) => [current.keyId, current.loginsKeyId].includes(r.value.keyId))).toBe(true);
    await w.devs[C].sync.run();
    expect(w.devs[C].pw(EX, 'me')).toBe(null);
    expect(w.devs[C].sync.status().state).toBe('removed');
  });

  it('a keychain that can’t open its box makes a new one and is handed the key again', async () => {
    const w = world([A, B]);
    w.devs[A].save(GH, 'ilya', 'p');
    await w.settle();
    w.devs[B].keychainBroken = true;
    const res = await w.devs[B].sync.run();
    expect(res.state).toBe('error');
    w.devs[B].keychainBroken = false;
    // A new keychain (say, the user reset it): wrapped values from before no longer open.
    const st = w.devs[B].state();
    st.box.secretKey = 'xxxx:' + st.box.secretKey.slice(5);
    for (const k of Object.keys(st.keys)) st.keys[k] = 'xxxx:' + st.keys[k].slice(5);
    w.devs[B].remove(GH, 'ilya');
    await w.settle([B, A, B]);
    expect(w.devs[B].sync.status().state).toBe('on');
  });
});

describe('a phone gets the logins key only', () => {
  const scopeOf = async (w, device) =>
    (await w.vault.list(S.KEYS_PREFIX + device + '/')).map((r) => r.value.scope).sort();

  it('shares logins both ways, and can never open a passkey or a Secret', async () => {
    const w = world([A, B, PHONE], { phones: [PHONE] });
    w.devs[A].save(GH, 'ilya', 'gh');
    w.devs[A].secrets.set('OPENAI', { data: { value: 'sk-1' }, stamp: '2026-12-28T09:00:00.000Z' });
    w.devs[PHONE].save(EX, 'me', 'ex');
    await w.settle();
    expect(await scopeOf(w, PHONE)).toEqual(['logins']);
    expect(await scopeOf(w, B)).toEqual(['all', 'logins']);
    expect(w.devs[PHONE].pw(GH, 'ilya')).toBe('gh');
    expect(w.devs[B].pw(EX, 'me')).toBe('ex');
    expect(w.devs[B].secrets.get('OPENAI')?.data).toEqual({ value: 'sk-1' });
    expect(w.devs[PHONE].secrets.size).toBe(0);
    // Nothing the phone keeps opens the Secret's record.
    const current = await w.vault.read(S.CURRENT_PATH);
    const phoneKeys = Object.keys(w.devs[PHONE].state().keys);
    expect(phoneKeys).toEqual([current.loginsKeyId]);
    const secretRecs = (await w.vault.list(S.ITEMS_PREFIX)).filter((r) => r.value.keyId === current.keyId);
    expect(secretRecs.length).toBe(1);
    expect(A !== PHONE && w.devs[A].sync.status().computers).toBe(2);
  });

  it('a phone’s box that asks for the full key still gets only the logins key', async () => {
    const w = world([A, PHONE], { phones: [PHONE] });
    w.devs[A].save(GH, 'ilya', 'gh');
    await w.settle();
    const box = await w.vault.read(S.boxPath(PHONE));
    await w.vault.put(S.boxPath(PHONE), { ...box, scope: 'all' });
    await w.settle([A]);
    expect(await scopeOf(w, PHONE)).toEqual(['logins']);
  });

  it('a phone stays a phone to a computer that saw it as one, whatever its record says later', async () => {
    const w = world([A, PHONE], { phones: [PHONE] });
    w.devs[A].save(GH, 'ilya', 'gh');
    await w.settle();
    // The phone's record and box are rewritten to look like a computer's (any Vault writer can).
    w.phones.length = 0;
    const box = await w.vault.read(S.boxPath(PHONE));
    await w.vault.put(S.boxPath(PHONE), { ...box, scope: 'all' });
    await w.settle([A]);
    expect(await scopeOf(w, PHONE)).toEqual(['logins']);
  });

  it('removing the phone makes both keys new', async () => {
    const w = world([A, B, PHONE], { phones: [PHONE] });
    w.devs[A].save(GH, 'ilya', 'gh');
    await w.settle();
    const old = await w.vault.read(S.CURRENT_PATH);
    w.listed.ids = [A, B];
    await w.settle([A, B]);
    const current = await w.vault.read(S.CURRENT_PATH);
    expect(current.keyId).not.toBe(old.keyId);
    expect(current.loginsKeyId).not.toBe(old.loginsKeyId);
    expect([...w.vault.recs.keys()].some((p) => p.includes(PHONE))).toBe(false);
    expect(w.devs[B].pw(GH, 'ilya')).toBe('gh');
  });

  it('a phone alone in the Vault waits for a computer and makes no key', async () => {
    const w = world([PHONE], { phones: [PHONE] });
    w.devs[PHONE].save(GH, 'ilya', 'gh');
    await w.settle();
    expect(w.devs[PHONE].sync.status().state).toBe('waiting');
    expect(await w.vault.read(S.CURRENT_PATH)).toBe(null);
  });
});

describe('passkeys and Secrets (collections)', () => {
  it('a secret saved, changed and removed on one computer follows on the other', async () => {
    const w = world([A, B]);
    w.devs[A].secrets.set('OPENAI_KEY', { data: { rec: { name: 'OPENAI_KEY' }, value: 'sk-1' }, stamp: w.clock.now() });
    await w.settle();
    expect(w.devs[B].secrets.get('OPENAI_KEY').data.value).toBe('sk-1');
    expect(JSON.stringify([...w.vault.recs.values()])).not.toContain('sk-1');
    expect(JSON.stringify([...w.vault.recs.values()])).not.toContain('OPENAI');
    w.devs[B].secrets.set('OPENAI_KEY', { data: { rec: { name: 'OPENAI_KEY' }, value: 'sk-2' }, stamp: w.clock.now() });
    await w.settle();
    expect(w.devs[A].secrets.get('OPENAI_KEY').data.value).toBe('sk-2');
    w.devs[A].secrets.delete('OPENAI_KEY');
    await w.settle();
    expect(w.devs[B].secrets.has('OPENAI_KEY')).toBe(false);
    const before = JSON.stringify([...w.vault.recs]);
    await w.settle();
    expect(JSON.stringify([...w.vault.recs])).toBe(before);
  });

  it('collectionPlan: one side changed wins; both changed, the later stamp', () => {
    const tag = (it) => JSON.stringify(it.data);
    const it = (v, stamp) => ({ kind: 'secret', name: 'K', data: { v }, stamp });
    const base = { K: tag(it(1)) };
    const now = '2026-12-28T12:00:00.000Z';
    // Changed here only.
    let p = S.collectionPlan({ kind: 'secret', local: [it(2, '2026-12-02T00:00:00Z')], remote: [it(1, '2026-12-01T00:00:00Z')], base, tag, now });
    expect(p.push.length).toBe(1);
    // Changed there only.
    p = S.collectionPlan({ kind: 'secret', local: [it(1, '2026-12-01T00:00:00Z')], remote: [it(3, '2026-12-03T00:00:00Z')], base, tag, now });
    expect(p.pull.length).toBe(1);
    // Both: the later stamp.
    p = S.collectionPlan({ kind: 'secret', local: [it(2, '2026-12-05T00:00:00Z')], remote: [it(3, '2026-12-03T00:00:00Z')], base, tag, now });
    expect(p.push.map((x) => x.data.v)).toEqual([2]);
    // Deleted here, unchanged there: a deletion goes out.
    p = S.collectionPlan({ kind: 'secret', local: [], remote: [it(1, '2026-12-01T00:00:00Z')], base, tag, now });
    expect(p.push).toEqual([{ kind: 'secret', name: 'K', deleted: true, stamp: now }]);
    // Deleted there, unchanged here: removed here.
    p = S.collectionPlan({ kind: 'secret', local: [it(1, '2026-12-01T00:00:00Z')], remote: [{ kind: 'secret', name: 'K', deleted: true, stamp: now }], base, tag, now });
    expect(p.remove).toEqual(['K']);
    // Nothing in the Vault at all: never a removal, it goes out again.
    p = S.collectionPlan({ kind: 'secret', local: [it(1, '2026-12-01T00:00:00Z')], remote: [], base, tag, now });
    expect(p.push.length).toBe(1);
    expect(p.remove).toEqual([]);
  });
});

describe('mergePlan', () => {
  const now = '2026-12-28T12:00:00.000Z';
  const l = (u, at, extra = {}) => ({ origin: GH, username: u, createdAt: at, updatedAt: at, lastUsedAt: null, ...extra });
  const r = (u, at, extra = {}) => ({ kind: 'login', origin: GH, username: u, password: 'x', createdAt: at, updatedAt: at, lastUsedAt: null, ...extra });
  it('pulls what is new elsewhere and pushes what is new here', () => {
    const m = S.mergePlan({ local: [l('a', '2026-12-02T00:00:00Z')], localNever: [], remote: [r('b', '2026-12-01T00:00:00Z')], base: null, now });
    expect(m.push).toEqual([{ origin: GH, username: 'a' }]);
    expect(m.pull.map((x) => x.username)).toEqual(['b']);
  });
  it('tells a login deleted here from one never seen here', () => {
    const base = { logins: { [`${GH}\na`]: { updatedAt: '2026-12-01T00:00:00Z' } }, never: [] };
    const m = S.mergePlan({ local: [], localNever: [], remote: [r('a', '2026-12-01T00:00:00Z')], base, now });
    expect(m.push).toEqual([{ kind: 'login', origin: GH, username: 'a', deleted: true, updatedAt: now }]);
    expect(m.pull).toEqual([]);
    // Changed elsewhere after this computer deleted it: the change wins.
    const m2 = S.mergePlan({ local: [], localNever: [], remote: [r('a', '2026-12-05T00:00:00Z')], base, now });
    expect(m2.pull.length).toBe(1);
  });
  it('a deletion elsewhere removes an older login here, not a newer one', () => {
    const del = { kind: 'login', origin: GH, username: 'a', deleted: true, updatedAt: '2026-12-03T00:00:00Z' };
    expect(S.mergePlan({ local: [l('a', '2026-12-01T00:00:00Z')], localNever: [], remote: [del], base: null, now }).remove).toEqual([{ origin: GH, username: 'a' }]);
    expect(S.mergePlan({ local: [l('a', '2026-12-04T00:00:00Z')], localNever: [], remote: [del], base: null, now }).push).toEqual([{ origin: GH, username: 'a' }]);
  });
});
