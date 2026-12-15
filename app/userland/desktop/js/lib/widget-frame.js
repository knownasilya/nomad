// The home page's copy of the frame rules for a drive's widget (ADR-0060). This page isn't
// bundled and can't reach shared/, so these are copied from shared/drive-widgets.mjs, and
// tests/unit/drive-widgets.test.js checks the two agree. Change both together.

export const FRAME_SANDBOX =
  'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-top-navigation-by-user-activation'
export const FRAME_ALLOW =
  "camera 'none'; microphone 'none'; geolocation 'none'; display-capture 'none'; usb 'none'; serial 'none'; hid 'none'; bluetooth 'none'; payment 'none'; publickey-credentials-get 'none'; publickey-credentials-create 'none'; clipboard-read 'none'; fullscreen 'none'"

export const MIN_INTERVAL = 60
export const MAX_INTERVAL = 86400
export const DEFAULT_INTERVAL = 900
export const MIN_HEIGHT = 80
export const MAX_HEIGHT = 600
export const DEFAULT_HEIGHT = 200
export const LIVE_RELOAD_MS = 10000

const clamp = (n, lo, hi, dflt) => {
  const v = Math.round(Number(n))
  return Number.isFinite(v) && n !== null && n !== '' && typeof n !== 'boolean' ? Math.min(hi, Math.max(lo, v)) : dflt
}

// The address the frame loads: the widget's page in its drive.
export function widgetUrl(ref) {
  return `hyper://${ref.drive}${ref.src}`
}

export function frameHeight(ref) {
  return clamp(ref?.height, MIN_HEIGHT, MAX_HEIGHT, DEFAULT_HEIGHT)
}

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

export function nextLoadAt(w, loadedAt) {
  if (w?.refresh !== 'polled') return null
  return loadedAt + clamp(w.interval, MIN_INTERVAL, MAX_INTERVAL, DEFAULT_INTERVAL) * 1000
}

export function liveReloadAt(w, loadedAt, changedAt) {
  if (w?.refresh !== 'live' || w.reload === false) return null
  return Math.max(changedAt, loadedAt + LIVE_RELOAD_MS)
}

export function heightRequest(data) {
  const h = data && typeof data === 'object' ? data.nomadWidget?.height : undefined
  if (typeof h !== 'number' || !Number.isFinite(h)) return null
  return Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, Math.round(h)))
}
