// HTTP Range for serving a file that streams (ADR-0018): a <video> asks for the part it needs, so it
// starts at once and seeks without the whole file. Used by the phone's loopback servers
// (mobile/backend/lib/asset-stream.mjs, http-gateway.mjs) and desktop's Assets stream
// (app/bg/web-apis/bg/assets.ts). Pure, and safe on Bare.

// A Range header for a file of `size` bytes -> { start, end } (end inclusive), null for none (or one
// this doesn't serve, such as several ranges: the whole file goes then), or 'unsatisfiable'.
/**
 * @param {string | null | undefined} header
 * @param {number} size
 * @returns {{ start: number, end: number } | null | 'unsatisfiable'}
 */
export function parseRange (header, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header || '').trim())
  if (!m) return null
  const [, a, b] = m
  if (a === '' && b === '') return null
  let start, end
  if (a === '') {
    // The last `b` bytes.
    const n = Number(b)
    if (!(n > 0)) return 'unsatisfiable'
    start = Math.max(0, size - n)
    end = size - 1
  } else {
    start = Number(a)
    end = b === '' ? size - 1 : Math.min(Number(b), size - 1)
  }
  if (!(start >= 0) || start >= size || end < start) return 'unsatisfiable'
  return { start, end }
}

// The status and headers for answering `range` (from parseRange) on a file of `size` bytes:
// { status, headers, start, end } with end inclusive; for 'unsatisfiable', status 416 and no body.
/**
 * @param {{ start: number, end: number } | null | 'unsatisfiable'} range
 * @param {number} size
 */
export function rangeResponse (range, size) {
  if (range === 'unsatisfiable') {
    return { status: 416, headers: { 'Content-Range': `bytes */${size}`, 'Content-Length': '0' }, start: 0, end: -1 }
  }
  const start = range ? range.start : 0
  const end = range ? range.end : size - 1
  /** @type {Record<string, string>} */
  const headers = { 'Accept-Ranges': 'bytes', 'Content-Length': String(Math.max(0, end - start + 1)) }
  if (range) headers['Content-Range'] = `bytes ${start}-${end}/${size}`
  return { status: range ? 206 : 200, headers, start, end }
}
