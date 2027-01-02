// nomad/shared/sealed-sync.mjs
//
// The user's passwords, passkeys and Secrets synced between their own Devices (ADR-0056 amendment,
// 2026-12-28): the records, the crypto and the merge, with no I/O. The engine that runs them is
// shared/sealed-sync-engine.mjs; desktop wires it in app/bg/lib/sealed-sync.ts. The phone can run the
// same two files once it keeps any of these: nothing here is desktop's.
//
// The Vault is not encrypted yet (ADR-0039), and anything that holds the Vault key (an Own Peer, a
// removed Device) can read its records. So none of these goes into the Vault in the clear: every
// record is sealed with a **sync key**, 32 random bytes that only the user's Devices hold, each
// wrapped by its own keychain. A Device gets a key sealed to its **box** (an X25519 key pair whose
// secret half is wrapped by that Device's keychain) by a Device that already holds it.
//
// There are two keys, made together: the **logins key** seals logins and Never sites, and the
// **full key** seals passkeys and Secrets. Computers get both. A phone gets only the logins key
// (its box says `scope: 'logins'`, and its Device record says it is a phone), so a lost phone can
// never open a passkey or a Secret.
//
//   /.vault/sealed/current.json                 { type, v, keyId, loginsKeyId, by, at }   the keys in use
//   /.vault/sealed/boxes/<deviceKey>.json       { type, v, device, box, scope, at }      a Device's box
//   /.vault/sealed/keys/<deviceKey>/<keyId>.json
//                                               { type, v, device, keyId, scope, box, sealed, by, at }
//   /.vault/sealed/items/<itemId>.json          { type, v, keyId, nonce, data }
//
// An item is one login, one Never site, or one record of another collection (a passkey, a Secret).
// `data` is secretbox(JSON, nonce, key); the JSON is
//   { kind: 'login', origin, username, password, createdAt, updatedAt, lastUsedAt }
//   { kind: 'login', origin, username, deleted: true, updatedAt }            a deleted login
//   { kind: 'never', origin, on, at }
//   { kind: 'passkey' | 'secret', name, data, stamp }                        COLLECTIONS
//   { kind: 'passkey' | 'secret', name, deleted: true, stamp }
// and itemId is a keyed hash of what names it (with the key of the item's scope) (kind, then origin and username, or name), so the same
// thing saved on two computers is one record, the Vault never shows which sites or names the user
// has, and an opened item whose content doesn't hash to its own path is refused.
//
// The crypto comes from the caller (cryptoFromSodium below): libsodium's crypto_box_seal for the
// key, crypto_secretbox_easy (XSalsa20-Poly1305) for items and keyed crypto_generichash (BLAKE2b) for
// ids, all of which sodium-universal has on desktop and on the phone's Bare worklet.
//
// Bare has no TextEncoder, Buffer or btoa, so nothing here touches one (utf8 comes from inbox.mjs).

import { utf8, fromUtf8, toHex, fromHex, concat, canonicalJSON } from './inbox.mjs';

export const VERSION = 1;
export const PREFIX = '/.vault/sealed/';
export const CURRENT_PATH = `${PREFIX}current.json`;
export const BOXES_PREFIX = `${PREFIX}boxes/`;
export const KEYS_PREFIX = `${PREFIX}keys/`;
export const ITEMS_PREFIX = `${PREFIX}items/`;

export const TYPES = {
  current: 'nomad/sealed-key-current',
  box: 'nomad/sealed-box',
  key: 'nomad/sealed-key',
  item: 'nomad/sealed-item',
};

// Collections other than logins: one record each, merged three ways by content (collectionPlan).
export const COLLECTIONS = ['passkey', 'secret'];
// What a key opens: 'logins' (logins and Never sites) or 'all' (the full key: passkeys and Secrets).
export const SCOPES = ['all', 'logins'];
const isScope = (s) => SCOPES.includes(s);
/** The scope of the key an item is sealed with. */
export const itemScope = (item) => (COLLECTIONS.includes(item?.kind) ? 'all' : 'logins');
// Device records (/.vault/devices/) of phones and TVs: they get the logins key only, whatever their box says.
const PHONE_PLATFORMS = ['mobile', 'android', 'ios', 'tv'];
export const isPhonePlatform = (p) => PHONE_PLATFORMS.includes(String(p || '').toLowerCase());
const MAX_NAME = 600;
const MAX_DATA = 64 * 1024;

const HEX64 = /^[0-9a-f]{64}$/;
const KEY_ID = /^[0-9a-f]{32}$/;
const ITEM_ID = /^[0-9a-f]{32}$/;
const MAX_PASSWORD = 512;
const MAX_USERNAME = 256;
const ORIGIN = /^(https?|hyper):\/\/[^/\s]+$/;
const ID_CONTEXT = 'nomad/sealed-sync/id/v1';
const KEY_ID_CONTEXT = 'nomad/sealed-sync/key-id/v1';

export const isHex64 = (s) => HEX64.test(String(s || ''));
export const isKeyId = (s) => KEY_ID.test(String(s || ''));
const isIso = (s) => typeof s === 'string' && !Number.isNaN(Date.parse(s));
const isOrigin = (s) => typeof s === 'string' && ORIGIN.test(s) && s === s.toLowerCase();

// Paths
// =

export const boxPath = (device) => {
  if (!isHex64(device)) throw new Error('Not a Device key');
  return `${BOXES_PREFIX}${device}.json`;
};

export const keyPath = (device, keyId) => {
  if (!isHex64(device) || !isKeyId(keyId)) throw new Error('Not a password key record');
  return `${KEYS_PREFIX}${device}/${keyId}.json`;
};

export const itemPath = (itemId) => {
  if (!ITEM_ID.test(String(itemId || ''))) throw new Error('Not a sealed item');
  return `${ITEMS_PREFIX}${itemId}.json`;
};

/** { device, keyId } from a key record's path, or null. */
export function parseKeyPath(path) {
  const m = /^\/\.vault\/sealed\/keys\/([0-9a-f]{64})\/([0-9a-f]{32})\.json$/.exec(String(path || ''));
  return m ? { device: m[1], keyId: m[2] } : null;
}

/** The item id from an item record's path, or null. */
export function parseItemPath(path) {
  const m = /^\/\.vault\/sealed\/items\/([0-9a-f]{32})\.json$/.exec(String(path || ''));
  return m ? m[1] : null;
}

// Base64, by hand (Bare has no btoa)
// =

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_INDEX = (() => {
  const t = new Int16Array(128).fill(-1);
  for (let i = 0; i < B64.length; i++) t[B64.charCodeAt(i)] = i;
  return t;
})();

export function toBase64(bytes) {
  let s = '';
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    s += B64[n >> 18] + B64[(n >> 12) & 63] + B64[(n >> 6) & 63] + B64[n & 63];
  }
  if (i < bytes.length) {
    const n = (bytes[i] << 16) | ((i + 1 < bytes.length ? bytes[i + 1] : 0) << 8);
    s += B64[n >> 18] + B64[(n >> 12) & 63] + (i + 1 < bytes.length ? B64[(n >> 6) & 63] : '=') + '=';
  }
  return s;
}

export function fromBase64(str) {
  const s = String(str || '').replace(/=+$/, '');
  if (/[^A-Za-z0-9+/]/.test(s) || s.length % 4 === 1) throw new Error('Not base64');
  const out = new Uint8Array(Math.floor((s.length * 3) / 4));
  let o = 0;
  for (let i = 0; i < s.length; i += 4) {
    const a = B64_INDEX[s.charCodeAt(i)];
    const b = B64_INDEX[s.charCodeAt(i + 1)];
    const c = i + 2 < s.length ? B64_INDEX[s.charCodeAt(i + 2)] : 0;
    const d = i + 3 < s.length ? B64_INDEX[s.charCodeAt(i + 3)] : 0;
    const n = (a << 18) | (b << 12) | (c << 6) | d;
    out[o++] = n >> 16;
    if (i + 2 < s.length) out[o++] = (n >> 8) & 255;
    if (i + 3 < s.length) out[o++] = n & 255;
  }
  return out;
}

// Crypto
// =

/**
 * The crypto this module needs, from sodium-universal (desktop's app/ and the phone's backend).
 * @param {any} sodium
 */
export function cryptoFromSodium(sodium) {
  return {
    randomBytes(n) {
      const out = new Uint8Array(n);
      sodium.randombytes_buf(out);
      return out;
    },
    /** BLAKE2b-128 of `msg`, keyed with `key`. */
    keyedHash16(msg, key) {
      const out = new Uint8Array(16);
      sodium.crypto_generichash(out, msg, key);
      return out;
    },
    boxKeyPair() {
      const pk = new Uint8Array(32);
      const sk = new Uint8Array(32);
      sodium.crypto_box_keypair(pk, sk);
      return { publicKey: pk, secretKey: sk };
    },
    seal(msg, publicKey) {
      const out = new Uint8Array(msg.length + sodium.crypto_box_SEALBYTES);
      sodium.crypto_box_seal(out, msg, publicKey);
      return out;
    },
    unseal(cipher, publicKey, secretKey) {
      if (cipher.length < sodium.crypto_box_SEALBYTES) return null;
      const out = new Uint8Array(cipher.length - sodium.crypto_box_SEALBYTES);
      try {
        return sodium.crypto_box_seal_open(out, cipher, publicKey, secretKey) ? out : null;
      } catch {
        return null;
      }
    },
    secretbox(msg, nonce, key) {
      const out = new Uint8Array(msg.length + sodium.crypto_secretbox_MACBYTES);
      sodium.crypto_secretbox_easy(out, msg, nonce, key);
      return out;
    },
    secretboxOpen(cipher, nonce, key) {
      if (cipher.length < sodium.crypto_secretbox_MACBYTES) return null;
      const out = new Uint8Array(cipher.length - sodium.crypto_secretbox_MACBYTES);
      try {
        return sodium.crypto_secretbox_open_easy(out, cipher, nonce, key) ? out : null;
      } catch {
        return null;
      }
    },
  };
}

const NONCE_BYTES = 24;

/** A key's public name: a keyed hash of a fixed label, so it says nothing about the key. */
export function keyIdOf(key, crypto) {
  if (!key || key.length !== 32) throw new Error('A passwords key is 32 bytes');
  return toHex(crypto.keyedHash16(utf8(KEY_ID_CONTEXT), key));
}

/** A new passwords key and its id. */
export function newKey(crypto) {
  const key = crypto.randomBytes(32);
  return { key, keyId: keyIdOf(key, crypto) };
}

/** What names an item, before it is hashed: one login per origin and username, one Never per origin. */
export function itemName(item) {
  if (COLLECTIONS.includes(item.kind)) return `${item.kind}\n${item.name}`;
  return item.kind === 'never' ? `never\n${item.origin}` : `login\n${item.origin}\n${item.username}`;
}

export function itemIdOf(item, key, crypto) {
  return toHex(crypto.keyedHash16(concat(utf8(ID_CONTEXT), utf8('\n'), utf8(itemName(item))), key));
}

// Records
// =

/** current.json: the full key (`keyId`) and the logins key in use. */
export function makeCurrent({ keyId, loginsKeyId, by }, at = new Date().toISOString()) {
  if (!isKeyId(keyId) || !isKeyId(loginsKeyId) || keyId === loginsKeyId || !isHex64(by)) throw new Error('Not a passwords key');
  return { type: TYPES.current, v: VERSION, keyId, loginsKeyId, by, at };
}

export function isCurrent(r) {
  return (
    !!r &&
    r.type === TYPES.current &&
    r.v === VERSION &&
    isKeyId(r.keyId) &&
    isKeyId(r.loginsKeyId) &&
    r.keyId !== r.loginsKeyId &&
    isHex64(r.by) &&
    isIso(r.at)
  );
}

/** The id current.json names for a scope. */
export const currentKeyId = (current, scope) => (scope === 'logins' ? current.loginsKeyId : current.keyId);

/** A Device's box. `scope` is what it asks for: a phone asks for the logins key only. */
export function makeBox({ device, box, scope = 'all' }, at = new Date().toISOString()) {
  if (!isHex64(device) || !isHex64(box) || !isScope(scope)) throw new Error('Not a box');
  return { type: TYPES.box, v: VERSION, device, box, scope, at };
}

export function isBox(r) {
  return !!r && r.type === TYPES.box && r.v === VERSION && isHex64(r.device) && isHex64(r.box) && isScope(r.scope);
}

/** A key sealed to a Device's box. */
export function sealKey({ key, keyId, scope, device, box, by }, crypto, at = new Date().toISOString()) {
  if (keyIdOf(key, crypto) !== keyId) throw new Error('That isn’t the key it says');
  if (!isScope(scope)) throw new Error('Not a key scope');
  if (!isHex64(device) || !isHex64(box) || !isHex64(by)) throw new Error('Not a box');
  const sealed = crypto.seal(key, fromHex(box));
  return { type: TYPES.key, v: VERSION, device, keyId, scope, box, sealed: toBase64(sealed), by, at };
}

export function isKeyRecord(r) {
  return (
    !!r &&
    r.type === TYPES.key &&
    r.v === VERSION &&
    isHex64(r.device) &&
    isKeyId(r.keyId) &&
    isScope(r.scope) &&
    isHex64(r.box) &&
    typeof r.sealed === 'string'
  );
}

/** The key out of a key record sealed to `box`, or null (another box, changed, or the wrong key). */
export function openKey(rec, box, crypto) {
  if (!isKeyRecord(rec) || rec.box !== toHex(box.publicKey)) return null;
  let sealed;
  try {
    sealed = fromBase64(rec.sealed);
  } catch {
    return null;
  }
  const key = crypto.unseal(sealed, box.publicKey, box.secretKey);
  if (!key || key.length !== 32 || keyIdOf(key, crypto) !== rec.keyId) return null;
  return key;
}

/** A login or Never site as the user's Devices share it, or null when it isn't one. */
export function cleanItem(x) {
  if (x && typeof x === 'object' && COLLECTIONS.includes(x.kind)) return cleanCollectionItem(x);
  if (!x || typeof x !== 'object' || !isOrigin(x.origin)) return null;
  if (x.kind === 'never') {
    if (typeof x.on !== 'boolean' || !isIso(x.at)) return null;
    return { kind: 'never', origin: x.origin, on: x.on, at: x.at };
  }
  if (x.kind !== 'login') return null;
  if (typeof x.username !== 'string' || x.username.length > MAX_USERNAME || !isIso(x.updatedAt)) return null;
  if (x.deleted === true) return { kind: 'login', origin: x.origin, username: x.username, deleted: true, updatedAt: x.updatedAt };
  if (typeof x.password !== 'string' || !x.password || x.password.length > MAX_PASSWORD) return null;
  return {
    kind: 'login',
    origin: x.origin,
    username: x.username,
    password: x.password,
    createdAt: isIso(x.createdAt) ? x.createdAt : x.updatedAt,
    updatedAt: x.updatedAt,
    lastUsedAt: isIso(x.lastUsedAt) ? x.lastUsedAt : null,
  };
}

function cleanCollectionItem(x) {
  if (typeof x.name !== 'string' || !x.name || x.name.length > MAX_NAME || !isIso(x.stamp)) return null;
  if (x.deleted === true) return { kind: x.kind, name: x.name, deleted: true, stamp: x.stamp };
  if (!x.data || typeof x.data !== 'object' || Array.isArray(x.data)) return null;
  let json;
  try {
    json = JSON.stringify(x.data);
  } catch {
    return null;
  }
  if (json.length > MAX_DATA) return null;
  return { kind: x.kind, name: x.name, data: JSON.parse(json), stamp: x.stamp };
}

/** -> { id, rec }: an item sealed with the sync key, for itemPath(id). */
export function sealItem(item, { key, keyId }, crypto) {
  const clean = cleanItem(item);
  if (!clean) throw new Error('Not a sealed item');
  const nonce = crypto.randomBytes(NONCE_BYTES);
  const data = crypto.secretbox(utf8(JSON.stringify(clean)), nonce, key);
  return {
    id: itemIdOf(clean, key, crypto),
    rec: { type: TYPES.item, v: VERSION, keyId, nonce: toBase64(nonce), data: toBase64(data) },
  };
}

export function isItemRecord(r) {
  return (
    !!r &&
    r.type === TYPES.item &&
    r.v === VERSION &&
    isKeyId(r.keyId) &&
    typeof r.nonce === 'string' &&
    typeof r.data === 'string'
  );
}

/** The item a record at itemPath(id) holds, or null (not ours, changed, or moved from another path). */
export function openItem(rec, id, key, crypto) {
  if (!isItemRecord(rec)) return null;
  let nonce;
  let data;
  try {
    nonce = fromBase64(rec.nonce);
    data = fromBase64(rec.data);
  } catch {
    return null;
  }
  if (nonce.length !== NONCE_BYTES) return null;
  const plain = crypto.secretboxOpen(data, nonce, key);
  if (!plain) return null;
  let item;
  try {
    item = cleanItem(JSON.parse(fromUtf8(plain)));
  } catch {
    return null;
  }
  if (!item || itemIdOf(item, key, crypto) !== id) return null;
  return item;
}

// Which key, and who gets it
// =

/**
 * What this Device does about the sync keys, from the Vault's records.
 *   me        this Device's key
 *   devices   every Device the Vault lists (/.vault/devices/)
 *   current   the current.json record, or null
 *   held      ids of the keys this Device holds
 *   keyHolders  { [device]: [keyId] } from the key records' paths
 *   scope     'all' (a computer: it needs both keys and may make them) or 'logins' (a phone: it
 *             only ever waits for the logins key, and never makes or replaces one)
 * -> { action: 'create' | 'rotate' | 'use' | 'wait', removed: [device] }
 *   create   no usable keys: make them (the first Device, or every holder of the old ones is gone)
 *   rotate   this Device holds the current keys and a Device that had one is no longer listed
 *   use      this Device holds what it needs of the current keys
 *   wait     another listed Device holds them and hasn't sealed them to this one yet
 */
export function keyPlan({ me, devices, current, held, keyHolders, scope = 'all' }) {
  const listed = new Set(devices);
  const holders = keyHolders || {};
  // A Device that had a key sealed to it was listed then: gone from the list now means removed.
  const removed = Object.keys(holders).filter((d) => d !== me && !listed.has(d)).sort();
  if (scope === 'logins') {
    return { action: current && held.includes(current.loginsKeyId) ? 'use' : 'wait', removed };
  }
  if (!current) return { action: 'create', removed };
  const ids = [current.keyId, current.loginsKeyId];
  if (ids.every((id) => held.includes(id))) return { action: removed.length ? 'rotate' : 'use', removed };
  const alive = Object.entries(holders).some(
    ([d, have]) => d !== me && listed.has(d) && have.includes(current.keyId)
  );
  if (alive || (current.by !== me && listed.has(current.by))) return { action: 'wait', removed };
  return { action: 'create', removed };
}

/**
 * Who gets a key of `scope`: listed Devices with a box. The full key goes only to a box that asks
 * for it on a Device the Vault doesn't list as a phone (`phones`).
 */
export function mayHold({ box, scope, phones }) {
  if (scope === 'logins') return true;
  return box.scope === 'all' && !phones.has(box.device);
}

/**
 * The Devices to seal the current key to: listed, with a box, not this one, and without a key
 * record for that key sealed to the box they have now.
 */
export function sealTargets({ me, devices, boxes, keyRecords, keyId, scope = 'logins', phones = new Set() }) {
  const listed = new Set(devices);
  const have = new Map(
    keyRecords.filter((r) => r.keyId === keyId).map((r) => [r.device, r.box])
  );
  return boxes
    .filter((b) => b.device !== me && listed.has(b.device) && have.get(b.device) !== b.box && mayHold({ box: b, scope, phones }))
    .map((b) => ({ device: b.device, box: b.box }));
}

// The merge
// =
//
// Three-way, per login and per Never site: what this Device has now (local), what the Vault has
// (remote), and what the two agreed on after this Device's last sync (base). The base tells a login
// deleted here from one never seen here, and a Never site removed here from one never set.

const loginKey = (o, u) => `${o}\n${u}`;
const later = (a, b) => (Date.parse(a || 0) || 0) > (Date.parse(b || 0) || 0);
const maxIso = (a, b) => (later(b, a) ? b : a) || null;

/**
 * @param {object} p
 * @param {Array<{origin,username,createdAt,updatedAt,lastUsedAt}>} p.local     logins here
 * @param {string[]} p.localNever
 * @param {Array<object>} p.remote   opened items under the current key (one per item id)
 * @param {{ logins: Record<string,{updatedAt: string, pw?: string}>, never: string[] } | null} p.base
 * @param {string} p.now
 * @param {(password: string) => string} [p.pwTag]   passwordTag with the current key: the base
 *   keeps the tag of the password both sides last agreed on, so the same time with another
 *   password is still noticed
 * -> {
 *   pull:   [login item]            save here (with its password)
 *   remove: [{ origin, username }]  delete here
 *   push:   [{ origin, username } | item]   write to the Vault (a login here by name: its password
 *                                   is read only for these; a tombstone or Never as an item)
 *   ties:   [{ origin, username, remote }]   the same time on both sides, never compared: the engine
 *                                   reads the password here and settles it with settleTie
 *   used:   [{ origin, username, lastUsedAt }]   a later "last filled" from elsewhere, here
 *   neverAdd: [origin], neverRemove: [origin]   here
 *   base:   the new base, for after these are done
 * }
 */
export function mergePlan({ local, localNever, remote, base, now, pwTag = null }) {
  const B = base || { logins: {}, never: [] };
  const L = new Map(local.map((l) => [loginKey(l.origin, l.username), l]));
  const R = new Map();
  const RN = new Map();
  for (const it of remote) {
    if (it.kind === 'login') {
      const k = loginKey(it.origin, it.username);
      const had = R.get(k);
      if (!had || later(it.updatedAt, had.updatedAt)) R.set(k, it);
    } else if (it.kind === 'never') {
      const had = RN.get(it.origin);
      if (!had || later(it.at, had.at)) RN.set(it.origin, it);
    }
  }
  const out = { pull: [], remove: [], push: [], ties: [], used: [], neverAdd: [], neverRemove: [] };
  const nextLogins = {};

  for (const k of new Set([...L.keys(), ...R.keys()])) {
    const l = L.get(k);
    const r = R.get(k);
    const b = B.logins?.[k];
    if (l && r && !r.deleted) {
      if (later(l.updatedAt, r.updatedAt)) out.push.push({ origin: l.origin, username: l.username });
      else if (later(r.updatedAt, l.updatedAt)) {
        out.pull.push({ ...r, lastUsedAt: maxIso(r.lastUsedAt, l.lastUsedAt) });
        nextLogins[k] = { updatedAt: r.updatedAt };
        continue;
      } else {
        // The same change. Only the time it was last filled can differ, unless the two were
        // never compared (the same import on two computers, say): then the engine compares them.
        if (!b || b.updatedAt !== l.updatedAt || (pwTag && b.pw !== pwTag(r.password))) out.ties.push({ origin: l.origin, username: l.username, remote: r });
        else if (later(l.lastUsedAt, r.lastUsedAt)) out.push.push({ origin: l.origin, username: l.username });
        else if (later(r.lastUsedAt, l.lastUsedAt)) out.used.push({ origin: l.origin, username: l.username, lastUsedAt: r.lastUsedAt });
      }
      nextLogins[k] = { updatedAt: l.updatedAt };
    } else if (l && r && r.deleted) {
      if (later(r.updatedAt, l.updatedAt)) out.remove.push({ origin: l.origin, username: l.username });
      else {
        out.push.push({ origin: l.origin, username: l.username });
        nextLogins[k] = { updatedAt: l.updatedAt };
      }
    } else if (l) {
      out.push.push({ origin: l.origin, username: l.username });
      nextLogins[k] = { updatedAt: l.updatedAt };
    } else if (r && !r.deleted) {
      if (b && !later(r.updatedAt, b.updatedAt)) {
        // Deleted here since the last sync, and not changed elsewhere since: delete it everywhere.
        out.push.push({ kind: 'login', origin: r.origin, username: r.username, deleted: true, updatedAt: now });
      } else {
        out.pull.push(r);
        nextLogins[k] = { updatedAt: r.updatedAt };
      }
    }
  }

  const LN = new Set(localNever);
  const BN = new Set(B.never || []);
  const nextNever = new Set(LN);
  for (const origin of new Set([...LN, ...RN.keys(), ...BN])) {
    const here = LN.has(origin);
    const r = RN.get(origin);
    const was = BN.has(origin);
    if (here && was && r && !r.on) {
      out.neverRemove.push(origin);
      nextNever.delete(origin);
    } else if (here && (!r || !r.on)) out.push.push({ kind: 'never', origin, on: true, at: now });
    else if (!here && was && r?.on) out.push.push({ kind: 'never', origin, on: false, at: now });
    else if (!here && !was && r?.on) {
      out.neverAdd.push(origin);
      nextNever.add(origin);
    }
  }
  // A login saved here takes its site off the Never list (store.ts save), so a Never site with a
  // login stays off.
  return { ...out, base: { logins: nextLogins, never: [...nextNever].sort() } };
}

/**
 * Two logins changed at the same moment with different passwords: both Devices must end on the
 * same one, so the one that sorts last wins. -> 'same' | 'pull' | 'push'
 */
export function settleTie(localPassword, remotePassword) {
  if (localPassword === remotePassword) return 'same';
  return remotePassword > localPassword ? 'pull' : 'push';
}

/** A keyed hash of a password, kept in a Device's base so it says nothing without the key. */
export function passwordTag(password, key, crypto) {
  return toHex(crypto.keyedHash16(concat(utf8('nomad/sealed-sync/tag/v1\n'), utf8(password)), key));
}

/** A keyed hash of a collection item's content, for its base (see collectionPlan). */
export function contentTag(item, key, crypto) {
  return toHex(crypto.keyedHash16(concat(utf8('nomad/sealed-sync/content/v1\n'), utf8(canonicalJSON(item.data))), key));
}

/**
 * The merge for a collection (passkeys, Secrets): three ways, by content. A side changed when its
 * tag differs from the base, the tag both agreed on last; when only one changed it wins, and when
 * both did the later `stamp` wins (a deletion here counts as now).
 * @param {object} p
 * @param {string} p.kind
 * @param {Array<{ name: string, data: object, stamp: string }>} p.local
 * @param {Array<object>} p.remote   opened items of this kind under the current key
 * @param {Record<string, string> | null} p.base   name -> tag
 * @param {(item: object) => string} p.tag
 * @param {string} p.now
 * -> { pull: [item], remove: [name], push: [item], base }
 */
export function collectionPlan({ kind, local, remote, base, tag, now }) {
  const L = new Map(local.map((l) => [l.name, { kind, name: l.name, data: l.data, stamp: l.stamp }]));
  const R = new Map();
  for (const it of remote) {
    if (it.kind !== kind) continue;
    const had = R.get(it.name);
    if (!had || later(it.stamp, had.stamp)) R.set(it.name, it);
  }
  const B = base || {};
  const out = { pull: [], remove: [], push: [] };
  const next = {};
  for (const name of new Set([...L.keys(), ...R.keys(), ...Object.keys(B)])) {
    const l = L.get(name) || null;
    const r = R.get(name) || null;
    const b = B[name] ?? null;
    const lt = l ? tag(l) : null;
    const rt = r && !r.deleted ? tag(r) : null;
    if (lt === rt) {
      if (lt) next[name] = lt;
      continue;
    }
    // Nothing in the Vault, not even a deletion: only an explicit deletion removes anything.
    if (!r) {
      if (l) {
        out.push.push(l);
        next[name] = lt;
      }
      continue;
    }
    const lChanged = lt !== b;
    const rChanged = rt !== b;
    const takeLocal = lChanged && (!rChanged || !later(r.stamp, l ? l.stamp : now));
    if (takeLocal) {
      if (l) {
        out.push.push(l);
        next[name] = lt;
      } else if (!r.deleted) out.push.push({ kind, name, deleted: true, stamp: now });
    } else if (!r.deleted) {
      out.pull.push(r);
      next[name] = rt;
    } else if (l) out.remove.push(name);
  }
  return { ...out, base: next };
}

/** A login here as an item, with its password, for push. */
export function loginItem(l, password) {
  return {
    kind: 'login',
    origin: l.origin,
    username: l.username,
    password,
    createdAt: l.createdAt,
    updatedAt: l.updatedAt,
    lastUsedAt: l.lastUsedAt || null,
  };
}

/** Whether two items say the same thing (so a write would change nothing). */
export function sameItem(a, b) {
  return JSON.stringify(cleanItem(a)) === JSON.stringify(cleanItem(b));
}
