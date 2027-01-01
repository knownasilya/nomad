// Rules for a Drive's Draft (ADR-0012) that desktop (app/bg/hyper/drafts.js) and the phone
// (mobile/backend/lib/drafts.mjs) share. Tests: tests/unit/draft-rules.test.js.
//
// A small staged file is kept inline in the Vault: its bytes as base64 inside a JSON record, which the
// Vault stores as base64 again, so it is one Vault block of about 1.78 times its size. A peer can't
// replicate a block over 16 MB (secret-stream's atomic write limit), and one too big would stop the
// Vault syncing to the user's other Devices. So a file over MAX_INLINE_STAGED_BYTES is a file of its
// own in the Vault (stagedFilePath), its bytes in the writer's blob core like any file's (ADR-0018),
// and the staged record names it:
//   { op: 'put', contentB64, … }        a small file
//   { op: 'put', file: <id>, size, … }  a big one, at /.drafts/<baseKey>/blobs/<id>

export const MAX_INLINE_STAGED_BYTES = 8 * 1024 * 1024

const FILE_ID = /^[0-9a-f]{16,64}$/

/**
 * Where a big staged file's bytes are in the Vault, or null when `id` isn't one.
 * @param {string} baseKey
 * @param {unknown} id
 */
export function stagedFilePath (baseKey, id) {
  return typeof id === 'string' && FILE_ID.test(id) ? `/.drafts/${baseKey}/blobs/${id}` : null
}

/**
 * How many bytes a staged entry holds, without reading them.
 * @param {{ contentB64?: string, file?: string, size?: number } | null} entry
 */
export function stagedSize (entry) {
  if (!entry) return 0
  if (entry.file) return Number(entry.size) || 0
  const b = entry.contentB64 || ''
  return Math.floor((b.length * 3) / 4) - (b.endsWith('==') ? 2 : b.endsWith('=') ? 1 : 0)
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
