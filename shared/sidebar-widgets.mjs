// A Space's widgets pinned to the desktop sidebar (ADR-0060 amendment 2): a drive's widget, the
// same one that goes on the home page, shown on a shelf under the pinned tiles. The shelf belongs to
// the Space like its pins, so it lives beside them in the Space's Root Drive (its Space Library once
// the Space is shared, ADR-0029):
//
//   /nomad/sidebar-widgets.json
//   { "type": "nomad/sidebar-widgets", "widgets": [ <widgetRef>, ... ] }   (top to bottom)
//
// Each entry is shared/drive-widgets.mjs widgetRef(): the drive, the widget's id and the manifest's
// copy, so a widget draws before its drive's index.json is read again. Whether a widget is folded is
// this computer's own (the per-Space setting `sidebar_widgets_folded`, a list of keys), so folding it
// on one computer leaves it open on another.
//
// Pure: no I/O, no globals the phone's Bare worklet lacks. Desktop's bg/ui/sidebar-widgets.ts reads
// and writes the file; the shelf page (app/userland/sidebar-widgets/) and the sidebar
// (fg/shell-window/sidebar.js) draw it. Tests: tests/unit/sidebar-widgets.test.js.

import {
  cleanWidgetRef,
  isDriveKey,
  isWidgetId,
  MIN_HEIGHT,
  SIDEBAR_MAX_HEIGHT,
  DEFAULT_HEIGHT,
} from './drive-widgets.mjs'

export { SIDEBAR_MAX_HEIGHT }

export const SIDEBAR_WIDGETS_PATH = '/nomad/sidebar-widgets.json'
export const RECORD_TYPE = 'nomad/sidebar-widgets'

// The most widgets one Space pins to the sidebar.
export const MAX_PINNED = 6

// The shelf takes at most this share of the sidebar's height, and leaves the tab list at least
// TAB_LIST_MIN px; past that it scrolls on its own.
export const SHELF_MAX_SHARE = 0.45
export const TAB_LIST_MIN = 120

// The shelf page's measures (app/userland/sidebar-widgets/), which the sidebar uses for the gap it
// keeps before the page has said how tall it is: a widget's header row, the gap under an open one's
// card, and the shelf's own padding.
export const HEADER_HEIGHT = 28
export const CARD_GAP = 6
export const SHELF_PADDING = 2

// A widget's key: its drive and its id. Unique in a shelf.
export const widgetKey = (ref) => `${ref?.drive}/${ref?.id}`

/**
 * A key split back into { drive, id }, or null when it isn't one.
 * @param {unknown} key
 */
export function parseKey(key) {
  const m = /^([0-9a-f]{64})\/([a-z0-9][a-z0-9-]{0,39})$/.exec(String(key ?? ''))
  if (!m || !isDriveKey(m[1]) || !isWidgetId(m[2])) return null
  return { drive: m[1], id: m[2] }
}

/**
 * The shelf in a sidebar-widgets.json body (a string, or what JSON.parse gave): each entry cleaned,
 * the first of each key, at most MAX_PINNED. Anything unreadable is an empty shelf.
 * @param {unknown} text
 * @returns {any[]}
 */
export function parseShelf(text) {
  let data
  try {
    data = typeof text === 'string' ? JSON.parse(text) : text
  } catch {
    return []
  }
  const list = Array.isArray(data?.widgets) ? data.widgets : []
  const out = []
  const seen = new Set()
  for (const raw of list) {
    const ref = cleanWidgetRef(raw)
    if (!ref || seen.has(widgetKey(ref))) continue
    seen.add(widgetKey(ref))
    out.push(ref)
    if (out.length >= MAX_PINNED) break
  }
  return out
}

/**
 * The file's body for a shelf.
 * @param {any[]} list
 */
export function serializeShelf(list) {
  return JSON.stringify({ type: RECORD_TYPE, widgets: parseShelf({ widgets: list }) }, null, 2)
}

export const hasWidget = (list, key) => (list || []).some((r) => widgetKey(r) === key)

/**
 * The shelf with `ref` pinned: at the end, or at `at`. A widget already there is left where it is
 * (and takes the newer copy of the manifest). Throws when the shelf is full.
 * @param {any[]} list
 * @param {any} ref a widgetRef()
 * @param {number} [at]
 */
export function withWidget(list, ref, at) {
  const clean = cleanWidgetRef(ref)
  if (!clean) throw new Error('Not a widget')
  const cur = parseShelf({ widgets: list })
  const key = widgetKey(clean)
  const i = cur.findIndex((r) => widgetKey(r) === key)
  if (i >= 0) {
    cur[i] = clean
    return cur
  }
  if (cur.length >= MAX_PINNED) {
    throw new Error(`The sidebar holds ${MAX_PINNED} widgets. Unpin one first.`)
  }
  const pos = Number.isInteger(at) ? Math.max(0, Math.min(cur.length, at)) : cur.length
  cur.splice(pos, 0, clean)
  return cur
}

export function withoutWidget(list, key) {
  return parseShelf({ widgets: list }).filter((r) => widgetKey(r) !== key)
}

/**
 * The shelf with the widget `key` moved to index `to` (in the list without it).
 * @param {any[]} list
 * @param {string} key
 * @param {number} to
 */
export function moveWidget(list, key, to) {
  const cur = parseShelf({ widgets: list })
  const i = cur.findIndex((r) => widgetKey(r) === key)
  if (i < 0) return cur
  const [ref] = cur.splice(i, 1)
  const pos = Math.max(0, Math.min(cur.length, Math.round(Number(to)) || 0))
  cur.splice(pos, 0, ref)
  return cur
}

/**
 * The page and height the sidebar shows for a widget: its `sidebar` ones when the drive gave them,
 * else its own page, no taller than SIDEBAR_MAX_HEIGHT. `asked` is a height the widget asked for
 * from its frame (heightRequest), which wins, within the same bounds.
 * @param {any} ref a widgetRef() or currentWidget()
 * @param {number | null} [asked]
 * @returns {{ src: string, height: number }}
 */
export function sidebarFrame(ref, asked = null) {
  const src = ref?.sidebar?.src || ref?.src
  const base = ref?.sidebar?.height ?? ref?.height ?? DEFAULT_HEIGHT
  const want = typeof asked === 'number' && Number.isFinite(asked) ? asked : base
  const height = Math.min(SIDEBAR_MAX_HEIGHT, Math.max(MIN_HEIGHT, Math.round(Number(want) || DEFAULT_HEIGHT)))
  return { src, height }
}

/**
 * How tall the shelf may be: SHELF_MAX_SHARE of the sidebar, and no more than leaves the tab list
 * TAB_LIST_MIN px under everything else in the sidebar's top (`above`: the header, view icons,
 * search and pinned tiles; `below`: New tab, the footer and the rest that isn't the tab list).
 * Never below one header row, so a pinned widget always shows.
 * @param {number} sidebarHeight
 * @param {number} above
 * @param {number} [below]
 */
export function shelfMaxHeight(sidebarHeight, above, below = 0) {
  const h = Math.max(0, Number(sidebarHeight) || 0)
  const room = h - (Number(above) || 0) - (Number(below) || 0) - TAB_LIST_MIN
  return Math.max(HEADER_HEIGHT + SHELF_PADDING * 2, Math.floor(Math.min(h * SHELF_MAX_SHARE, room)))
}

/**
 * The shelf's height before the page has measured it: each widget's header, and each open one's
 * card (its sidebarFrame height plus a border and the gap under it).
 * @param {any[]} list
 * @param {string[]} folded keys of folded widgets
 */
export function estimateHeight(list, folded = []) {
  const shut = new Set(folded || [])
  let h = SHELF_PADDING * 2
  for (const ref of list || []) {
    h += HEADER_HEIGHT
    if (!shut.has(widgetKey(ref))) h += sidebarFrame(ref).height + 2 + CARD_GAP
  }
  return list?.length ? h : 0
}

/**
 * The folded keys after folding or opening one. Keys no longer on the shelf are dropped, so the
 * setting doesn't grow.
 * @param {string[]} folded
 * @param {string} key
 * @param {boolean} fold
 * @param {any[]} [list] the shelf, to drop keys that left it
 */
export function withFold(folded, key, fold, list) {
  const keys = new Set((Array.isArray(folded) ? folded : []).filter((k) => parseKey(k)))
  if (fold) keys.add(key)
  else keys.delete(key)
  const on = list ? new Set(list.map(widgetKey)) : null
  return [...keys].filter((k) => !on || on.has(k))
}
