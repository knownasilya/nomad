import type { DriveType } from './hyperUrl'
import { validTabId } from './tabThumbs'

// Open tabs survive the app closing (Android closes a browser in the background often). Each Space's
// tabs are kept in AsyncStorage under one key, with each tab's back/forward history. A restored tab
// loads only when it is first shown (app/index.tsx `deferred`), so launching with forty tabs loads
// one page, as Chrome does.

export const SAVED_TABS_KEY = 'hb:tabs'
export const MAX_TABS = 100 // per Space; the newest are kept
export const MAX_STACK = 25 // history entries kept per tab, around the one on screen

export type SavedEntry =
  | { kind: 'home' }
  | { kind: 'web'; url: string }
  | { kind: 'hyper'; url: string; driveType: DriveType }

export interface SavedTab {
  id?: string // the tab's id, so it comes back as the same tab (its thumbnail is kept by id, lib/tabThumbs.ts)
  title: string
  stack: SavedEntry[]
  sp: number // the entry on screen
  desktop?: boolean // "Desktop site" is on
}

export interface SavedSpaceTabs {
  tabs: SavedTab[]
  active: number // index of the active tab
}

export type SavedTabs = Record<string, SavedSpaceTabs>

// What a tab must have for saveTab: its history and title. Anything else is left behind.
export interface TabLike {
  id: string
  title: string
  stack: Array<{ kind: string; url?: string; driveType?: DriveType }>
  sp: number
  desktop?: boolean
}

function saveEntry (e: { kind: string; url?: string; driveType?: DriveType }): SavedEntry | null {
  if (e.kind === 'home') return { kind: 'home' }
  if (typeof e.url !== 'string' || !e.url) return null
  if (e.kind === 'web') return { kind: 'web', url: e.url }
  if (e.kind === 'hyper') return { kind: 'hyper', url: e.url, driveType: e.driveType === 'autobase' ? 'autobase' : 'hyperdrive' }
  return null
}

// One tab as it is kept: its entries without the WebView sessions or the screens they came from
// (those don't outlive the app), at most MAX_STACK of them, still pointing at the entry on screen.
export function saveTab (tab: TabLike): SavedTab | null {
  const kept: SavedEntry[] = []
  let sp = 0
  tab.stack.forEach((e, i) => {
    const s = saveEntry(e)
    if (!s) return
    if (i <= tab.sp) sp = kept.length
    kept.push(s)
  })
  if (!kept.length) return null
  // Keep a window of entries around the one on screen: mostly back, a few forward.
  const start = Math.max(0, Math.min(sp - (MAX_STACK - 5), kept.length - MAX_STACK))
  const stack = kept.slice(start, start + MAX_STACK)
  const out: SavedTab = { title: String(tab.title || ''), stack, sp: Math.min(sp - start, stack.length - 1) }
  if (validTabId(tab.id)) out.id = tab.id
  if (tab.desktop) out.desktop = true
  return out
}

// A Space's tabs. A Space with nothing but one new tab saves as no tabs.
export function saveSpaceTabs (tabs: TabLike[], activeId: string): SavedSpaceTabs {
  let saved: Array<{ id: string; tab: SavedTab }> = []
  for (const tb of tabs) {
    const s = saveTab(tb)
    if (s) saved.push({ id: tb.id, tab: s })
  }
  if (saved.length > MAX_TABS) {
    const keepActive = saved.findIndex((x) => x.id === activeId)
    const newest = saved.slice(-MAX_TABS)
    if (keepActive !== -1 && keepActive < saved.length - MAX_TABS) newest.splice(0, 1, saved[keepActive])
    saved = newest
  }
  if (saved.length === 1 && isBlank(saved[0].tab)) return { tabs: [], active: 0 }
  const active = Math.max(0, saved.findIndex((x) => x.id === activeId))
  return { tabs: saved.map((x) => x.tab), active }
}

// A tab that never left the new tab page.
export function isBlank (tab: SavedTab): boolean {
  return tab.stack.length === 1 && tab.stack[0].kind === 'home'
}

function parseEntry (v: any): SavedEntry | null {
  if (!v || typeof v !== 'object') return null
  if (v.kind === 'home') return { kind: 'home' }
  if (typeof v.url !== 'string' || !v.url || v.url.length > 8192) return null
  if (v.kind === 'web' && /^https?:\/\//i.test(v.url)) return { kind: 'web', url: v.url }
  if (v.kind === 'hyper' && /^hyper:\/\//i.test(v.url)) return { kind: 'hyper', url: v.url, driveType: v.driveType === 'autobase' ? 'autobase' : 'hyperdrive' }
  return null
}

function parseTab (v: any): SavedTab | null {
  if (!v || typeof v !== 'object' || !Array.isArray(v.stack)) return null
  const stack = v.stack.slice(0, MAX_STACK).map(parseEntry).filter(Boolean) as SavedEntry[]
  if (!stack.length) return null
  const sp = Number.isInteger(v.sp) ? Math.min(Math.max(0, v.sp), stack.length - 1) : stack.length - 1
  const out: SavedTab = { title: typeof v.title === 'string' ? v.title.slice(0, 500) : '', stack, sp }
  if (validTabId(v.id)) out.id = v.id
  if (v.desktop === true) out.desktop = true
  return out
}

// What was kept, checked: anything that isn't a tab this version can open is dropped. A tab id
// seen twice, in any Space, is kept only on its first tab; the others come back with new ids.
export function parseSavedTabs (raw: string | null | undefined): SavedTabs {
  let v: any
  try { v = raw ? JSON.parse(raw) : null } catch { return {} }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {}
  const out: SavedTabs = {}
  const ids = new Set<string>()
  for (const [spaceId, space] of Object.entries<any>(v)) {
    if (!space || !Array.isArray(space.tabs)) continue
    const tabs = space.tabs.slice(0, MAX_TABS).map(parseTab).filter(Boolean) as SavedTab[]
    if (!tabs.length) continue
    for (const tab of tabs) {
      if (!tab.id) continue
      if (ids.has(tab.id)) delete tab.id
      else ids.add(tab.id)
    }
    const active = Number.isInteger(space.active) ? Math.min(Math.max(0, space.active), tabs.length - 1) : 0
    out[spaceId] = { tabs, active }
  }
  return out
}
