import b4a from 'b4a'

// A File a drive page writes with nomad.fs (ADR-0018). It can't cross the bridge as one message, so
// the page sends it in pieces (NOMAD_SHIM in mobile/lib/types.ts), kept in a temporary file in the
// app's own folder, and the last step streams that into the drive. Mirrors desktop's
// app/bg/lib/staged-uploads.ts. `fs` is bare-fs (node's in the tests).

export const MAX_PIECE_BYTES = 1024 * 1024
const IDLE_MS = 10 * 60 * 1000
const MAX_OPEN = 32

export function createPageUploads ({ fs, dir }) {
  const uploads = new Map() // id -> { url, file, fd, got, size, at }
  let seq = 0

  // Anything there is left from an earlier run.
  function prepare () {
    if (seq) return
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch {}
    fs.mkdirSync(dir, { recursive: true })
  }

  function drop (id) {
    const u = uploads.get(id)
    if (!u) return
    uploads.delete(id)
    try { fs.closeSync(u.fd) } catch {}
    try { fs.unlinkSync(u.file) } catch {}
  }

  // A page that went away mid-upload never says so.
  function sweep () {
    for (const [id, u] of uploads) if (!u.busy && Date.now() - u.at > IDLE_MS) drop(id)
  }

  function get (url, id) {
    const u = uploads.get(id)
    if (!u || u.busy || u.url !== url) throw new Error('That upload was stopped. Add the file again.')
    u.at = Date.now()
    return u
  }

  return {
    begin (url, size, opts = {}) {
      if (!Number.isSafeInteger(size) || size < 0) throw new Error('A file needs its size')
      sweep()
      if (uploads.size >= MAX_OPEN) throw new Error('Too many files are being added at once')
      prepare()
      const id = `${++seq}-${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`
      const file = `${dir}/${seq}`
      uploads.set(id, { url, file, fd: fs.openSync(file, 'w'), got: 0, size, opts, at: Date.now(), busy: false })
      return id
    },

    piece (url, id, start, base64) {
      const u = get(url, id)
      const buf = b4a.from(String(base64 || ''), 'base64')
      if (Number(start) !== u.got) throw new Error('A piece of the file went missing. Add it again.')
      if (buf.length > MAX_PIECE_BYTES || u.got + buf.length > u.size) {
        drop(id)
        throw new Error('That file changed while it was being added')
      }
      let at = 0
      while (at < buf.length) at += fs.writeSync(u.fd, buf, at, buf.length - at, u.got + at)
      u.got += buf.length
      return u.got
    },

    // Hand the whole file to `use` ({ chunks, size, opts }), then delete it, however that goes.
    async finish (url, id, use) {
      const u = get(url, id)
      u.busy = true
      try {
        if (u.got !== u.size) throw new Error('Part of the file didn’t arrive. Add it again.')
        return await use({ chunks: fs.createReadStream(u.file), size: u.size, opts: u.opts })
      } finally {
        drop(id)
      }
    },

    abort (url, id) {
      if (uploads.get(id)?.url === url && !uploads.get(id).busy) drop(id)
      return true
    }
  }
}
