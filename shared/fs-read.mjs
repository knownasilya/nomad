// How nomad.fs reads answer a page, so the phone's bridge gives what desktop's
// (app/bg/web-apis/bg/autobase.ts) does: get/readFile honour `encoding` (a string or
// { encoding }), and readdir gives the folder's own names, not every path under it.
// Runs on the phone's Bare worklet, which has no TextDecoder or Buffer, and shared modules
// import no packages: the caller passes its own b4a in (mobile-backend-deps.test.js).

/**
 * `get(path, 'json')` and `get(path, { encoding: 'json' })` mean the same thing.
 * @param {unknown} opts
 * @returns {Record<string, any>}
 */
export function readOptions (opts) {
  if (typeof opts === 'string') return { encoding: opts }
  return opts && typeof opts === 'object' ? /** @type {Record<string, any>} */ (opts) : {}
}

/**
 * A file's bytes as the page asked for them. 'binary' crosses the bridge as base64 (the page's
 * shim turns it into a Uint8Array); 'json' that doesn't parse is null, as on desktop.
 * @param {Uint8Array | null | undefined} buf
 * @param {string | undefined} encoding
 * @param {{ toString: (buf: Uint8Array, encoding?: string) => string }} b4a
 * @returns {any}
 */
export function decodeRead (buf, encoding, b4a) {
  if (buf == null) return null
  if (encoding === 'base64' || encoding === 'binary') return b4a.toString(buf, 'base64')
  if (encoding === 'hex') return b4a.toString(buf, 'hex')
  if (encoding === 'json') {
    try { return JSON.parse(b4a.toString(buf)) } catch { return null }
  }
  return b4a.toString(buf)
}

/**
 * The names directly inside `dir`, from every file path under it (a folder once, however
 * many files it holds), in the order first seen. `isDir` says which are folders.
 * @param {Iterable<string>} paths
 * @param {string} dir
 * @returns {{ name: string, isDir: boolean }[]}
 */
export function childNames (paths, dir) {
  const base = String(dir || '/').replace(/\/+$/, '') + '/'
  /** @type {Map<string, boolean>} */
  const seen = new Map()
  for (const p of paths) {
    if (typeof p !== 'string' || !p.startsWith(base)) continue
    const rest = p.slice(base.length)
    if (!rest) continue
    const cut = rest.indexOf('/')
    const name = cut === -1 ? rest : rest.slice(0, cut)
    if (!name) continue
    if (cut !== -1) seen.set(name, true)
    else if (!seen.has(name)) seen.set(name, false)
  }
  return [...seen].map(([name, isDir]) => ({ name, isDir }))
}

const IFREG = 32768
const IFDIR = 16384

/**
 * A stat a page's shim can wrap like desktop's createStat: a mode that says file or folder.
 * The phone's bridge doesn't read sizes or times for a listing.
 * @param {boolean} isDir
 */
export function plainStat (isDir) {
  return { mode: isDir ? IFDIR : IFREG, size: 0, mtime: 0, ctime: 0 }
}
