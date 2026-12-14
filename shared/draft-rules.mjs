// Rules for a Drive's Draft (ADR-0012) that desktop (app/bg/hyper/drafts.js) and the phone
// (mobile/backend/lib/drafts.mjs) share. Tests: tests/unit/draft-rules.test.js.
//
// A staged file is kept inline in the Vault: its bytes as base64 inside a JSON record, which the
// Vault stores as base64 again, so one staged file is one Vault block of about 1.78 times its size.
// A peer can't replicate a block over 16 MB (secret-stream's atomic write limit), and one too big
// would stop the Vault syncing to the user's other Devices. So a staged file is at most
// MAX_STAGED_BYTES, any kind of file: text, pictures, models.

export const MAX_STAGED_BYTES = 8 * 1024 * 1024

/** @param {number} n */
function mb (n) {
  return `${Math.round((n / (1024 * 1024)) * 10) / 10} MB`
}

/**
 * Why a file of `size` bytes can't be staged in a Draft, or '' when it can.
 * @param {number} size
 * @returns {string}
 */
export function stagedSizeError (size) {
  const n = Number(size) || 0
  if (n <= MAX_STAGED_BYTES) return ''
  return `That file is too large for a Draft (${mb(n)}; a Draft holds files up to ${mb(MAX_STAGED_BYTES)})`
}

// Paths that skip the Draft (#292). While a Drive is in Draft Mode, a write to one of these goes
// straight to the Drive, as with `{ draft: false }`; `{ draft: true }` still stages it. A path is a
// file (`/data/scores.json`) or a folder ending in `/` (`/comments/`), which covers everything in it.
// They live with the Draft Mode toggle in the Vault (`mode.json` `live`), so all the user's Devices
// follow them.

export const MAX_LIVE_PATHS = 50

/**
 * The paths cleaned: each starts with `/`, no `.`/`..` parts, no duplicates, at most MAX_LIVE_PATHS.
 * @param {unknown} list
 * @returns {string[]}
 */
export function cleanLivePaths (list) {
  const out = []
  for (const raw of Array.isArray(list) ? list : []) {
    if (typeof raw !== 'string') continue
    let p = raw.trim().replace(/\\/g, '/').replace(/\/{2,}/g, '/')
    if (!p) continue
    if (!p.startsWith('/')) p = `/${p}`
    if (p === '/' || p.split('/').some((part) => part === '.' || part === '..')) continue
    if (p.length > 500 || out.includes(p)) continue
    out.push(p)
    if (out.length >= MAX_LIVE_PATHS) break
  }
  return out
}

/**
 * Whether a write to `path` skips the Draft: it is one of `live`, or inside a folder of it.
 * @param {string} path
 * @param {string[]} live
 */
export function skipsDraft (path, live) {
  const p = String(path || '').startsWith('/') ? String(path) : `/${path}`
  return (live || []).some((l) => (l.endsWith('/') ? p.startsWith(l) || `${p}/` === l : p === l))
}

/**
 * `live` with `path` added, or taken away when it is there. A folder is kept with its trailing `/`.
 * @param {string[]} live
 * @param {string} path
 * @param {boolean} isFolder
 */
export function toggleLivePath (live, path, isFolder) {
  const p = cleanLivePaths([String(path || '').replace(/\/+$/, '') + (isFolder ? '/' : '')])[0]
  if (!p) return cleanLivePaths(live)
  const list = cleanLivePaths(live)
  return list.includes(p) ? list.filter((l) => l !== p) : cleanLivePaths([...list, p])
}
