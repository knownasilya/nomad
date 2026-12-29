// Editing a saved password in My Library → Passwords (ADR-0056 amendment, 2026-12-29): its site,
// its username and its password. The rules, with no I/O; the store is app/bg/passwords/store.ts
// (`update`). A login is named by its origin and username everywhere else (the prompts, the sync),
// so a new site or username is the old login gone and a new one saved, and the sync sends it that way.

import { MAX_PASSWORD, MAX_USERNAME, hostOf, originOf, type Login } from './passwords';

/**
 * The origin for what the user typed as a site: `example.com`, `https://example.com/login`,
 * `localhost:3000` or a hyper:// address. A bare host is https, except localhost and 127.0.0.1,
 * which are http (where a local app runs). Null when it isn't a site a password can be kept for.
 */
export function siteOrigin(text: string): string | null {
  const t = String(text || '').trim();
  if (!t || /\s/.test(t)) return null;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(t)) return originOf(t);
  const local = /^(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(t);
  const origin = originOf(`${local ? 'http' : 'https'}://${t}`);
  // "example" alone is a host to URL, but not a site anyone signs in to.
  if (!origin || (!local && !hostOf(origin).replace(/:\d+$/, '').includes('.'))) return null;
  return origin;
}

export interface LoginEdit {
  site: string; // as typed
  username: string;
  password?: string | null; // empty or missing: keep the saved one
}

export type EditPlan =
  | { error: string }
  | { origin: string; username: string; password: string | null; moved: boolean; changed: boolean };

/**
 * What saving the edit does to `login`, among all of `logins`. `moved` is a new site or username
 * (another login, as the sync sees it); `password` is the new one, or null to keep it; `changed` is
 * false when nothing would change. Two logins can't share a site and username.
 */
export function editPlan(login: Login, logins: Login[], edit: LoginEdit): EditPlan {
  const origin = siteOrigin(edit.site);
  if (!origin) return { error: 'Type the site’s address, like example.com' };
  // Kept as typed, spaces too: the site compares it that way.
  const username = String(edit.username ?? '');
  if (username.length > MAX_USERNAME) return { error: `A username can be up to ${MAX_USERNAME} characters` };
  const password = edit.password ? String(edit.password) : null;
  if (password && password.length > MAX_PASSWORD) return { error: `A password can be up to ${MAX_PASSWORD} characters` };
  const moved = origin !== login.origin || username !== login.username;
  if (moved && logins.some((l) => l.id !== login.id && l.origin === origin && l.username === username)) {
    return {
      error: username
        ? `There’s already a password for ${username} on ${hostOf(origin)}`
        : `There’s already a password with no username on ${hostOf(origin)}`,
    };
  }
  return { origin, username, password, moved, changed: moved || !!password };
}
