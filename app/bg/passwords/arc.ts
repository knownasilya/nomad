// Reading another browser's saved passwords for My Library → Import (ADR-0056 amendment). The rules
// are app/lib/password-import.ts; this is the I/O: finding Arc's profiles, reading their Chromium
// `Login Data` databases, asking the macOS keychain for "Arc Safe Storage", and reading a CSV the user
// picked. Only bg/web-apis/bg/browser-import.ts calls it, for nomad://library; the passwords go
// straight into the store (store.ts importLogins) and never back to a page.

import { app } from 'electron';
import { execFile } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import sqlite3 from 'sqlite3';
import {
  decryptMac,
  fromChromiumRows,
  fromCsv,
  macKey,
  openAll,
  MAX_CSV_BYTES,
  type ChromiumRow,
  type ImportSet,
} from '../../lib/password-import';

// Arc keeps a Chromium profile folder per profile (Default, Profile 1, …), each with `Login Data`
// and, for passwords kept with an account, `Login Data For Account`.
const DB_FILES = ['Login Data', 'Login Data For Account'];
const KEYCHAIN = { service: 'Arc Safe Storage', account: 'Arc' };

/** Whether this computer's Arc passwords can be read here: Arc for macOS keeps its key in the keychain. */
export const canReadArc = () => process.platform === 'darwin';

function userDataDir(): string {
  return path.join(app.getPath('appData'), 'Arc', 'User Data');
}

/** Every `Login Data` file of every Arc profile on this computer. */
export async function arcLoginFiles(): Promise<string[]> {
  if (!canReadArc()) return [];
  const root = userDataDir();
  const out: string[] = [];
  let names: string[] = [];
  try {
    names = await fs.promises.readdir(root);
  } catch {
    return [];
  }
  for (const name of names.sort()) {
    if (name !== 'Default' && !/^Profile \d+$/.test(name)) continue;
    for (const file of DB_FILES) {
      const p = path.join(root, name, file);
      const stat = await fs.promises.stat(p).catch(() => null);
      if (stat?.isFile()) out.push(p);
    }
  }
  return out;
}

const SELECT = `SELECT origin_url, signon_realm, username_value, password_value, federation_url,
  blacklisted_by_user, date_created / 1000000 AS created_s, date_last_used / 1000000 AS used_s,
  date_password_modified / 1000000 AS modified_s FROM logins`;

// Arc may have the database open, so read a copy (with its journal) and delete it after.
async function readRows(file: string): Promise<ChromiumRow[]> {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'nomad-arc-'));
  try {
    const copy = path.join(dir, 'Login Data');
    await fs.promises.copyFile(file, copy);
    for (const suffix of ['-wal', '-journal']) {
      await fs.promises.copyFile(file + suffix, copy + suffix).catch(() => {});
    }
    return await new Promise<ChromiumRow[]>((resolve, reject) => {
      const db = new sqlite3.Database(copy, sqlite3.OPEN_READONLY, (err) => {
        if (err) return reject(err);
        db.all(SELECT, (err2, rows) => {
          db.close();
          if (err2) reject(err2);
          else resolve((rows as ChromiumRow[]) || []);
        });
      });
    });
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/** Arc's logins, still encrypted, from every profile. Needs no keychain, so the page can preview. */
export async function readArc(): Promise<
  ImportSet<Uint8Array> & { profiles: number }
> {
  const files = await arcLoginFiles();
  const rows: ChromiumRow[] = [];
  let read = 0;
  for (const f of files) {
    try {
      rows.push(...(await readRows(f)));
      read++;
    } catch {}
  }
  if (files.length && !read)
    throw new Error(
      'Nomad couldn’t read Arc’s passwords. Quit Arc and try again.',
    );
  const profiles = new Set(files.map((f) => path.dirname(f))).size;
  return { ...fromChromiumRows(rows), profiles };
}

/** The secret in the "Arc Safe Storage" keychain item. macOS asks the user to allow it. */
function keychainSecret(): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      '/usr/bin/security',
      [
        'find-generic-password',
        '-w',
        '-s',
        KEYCHAIN.service,
        '-a',
        KEYCHAIN.account,
      ],
      { timeout: 5 * 60 * 1000 },
      (err: any, stdout) => {
        const secret = String(stdout || '').replace(/\n$/, '');
        if (!err && secret) return resolve(secret);
        // 44: no such item; 51 or 128: the user said Deny or closed the prompt.
        if (err?.code === 44)
          reject(
            new Error(
              'Arc’s key isn’t in this Mac’s keychain, so its passwords can’t be opened.',
            ),
          );
        else
          reject(
            new Error(
              'macOS didn’t let Nomad open Arc’s passwords. Try again and choose Allow.',
            ),
          );
      },
    );
  });
}

/** Arc's logins with their passwords opened: asks the keychain once. */
export async function openArc(): Promise<ImportSet<string>> {
  const set = await readArc();
  if (!set.logins.length)
    return { logins: [], never: set.never, skipped: set.skipped };
  const key = macKey(await keychainSecret());
  return openAll(set, (v) => decryptMac(v, key));
}

/** A passwords CSV the user picked. */
export async function readCsv(file: string): Promise<ImportSet<string>> {
  const stat = await fs.promises.stat(file).catch(() => null);
  if (!stat || !stat.isFile()) throw new Error('That file isn’t there anymore');
  if (stat.size > MAX_CSV_BYTES)
    throw new Error('That file is too big to be a passwords file');
  return fromCsv(await fs.promises.readFile(file, 'utf8'));
}
