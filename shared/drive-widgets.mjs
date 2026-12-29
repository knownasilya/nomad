// A drive's widgets for the home page (ADR-0060). A drive lists them in its index.json:
//
//   "widgets": [
//     { "id": "latest", "title": "Latest posts", "src": "/widgets/latest.html",
//       "refresh": "live" | "polled" | "static", "interval": 900, "height": 240, "wide": false,
//       "description": "…", "reload": true,
//       "sidebar": { "src": "/widgets/latest-compact.html", "height": 140 } }
//   ]
//
// `sidebar` is optional: a smaller page, or height, for when the widget is pinned to the sidebar
// (shared/sidebar-widgets.mjs). Without it the sidebar shows `src`, at most SIDEBAR_MAX_HEIGHT tall.
//
// The user adds one to a Space's home page (nomad://desktop) from site info or the page's own
// picker. It is a card (shared/home-layout.mjs) whose record carries `widget` instead of a program,
// and the page shows the drive's own page for it in a sandboxed frame. How it stays fresh is the
// drive's choice:
//
// - `live`:   the page keeps it running and loads it again soon after the drive changes (a write
//             here, a peer's, a published Draft), at most once every LIVE_RELOAD_MS. A widget that
//             watches its drive itself (nomad.fs.watch) says `"reload": false`, and stays as it is.
// - `polled`: loaded again every `interval` seconds while the page is showing, and when the page
//             shows again after it was due.
// - `static`: loaded once; only the card's Refresh loads it again.
//
// This file holds the rules: what a manifest may say, what a card keeps, when a frame is due. No
// I/O, no Electron, no globals the phone's Bare worklet lacks. Tests: tests/unit/drive-widgets.test.js.

export const REFRESH_MODES = ['live', 'polled', 'static']
export const DEFAULT_REFRESH = 'static'

// The most widgets one drive lists (more are left out), and the field sizes.
export const MAX_WIDGETS = 12
export const MAX_WIDGET_TITLE = 80
export const MAX_WIDGET_DESCRIPTION = 200
export const MAX_SRC = 300

// A polled widget's interval, in seconds.
export const MIN_INTERVAL = 60
export const MAX_INTERVAL = 86400
export const DEFAULT_INTERVAL = 900

// The frame's height, in CSS pixels. A widget may ask for another one from inside its frame
// (heightRequest), within the same bounds.
export const MIN_HEIGHT = 80
export const MAX_HEIGHT = 600
export const DEFAULT_HEIGHT = 200
// In the sidebar, where a widget is the sidebar's width (144–464 px), it is at most this tall.
export const SIDEBAR_MAX_HEIGHT = 320

// A live widget is loaded again at most this often, however often its drive changes.
export const LIVE_RELOAD_MS = 10000

// What the frame may do: run its own scripts, read its own origin (it is the drive's, not the
// home page's: the two never share an origin), send a form, and open a link in a new tab or, on a
// click, in the home page's tab. No modal dialogs, no downloads, no pointer lock.
export const FRAME_SANDBOX =
  'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-top-navigation-by-user-activation'
// And no powerful features, whatever the drive's pages are allowed elsewhere.
export const FRAME_ALLOW =
  "camera 'none'; microphone 'none'; geolocation 'none'; display-capture 'none'; usb 'none'; serial 'none'; hid 'none'; bluetooth 'none'; payment 'none'; publickey-credentials-get 'none'; publickey-credentials-create 'none'; clipboard-read 'none'; fullscreen 'none'"

const WIDGET_ID = /^[a-z0-9][a-z0-9-]{0,39}$/
const DRIVE_KEY = /^[0-9a-f]{64}$/

const clip = (s, n) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim()
  return t.length > n ? t.slice(0, n - 1).trimEnd() + '…' : t
}
const clamp = (n, lo, hi, dflt) => {
  const v = Math.round(Number(n))
  return Number.isFinite(v) && n !== null && n !== '' && typeof n !== 'boolean' ? Math.min(hi, Math.max(lo, v)) : dflt
}

export function isWidgetId(id) {
  return typeof id === 'string' && WIDGET_ID.test(id)
}

export function isDriveKey(key) {
  return typeof key === 'string' && DRIVE_KEY.test(key)
}

/**
 * A widget's page, as a path in its drive: it starts with one "/", has no "..", no backslash, no
 * scheme and no host. A query and a hash may follow. Null when it isn't one.
 * @param {unknown} src
 * @returns {string | null}
 */
export function cleanSrc(src) {
  if (typeof src !== 'string') return null
  const s = src.trim()
  if (!s || s.length > MAX_SRC || !s.startsWith('/') || s.startsWith('//')) return null
  if (/[\\\s]/.test(s) || [...s].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)) return null
  const path = s.split(/[?#]/)[0]
  let decoded
  try {
    decoded = decodeURIComponent(path)
  } catch {
    return null
  }
  if (decoded.split('/').some((part) => part === '..' || part === '.')) return null
  return s
}

/**
 * One widget as a manifest lists it, cleaned, or null when it can't be one (no id, no page).
 * @param {any} w
 * @returns {null | { id: string, title: string, description?: string, src: string, refresh: string, interval?: number, height: number, wide?: true, reload?: false, sidebar?: { src?: string, height?: number } }}
 */
export function cleanWidget(w) {
  if (!w || typeof w !== 'object' || Array.isArray(w)) return null
  if (!isWidgetId(w.id)) return null
  const src = cleanSrc(w.src)
  if (!src) return null
  const refresh = REFRESH_MODES.includes(w.refresh) ? w.refresh : DEFAULT_REFRESH
  /** @type {any} */
  const out = { id: w.id, title: clip(w.title, MAX_WIDGET_TITLE) || w.id, src, refresh }
  const description = clip(w.description, MAX_WIDGET_DESCRIPTION)
  if (description) out.description = description
  if (refresh === 'polled') out.interval = clamp(w.interval, MIN_INTERVAL, MAX_INTERVAL, DEFAULT_INTERVAL)
  out.height = clamp(w.height, MIN_HEIGHT, MAX_HEIGHT, DEFAULT_HEIGHT)
  if (w.wide === true) out.wide = true
  if (refresh === 'live' && w.reload === false) out.reload = false
  const sidebar = cleanSidebar(w.sidebar)
  if (sidebar) out.sidebar = sidebar
  return out
}

/**
 * A widget's `sidebar`: its own page and height for the sidebar, each optional. Null when it says
 * nothing usable.
 * @param {any} s
 * @returns {null | { src?: string, height?: number }}
 */
export function cleanSidebar(s) {
  if (!s || typeof s !== 'object' || Array.isArray(s)) return null
  /** @type {{ src?: string, height?: number }} */
  const out = {}
  const src = cleanSrc(s.src)
  if (src) out.src = src
  const height = clamp(s.height, MIN_HEIGHT, SIDEBAR_MAX_HEIGHT, null)
  if (height != null) out.height = height
  return out.src || out.height ? out : null
}

/**
 * The widgets a drive's index.json lists: cleaned, the first of each id, at most MAX_WIDGETS.
 * Anything that isn't a widget is left out.
 * @param {any} manifest
 */
export function manifestWidgets(manifest) {
  const list = manifest && Array.isArray(manifest.widgets) ? manifest.widgets : []
  const out = []
  const seen = new Set()
  for (const raw of list) {
    const w = cleanWidget(raw)
    if (!w || seen.has(w.id)) continue
    seen.add(w.id)
    out.push(w)
    if (out.length >= MAX_WIDGETS) break
  }
  return out
}

/**
 * What a card on the home page keeps of a drive's widget (the card record's `widget`): the drive,
 * the widget's id, and the manifest's answer when it was added, so the card draws before the
 * drive's manifest is read again. `driveTitle` names the drive under the widget.
 * @param {string} drive a drive key
 * @param {any} widget a manifest widget (cleanWidget)
 * @param {string} [driveTitle]
 */
export function widgetRef(drive, widget, driveTitle = '') {
  if (!isDriveKey(drive)) throw new Error('Not a drive key: ' + drive)
  const w = cleanWidget(widget)
  if (!w) throw new Error('Not a widget')
  /** @type {any} */
  const ref = { drive, ...w }
  delete ref.description
  const t = clip(driveTitle, MAX_WIDGET_TITLE)
  if (t) ref.driveTitle = t
  return ref
}

/**
 * A stored card's `widget`, cleaned, or null.
 * @param {any} ref
 */
export function cleanWidgetRef(ref) {
  if (!ref || typeof ref !== 'object' || !isDriveKey(ref.drive)) return null
  try {
    return widgetRef(ref.drive, ref, ref.driveTitle)
  } catch {
    return null
  }
}

// Whether two refs are the same widget of the same drive.
export const sameWidget = (a, b) => !!a && !!b && a.drive === b.drive && a.id === b.id

// The card that shows a drive's widget already, if any.
export function widgetCardOf(cards, drive, id) {
  return (cards || []).find((c) => c?.widget && c.widget.drive === drive && c.widget.id === id) || null
}

// The address the frame loads.
export function widgetUrl(ref) {
  if (!isDriveKey(ref?.drive)) throw new Error('Not a drive key')
  const src = cleanSrc(ref.src)
  if (!src) throw new Error('Not a widget page')
  return `hyper://${ref.drive}${src}`
}

/**
 * The widget as the drive lists it now, over what the card kept: a drive that changes a widget's
 * page, mode or size is followed; one that no longer lists it gives `gone: true` with the card's own
 * copy. `widgets` is manifestWidgets() of the drive's index.json, or null when it couldn't be read
 * (then the card's copy is used as it is).
 * @param {any} ref
 * @param {any[] | null} widgets
 * @param {string} [driveTitle] the drive's title now
 */
export function currentWidget(ref, widgets, driveTitle = '') {
  const kept = cleanWidgetRef(ref)
  if (!kept) return null
  if (!Array.isArray(widgets)) return kept
  const now = widgets.find((w) => w?.id === kept.id)
  if (!now) return { ...kept, gone: true }
  return widgetRef(kept.drive, now, driveTitle || kept.driveTitle)
}

// A short line for the card's footer and the picker: how the widget stays fresh.
export function refreshLabel(w) {
  if (w?.refresh === 'live') return 'Live'
  if (w?.refresh === 'polled') return `Updates every ${everyLabel(w.interval ?? DEFAULT_INTERVAL)}`
  return 'Updates when you refresh it'
}

export function everyLabel(seconds) {
  const s = clamp(seconds, MIN_INTERVAL, MAX_INTERVAL, DEFAULT_INTERVAL)
  if (s % 3600 === 0) return s === 3600 ? 'hour' : `${s / 3600} hours`
  if (s >= 3600) return `${Math.round(s / 360) / 10} hours`
  const m = Math.round(s / 60)
  return m === 1 ? 'minute' : `${m} minutes`
}

/**
 * When a polled widget is next due, from when it last loaded (ms). Null for the other modes.
 * @param {any} w
 * @param {number} loadedAt
 */
export function nextLoadAt(w, loadedAt) {
  if (w?.refresh !== 'polled') return null
  return loadedAt + clamp(w.interval, MIN_INTERVAL, MAX_INTERVAL, DEFAULT_INTERVAL) * 1000
}

/**
 * Whether a live widget's frame should load again after its drive changed at `changedAt`: only
 * when it reloads at all, and not sooner than LIVE_RELOAD_MS after its last load. Returns the time
 * to load it (ms), or null to leave it.
 * @param {any} w
 * @param {number} loadedAt
 * @param {number} changedAt
 */
export function liveReloadAt(w, loadedAt, changedAt) {
  if (w?.refresh !== 'live' || w.reload === false) return null
  return Math.max(changedAt, loadedAt + LIVE_RELOAD_MS)
}

/**
 * The height a widget asked for from inside its frame (`parent.postMessage({ nomadWidget: {
 * height } }, '*')`), clamped, or null when the message is no such ask.
 * @param {any} data
 */
export function heightRequest(data) {
  const h = data && typeof data === 'object' ? data.nomadWidget?.height : undefined
  if (typeof h !== 'number' || !Number.isFinite(h)) return null
  return Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, Math.round(h)))
}

// My Library's drives (ADR-0060 amendment)
// =
//
// The Drives page says which drives offer widgets and which home pages show one. Home pages are
// per Space, so a drive's widget may be on several.

// "A", "A and B", "A, B and C".
export function listNames(names) {
  const list = (Array.isArray(names) ? names : []).map((n) => String(n || '').trim()).filter(Boolean)
  if (list.length <= 1) return list[0] || ''
  return list.slice(0, -1).join(', ') + ' and ' + list[list.length - 1]
}

/**
 * Where each drive's widgets are on a home page: by drive key, the Spaces whose home page shows
 * one of its widgets, each { space, name, widgets } (`widgets` the cards' titles), in `homes` order.
 * @param {{ space: string | null, name: string, cards: any[] }[]} homes every Space's home page cards
 * @returns {Record<string, { space: string | null, name: string, widgets: string[] }[]>}
 */
export function widgetPlaces(homes) {
  /** @type {Record<string, { space: string | null, name: string, widgets: string[] }[]>} */
  const out = {}
  for (const home of Array.isArray(homes) ? homes : []) {
    const space = home?.space ?? null
    for (const card of Array.isArray(home?.cards) ? home.cards : []) {
      const ref = cleanWidgetRef(card?.widget)
      if (!ref) continue
      const list = (out[ref.drive] ||= [])
      let at = list.find((p) => p.space === space)
      if (!at) {
        at = { space, name: clip(home?.name, MAX_WIDGET_TITLE) || 'a Space', widgets: [] }
        list.push(at)
      }
      const title = clip(card?.title, MAX_WIDGET_TITLE) || ref.title
      if (!at.widgets.includes(title)) at.widgets.push(title)
    }
  }
  return out
}

/**
 * What a drive's row in My Library says about its widgets: `has` (it lists some) and `on` (one is
 * on a home page), each { label, detail } or null. `label` is the short chip, `detail` its tooltip.
 * @param {{ title: string }[] | null} widgets what the drive lists now (null: not read)
 * @param {{ name: string, widgets: string[] }[] | null | undefined} places widgetPlaces()[drive]
 */
export function widgetBadges(widgets, places) {
  const list = Array.isArray(widgets) ? widgets : []
  const at = Array.isArray(places) ? places.filter((p) => p && p.widgets?.length) : []
  const has = list.length
    ? {
        label: list.length === 1 ? '1 widget' : `${list.length} widgets`,
        detail: `Widgets for the home page: ${listNames(list.map((w) => w.title))}`,
      }
    : null
  const on = at.length
    ? {
        label: at.length === 1 ? `On ${at[0].name}’s home` : `On ${at.length} home pages`,
        detail: at.map((p) => `${listNames(p.widgets)} on ${p.name}’s home page`).join('. ') + '.',
      }
    : null
  return { has, on }
}
