// Saved passwords for websites (#303, ADR-0056), on this computer only. Each password is encrypted
// with the OS keychain (Electron safeStorage), like passkeys (ADR-0049) and Secrets (ADR-0033): not
// in the Vault, not in a drive, never synced to the user's other Devices.
//
//   <userData>/passwords.json   { version: 1, logins: [{ ...record, secret: <base64 ciphertext> }],
//                                 never: [origin, …] }
//
// The record (app/lib/passwords.ts makeLogin) says whose login it is. A password is decrypted only
// to fill a page the user right-clicked (reveal), to compare a submitted one (matches) and for
// My Library's Show, from nomad://library only. No page, AI turn or Job reads this store.

import { app, safeStorage } from 'electron';
import { EventEmitter } from 'events';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { isLogin, makeLogin, originOf, MAX_PASSWORD, type Login } from '../../lib/passwords';

const FILE = 'passwords.json';

// Emits 'changed' when a login is saved, used or removed, or a site is (un)blocked.
export const events = new EventEmitter();

let logins = new Map<string, { rec: Login; secret: string }>();
let never = new Set<string>();
let loading: Promise<void> | null = null;
let writes: Promise<any> = Promise.resolve();

function filePath() {
  return path.join(app.getPath('userData'), FILE);
}

/** Whether passwords can be kept encrypted here (Linux's fixed-key 'basic_text' backend can't). */
export async function encryptionStatus(): Promise<{ ok: boolean; reason: string | null }> {
  let available = false;
  let backend: string | null = null;
  try {
    available = await safeStorage.isAsyncEncryptionAvailable();
    if (process.platform === 'linux' && typeof (safeStorage as any).getSelectedStorageBackend === 'function') {
      backend = (safeStorage as any).getSelectedStorageBackend();
    }
  } catch {}
  const ok = available && backend !== 'basic_text' && backend !== 'unknown';
  return {
    ok,
    reason: ok
      ? null
      : 'This computer has no keychain Nomad can use, so it can’t keep passwords here. On Linux, install and unlock a keyring (GNOME Keyring or KWallet).',
  };
}

export function load(): Promise<void> {
  if (!loading) {
    loading = (async () => {
      let data: any = null;
      try {
        data = JSON.parse(await fs.promises.readFile(filePath(), 'utf8'));
      } catch {}
      const next = new Map<string, { rec: Login; secret: string }>();
      for (const l of Array.isArray(data?.logins) ? data.logins : []) {
        const { secret, ...rec } = l || {};
        if (!isLogin(rec) || typeof secret !== 'string') continue;
        next.set(rec.id, { rec: makeLogin(rec), secret });
      }
      logins = next;
      never = new Set((Array.isArray(data?.never) ? data.never : []).filter((o) => typeof o === 'string' && originOf(o + '/') === o));
    })();
  }
  return loading;
}

async function persist() {
  const list = [...logins.values()].map(({ rec, secret }) => ({ ...rec, secret }));
  const file = filePath();
  const tmp = file + '.tmp';
  await fs.promises.writeFile(tmp, JSON.stringify({ version: 1, logins: list, never: [...never] }, null, 2), { mode: 0o600 });
  await fs.promises.rename(tmp, file);
}

function serial<T>(fn: () => Promise<T>): Promise<T> {
  const run = writes.then(async () => {
    await load();
    return fn();
  });
  writes = run.catch(() => {});
  return run;
}

async function decrypt(secret: string): Promise<string> {
  return (await safeStorage.decryptStringAsync(Buffer.from(secret, 'base64'))).result;
}

/** Every login, by site then username, without passwords. */
export async function list(): Promise<Login[]> {
  await load();
  return [...logins.values()]
    .map((l) => l.rec)
    .sort((a, b) => a.origin.localeCompare(b.origin) || a.username.localeCompare(b.username));
}

export async function neverList(): Promise<string[]> {
  await load();
  return [...never].sort();
}

export async function isNever(origin: string): Promise<boolean> {
  await load();
  return never.has(origin);
}

/** Does this login's saved password equal `password`? */
export async function matches(id: string, password: string): Promise<boolean> {
  await load();
  const l = logins.get(id);
  if (!l) return false;
  try {
    return (await decrypt(l.secret)) === password;
  } catch {
    return false;
  }
}

/** A login's password, to fill a page or show in My Library. Marks it used when `use` is set. */
export async function reveal(id: string, { use = false } = {}): Promise<string> {
  await load();
  const l = logins.get(id);
  if (!l) throw new Error('That password is gone');
  let pw: string;
  try {
    pw = await decrypt(l.secret);
  } catch {
    throw new Error('This computer’s keychain can’t open that password anymore');
  }
  if (use) touch(id);
  return pw;
}

/** Save a login: a new one, or a new password for the same origin and username. */
export function save({ origin, username, password }: { origin: string; username: string; password: string }): Promise<Login> {
  return serial(async () => {
    const status = await encryptionStatus();
    if (!status.ok) throw new Error(status.reason || 'No keychain');
    if (originOf(origin + '/') !== origin) throw new Error('Passwords are kept for web pages only');
    if (!password || password.length > MAX_PASSWORD) throw new Error('That password can’t be kept');
    const secret = (await safeStorage.encryptStringAsync(password)).toString('base64');
    const now = new Date().toISOString();
    const old = [...logins.values()].find((l) => l.rec.origin === origin && l.rec.username === username);
    const rec = old
      ? makeLogin({ ...old.rec, updatedAt: now })
      : makeLogin({ id: crypto.randomUUID(), origin, username, createdAt: now, updatedAt: now });
    logins.set(rec.id, { rec, secret });
    never.delete(origin);
    await persist();
    events.emit('changed');
    return rec;
  });
}

function touch(id: string) {
  writes = writes
    .then(async () => {
      const l = logins.get(id);
      if (!l) return;
      l.rec = { ...l.rec, lastUsedAt: new Date().toISOString() };
      await persist();
      events.emit('changed');
    })
    .catch(() => {});
}

export function remove(id: string): Promise<void> {
  return serial(async () => {
    if (!logins.delete(id)) throw new Error('No such password');
    await persist();
    events.emit('changed');
  });
}

/** Never offer to save passwords for this origin (the prompt's Never), or offer again. */
export function setNever(origin: string, on: boolean): Promise<void> {
  return serial(async () => {
    if (originOf(origin + '/') !== origin) return;
    if (on) never.add(origin);
    else never.delete(origin);
    await persist();
    events.emit('changed');
  });
}
