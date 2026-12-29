// Saved passwords for websites (#303, ADR-0056): the rules, with no I/O. The store is
// app/bg/passwords/store.ts (this computer only, encrypted with the keychain); the prompts and the
// page's context menu are app/bg/ui/passwords.ts and app/fg/webview-preload/passwords.ts.

export const MAX_USERNAME = 256;
export const MAX_PASSWORD = 512;
export const DEFAULT_LENGTH = 20;
export const MAX_LENGTH = 64;

export interface Login {
  id: string;
  origin: string; // where it was saved: https://example.com, http://localhost:3000, hyper://<key>
  username: string;
  createdAt: string;
  updatedAt: string;
  lastUsedAt?: string | null;
}

/** The origin a password is kept for, or null for a page that can't have one (nomad://, file:, …). */
export function originOf(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:' && u.protocol !== 'hyper:') return null;
  if (!u.host) return null;
  return `${u.protocol}//${u.host}`.toLowerCase();
}

export function hostOf(origin: string): string {
  return origin.replace(/^[a-z]+:\/\//, '');
}

export function isLogin(x: any): x is Login {
  return (
    !!x &&
    typeof x.id === 'string' &&
    /^[a-z0-9-]{8,64}$/.test(x.id) &&
    typeof x.origin === 'string' &&
    originOf(x.origin + '/') === x.origin &&
    typeof x.username === 'string' &&
    x.username.length <= MAX_USERNAME &&
    typeof x.createdAt === 'string' &&
    typeof x.updatedAt === 'string'
  );
}

export function makeLogin(x: any): Login {
  return {
    id: String(x.id),
    origin: String(x.origin),
    username: String(x.username || '').slice(0, MAX_USERNAME),
    createdAt: String(x.createdAt),
    updatedAt: String(x.updatedAt || x.createdAt),
    lastUsedAt: typeof x.lastUsedAt === 'string' ? x.lastUsedAt : null,
  };
}

/**
 * The logins a page can fill: its own origin's first, then those of the same site (another
 * subdomain, `other: true`), each newest-used first. `siteOf` gives a host's registrable domain.
 */
export function loginsFor(
  logins: Login[],
  origin: string,
  siteOf: (host: string) => string | null
): Array<Login & { other: boolean }> {
  const site = siteOf(hostOf(origin).replace(/:\d+$/, ''));
  const scheme = origin.split('//')[0];
  const used = (l: Login) => l.lastUsedAt || l.updatedAt;
  const own = logins.filter((l) => l.origin === origin);
  const others = site
    ? logins.filter(
        (l) =>
          l.origin !== origin &&
          l.origin.split('//')[0] === scheme &&
          siteOf(hostOf(l.origin).replace(/:\d+$/, '')) === site
      )
    : [];
  const byUse = (a: Login, b: Login) => used(b).localeCompare(used(a));
  return [...own.sort(byUse).map((l) => ({ ...l, other: false })), ...others.sort(byUse).map((l) => ({ ...l, other: true }))];
}

/** What a submitted form should prompt: save a new login, update one's password, or nothing. */
export function saveKind(
  existing: Array<Login & { matches: boolean }>,
  username: string
): 'save' | 'update' | null {
  const same = existing.find((l) => l.username === username);
  if (!same) return 'save';
  return same.matches ? null : 'update';
}

/** How long a sent sign-in is held for the page to move on, before it's forgotten unasked. */
export const PENDING_MS = 2 * 60 * 1000;

/**
 * A form with a password was sent, and then the page went to a new address (`how: 'navigated'`)
 * or its password field went away (`'form-gone'`): whether to ask to save the login now. Never
 * after the hold ran out or for another site's page, and not when the page it landed on, on the
 * same site, shows a sign-in form again: the sign-in didn't go through.
 */
export function offerAfterSignIn(
  sent: { origin: string; at: number },
  page: { origin: string | null; loginForm: boolean; now: number; how: 'navigated' | 'form-gone' }
): boolean {
  if (page.now - sent.at > PENDING_MS) return false;
  if (page.how === 'form-gone') return page.origin === sent.origin;
  return !(page.origin === sent.origin && page.loginForm);
}

// Password generation
// =

const SETS = {
  upper: 'ABCDEFGHJKLMNPQRSTUVWXYZ', // no I or O, which look like 1 and 0
  lower: 'abcdefghijkmnopqrstuvwxyz', // no l
  digit: '23456789', // no 0 or 1
  special: '-!@#$%^&*_+=?.',
};
const ASCII_PRINTABLE = Array.from({ length: 94 }, (_, i) => String.fromCharCode(33 + i)).join('');

export interface PasswordRules {
  required: string[]; // each set must appear at least once
  allowed: string; // every character that may appear
  minLength: number;
  maxLength: number;
  maxConsecutive: number; // 0 for no limit
  pattern: string | null; // the field's pattern attribute
}

export interface FieldRules {
  passwordrules?: string | null; // Apple's passwordrules attribute
  minlength?: number | string | null;
  maxlength?: number | string | null;
  pattern?: string | null;
}

function classChars(token: string): string {
  const t = token.trim().toLowerCase();
  if (t === 'upper' || t === 'lower' || t === 'digit' || t === 'special') return SETS[t];
  if (t === 'ascii-printable' || t === 'unicode') return ASCII_PRINTABLE;
  const m = /^\[(.*)\]$/.exec(token.trim());
  if (m) return [...new Set(m[1].replace(/\s/g, ''))].join('');
  return '';
}

// "upper, lower, [-_]" → its parts (a bracket may hold commas).
function classList(value: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inBracket = false;
  for (const ch of value) {
    if (ch === '[' && !inBracket) inBracket = true;
    else if (ch === ']' && inBracket) inBracket = false;
    if (ch === ',' && !inBracket) {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out.map(classChars).filter(Boolean);
}

const toInt = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  return Number.isInteger(n) && n > 0 ? n : null;
};

/**
 * The rules a password field asks for: Apple's `passwordrules` attribute
 * (https://developer.apple.com/password-rules/), then minlength, maxlength and pattern. With no
 * rules, upper and lower case letters and digits.
 */
export function rulesFor(field: FieldRules = {}): PasswordRules {
  const required: string[] = [];
  let allowed = '';
  let minLength = 0;
  let maxLength = 0;
  let maxConsecutive = 0;
  for (const part of String(field.passwordrules || '').split(';')) {
    const i = part.indexOf(':');
    if (i < 0) continue;
    const name = part.slice(0, i).trim().toLowerCase();
    const value = part.slice(i + 1).trim();
    if (name === 'required') {
      // "required: upper, lower" means one of those, at least once.
      const sets = classList(value);
      if (sets.length) required.push([...new Set(sets.join(''))].join(''));
    } else if (name === 'allowed') allowed += classList(value).join('');
    else if (name === 'minlength') minLength = toInt(value) || minLength;
    else if (name === 'maxlength') maxLength = toInt(value) || maxLength;
    else if (name === 'max-consecutive') maxConsecutive = toInt(value) || maxConsecutive;
  }
  if (!required.length && !allowed) required.push(SETS.lower, SETS.upper, SETS.digit);
  allowed = [...new Set(required.join('') + allowed)].join('');
  const minAttr = toInt(field.minlength);
  const maxAttr = toInt(field.maxlength);
  if (minAttr) minLength = Math.max(minLength, minAttr);
  if (maxAttr) maxLength = maxLength ? Math.min(maxLength, maxAttr) : maxAttr;
  const pattern = typeof field.pattern === 'string' && field.pattern ? field.pattern : null;
  return { required, allowed, minLength, maxLength, maxConsecutive, pattern };
}

/** How long a password for these rules is. */
export function lengthFor(r: PasswordRules): number {
  let n = DEFAULT_LENGTH;
  if (r.minLength) n = Math.max(n, r.minLength);
  if (r.maxLength) n = Math.min(n, r.maxLength);
  n = Math.min(n, MAX_LENGTH);
  return Math.max(n, r.required.length, 4);
}

function consecutiveOk(pw: string, max: number): boolean {
  if (!max) return true;
  let run = 1;
  for (let i = 1; i < pw.length; i++) {
    run = pw[i] === pw[i - 1] ? run + 1 : 1;
    if (run > max) return false;
  }
  return true;
}

function patternOk(pw: string, pattern: string | null): boolean {
  if (!pattern) return true;
  for (const flags of ['v', 'u']) {
    try {
      return new RegExp(`^(?:${pattern})$`, flags).test(pw);
    } catch {}
  }
  return true; // a pattern no browser could use doesn't hold anything back
}

/** A strong random password for these rules. `randomInt(n)` is a secure random integer below n. */
export function generatePassword(r: PasswordRules, randomInt: (n: number) => number): string {
  const length = lengthFor(r);
  const pool = r.allowed || SETS.lower + SETS.upper + SETS.digit;
  const pick = (set: string) => set[randomInt(set.length)];
  let best = '';
  for (let attempt = 0; attempt < 200; attempt++) {
    const chars = r.required.slice(0, length).map(pick);
    while (chars.length < length) chars.push(pick(pool));
    for (let i = chars.length - 1; i > 0; i--) {
      const j = randomInt(i + 1);
      [chars[i], chars[j]] = [chars[j], chars[i]];
    }
    const pw = chars.join('');
    if (!best) best = pw;
    if (consecutiveOk(pw, r.maxConsecutive) && patternOk(pw, r.pattern)) return pw;
  }
  return best;
}

// Touch ID before a saved password is used (ADR-0056 amendment, 2026-12-23)
// =

/** How long one Touch ID keeps saved passwords open for filling, showing and copying. */
export const UNLOCK_MS = 60_000;

export type UnlockAction = 'fill' | 'show' | 'copy' | 'turnOff';

/**
 * Whether this use of a saved password needs Touch ID now. `on` is the user's setting, `available`
 * whether this Mac can ask right now, `unlockedAt` the time of the last Touch ID (0 for none or
 * since the screen locked). Turning the setting off always asks, so someone else at the computer
 * can't switch it off and read them.
 */
export function needsUnlock(o: { action: UnlockAction; on: boolean; available: boolean; unlockedAt: number; now: number }): boolean {
  if (!o.available) return false;
  if (o.action === 'turnOff') return true;
  if (!o.on) return false;
  const since = o.now - (o.unlockedAt || 0);
  return !o.unlockedAt || since < 0 || since >= UNLOCK_MS;
}

/** What the Touch ID sheet says, after macOS's "Nomad is trying to". */
export function unlockReason(action: UnlockAction, host?: string | null): string {
  const at = host ? ` for ${host}` : '';
  if (action === 'fill') return `fill your password${at}`;
  if (action === 'show') return `show your password${at}`;
  if (action === 'copy') return `copy your password${at}`;
  return 'stop asking for Touch ID before using your passwords';
}

// Saved logins under a sign-in field (the list a click in the field opens)
// =

/** The most logins the list shows at once; the rest scroll. */
export const MAX_SUGGESTIONS = 6;
export const SUGGESTION_ROW = 46;
export const SUGGESTION_FOOTER = 37;
/** Room around the list inside its view, for the shadow (the page's body margin). */
export const SUGGESTION_MARGIN = 8;
const SUGGESTION_PADDING = 4;
const SUGGESTION_MIN_WIDTH = 260;
const SUGGESTION_MAX_WIDTH = 380;

/**
 * The logins to list under a username or password field, in loginsFor's order. In a username field
 * the list narrows to those whose username starts with what is typed (any case); once the field
 * holds one of them exactly there's nothing left to offer, so it's empty.
 */
export function suggestionsFor(
  logins: Login[],
  origin: string,
  siteOf: (host: string) => string | null,
  typed = ''
): Array<Login & { other: boolean }> {
  const all = loginsFor(logins, origin, siteOf);
  const t = (typed || '').trim().toLowerCase();
  if (!t) return all;
  if (all.some((l) => l.username.toLowerCase() === t)) return [];
  return all.filter((l) => l.username.toLowerCase().startsWith(t));
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Where the list goes, in the window's content coordinates: under the field (or above it when it
 * doesn't fit below), as wide as the field within limits, kept inside the page's view. `field` is
 * the field's box in the page's CSS pixels, `zoom` the page's zoom factor, `pane` the page's view.
 * The bounds include SUGGESTION_MARGIN on each side for the shadow.
 */
export function suggestionBounds(o: {
  field: { left: number; top: number; bottom: number; width: number };
  zoom: number;
  pane: Rect;
  rows: number;
}): Rect {
  const z = o.zoom > 0 ? o.zoom : 1;
  const m = SUGGESTION_MARGIN;
  const rows = Math.max(1, Math.min(MAX_SUGGESTIONS, o.rows));
  const listH = rows * SUGGESTION_ROW + SUGGESTION_FOOTER + SUGGESTION_PADDING * 2 + 2;
  const height = listH + m * 2;
  const fieldW = o.field.width * z;
  const listW = Math.min(Math.max(fieldW, SUGGESTION_MIN_WIDTH), SUGGESTION_MAX_WIDTH, Math.max(o.pane.width - m * 2, 0));
  const width = listW + m * 2;

  const left = o.pane.x + o.field.left * z;
  const below = o.pane.y + o.field.bottom * z + 2;
  const above = o.pane.y + o.field.top * z - 2 - listH;
  const paneBottom = o.pane.y + o.pane.height;
  let y = below + listH <= paneBottom || above < o.pane.y ? below : above;
  let x = Math.min(left, o.pane.x + o.pane.width - listW - m);
  x = Math.max(x, o.pane.x + m);
  return { x: Math.round(x - m), y: Math.round(y - m), width: Math.round(width), height: Math.round(height) };
}
