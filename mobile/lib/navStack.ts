// Back goes where you came from. The phone keeps two stacks, and both follow the same rule.
//
// Screens (My Library, Settings, Logs, …) open on top of each other: opening Logs from Settings
// leaves Settings under it, so back from Logs lands in Settings, not in the browser.
//
// A tab's history is one list of pages. A link followed inside a page's WebView adds its own entry,
// the same as a typed address, so back from a typed address lands on the page you left, not on the
// page the WebView first loaded. Entries one WebView reached by following links share a `session`;
// stepping between two of them asks that WebView to go back or forward (its page state and scroll
// survive), and any other step loads the entry fresh. On Android the WebView also says where it is in
// its own history (`index`), and each entry keeps its place there (`wi`): a page that rewrites its own
// address (replaceState, location.replace) changes the entry instead of adding one, and a step the
// WebView takes by itself (history.back(), skipping a redirect) lands on the entry it reached. A page opened from a screen remembers the
// screens (`returnTo`), so back from it opens them again: My Library → a bookmark → back is My
// Library.

import type { DriveType } from './hyperUrl'

// One entry in a tab's back/forward history.
// `wi` is the entry's index in its session's WebView history, once known.
export type NavEntry<S = unknown> =
  | { kind: 'home'; session?: number; returnTo?: S[] }
  | { kind: 'web'; url: string; session?: number; wi?: number; returnTo?: S[] }
  | { kind: 'hyper'; url: string; driveType: DriveType; ns?: string; detect?: boolean; session?: number; wi?: number; returnTo?: S[] }

export interface TabHistory<S = unknown> {
  stack: NavEntry<S>[]
  sp: number // the entry on screen
  session: number // the WebView session on screen, set each time the app loads an entry
  settled: boolean // the entry the app loaded has finished its first load
  pendingStep: boolean // the WebView was asked to go back or forward and hasn't landed yet
}

// --- screens -------------------------------------------------------------

// Open a screen on top. A screen that is already open comes back to the top by closing the ones
// above it (it takes the new params), so a screen is never in the stack twice.
export function pushScreen<S extends { name: string }> (stack: S[], screen: S): S[] {
  const i = stack.findIndex((s) => s.name === screen.name)
  if (i === -1) return [...stack, screen]
  return [...stack.slice(0, i), screen]
}

// Close a screen and every screen above it. Closing one that isn't open changes nothing.
export function closeScreen<S extends { name: string }> (stack: S[], name: string): S[] {
  const i = stack.findIndex((s) => s.name === name)
  return i === -1 ? stack : stack.slice(0, i)
}

// --- a tab's history -----------------------------------------------------

// Two addresses for the same page: ignore a trailing slash after the host and an empty fragment.
export function sameUrl (a: string, b: string): boolean {
  const norm = (u: string) => u.replace(/#$/, '').replace(/^([a-z][a-z0-9+.-]*:\/\/[^/?#]+)\/?(?=[?#]|$)/i, '$1/')
  return norm(a) === norm(b)
}

// The app loads `entry` into the tab: pushed as a new entry, or (sp given) stepped to. The entry
// starts a new WebView session.
export function loadEntry<S> (h: TabHistory<S>, entry: NavEntry<S>, push: boolean, session: number, sp?: number): TabHistory<S> {
  if (push) {
    const { wi, ...fresh } = entry as NavEntry<S> & { wi?: number }
    const stack = [...h.stack.slice(0, h.sp + 1), { ...fresh, session } as NavEntry<S>]
    return { stack, sp: stack.length - 1, session, settled: false, pendingStep: false }
  }
  const at = sp ?? h.sp
  // A new WebView session: the entry's place in the last one's history no longer holds.
  const stack = h.stack.map((e, i) => {
    if (i !== at) return e
    const { wi, ...rest } = e as NavEntry<S> & { wi?: number }
    return { ...rest, session } as NavEntry<S>
  })
  return { stack, sp: at, session, settled: false, pendingStep: false }
}

// A tab opened straight to a page (a link a page opened in a new tab, a link from another app, a
// page from the AI or another Device's tabs): `entry` is its first page, in place of the new tab
// page it started on. Back from there leaves the tab (it closes and the tab it came from shows
// again, or Android returns to the app that sent the link), so it never lands on an empty new tab.
export function startEntry<S> (h: TabHistory<S>, entry: NavEntry<S>, session: number): TabHistory<S> {
  return loadEntry({ ...h, stack: [], sp: -1 }, entry, true, session)
}

// What the WebView says about its own history as it lands. `index` is where it is in that history
// (Android, from the react-native-webview patch); without it the app goes by the URL alone.
export interface WebHistory { canGoBack: boolean; canGoForward: boolean; index?: number }

// The tab's WebView finished loading `url`. Returns the new history, or null when nothing changes.
// - after a back/forward the WebView was asked for: that entry now holds where it landed
// - the same page again (a reload, a title change): nothing
// - the WebView went back or forward by itself (the page called history.back(), an iOS swipe) to
//   the entry next to this one: the tab moves there
// - the first load of an entry the app loaded: a redirect, so the entry takes the final address
// - anything else is a link followed in the page, which gets its own entry
export function pageLoaded<S> (h: TabHistory<S>, url: string, web?: WebHistory): TabHistory<S> | null {
  // Only the history: h is often the whole tab, and its other fields (the address, the title) are
  // the page's to change, so handing them back would undo the page's new address.
  const next = landPage(h, url, web)
  return next && { stack: next.stack, sp: next.sp, session: next.session, settled: next.settled, pendingStep: next.pendingStep }
}

function landPage<S> (h: TabHistory<S>, url: string, web?: WebHistory): TabHistory<S> | null {
  const cur = h.stack[h.sp]
  if (!cur || cur.kind === 'home') return null
  if (typeof web?.index === 'number' && web.index >= 0 && cur.session === h.session) return followWebView(h, url, web.index)
  const own = (e: NavEntry<S> | undefined) => !!e && e.kind !== 'home' && e.session === h.session && sameUrl(e.url, url)
  const replace = (): TabHistory<S> => ({
    ...h,
    stack: h.stack.map((e, i) => (i === h.sp ? { ...cur, url } : e)),
    settled: true,
    pendingStep: false
  })
  if (h.pendingStep) return replace()
  if (sameUrl(cur.url, url)) return h.settled ? null : { ...h, settled: true }
  if (h.settled && cur.session === h.session) {
    if (web?.canGoForward && own(h.stack[h.sp - 1])) return { ...h, sp: h.sp - 1 }
    if (web?.canGoBack && own(h.stack[h.sp + 1])) return { ...h, sp: h.sp + 1 }
  }
  if (!h.settled) return replace()
  const next: NavEntry<S> = cur.kind === 'hyper'
    ? { kind: 'hyper', url, driveType: cur.driveType, ns: cur.ns, detect: false, session: h.session }
    : { kind: 'web', url, session: h.session }
  const stack = [...h.stack.slice(0, h.sp + 1), next]
  return { ...h, stack, sp: stack.length - 1, settled: true }
}

// The WebView of the session on screen is at `index` in its own history, showing `url`:
// - the first load of an entry the app loaded (redirects included): that entry is at `index`
// - an entry of this session is at `index`: the tab is there (back or forward the WebView took, by
//   the app's asking or the page's), and a page that rewrote its address keeps its entry
// - further on than any entry: a new page, which gets its own entry (the forward ones go, as in the
//   WebView)
function followWebView<S> (h: TabHistory<S>, url: string, index: number): TabHistory<S> | null {
  const cur = h.stack[h.sp] as Exclude<NavEntry<S>, { kind: 'home' }>
  const land = (sp: number): TabHistory<S> | null => {
    const e = h.stack[sp] as Exclude<NavEntry<S>, { kind: 'home' }>
    if (sp === h.sp && h.settled && !h.pendingStep && e.wi === index && e.url === url) return null
    return { ...h, stack: h.stack.map((x, i) => (i === sp ? { ...e, url, wi: index } : x)), sp, settled: true, pendingStep: false }
  }
  if (!h.settled || cur.wi == null) return land(h.sp)
  const at = h.stack.findIndex((e) => e.kind !== 'home' && e.session === h.session && e.wi === index)
  // A forward entry at the same place is where the WebView went only if it's the same page; else a
  // link followed after going back, which replaces the forward entries.
  if (at !== -1 && (at <= h.sp || h.pendingStep || sameUrl((h.stack[at] as { url: string }).url, url))) return land(at)
  if (index > cur.wi) {
    const next: NavEntry<S> = cur.kind === 'hyper'
      ? { kind: 'hyper', url, driveType: cur.driveType, ns: cur.ns, detect: false, session: h.session, wi: index }
      : { kind: 'web', url, session: h.session, wi: index }
    const stack = [...h.stack.slice(0, h.sp + 1), next]
    return { ...h, stack, sp: stack.length - 1, settled: true, pendingStep: false }
  }
  // Back to a page this tab never had an entry for: the entry on screen becomes it.
  return land(h.sp)
}

export type StepPlan<S> =
  | { type: 'none' }
  // Ask the WebView on screen to go back or forward; the tab moves to `sp` once it lands.
  | { type: 'native'; sp: number; returnTo?: S[] }
  // Load the entry at `sp` fresh.
  | { type: 'load'; sp: number; returnTo?: S[] }

// Where back (delta -1) or forward (+1) goes. `webCan` is whether the WebView on screen can go that
// way itself. Back from an entry opened from a screen also reopens that screen (`returnTo`).
export function planStep<S> (h: TabHistory<S>, delta: -1 | 1, webCan: boolean): StepPlan<S> {
  const to = h.sp + delta
  const cur = h.stack[h.sp]
  const target = h.stack[to]
  if (!cur || !target) return { type: 'none' }
  const returnTo = delta < 0 && cur.returnTo?.length ? cur.returnTo : undefined
  const sameSession = webCan && cur.session != null && cur.session === h.session && target.session === h.session
  return { type: sameSession ? 'native' : 'load', sp: to, ...(returnTo ? { returnTo } : {}) }
}

// --- Android's back on the browser screen --------------------------------

export type BackAction = 'exitFullscreen' | 'closeAiChats' | 'closeAi' | 'closeFind' | 'history'

// What one press of Android's back does on the browser screen, first match wins: take the page out
// of fullscreen (a video), close the AI panel, close the find-in-page bar, then step back in the
// tab's history. An address is typed in the recent-sites card, a Modal that closes on back by
// itself, so it never reaches this.
export function backAction ({ aiOpen, aiChatsOpen = false, finding = false, fullscreen = false }: { aiOpen: boolean; aiChatsOpen?: boolean; finding?: boolean; fullscreen?: boolean }): BackAction {
  // A page in fullscreen covers everything else, so back leaves fullscreen and stays on the page.
  if (fullscreen) return 'exitFullscreen'
  // The AI panel's past chats go back to the chat before back closes the panel.
  if (aiOpen && aiChatsOpen) return 'closeAiChats'
  if (aiOpen) return 'closeAi'
  if (finding) return 'closeFind'
  return 'history'
}
