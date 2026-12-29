// What the phone's Passwords screen shows (components/Passwords.tsx): logins grouped by site, the
// search rule, and the line under the switch for each state of the sealed sync
// (backend/lib/sealed-sync.mjs).

export interface PhoneLogin { origin: string; username: string; createdAt?: string; updatedAt?: string; lastUsedAt?: string | null }
export interface PasswordList { logins: PhoneLogin[]; never: string[] }
export interface PasswordStatus { on: boolean; state: string; computers: number; at: string | null; count?: number; error?: string }

/** A site as people read it: the host, with the port when it has one, never "https://". */
export function siteOf (origin: string): string {
  try {
    const u = new URL(origin)
    return u.port ? `${u.hostname}:${u.port}` : u.hostname
  } catch {
    return origin
  }
}

const fold = (v: string) => v.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()

/** Every word typed, in any order, ignoring case and accents (the rule Notes and Reader use). */
export function matchesLogin (l: PhoneLogin, query: string): boolean {
  const hay = fold(`${siteOf(l.origin)} ${l.username}`)
  return fold(query).split(/\s+/).filter(Boolean).every((w) => hay.includes(w))
}

/** Logins by site, sites in order, each site's usernames in order. */
export function groupBySite (logins: PhoneLogin[]): Array<{ site: string; origin: string; logins: PhoneLogin[] }> {
  const groups = new Map<string, { site: string; origin: string; logins: PhoneLogin[] }>()
  for (const l of logins) {
    const g = groups.get(l.origin) || { site: siteOf(l.origin), origin: l.origin, logins: [] }
    g.logins.push(l)
    groups.set(l.origin, g)
  }
  return [...groups.values()]
    .sort((a, b) => a.site.localeCompare(b.site))
    .map((g) => ({ ...g, logins: g.logins.sort((a, b) => a.username.localeCompare(b.username)) }))
}

export function ago (iso: string | null | undefined, now = Date.now()): string {
  const t = Date.parse(iso || '')
  if (!t) return ''
  const min = Math.round((now - t) / 60000)
  if (min < 1) return 'just now'
  if (min < 60) return `${min} minute${min === 1 ? '' : 's'} ago`
  const h = Math.round(min / 60)
  if (h < 24) return `${h} hour${h === 1 ? '' : 's'} ago`
  const d = Math.round(h / 24)
  return `${d} day${d === 1 ? '' : 's'} ago`
}

/** The line under the switch. */
export function statusLine (s: PasswordStatus | null, now = Date.now()): string {
  if (!s) return 'Checking…'
  switch (s.state) {
    case 'off':
      return 'Passwords from your computers aren’t kept on this phone.'
    case 'on':
      if (!s.computers) return 'None of your computers syncs passwords yet. Each one starts once it runs the newest Nomad.'
      return `Synced with ${s.computers === 1 ? 'one of your devices' : `${s.computers} of your devices`}${s.at ? `, ${ago(s.at, now)}` : ''}.`
    case 'waiting':
      return 'Waiting for one of your computers to come online and hand this phone the key.'
    case 'not-ready':
      return 'This phone can’t write to your Vault yet. Keep your computer online until it syncs.'
    case 'removed':
      return 'This phone was removed from your devices, so it no longer syncs.'
    case 'error':
      return `Couldn’t sync${s.error ? `: ${s.error}` : ''}. It tries again on its own.`
    case 'locked':
      return 'Unlocking…'
    default:
      return 'Checking…'
  }
}
