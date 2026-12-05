// What other apps hand the browser, and a few rules for the browser's own menus.
//
// - A link another app opens (Nomad as the default browser) opens in a new tab, like Chrome.
// - Text shared to Nomad ("Share → Nomad") opens the first web address in it, or searches the text.
// - Text selected in another app ("Nomad" in the selection menu) is searched, or opened when it is
//   an address.

// The longest text searched; a long shared note is cut, not refused.
export const MAX_SEARCH = 500

const URL_IN_TEXT = /\b(?:https?:\/\/|hyper:\/\/)[^\s<>"'`]+/i

// A web or hyper:// address, cut of the punctuation that ends a sentence around it
// ("see https://example.com/a)." is https://example.com/a).
function trimUrl (url: string): string {
  let u = url.replace(/[.,;:!?]+$/, '')
  // A closing bracket the address didn't open belongs to the text around it.
  for (const [open, close] of [['(', ')'], ['[', ']'], ['{', '}']]) {
    while (u.endsWith(close) && u.split(open).length < u.split(close).length) u = u.slice(0, -1)
  }
  return u.replace(/[.,;:!?]+$/, '')
}

// What to open for text another app shared or selected: the first address in it, else the text
// itself (one line, at most MAX_SEARCH characters), which the address bar's rules then open or
// search. null for nothing.
export function sharedAddress (text: unknown, subject?: unknown): string | null {
  const body = typeof text === 'string' ? text : ''
  const found = URL_IN_TEXT.exec(body)
  if (found) return trimUrl(found[0])
  const plain = body.replace(/\s+/g, ' ').trim()
  if (plain) return plain.slice(0, MAX_SEARCH)
  const sub = typeof subject === 'string' ? subject.replace(/\s+/g, ' ').trim() : ''
  return sub ? sub.slice(0, MAX_SEARCH) : null
}

// A link from another app that the browser opens as a page: http(s) only. Nomad's own links
// (invites, message links, the search widget) have their own way in.
export function isWebLink (url: unknown): url is string {
  return typeof url === 'string' && /^https?:\/\/[^\s]+$/i.test(url)
}

// A tab nobody has used yet, which a link from another app (or the search widget) takes instead
// of adding another.
export function isUnusedTab (tab: { kind: string; stack: unknown[] }): boolean {
  return tab.kind === 'home' && tab.stack.length <= 1
}

// "Desktop site": the phone's Chrome user agent as a computer's, which is what Chrome sends.
// "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko)
// Chrome/131.0.0.0 Mobile Safari/537.36" becomes "Mozilla/5.0 (X11; Linux x86_64)
// AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36".
export function desktopUserAgent (mobileUa?: string | null): string {
  const chrome = /Chrome\/[\d.]+/.exec(mobileUa || '')?.[0] || 'Chrome/131.0.0.0'
  return `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) ${chrome} Safari/537.36`
}

// A link the user touched and held on a page. A drive's page is served from a loopback address
// (components/HyperView.tsx); its links are shown and opened as the drive's hyper:// address.
// null for a link the menu can't open (javascript:, a loopback address of another drive).
export function menuLink (href: unknown, drive?: { port: number; keyHex: string } | null): string | null {
  if (typeof href !== 'string' || !href) return null
  const loop = /^https?:\/\/(?:127\.0\.0\.1|localhost):(\d+)(\/[^#]*)?(#.*)?$/i.exec(href)
  if (loop) {
    if (!drive || Number(loop[1]) !== drive.port) return null
    return `hyper://${drive.keyHex}${loop[2] || '/'}${loop[3] || ''}`
  }
  if (/^(https?|hyper):\/\//i.test(href)) return href
  return null
}
