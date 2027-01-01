import { parseRange, rangeResponse } from '../../../shared/byte-range.mjs'

// Answering a loopback request with part of a file as it streams (ADR-0018), for the drive gateway
// (http-gateway.mjs) and the Assets stream (asset-stream.mjs). Works on bare-http1 and node:http.

// Wait until `res` takes `buf` (or is gone). -> false once the reader has hung up.
export function send (res, buf) {
  return new Promise((resolve) => {
    if (res.destroyed) return resolve(false)
    const done = (ok) => { res.off?.('drain', onDrain); res.off?.('close', onClose); resolve(ok) }
    const onDrain = () => done(true)
    const onClose = () => done(false)
    if (res.write(buf)) return resolve(!res.destroyed)
    res.on('drain', onDrain)
    res.on('close', onClose)
  })
}

// Send `file` ({ size, mime, stream(start, end) -> chunks, end inclusive }) for `req`, honoring one
// Range. The chunks are destroyed when the WebView hangs up (a seek, a closed tab), which stops
// their download. `headers` are added to the answer.
export async function sendStream (req, res, { size, mime, stream }, headers = {}) {
  const range = rangeResponse(parseRange(req.headers?.range, size), size)
  res.statusCode = range.status
  for (const [k, v] of Object.entries({ 'Content-Type': mime || 'application/octet-stream', ...range.headers, ...headers })) res.setHeader(k, v)
  if (range.status === 416 || req.method === 'HEAD' || size === 0) { res.end(); return }

  let body = null
  let gone = false
  const hangUp = () => { gone = true; body?.destroy?.() }
  res.on('close', hangUp)
  try {
    body = await stream(range.start, range.end)
    if (gone) { body?.destroy?.(); return }
    if (!body) throw new Error('No such file')
    for await (const chunk of body) {
      if (gone || !(await send(res, chunk))) return
    }
    res.end()
  } catch {
    // A block no Device has (or the file went): stop here, and the player says it can't go on.
    if (!gone) res.destroy()
  } finally {
    res.off?.('close', hangUp)
  }
}
