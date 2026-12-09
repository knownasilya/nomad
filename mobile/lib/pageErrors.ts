// What a web tab shows when its page doesn't load (components/PageError.tsx). The WebView reports a
// Chromium error name in its description ("net::ERR_NAME_NOT_RESOLVED") and an Android WebViewClient
// code (-2 for a failed lookup, …); either one picks the words, in place of react-native-webview's
// raw "Error loading page / Domain / Error Code / Description" view. Tests:
// tests/unit/mobile-page-errors.test.js.

export type PageErrorKind =
  | 'offline'
  | 'notFound'
  | 'refused'
  | 'timeout'
  | 'certificate'
  | 'cleartext'
  | 'redirects'
  | 'blocked'
  | 'scheme'
  | 'other'

export interface PageErrorInput {
  // The address the tab was loading.
  url: string
  // The WebView's error code (Android's WebViewClient.ERROR_*, or iOS's NSURLError code).
  code?: number
  // The WebView's text: on Android the Chromium name, e.g. "net::ERR_CONNECTION_REFUSED".
  description?: string
}

export interface PageErrorView {
  kind: PageErrorKind
  // A Font Awesome 5 name (components/Icon.tsx).
  icon: 'wifi' | 'search' | 'plug' | 'hourglass-half' | 'unlock-alt' | 'random' | 'ban' | 'link' | 'exclamation-circle'
  title: string
  message: string
  // The error's own name, shown small under the message, as Chrome does ("ERR_TIMED_OUT").
  detail: string
  // The same address over https://, offered when an http:// page fails in a way https might not.
  secureUrl: string | null
}

// Chromium's names, without the "net::" in front.
const BY_NAME: Array<[PageErrorKind, RegExp]> = [
  ['offline', /^ERR_(INTERNET_DISCONNECTED|NETWORK_CHANGED|NETWORK_IO_SUSPENDED|PROXY_CONNECTION_FAILED)$/],
  ['notFound', /^ERR_(NAME_NOT_RESOLVED|NAME_RESOLUTION_FAILED|ADDRESS_INVALID|DNS_.*)$/],
  ['timeout', /^ERR_(TIMED_OUT|CONNECTION_TIMED_OUT)$/],
  ['refused', /^ERR_(CONNECTION_REFUSED|CONNECTION_RESET|CONNECTION_CLOSED|CONNECTION_ABORTED|CONNECTION_FAILED|EMPTY_RESPONSE|ADDRESS_UNREACHABLE|NETWORK_ACCESS_DENIED)$/],
  ['certificate', /^ERR_(CERT_.*|SSL_.*|BAD_SSL_CLIENT_AUTH_CERT|CERTIFICATE_TRANSPARENCY_REQUIRED)$/],
  ['cleartext', /^ERR_CLEARTEXT_NOT_PERMITTED$/],
  ['redirects', /^ERR_TOO_MANY_REDIRECTS$/],
  ['blocked', /^ERR_(BLOCKED_BY_CLIENT|BLOCKED_BY_RESPONSE|BLOCKED_BY_ADMINISTRATOR|ACCESS_DENIED)$/],
  ['scheme', /^ERR_(UNKNOWN_URL_SCHEME|DISALLOWED_URL_SCHEME|INVALID_URL)$/]
]

// Android's WebViewClient.ERROR_* codes, for when the description carries no Chromium name.
const BY_ANDROID_CODE: Record<number, PageErrorKind> = {
  [-2]: 'notFound', // ERROR_HOST_LOOKUP
  [-6]: 'refused', // ERROR_CONNECT
  [-8]: 'timeout', // ERROR_TIMEOUT
  [-9]: 'redirects', // ERROR_REDIRECT_LOOP
  [-10]: 'scheme', // ERROR_UNSUPPORTED_SCHEME
  [-11]: 'certificate', // ERROR_FAILED_SSL_HANDSHAKE
  [-12]: 'scheme' // ERROR_BAD_URL
}

// iOS's NSURLError codes.
const BY_IOS_CODE: Record<number, PageErrorKind> = {
  [-1009]: 'offline', // NotConnectedToInternet
  [-1003]: 'notFound', // CannotFindHost
  [-1004]: 'refused', // CannotConnectToHost
  [-1005]: 'refused', // NetworkConnectionLost
  [-1001]: 'timeout', // TimedOut
  [-1007]: 'redirects', // HTTPTooManyRedirects
  [-1002]: 'scheme', // UnsupportedURL
  [-1022]: 'cleartext' // AppTransportSecurityRequiresSecureConnection
}

// The Chromium name in a WebView description, without "net::", or null.
export function errorName (description?: string): string | null {
  const m = /\b(?:net::)?(ERR_[A-Z0-9_]+)\b/.exec(description || '')
  return m ? m[1] : null
}

export function errorKind (code?: number, description?: string): PageErrorKind {
  // react-native-webview cancels a page with a bad certificate and reports "SSL error: The
  // certificate has expired" with Android's SslError code (0 to 5), not a Chromium name.
  if (/^SSL error:/i.test(description || '')) return 'certificate'
  const name = errorName(description)
  if (name) {
    for (const [kind, re] of BY_NAME) if (re.test(name)) return kind
    return 'other'
  }
  if (typeof code === 'number') {
    if (code <= -1000) return BY_IOS_CODE[code] ?? (code >= -1206 && code <= -1200 ? 'certificate' : 'other')
    return BY_ANDROID_CODE[code] ?? 'other'
  }
  return 'other'
}

// The host as people read it: no "www.", or the address itself when it has none.
export function displayHost (url: string): string {
  const m = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/?#]*@)?([^/?#:]+)/i.exec(url || '')
  return m ? m[1].replace(/^www\./i, '') : (url || 'This site')
}

// The https:// address for an http:// one, or null.
export function secureVersion (url: string): string | null {
  return /^http:\/\//i.test(url || '') ? 'https://' + url.slice('http://'.length) : null
}

// https might help where the http:// page itself couldn't be reached or wasn't allowed; not when
// the phone is offline or the name doesn't exist (https has the same name).
const HTTPS_HELPS = new Set<PageErrorKind>(['cleartext', 'refused', 'timeout', 'blocked', 'other'])

export function describePageError ({ url, code, description }: PageErrorInput): PageErrorView {
  const kind = errorKind(code, description)
  const host = displayHost(url)
  const name = errorName(description)
  const detail = name ?? (description?.trim() || (typeof code === 'number' ? `Error ${code}` : ''))
  const secureUrl = HTTPS_HELPS.has(kind) ? secureVersion(url) : null
  const base = { kind, detail, secureUrl }
  switch (kind) {
    case 'offline':
      return { ...base, icon: 'wifi', title: 'You’re offline', message: 'Nomad can’t reach the internet. Check your Wi-Fi or mobile data, then try again.' }
    case 'notFound':
      return { ...base, icon: 'search', title: 'Can’t find this site', message: `No site answers to ${host}. Check the address for a typo.` }
    case 'refused':
      return { ...base, icon: 'plug', title: 'This site can’t be reached', message: `${host} didn’t accept the connection. It may be down for now.` }
    case 'timeout':
      return { ...base, icon: 'hourglass-half', title: 'This site took too long', message: `${host} didn’t answer in time. It may be busy or down.` }
    case 'certificate':
      return { ...base, icon: 'unlock-alt', title: 'This connection isn’t private', message: `Nomad couldn’t confirm this is really ${host}: its certificate is wrong, expired or not trusted. Someone could be reading what you send, so Nomad didn’t open it.` }
    case 'cleartext':
      return { ...base, icon: 'unlock-alt', title: 'This page isn’t secure', message: `${host} was asked for over plain http://, which this version of Nomad won’t open. Try the secure address.` }
    case 'redirects':
      return { ...base, icon: 'random', title: 'This page isn’t working', message: `${host} keeps sending Nomad from one address to another.` }
    case 'blocked':
      return { ...base, icon: 'ban', title: 'This page was blocked', message: `${host} can’t be shown here.` }
    case 'scheme':
      return { ...base, icon: 'link', title: 'Nomad can’t open this link', message: 'It’s not a web address Nomad knows how to load.' }
    default:
      return { ...base, icon: 'exclamation-circle', title: 'This page didn’t load', message: `Something went wrong opening ${host}.` }
  }
}
