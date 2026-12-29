// Saved passwords for websites (#303, ADR-0056). Each password is encrypted with the OS keychain
// (Electron safeStorage), like passkeys (ADR-0049) and Secrets (ADR-0033). This file is this
// computer's copy; bg/lib/sealed-sync.ts keeps it in step with the user's other computers through
// the Vault, sealed with a key only they hold (ADR-0056 amendment, shared/sealed-sync.mjs).
//
//   <userData>/passwords.json   { version: 1, logins: [{ ...record, secret: <base64 ciphertext> }],
//                                 never: [origin, …] }
//
// The record (app/lib/passwords.ts makeLogin) says whose login it is. A password is decrypted only
// to fill a page the user right-clicked (reveal), to compare a submitted one (matches) or an edited one (update), and for
// My Library's Show, from nomad://library only. No page, AI turn or Job reads this store.

import { app, safeStorage } from 'electron';
import * as keychain from '../lib/keychain';
import { EventEmitter } from 'events';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { isLogin, makeLogin, originOf, MAX_PASSWORD, type Login } from '../../lib/passwords';
import type { IncomingLogin, ImportResult } from '../../lib/password-import';
import { editPlan, type LoginEdit } from '../../lib/password-edit';

const FILE = 'passwords.json';

// Emits 'changed' when a login is saved, used or removed, or a site is (un)blocked. A change that
// came from another computer (applySynced) emits it with { synced: true }.
export const events = new EventEmitter();

let logins = new Map<string, { rec: Login; secret: string }>();
let never = new Set<string>();
let loading: Promise<void> | null = null;
let writes: Promise<any> = Promise.resolve();

function filePath() {
  return path.join(app.getPath('userData'), FILE);
}

// Whether passwords can be kept encrypted here: a keychain that gives Nomad its key (lib/keychain.ts).
export function encryptionStatus(): Promise<{ ok: boolean; reason: string | null }> {
  return keychain.status('passwords');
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

/**
 * My Library's Edit: a login's site, username or password (lib/password-edit.ts editPlan). It keeps
 * its id and when it was saved; a new password is encrypted here, and an empty one keeps the saved
 * one (even one this keychain can no longer open). The sync sees a new site or username as the old
 * login deleted and a new one saved. Nothing changes when nothing would.
 */
export function update(id: string, edit: LoginEdit): Promise<Login> {
  return serial(async () => {
    const old = logins.get(id);
    if (!old) throw new Error('That password is gone');
    const plan = editPlan(old.rec, [...logins.values()].map((l) => l.rec), edit);
    if ('error' in plan) throw new Error(plan.error);
    let secret = old.secret;
    let samePassword = !plan.password;
    if (plan.password) {
      try {
        samePassword = (await decrypt(old.secret)) === plan.password;
      } catch {}
      if (!samePassword) {
        const status = await encryptionStatus();
        if (!status.ok) throw new Error(status.reason || 'No keychain');
        secret = (await safeStorage.encryptStringAsync(plan.password)).toString('base64');
      }
    }
    if (!plan.moved && samePassword) return old.rec;
    const rec = makeLogin({ ...old.rec, origin: plan.origin, username: plan.username, updatedAt: new Date().toISOString() });
    logins.set(rec.id, { rec, secret });
    never.delete(rec.origin);
    await persist();
    events.emit('changed');
    return rec;
  });
}

/**
 * Bring in logins from another browser or a CSV (bg/passwords/arc.ts), kept in one write. A login
 * Nomad has (same origin and username) with the same password is left alone; with a different one,
 * Nomad’s is kept unless `replace`. `neverSites` adds Never sites that have no login.
 */
export function importLogins(
  incoming: IncomingLogin[],
  neverSites: string[] = [],
  { replace = false } = {}
): Promise<Omit<ImportResult, 'skipped'>> {
  return serial(async () => {
    const status = await encryptionStatus();
    if (!status.ok) throw new Error(status.reason || 'No keychain');
    const out = { added: 0, updated: 0, same: 0, kept: 0, never: 0, failed: 0 };
    const byKey = new Map([...logins.values()].map((l) => [`${l.rec.origin}\n${l.rec.username}`, l]));
    const now = new Date().toISOString();
    for (const l of incoming) {
      if (originOf(l.origin + '/') !== l.origin || !l.password || l.password.length > MAX_PASSWORD) {
        out.failed++;
        continue;
      }
      const old = byKey.get(`${l.origin}\n${l.username}`);
      if (old) {
        let current: string | null = null;
        try {
          current = await decrypt(old.secret);
        } catch {}
        if (current === l.password) {
          out.same++;
          continue;
        }
        if (!replace && current !== null) {
          out.kept++;
          continue;
        }
      }
      let secret: string;
      try {
        secret = (await safeStorage.encryptStringAsync(l.password)).toString('base64');
      } catch {
        out.failed++;
        continue;
      }
      const rec = old
        ? makeLogin({ ...old.rec, updatedAt: now })
        : makeLogin({
            id: crypto.randomUUID(),
            origin: l.origin,
            username: l.username,
            createdAt: l.createdAt || now,
            updatedAt: l.updatedAt || l.createdAt || now,
            lastUsedAt: l.lastUsedAt,
          });
      const entry = { rec, secret };
      logins.set(rec.id, entry);
      byKey.set(`${rec.origin}\n${rec.username}`, entry);
      never.delete(rec.origin);
      if (old) out.updated++;
      else out.added++;
    }
    const withLogin = new Set([...logins.values()].map((l) => l.rec.origin));
    for (const origin of neverSites) {
      if (originOf(origin + '/') !== origin || withLogin.has(origin) || never.has(origin)) continue;
      never.add(origin);
      out.never++;
    }
    if (out.added || out.updated || out.never) {
      await persist();
      events.emit('changed');
    }
    return out;
  });
}

/**
 * A move to a new computer (ADR-0061, bg/hyper/device-move.ts): every login with its password, and
 * the Never sites, to be sealed to the new computer, which brings them in with importLogins.
 */
export async function exportForMove(): Promise<{ logins: IncomingLogin[]; never: string[] }> {
  await load();
  const out: IncomingLogin[] = [];
  for (const { rec, secret } of logins.values()) {
    try {
      const password = await decrypt(secret);
      out.push({
        origin: rec.origin,
        username: rec.username,
        password,
        createdAt: rec.createdAt,
        updatedAt: rec.updatedAt,
        lastUsedAt: rec.lastUsedAt,
      } as IncomingLogin);
    } catch {} // a password this keychain can't open any more stays behind
  }
  return { logins: out, never: [...never] };
}

/** A login's password by origin and username, or null when there is none or the keychain can't open it. */
export async function passwordOf(origin: string, username: string): Promise<string | null> {
  await load();
  const l = [...logins.values()].find((x) => x.rec.origin === origin && x.rec.username === username);
  if (!l) return null;
  try {
    return await decrypt(l.secret);
  } catch {
    return null;
  }
}

export interface SyncedLogin {
  origin: string;
  username: string;
  password: string;
  createdAt: string;
  updatedAt: string;
  lastUsedAt?: string | null;
}

/**
 * Changes from the user's other computers (bg/lib/sealed-sync.ts), in one write: logins saved or
 * changed there keep their dates, deleted ones go, a later "last filled" is kept, and Never sites
 * come and go.
 */
export function applySynced({
  upserts = [],
  removes = [],
  used = [],
  neverAdd = [],
  neverRemove = [],
}: {
  upserts?: SyncedLogin[];
  removes?: Array<{ origin: string; username: string }>;
  used?: Array<{ origin: string; username: string; lastUsedAt: string }>;
  neverAdd?: string[];
  neverRemove?: string[];
}): Promise<void> {
  return serial(async () => {
    const status = await encryptionStatus();
    if (!status.ok) throw new Error(status.reason || 'No keychain');
    const find = (origin: string, username: string) =>
      [...logins.values()].find((l) => l.rec.origin === origin && l.rec.username === username);
    let changed = false;
    for (const u of upserts) {
      if (originOf(u.origin + '/') !== u.origin || !u.password || u.password.length > MAX_PASSWORD) continue;
      const old = find(u.origin, u.username);
      const secret = (await safeStorage.encryptStringAsync(u.password)).toString('base64');
      const rec = makeLogin({
        id: old?.rec.id || crypto.randomUUID(),
        origin: u.origin,
        username: u.username,
        createdAt: u.createdAt || u.updatedAt,
        updatedAt: u.updatedAt,
        lastUsedAt: u.lastUsedAt || null,
      });
      logins.set(rec.id, { rec, secret });
      changed = true;
    }
    for (const r of removes) {
      const old = find(r.origin, r.username);
      if (old && logins.delete(old.rec.id)) changed = true;
    }
    for (const u of used) {
      const old = find(u.origin, u.username);
      if (old && (!old.rec.lastUsedAt || Date.parse(u.lastUsedAt) > Date.parse(old.rec.lastUsedAt))) {
        old.rec = { ...old.rec, lastUsedAt: u.lastUsedAt };
        changed = true;
      }
    }
    for (const origin of neverAdd) {
      if (originOf(origin + '/') === origin && !never.has(origin)) {
        never.add(origin);
        changed = true;
      }
    }
    for (const origin of neverRemove) if (never.delete(origin)) changed = true;
    if (!changed) return;
    await persist();
    events.emit('changed', { synced: true });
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
