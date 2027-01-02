// Plays an Asset's video or recording while it arrives, instead of after the whole file is in the
// app's cache. The viewer's <video> or <audio> asks a loopback server for the file
// (http://127.0.0.1:<port>/a/<token>) with HTTP Range requests, as it does any web video: the first
// bytes play at once, a seek asks for that part only, and a piece still on another Device comes
// over the swarm when it's asked for (Hyperblobs reads only the blocks a range needs).
//
// The server binds 127.0.0.1, and each file is behind a random token the app gets for it
// (`add`) and gives back when the viewer closes (`end`). A token lasts TOKEN_TTL_MS at most and
// only MAX_TOKENS are kept, so a token left behind stops working by itself.
//
// `http` is bare-http1 on the phone (node:http in the tests); `randomToken` gives a hex string.

import { sendStream } from './send-stream.mjs'

export const PIECE_BYTES = 512 * 1024 // read and sent a piece at a time, so a seek or a close stops it soon
export const TOKEN_TTL_MS = 6 * 60 * 60 * 1000
export const MAX_TOKENS = 8

// A file with only read(): its bytes a piece at a time.
async function * pieces (file, start, end) {
  for (let at = start; at <= end;) {
    const buf = await file.read(at, Math.min(PIECE_BYTES, end - at + 1))
    // A piece that isn't anywhere: the file was removed, or no Device has it.
    if (!buf || !buf.length) throw new Error('This part of the file is not available')
    yield buf
    at += buf.length
  }
}

export function createAssetStreams ({ http, randomToken, now = () => Date.now(), host = '127.0.0.1' }) {
  const sites = new Map() // token -> (path) => file or null, for TV mode's own page (lib/tv.mjs)
  const files = new Map() // token -> { size, mime, stream(start, end) or read(start, length), at }
  let server = null
  let port = 0
  let starting = null

  function prune () {
    for (const [token, f] of files) if (now() - f.at > TOKEN_TTL_MS) files.delete(token)
    while (files.size > MAX_TOKENS) files.delete(files.keys().next().value)
  }

  async function listen () {
    if (server) return
    if (!starting) {
      starting = new Promise((resolve, reject) => {
        const s = http.createServer((req, res) => {
          handle(req, res).catch(() => {
            try { if (!res.headersSent) res.statusCode = 500; res.end() } catch {}
          })
        })
        s.on('error', reject)
        s.listen(0, host, () => {
          server = s
          port = s.address().port
          resolve()
        })
      }).finally(() => { starting = null })
    }
    await starting
  }

  async function handle (req, res) {
    const site = /^\/s\/([0-9a-f]{16,128})\/(.*)$/.exec(String(req.url || '').split('?')[0])
    const page = site && sites.get(site[1])?.(site[2] || 'index.html')
    if (page && (req.method === 'GET' || req.method === 'HEAD')) {
      await sendStream(req, res, page, { 'Cache-Control': 'no-store' })
      return
    }
    const token = /^\/a\/([0-9a-f]{16,128})$/.exec(String(req.url || '').split('?')[0])?.[1]
    const f = token && files.get(token)
    if (!f || (req.method !== 'GET' && req.method !== 'HEAD')) {
      res.statusCode = f ? 405 : 404
      res.setHeader('Content-Length', '0')
      res.end()
      return
    }
    await sendStream(req, res, { ...f, stream: f.stream || ((start, end) => pieces(f, start, end)) }, { 'Cache-Control': 'no-store' })
  }

  return {
    // A file to stream: { size, mime, read(start, length) -> bytes or null, stream?(start, end) ->
    // async iterable of chunks (end inclusive) }. -> its URL and token.
    async add (file) {
      await listen()
      const token = randomToken()
      files.set(token, { ...file, at: now() })
      prune()
      return { token, url: `http://${host}:${port}/a/${token}` }
    },
    // The app's own page, on the same origin as the films it plays. `read(path)` gives a file as
    // add() takes one. It stays until the app closes. -> its URL.
    async addSite (read) {
      await listen()
      const token = randomToken()
      sites.set(token, read)
      return `http://${host}:${port}/s/${token}/`
    },
    end (token) {
      files.delete(token)
    },
    get size () { return files.size },
    close () {
      files.clear()
      sites.clear()
      try { server?.close() } catch {}
      server = null
    }
  }
}
