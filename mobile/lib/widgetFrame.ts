// A drive's widget on the phone's home tab (ADR-0060 amendment): the phone's copy of the frame
// rules in shared/drive-widgets.mjs (the app's bundle can't reach shared/), and the script its
// WebView runs. tests/unit/mobile-widget-frame.test.js checks the copy answers like the shared
// rules, so change both together.

export type WidgetRefresh = 'live' | 'polled' | 'static'

export interface PhoneWidget {
  drive: string
  id: string
  title: string
  src: string
  refresh: WidgetRefresh
  interval?: number
  height?: number
  reload?: boolean
  driveTitle?: string
  gone?: boolean
}

// One widget card of the Space's home page, as the backend gives it (RPC_APPS home/widgets).
export interface HomeWidgetCard {
  id: string
  title: string
  wide: boolean
  widget: PhoneWidget | null
  url: string | null // the page on the loopback gateway; null when the drive couldn't be read
  drive: string
  type: string | null
}

export const MIN_INTERVAL = 60
export const MAX_INTERVAL = 86400
export const DEFAULT_INTERVAL = 900
export const MIN_HEIGHT = 80
export const MAX_HEIGHT = 600
export const DEFAULT_HEIGHT = 200
export const LIVE_RELOAD_MS = 10000

const clamp = (n: unknown, lo: number, hi: number, dflt: number): number => {
  const v = Math.round(Number(n))
  return Number.isFinite(v) && n !== null && n !== '' && typeof n !== 'boolean' ? Math.min(hi, Math.max(lo, v)) : dflt
}

export function frameHeight (w: { height?: unknown } | null | undefined): number {
  return clamp(w?.height, MIN_HEIGHT, MAX_HEIGHT, DEFAULT_HEIGHT)
}

export function everyLabel (seconds: unknown): string {
  const s = clamp(seconds, MIN_INTERVAL, MAX_INTERVAL, DEFAULT_INTERVAL)
  if (s % 3600 === 0) return s === 3600 ? 'hour' : `${s / 3600} hours`
  if (s >= 3600) return `${Math.round(s / 360) / 10} hours`
  const m = Math.round(s / 60)
  return m === 1 ? 'minute' : `${m} minutes`
}

export function refreshLabel (w: { refresh?: unknown; interval?: unknown } | null | undefined): string {
  if (w?.refresh === 'live') return 'Live'
  if (w?.refresh === 'polled') return `Updates every ${everyLabel(w.interval ?? DEFAULT_INTERVAL)}`
  return 'Updates when you refresh it'
}

// When a polled widget is next due (ms), from when it last loaded. Null for the other modes.
export function nextLoadAt (w: { refresh?: unknown; interval?: unknown } | null | undefined, loadedAt: number): number | null {
  if (w?.refresh !== 'polled') return null
  return loadedAt + clamp(w.interval, MIN_INTERVAL, MAX_INTERVAL, DEFAULT_INTERVAL) * 1000
}

// When a live widget loads again after its drive changed (ms), or null to leave it.
export function liveReloadAt (w: { refresh?: unknown; reload?: unknown } | null | undefined, loadedAt: number, changedAt: number): number | null {
  if (w?.refresh !== 'live' || w.reload === false) return null
  return Math.max(changedAt, loadedAt + LIVE_RELOAD_MS)
}

// The height a widget asked for (`parent.postMessage({ nomadWidget: { height } }, '*')`), clamped.
export function heightRequest (data: unknown): number | null {
  const h = data && typeof data === 'object' ? (data as { nomadWidget?: { height?: unknown } }).nomadWidget?.height : undefined
  if (typeof h !== 'number' || !Number.isFinite(h)) return null
  return Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, Math.round(h)))
}

// The widget's WebView is its own top window, so the `parent.postMessage` a widget sends on
// desktop lands on its own window: pass only a height ask on to the app. Nothing else of Nomad's
// is in the page (no nomad.* API): a widget reads its drive with fetch, as it would anywhere.
export const WIDGET_PAGE_JS = `(function () {
  window.addEventListener('message', function (e) {
    if (e.source !== window || !e.data || typeof e.data !== 'object' || !e.data.nomadWidget) return;
    var h = e.data.nomadWidget.height;
    if (typeof h === 'number' && window.ReactNativeWebView) window.ReactNativeWebView.postMessage(JSON.stringify({ nomadWidget: { height: h } }));
  });
})(); true;`

// Where a tap in a widget goes. The widget's own page (and its first redirects) load in place; a
// later page of the same drive opens as hyper:// in a tab, like any other link; frames inside the
// widget may load from its drive. Returns 'load', 'block', or the address to open in a tab.
export function widgetNavigation (req: { url: string; isTopFrame?: boolean }, pageUrl: string, drive: string, loaded: boolean): 'load' | 'block' | { open: string } {
  const url = String(req.url || '')
  const origin = /^http:\/\/127\.0\.0\.1:\d+/.exec(pageUrl)?.[0] || ''
  const sameOrigin = !!origin && (url === origin || url.startsWith(origin + '/') || url.startsWith(origin + '?') || url.startsWith(origin + '#'))
  if (url === pageUrl) return 'load'
  if (req.isTopFrame === false) return sameOrigin || /^(about:blank|data:)/.test(url) ? 'load' : 'block'
  if (sameOrigin) return loaded ? { open: `hyper://${drive}${url.slice(origin.length) || '/'}` } : 'load'
  // Another loopback address is another drive's gateway or something on the phone: never a page.
  if (/^https?:\/\/(127\.|localhost|\[::1\])/i.test(url)) return 'block'
  if (/^(https?|hyper):\/\//i.test(url)) return { open: url }
  return 'block'
}
