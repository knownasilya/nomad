// The names My Library shows for its drives. A drive's own title (backend/lib/drive-titles.mjs) is
// read when the Library opens and kept on this phone by drive key, so the next time the Library
// opens every drive has its name at once, before the backend answers again. These are the rules:
// what the kept titles may hold, which drives to ask about, and what a row shows.

import type { DriveType } from './hyperUrl'

export const TITLES_KEY = 'hb:drive-titles'
export const MAX_TITLES = 300 // the newest are kept
// A drive asked about this recently isn't asked again (a title changed on another Device shows
// the next time the Library opens after this).
export const REFRESH_MS = 60 * 1000
export const MAX_TITLE_LENGTH = 200

export interface KeptTitle {
  title: string
  type?: DriveType // the drive's type, as the backend found it
  at: number // when it was read (ms)
  widgets?: string[] // the titles of the widgets its index.json offers for the home page (ADR-0060)
}

export type TitleCache = Record<string, KeptTitle>

// What the backend answers: drives it found a title for.
export interface TitleAnswer { key: string; title: string; type?: string; widgets?: string[] }

export const MAX_KEPT_WIDGETS = 12

// A drive's widget titles as kept: strings only, at most MAX_KEPT_WIDGETS, or undefined for none.
function cleanWidgets (w: unknown): string[] | undefined {
  if (!Array.isArray(w)) return undefined
  const out = w.map(cleanTitle).filter(Boolean).slice(0, MAX_KEPT_WIDGETS)
  return out.length ? out : undefined
}

function keptTitle (title: string, type: unknown, at: number, widgets: unknown): KeptTitle {
  const out: KeptTitle = isType(type) ? { title, type, at } : { title, at }
  const w = cleanWidgets(widgets)
  if (w) out.widgets = w
  return out
}

// What My Library lists (lib/usePersistence.ts SavedDrive).
export interface LibraryDrive { url: string; name: string; type: DriveType; ns?: string; ts: number }

const KEY_RE = /^[0-9a-f]{64}$/

const isType = (t: unknown): t is DriveType => t === 'hyperdrive' || t === 'autobase'

export function keyOfDrive (url: string): string {
  const s = String(url || '').trim().replace(/^hyper:\/\//, '')
  const slash = s.indexOf('/')
  return (slash === -1 ? s : s.slice(0, slash)).toLowerCase()
}

function cleanTitle (t: unknown): string {
  return typeof t === 'string' ? t.replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE_LENGTH) : ''
}

// The kept titles, from AsyncStorage. Anything that isn't a title for a drive key is dropped.
export function parseTitleCache (raw: string | null | undefined): TitleCache {
  let parsed: unknown
  try { parsed = raw ? JSON.parse(raw) : null } catch { return {} }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
  const out: TitleCache = {}
  for (const [key, v] of Object.entries(parsed as Record<string, any>)) {
    if (!KEY_RE.test(key) || !v || typeof v !== 'object') continue
    const title = cleanTitle(v.title)
    if (!title || typeof v.at !== 'number' || !Number.isFinite(v.at)) continue
    out[key] = keptTitle(title, v.type, v.at, v.widgets)
  }
  return out
}

// The backend's answers added to the kept titles, keeping the newest MAX_TITLES.
export function mergeTitles (cache: TitleCache, answers: TitleAnswer[] | null | undefined, now: number): TitleCache {
  const next: TitleCache = { ...cache }
  for (const a of Array.isArray(answers) ? answers : []) {
    const key = String(a?.key || '').toLowerCase()
    const title = cleanTitle(a?.title)
    if (!KEY_RE.test(key) || !title) continue
    next[key] = keptTitle(title, a.type, now, a.widgets)
  }
  const keys = Object.keys(next)
  if (keys.length <= MAX_TITLES) return next
  keys.sort((a, b) => next[b].at - next[a].at)
  const out: TitleCache = {}
  for (const k of keys.slice(0, MAX_TITLES)) out[k] = next[k]
  return out
}

// The drives to ask the backend about: those with no kept title, or one read over REFRESH_MS ago,
// and not already being asked about (`asking`).
export function drivesToAsk<D extends LibraryDrive> (drives: D[], cache: TitleCache, now: number, asking: Set<string> = new Set()): D[] {
  const seen = new Set<string>()
  return drives.filter((d) => {
    const key = keyOfDrive(d.url)
    if (!KEY_RE.test(key) || seen.has(key) || asking.has(key)) return false
    seen.add(key)
    const kept = cache[key]
    return !kept || now - kept.at > REFRESH_MS
  })
}

// The Library's rows with each drive's kept title as its name, and its type where the list didn't
// know it. A drive with no kept title keeps the name it has.
export function withTitles<D extends LibraryDrive> (drives: D[], cache: TitleCache): D[] {
  let changed = false
  const out = drives.map((d) => {
    const kept = cache[keyOfDrive(d.url)]
    if (!kept) return d
    const type = isType(d.type) ? d.type : kept.type
    if (kept.title === d.name && type === d.type) return d
    changed = true
    return { ...d, name: kept.title, type: type as DriveType }
  })
  return changed ? out : drives
}
