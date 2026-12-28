// Passkeys (ADR-0049): the WebAuthn passkeys Nomad keeps for websites. Each private key is a P-256
// key encrypted with the OS keychain (Electron safeStorage), like Secrets (ADR-0033). This file is
// this computer's copy; bg/lib/sealed-sync.ts keeps it in step with the user's other computers
// through the Vault, sealed with a key only they hold (ADR-0056 amendment, shared/sealed-sync.mjs).
//
//   <userData>/passkeys.json   { version: 1, passkeys: [{ ...record, key: <base64 ciphertext> }] }
//
// The record (shared/passkeys.mjs makePasskey) says whose passkey it is. The key is decrypted only to
// sign (sign()), and no API returns it. bg/ui/passkeys.js is the only caller that signs.

import { app, safeStorage } from 'electron';
import { EventEmitter } from 'events';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import * as rules from '../../../shared/passkeys.mjs';

const FILE = 'passkeys.json';

// Emits 'changed' when a passkey is made, used or removed; with { synced: true } when the change
// came from another computer (applySynced).
export const events = new EventEmitter();

/** @type {Map<string, { rec: any, key: string }>} id -> record and its encrypted key (base64) */
let passkeys = new Map();
/** @type {Promise<void> | null} */
let loading = null;
/** @type {Promise<any>} */
let writes = Promise.resolve();

function filePath() {
  return path.join(app.getPath('userData'), FILE);
}

// Whether keys can be kept encrypted here. Linux's 'basic_text' backend is a fixed key, not a
// keychain, so it counts as no (as for Secrets).
export async function encryptionStatus() {
  let available = false;
  let backend = null;
  try {
    available = await safeStorage.isAsyncEncryptionAvailable();
    if (process.platform === 'linux' && typeof safeStorage.getSelectedStorageBackend === 'function') {
      backend = safeStorage.getSelectedStorageBackend();
    }
  } catch {}
  const ok = available && backend !== 'basic_text' && backend !== 'unknown';
  return {
    ok,
    reason: ok
      ? null
      : 'This computer has no keychain Nomad can use, so it can’t keep passkeys here. On Linux, install and unlock a keyring (GNOME Keyring or KWallet).',
  };
}

export function load() {
  if (!loading) {
    loading = (async () => {
      let data = null;
      try {
        data = JSON.parse(await fs.promises.readFile(filePath(), 'utf8'));
      } catch {}
      const next = new Map();
      for (const p of Array.isArray(data?.passkeys) ? data.passkeys : []) {
        const { key, ...rec } = p || {};
        if (!rules.isPasskey(rec) || typeof key !== 'string') continue;
        next.set(rec.id, { rec: rules.makePasskey(rec), key });
      }
      passkeys = next;
    })();
  }
  return loading;
}

async function persist() {
  const list = [...passkeys.values()].map(({ rec, key }) => ({ ...rec, key }));
  const file = filePath();
  const tmp = file + '.tmp';
  await fs.promises.writeFile(tmp, JSON.stringify({ version: 1, passkeys: list }, null, 2), { mode: 0o600 });
  await fs.promises.rename(tmp, file);
}

function serial(fn) {
  const run = writes.then(async () => {
    await load();
    return fn();
  });
  writes = run.catch(() => {});
  return run;
}

// Every passkey, by site then account, without keys.
export async function list() {
  await load();
  return [...passkeys.values()]
    .map((p) => p.rec)
    .sort((a, b) => a.rpId.localeCompare(b.rpId) || a.userName.localeCompare(b.userName));
}

export async function get(id) {
  await load();
  return passkeys.get(id)?.rec || null;
}

// Make a passkey: a new P-256 key, encrypted at once. One per account on a site, so a passkey for an
// account Nomad already has one for replaces it. Returns the record and the public key (x, y and the
// SPKI DER bytes) for the attestation.
export function create({ rpId, rpName, userId, userName, displayName, origin }) {
  return serial(async () => {
    const status = await encryptionStatus();
    if (!status.ok) throw new rules.PasskeyError('NotAllowedError', status.reason);
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const jwk = publicKey.export({ format: 'jwk' });
    const pkcs8 = privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
    const key = (await safeStorage.encryptStringAsync(pkcs8)).toString('base64');
    const id = rules.toB64url(crypto.randomBytes(16));
    const rec = rules.makePasskey({ id, rpId, rpName, userId, userName, displayName, origin });
    for (const old of rules.replacedBy([...passkeys.values()].map((p) => p.rec), rpId, userId))
      passkeys.delete(old.id);
    passkeys.set(id, { rec, key });
    await persist();
    events.emit('changed');
    return {
      rec,
      x: new Uint8Array(Buffer.from(jwk.x, 'base64url')),
      y: new Uint8Array(Buffer.from(jwk.y, 'base64url')),
      spki: new Uint8Array(publicKey.export({ format: 'der', type: 'spki' })),
    };
  });
}

// Sign `data` with a passkey's key (ES256, a DER signature, as WebAuthn wants), and mark it used.
export async function sign(id, data) {
  await load();
  const p = passkeys.get(id);
  if (!p) throw new rules.PasskeyError('NotAllowedError', 'That passkey is gone');
  let pkcs8;
  try {
    pkcs8 = (await safeStorage.decryptStringAsync(Buffer.from(p.key, 'base64'))).result;
  } catch {
    throw new rules.PasskeyError('NotAllowedError', 'This computer’s keychain can’t open that passkey anymore');
  }
  const key = crypto.createPrivateKey({ key: Buffer.from(pkcs8, 'base64'), format: 'der', type: 'pkcs8' });
  const sig = crypto.sign('sha256', Buffer.from(data), { key, dsaEncoding: 'der' });
  touch(id);
  return new Uint8Array(sig);
}

function touch(id) {
  writes = writes
    .then(async () => {
      const p = passkeys.get(id);
      if (!p) return;
      p.rec = { ...p.rec, lastUsedAt: new Date().toISOString() };
      await persist();
      events.emit('changed');
    })
    .catch(() => {});
}

export function remove(id) {
  return serial(async () => {
    if (!passkeys.delete(id)) throw new Error('No such passkey');
    await persist();
    events.emit('changed');
  });
}

// For the sealed sync (bg/lib/sealed-sync.ts): one item per account on a site, with its key.
const syncName = (rec) => `${rec.rpId}\n${rec.userId}`;

export async function syncList() {
  await load();
  const out = [];
  for (const { rec, key } of passkeys.values()) {
    try {
      const pkcs8 = (await safeStorage.decryptStringAsync(Buffer.from(key, 'base64'))).result;
      out.push({ name: syncName(rec), data: { rec, pkcs8 }, stamp: rec.lastUsedAt || rec.createdAt });
    } catch {} // a key this keychain can't open any more stays here
  }
  return out;
}

// Passkeys made, used or removed on another computer.
export function applySynced({ upserts = [], removes = [] } = {}) {
  return serial(async () => {
    const status = await encryptionStatus();
    if (!status.ok) throw new Error(status.reason);
    let changed = false;
    for (const item of upserts) {
      const rec = item?.data?.rec;
      const pkcs8 = item?.data?.pkcs8;
      if (!rules.isPasskey(rec) || typeof pkcs8 !== 'string' || item.name !== syncName(rec)) continue;
      try {
        crypto.createPrivateKey({ key: Buffer.from(pkcs8, 'base64'), format: 'der', type: 'pkcs8' });
      } catch {
        continue;
      }
      for (const old of rules.replacedBy([...passkeys.values()].map((p) => p.rec), rec.rpId, rec.userId))
        passkeys.delete(old.id);
      const key = (await safeStorage.encryptStringAsync(pkcs8)).toString('base64');
      passkeys.set(rec.id, { rec: rules.makePasskey(rec), key });
      changed = true;
    }
    for (const name of removes) {
      for (const p of [...passkeys.values()]) {
        if (syncName(p.rec) === name) {
          passkeys.delete(p.rec.id);
          changed = true;
        }
      }
    }
    if (!changed) return;
    await persist();
    events.emit('changed', { synced: true });
  });
}

// A move to a new computer (ADR-0061, bg/hyper/device-move.ts): every passkey with its private key
// (PKCS#8, base64), to be sealed to the new computer. Nothing else reads a key out.
export async function exportForMove() {
  await load();
  const out = [];
  for (const { rec, key } of passkeys.values()) {
    try {
      const pkcs8 = (await safeStorage.decryptStringAsync(Buffer.from(key, 'base64'))).result;
      out.push({ rec, pkcs8 });
    } catch {} // a key this keychain can't open any more stays behind
  }
  return out;
}

// Bring in the passkeys of the computer this one takes over from, encrypted with this computer's
// keychain. One this computer already has for the same account on the same site keeps its own.
export function importFromMove(list) {
  return serial(async () => {
    const status = await encryptionStatus();
    if (!status.ok) throw new Error(status.reason);
    let added = 0;
    const have = [...passkeys.values()].map((p) => p.rec);
    for (const p of Array.isArray(list) ? list : []) {
      if (!rules.isPasskey(p?.rec) || typeof p.pkcs8 !== 'string' || passkeys.has(p.rec.id)) continue;
      if (rules.replacedBy(have, p.rec.rpId, p.rec.userId).length) continue;
      try {
        crypto.createPrivateKey({ key: Buffer.from(p.pkcs8, 'base64'), format: 'der', type: 'pkcs8' });
      } catch {
        continue;
      }
      const key = (await safeStorage.encryptStringAsync(p.pkcs8)).toString('base64');
      const rec = rules.makePasskey(p.rec);
      passkeys.set(rec.id, { rec, key });
      have.push(rec);
      added++;
    }
    if (added) {
      await persist();
      events.emit('changed');
    }
    return added;
  });
}
