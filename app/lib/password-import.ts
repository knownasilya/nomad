// Importing saved passwords from another browser (ADR-0056 amendment): Arc's own password store, or a
// CSV file in Chrome's format (what Arc, Chrome, Edge, Brave and most password managers export).
// The rules, with no file or keychain I/O: reading Chromium's `logins` rows, decrypting a macOS
// Chromium password, reading a CSV, and what an import would add. The I/O is
// app/bg/passwords/arc.ts; the store it fills is app/bg/passwords/store.ts.

import crypto from 'crypto';
import { originOf, MAX_PASSWORD, MAX_USERNAME, type Login } from './passwords';

/** The biggest passwords CSV Nomad reads. */
export const MAX_CSV_BYTES = 20 * 1024 * 1024;

/** A login on its way in, before it's kept. Dates are ISO strings, or null when the source has none. */
export interface IncomingLogin<S = string> {
  origin: string;
  username: string;
  password: S; // the plain password, or Chromium's encrypted bytes before they're opened
  createdAt: string | null;
  updatedAt: string | null;
  lastUsedAt: string | null;
}

/** Why a row didn't come across. */
export interface Skipped {
  apps: number; // Android app logins (android://…)
  noPassword: number; // a sign-in with Google and the like, or an empty password
  notWeb: number; // no web address, or not one Nomad keeps passwords for
  tooLong: number; // over MAX_PASSWORD / MAX_USERNAME
  unreadable: number; // the keychain key didn't open it
}

export interface ImportSet<S = string> {
  logins: IncomingLogin<S>[];
  never: string[]; // origins the user told the other browser never to save for
  skipped: Skipped;
}

export const noneSkipped = (): Skipped => ({
  apps: 0,
  noPassword: 0,
  notWeb: 0,
  tooLong: 0,
  unreadable: 0,
});

export const skippedTotal = (s: Skipped): number =>
  s.apps + s.noPassword + s.notWeb + s.tooLong + s.unreadable;

const keyOf = (l: { origin: string; username: string }) =>
  `${l.origin}\n${l.username}`;
const newest = (l: IncomingLogin<any>) => l.updatedAt || l.createdAt || '';

// Chromium
// =

/** One row of Chromium's `logins` table, as arc.ts selects it (times in seconds since 1601). */
export interface ChromiumRow {
  origin_url?: string | null;
  signon_realm?: string | null;
  username_value?: string | null;
  password_value?: Uint8Array | null;
  federation_url?: string | null;
  blacklisted_by_user?: number | null;
  created_s?: number | null;
  used_s?: number | null;
  modified_s?: number | null;
}

const WINDOWS_TO_UNIX_S = 11644473600; // seconds from 1601-01-01 to 1970-01-01

/** A Chromium time (seconds since 1601-01-01 UTC) as an ISO string, or null for none. */
export function chromiumTime(s: unknown): string | null {
  const n = typeof s === 'bigint' ? Number(s) : typeof s === 'number' ? s : NaN;
  if (!Number.isFinite(n) || n <= WINDOWS_TO_UNIX_S) return null;
  const d = new Date((n - WINDOWS_TO_UNIX_S) * 1000);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/**
 * Chromium `logins` rows (from every profile) → the logins to bring in, still encrypted, and the
 * sites marked Never. The same site and username in two profiles comes across once, the newest.
 */
export function fromChromiumRows(rows: ChromiumRow[]): ImportSet<Uint8Array> {
  const skipped = noneSkipped();
  const logins = new Map<string, IncomingLogin<Uint8Array>>();
  const never = new Set<string>();
  for (const r of rows) {
    const where = String(r.origin_url || r.signon_realm || '');
    if (
      /^android:/i.test(where) ||
      /^android:/i.test(String(r.signon_realm || ''))
    ) {
      skipped.apps++;
      continue;
    }
    const origin = originOf(where) || originOf(String(r.signon_realm || ''));
    if (!origin || origin.startsWith('hyper:')) {
      skipped.notWeb++;
      continue;
    }
    if (r.blacklisted_by_user) {
      never.add(origin);
      continue;
    }
    const secret = r.password_value;
    if (!secret || !secret.length || r.federation_url) {
      skipped.noPassword++;
      continue;
    }
    const username = String(r.username_value || '');
    if (username.length > MAX_USERNAME) {
      skipped.tooLong++;
      continue;
    }
    const login: IncomingLogin<Uint8Array> = {
      origin,
      username,
      password: secret,
      createdAt: chromiumTime(r.created_s),
      updatedAt: chromiumTime(r.modified_s) || chromiumTime(r.created_s),
      lastUsedAt: chromiumTime(r.used_s),
    };
    const old = logins.get(keyOf(login));
    if (!old || newest(login) > newest(old)) logins.set(keyOf(login), login);
  }
  // A site with a saved login isn't a Never site, whatever another profile says.
  for (const l of logins.values()) never.delete(l.origin);
  return { logins: [...logins.values()], never: [...never].sort(), skipped };
}

/** The AES key for Chromium's passwords on macOS, from the secret in its "<Browser> Safe Storage" keychain item. */
export function macKey(safeStorageSecret: string): Buffer {
  return crypto.pbkdf2Sync(safeStorageSecret, 'saltysalt', 1003, 16, 'sha1');
}

/** One Chromium password on macOS: "v10", then AES-128-CBC with an IV of 16 spaces. */
export function decryptMac(value: Uint8Array, key: Buffer): string {
  const buf = Buffer.from(value);
  if (buf.subarray(0, 3).toString('latin1') !== 'v10')
    throw new Error('Not a password Nomad can open');
  const decipher = crypto.createDecipheriv(
    'aes-128-cbc',
    key,
    Buffer.alloc(16, 0x20),
  );
  return Buffer.concat([
    decipher.update(buf.subarray(3)),
    decipher.final(),
  ]).toString('utf8');
}

/** Opens every encrypted password with `open`; one it can't open (or that's too long) is skipped. */
export function openAll(
  set: ImportSet<Uint8Array>,
  open: (v: Uint8Array) => string,
): ImportSet<string> {
  const skipped = { ...set.skipped };
  const logins: IncomingLogin[] = [];
  for (const l of set.logins) {
    let password: string;
    try {
      password = open(l.password);
    } catch {
      skipped.unreadable++;
      continue;
    }
    if (!password) skipped.noPassword++;
    else if (password.length > MAX_PASSWORD) skipped.tooLong++;
    else logins.push({ ...l, password });
  }
  return { logins, never: set.never, skipped };
}

// CSV
// =

/** RFC 4180 CSV: quoted fields with "" for a quote, commas and line breaks inside quotes. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  for (; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += ch;
  }
  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((f) => f.trim()));
}

// Column names in the exports Nomad knows: Chrome/Arc/Edge/Brave (name,url,username,password,note),
// Safari (Title,URL,Username,Password,…), Firefox (url,username,password,…,timeCreated,…), Bitwarden
// (login_uri,login_username,login_password) and 1Password (Title,Url,Username,Password,…).
const COLUMNS = {
  url: ['url', 'login_uri', 'website', 'web site', 'login url', 'origin'],
  username: [
    'username',
    'login_username',
    'user name',
    'login',
    'email',
    'login name',
  ],
  password: ['password', 'login_password'],
  created: ['timecreated'],
  used: ['timelastused'],
  changed: ['timepasswordchanged'],
};

function columnIndex(header: string[], names: string[]): number {
  const h = header.map((c) => c.trim().toLowerCase());
  for (const n of names) {
    const i = h.indexOf(n);
    if (i >= 0) return i;
  }
  return -1;
}

// Firefox writes milliseconds since 1970.
const msTime = (v: string | undefined): string | null => {
  const n = Number(v);
  if (!v || !Number.isFinite(n) || n <= 0) return null;
  const d = new Date(n);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

/** A passwords CSV → the logins in it. The same site and username twice comes across once (the last). */
export function fromCsv(text: string): ImportSet<string> {
  const [header, ...rows] = parseCsv(text);
  const skipped = noneSkipped();
  if (!header) return { logins: [], never: [], skipped };
  const col = {
    url: columnIndex(header, COLUMNS.url),
    username: columnIndex(header, COLUMNS.username),
    password: columnIndex(header, COLUMNS.password),
    created: columnIndex(header, COLUMNS.created),
    used: columnIndex(header, COLUMNS.used),
    changed: columnIndex(header, COLUMNS.changed),
  };
  if (col.url < 0 || col.password < 0)
    throw new Error(
      'That isn’t a passwords file: it needs url and password columns',
    );
  const logins = new Map<string, IncomingLogin>();
  for (const r of rows) {
    const url = (r[col.url] || '').trim();
    if (/^android:/i.test(url)) {
      skipped.apps++;
      continue;
    }
    // Some exports leave the scheme off ("example.com/login").
    const origin =
      originOf(url) ||
      (/^[a-z0-9.-]+\.[a-z]{2,}(?::\d+)?(\/|$)/i.test(url)
        ? originOf('https://' + url)
        : null);
    if (!origin || origin.startsWith('hyper:')) {
      skipped.notWeb++;
      continue;
    }
    const password = r[col.password] || '';
    const username = col.username >= 0 ? (r[col.username] || '').trim() : '';
    if (!password) {
      skipped.noPassword++;
      continue;
    }
    if (password.length > MAX_PASSWORD || username.length > MAX_USERNAME) {
      skipped.tooLong++;
      continue;
    }
    const createdAt = col.created >= 0 ? msTime(r[col.created]) : null;
    const login: IncomingLogin = {
      origin,
      username,
      password,
      createdAt,
      updatedAt:
        (col.changed >= 0 ? msTime(r[col.changed]) : null) || createdAt,
      lastUsedAt: col.used >= 0 ? msTime(r[col.used]) : null,
    };
    logins.set(keyOf(login), login);
  }
  return { logins: [...logins.values()], never: [], skipped };
}

// What it would do
// =

export interface ImportSummary {
  logins: number; // logins in the source
  sites: number; // the sites they're for
  already: number; // of those, a login Nomad already keeps (same site and username)
  never: number; // Never sites Nomad doesn't have yet
  skipped: number;
  apps: number; // of the skipped, Android app logins
}

/** What importing `set` would bring in, next to the logins and Never sites Nomad keeps now. */
export function summarize(
  set: ImportSet<unknown>,
  existing: Login[],
  existingNever: string[],
): ImportSummary {
  const have = new Set(existing.map(keyOf));
  const haveNever = new Set(existingNever);
  const sites = new Set(set.logins.map((l) => l.origin));
  return {
    logins: set.logins.length,
    sites: sites.size,
    already: set.logins.filter((l) => have.has(keyOf(l))).length,
    never: set.never.filter((o) => !haveNever.has(o)).length,
    skipped: skippedTotal(set.skipped),
    apps: set.skipped.apps,
  };
}

/** What an import did, for the page. */
export interface ImportResult {
  added: number;
  updated: number; // a different password replaced Nomad's (only with `replace`)
  same: number; // Nomad already had this password
  kept: number; // Nomad's different password was kept
  never: number; // Never sites added
  skipped: number;
  failed: number; // couldn't be encrypted and kept
}
