// Secrets (ADR-0033): the user's API keys and tokens, each value encrypted with the OS keychain
// (Electron safeStorage: Keychain on macOS, DPAPI on Windows, libsecret/kwallet on Linux). Never
// plain in the Vault, a drive or hyper://private/: those replicate to the user's other Devices and
// into shared Spaces as plain data. This file is this computer's copy; bg/lib/sealed-sync.ts keeps
// it in step with the user's other computers, sealed with a key only they hold (ADR-0056 amendment).
//
//   <userData>/ai-secrets.json   { version: 1, secrets: [{ ...record, value: <base64 ciphertext> | null }] }
//
// A value goes in once and never comes back out through any API: list() gives records with
// `hasValue`, and only the request path (resolve, from ai.ts httpRequest) reads values. Values are
// decrypted into this process's memory when the file loads, for that and for redacting tool output.
// The rules (names, hosts, injection) are secrets.mjs.

import { app, safeStorage } from 'electron';
import { EventEmitter } from 'events';
import fs from 'fs';
import path from 'path';
import * as rules from './secrets.mjs';

const FILE = 'ai-secrets.json';

// Emits 'changed' when a secret is added, changed, used or removed; with { synced: true } when the
// change came from another computer (applySynced).
export const events = new EventEmitter();

/** @type {Map<string, { rec: any, value: string | null }>} */
let secrets = new Map();
/** @type {Promise<void> | null} */
let loading = null;
/** @type {Promise<any>} */
let writes = Promise.resolve();

function filePath() {
  return path.join(app.getPath('userData'), FILE);
}

// Whether values can be kept encrypted here. Linux's 'basic_text' backend is a fixed key, not a
// keychain, so it counts as no. Uses safeStorage's async methods: the sync ones are deprecated in
// Electron 45 and go in 46. Values the sync encryptString wrote decrypt with decryptStringAsync.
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
      : 'This computer has no keychain Nomad can use, so secrets can’t be saved here. On Linux, install and unlock a keyring (GNOME Keyring or KWallet).',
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
      let reencrypt = false;
      for (const s of Array.isArray(data?.secrets) ? data.secrets : []) {
        if (!rules.isSecretName(s?.name)) continue;
        const { value, ...rec } = s;
        let plain = null;
        if (value) {
          try {
            const out = await safeStorage.decryptStringAsync(Buffer.from(value, 'base64'));
            plain = out.result;
            if (out.shouldReEncrypt) reencrypt = true;
          } catch {
            plain = null; // a keychain that changed; the user sets it again
          }
        }
        next.set(rec.name, { rec, value: plain });
      }
      secrets = next;
      // The OS key changed (rotated or stronger): write the values again under the new one.
      if (reencrypt) writes = writes.then(persist).catch(() => {});
    })();
  }
  return loading;
}

async function persist() {
  const list = await Promise.all(
    [...secrets.values()].map(async ({ rec, value }) => ({
      ...rec,
      value: value ? (await safeStorage.encryptStringAsync(value)).toString('base64') : null,
    }))
  );
  const file = filePath();
  const tmp = file + '.tmp';
  await fs.promises.writeFile(tmp, JSON.stringify({ version: 1, secrets: list }, null, 2), { mode: 0o600 });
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

function view({ rec, value }) {
  return { ...rec, hasValue: !!value };
}

// Every secret, A to Z, without values.
export async function list() {
  await load();
  return [...secrets.values()].map(view).sort((a, b) => a.name.localeCompare(b.name));
}

export async function get(name) {
  await load();
  const s = secrets.get(name);
  return s ? view(s) : null;
}

// Add a secret or change one. `value`: a new value (replaces the old), or undefined/'' to keep it.
// A URL secret with no hosts takes its URL's host.
export function save(fields) {
  return serial(async () => {
    const { value, ...rest } = fields || {};
    const name = String(rest.name || '').trim().toUpperCase();
    const prev = secrets.get(name) || null;
    if (rest.create && prev) throw new Error(`There’s already a secret called ${name}`);
    const hasNew = typeof value === 'string' && value.trim() !== '';
    if (hasNew) {
      const status = await encryptionStatus();
      if (!status.ok) throw new Error(status.reason);
    }
    const fields2 = { ...rest };
    delete fields2.create;
    if (!prev && fields2.hosts === undefined && rules.normalizeInject(fields2.inject).in === 'url' && hasNew) {
      try {
        fields2.hosts = [new URL(value.trim()).hostname];
      } catch {}
    }
    const rec = rules.makeSecret(fields2, prev?.rec || null);
    let plain = prev?.value || null;
    if (hasNew) {
      plain = rules.checkValue(rec, value);
      rec.valueSetAt = new Date().toISOString();
      rec.valueSetBy = 'user';
    } else if (plain && rec.inject.in === 'url') {
      rules.checkValue(rec, plain); // new hosts must still cover the URL
    }
    secrets.set(rec.name, { rec, value: plain });
    await persist();
    events.emit('changed');
    return view({ rec, value: plain });
  });
}

export function remove(name) {
  return serial(async () => {
    if (!secrets.delete(name)) throw new Error(`No secret called ${name}`);
    await persist();
    events.emit('changed');
  });
}

// Let a Job use a secret on this computer, or stop it.
export function setJobGrant(name, jobId, allowed) {
  return serial(async () => {
    const s = secrets.get(name);
    if (!s) throw new Error(`No secret called ${name}`);
    const jobs = new Set(s.rec.jobs || []);
    if (allowed) jobs.add(jobId);
    else jobs.delete(jobId);
    s.rec = { ...s.rec, jobs: [...jobs] };
    await persist();
    events.emit('changed');
  });
}

// A deleted Job's grants go with it.
export function dropJob(jobId) {
  return serial(async () => {
    let changed = false;
    for (const s of secrets.values()) {
      if ((s.rec.jobs || []).includes(jobId)) {
        s.rec = { ...s.rec, jobs: s.rec.jobs.filter((id) => id !== jobId) };
        changed = true;
      }
    }
    if (changed) {
      await persist();
      events.emit('changed');
    }
  });
}

// Let a package's own code use a secret in Jobs on this computer, for the code it has now (`hash`,
// packages.ts codeHash), or stop it (hash null).
export function setPackageGrant(name, pkg, hash) {
  return serial(async () => {
    const s = secrets.get(name);
    if (!s) throw new Error(`No secret called ${name}`);
    const others = (s.rec.packages || []).filter((g) => g.name !== pkg);
    s.rec = { ...s.rec, packages: rules.packageGrants(hash ? [...others, { name: pkg, hash }] : others) };
    await persist();
    events.emit('changed');
  });
}

// The user saved or renamed a package on this computer: grants that held for its old code hold for
// the new code. `to` null: the package was deleted, so its grants go.
export function movePackageGrants(from, to, oldHash, newHash) {
  return serial(async () => {
    let changed = false;
    for (const s of secrets.values()) {
      const before = s.rec.packages || [];
      if (!before.some((g) => g.name === from)) continue;
      const after = to
        ? rules.rehashGrants(before, from, to, oldHash, newHash)
        : before.filter((g) => g.name !== from);
      if (JSON.stringify(after) !== JSON.stringify(before)) {
        s.rec = { ...s.rec, packages: after };
        changed = true;
      }
    }
    if (changed) {
      await persist();
      events.emit('changed');
    }
  });
}

// A move to a new computer (ADR-0061, bg/hyper/device-move.ts): every record with its value, to be
// sealed to the new computer. Nothing else reads values out.
export async function exportForMove() {
  await load();
  return [...secrets.values()].map(({ rec, value }) => ({ rec, value }));
}

// Bring in the secrets of the computer this one takes over from. A secret this computer already has
// keeps its own record and value. Returns how many came in.
export function importFromMove(list) {
  return serial(async () => {
    const status = await encryptionStatus();
    if (!status.ok) throw new Error(status.reason);
    let added = 0;
    for (const s of Array.isArray(list) ? list : []) {
      const name = s?.rec?.name;
      if (!rules.isSecretName(name) || secrets.has(name)) continue;
      secrets.set(name, { rec: { ...s.rec }, value: typeof s.value === 'string' && s.value ? s.value : null });
      added++;
    }
    if (added) {
      await persist();
      events.emit('changed');
    }
    return added;
  });
}

// For the sealed sync (bg/lib/sealed-sync.ts): one item per secret, with its value.
export async function syncList() {
  await load();
  const at = (r) =>
    [r.updatedAt, r.valueSetAt, r.lastUsedAt].filter((x) => typeof x === 'string').sort().pop() ||
    new Date(0).toISOString();
  return [...secrets.values()].map(({ rec, value }) => ({ name: rec.name, data: { rec, value }, stamp: at(rec) }));
}

// Secrets added, changed or removed on another computer.
export function applySynced({ upserts = [], removes = [] } = {}) {
  return serial(async () => {
    const status = await encryptionStatus();
    if (!status.ok) throw new Error(status.reason);
    let changed = false;
    for (const item of upserts) {
      const rec = item?.data?.rec;
      const value = item?.data?.value;
      if (!rec || typeof rec !== 'object' || !rules.isSecretName(rec.name) || item.name !== rec.name) continue;
      if (value !== null && typeof value !== 'string') continue;
      const { hasValue, ...clean } = rec;
      secrets.set(rec.name, { rec: clean, value: value || null });
      changed = true;
    }
    for (const name of removes) if (secrets.delete(name)) changed = true;
    if (!changed) return;
    await persist();
    events.emit('changed', { synced: true });
  });
}

// The names a Job may use here.
export async function jobGrants(jobId) {
  await load();
  return [...secrets.values()].filter((s) => (s.rec.jobs || []).includes(jobId)).map((s) => s.rec.name);
}

// For the request path only (ai.ts httpRequest), after the turn's permission: the records with
// their values. Marks them used.
export async function resolve(names) {
  await load();
  const out = names.map((n) => {
    const s = secrets.get(n);
    if (!s) throw new Error(`No secret called ${n}. listSecrets lists them; the user adds one in My Library → Secrets.`);
    return { ...s.rec, value: s.value };
  });
  touch(names);
  return out;
}

function touch(names) {
  writes = writes
    .then(async () => {
      const at = new Date().toISOString();
      for (const n of names) {
        const s = secrets.get(n);
        if (s) s.rec = { ...s.rec, lastUsedAt: at };
      }
      await persist();
      events.emit('changed');
    })
    .catch(() => {});
}

// A value a response gave (httpRequest saveToSecret): a refreshed token. `by` is 'job' or 'ai'.
export function setValue(name, value, by) {
  return serial(async () => {
    const s = secrets.get(name);
    if (!s) throw new Error(`No secret called ${name}`);
    const status = await encryptionStatus();
    if (!status.ok) throw new Error(status.reason);
    const plain = rules.checkValue(s.rec, value);
    s.value = plain;
    s.rec = { ...s.rec, valueSetAt: new Date().toISOString(), valueSetBy: by };
    await persist();
    events.emit('changed');
  });
}

// Every value held here, for redacting tool output. Empty until the file has loaded.
export function knownValues() {
  return [...secrets.values()].filter((s) => s.value).map((s) => ({ name: s.rec.name, value: s.value }));
}
