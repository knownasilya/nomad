// What a song says about itself: its title, artist, album and cover, from the tags in the file. ID3
// (MP3, and AAC or WAV with one in front), MP4 atoms (M4A), FLAC, and Ogg (Vorbis, Opus).
//
// Reads only the parts it needs through `read(start, length)`, which gives up to that many bytes, so a
// song on another Device isn't fetched whole for its cover. Runs in pages and on the phone's Bare
// worklet: no TextDecoder. A file's tags are whatever its maker wrote, so every size in them is checked
// against what is really there, and the cover is only ever drawn as a picture.
//
// Tests: tests/unit/media-tags.test.js.

const MAX_TAG = 16 * 1024 * 1024 // tags with a cover are at most a few MB
const MAX_TEXT = 300

/**
 * @param {(start: number, length: number) => Promise<Uint8Array>} read
 * @returns {Promise<{ title: string, artist: string, album: string, picture: { mime: string, data: Uint8Array } | null }>}
 */
export async function readTags (read) {
  const out = { title: '', artist: '', album: '', picture: null }
  try {
    const head = await read(0, 12)
    if (ascii(head, 0, 3) === 'ID3') {
      await id3(read, head, out)
      // A FLAC with an ID3 tag in front of it still has its own.
      const after = 10 + synchsafe(head, 6)
      if (!out.picture && ascii(await read(after, 4), 0, 4) === 'fLaC') await flac(read, after, out)
    } else if (ascii(head, 0, 4) === 'fLaC') await flac(read, 0, out)
    else if (ascii(head, 4, 4) === 'ftyp') await mp4(read, out)
    else if (ascii(head, 0, 4) === 'OggS') await ogg(read, out)
  } catch {} // cut short or odd: what was read so far
  // oxlint-disable-next-line no-control-regex
  for (const k of ['title', 'artist', 'album']) out[k] = out[k].replace(/[\0-\x1f]+/g, ' ').trim().slice(0, MAX_TEXT)
  return out
}

/** The MIME type of a picture, from its bytes, or '' for what isn't one the app draws. */
export function pictureType (b) {
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg'
  if (b[0] === 0x89 && ascii(b, 1, 3) === 'PNG') return 'image/png'
  if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP') return 'image/webp'
  if (ascii(b, 0, 4) === 'GIF8') return 'image/gif'
  return ''
}

const u32 = (b, i) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0
const u24 = (b, i) => (b[i] << 16) | (b[i + 1] << 8) | b[i + 2]
const le32 = (b, i) => ((b[i + 3] << 24) | (b[i + 2] << 16) | (b[i + 1] << 8) | b[i]) >>> 0
const synchsafe = (b, i) => ((b[i] & 127) << 21) | ((b[i + 1] & 127) << 14) | ((b[i + 2] & 127) << 7) | (b[i + 3] & 127)
function ascii (b, at, n) {
  let s = ''
  for (let i = at; i < at + n && i < b.length; i++) s += String.fromCharCode(b[i])
  return s
}

function utf8 (b) {
  let s = ''
  for (let i = 0; i < b.length;) {
    const c = b[i++]
    const more = c < 0x80 ? 0 : c >= 0xf0 ? 3 : c >= 0xe0 ? 2 : c >= 0xc0 ? 1 : -1
    if (more < 0 || i + more > b.length) { s += '\ufffd'; continue }
    let p = more === 0 ? c : c & (0x3f >> more)
    for (let k = 0; k < more; k++) p = (p << 6) | (b[i++] & 0x3f)
    s += p > 0x10ffff ? '\ufffd' : String.fromCodePoint(p)
  }
  return s
}

function utf16 (b, big) {
  let i = 0
  if (b[0] === 0xff && b[1] === 0xfe) { big = false; i = 2 } else if (b[0] === 0xfe && b[1] === 0xff) { big = true; i = 2 }
  let s = ''
  for (; i + 1 < b.length; i += 2) s += String.fromCharCode(big ? (b[i] << 8) | b[i + 1] : (b[i + 1] << 8) | b[i])
  return s
}

// The front cover (type 3) wins over any other picture.
function offer (out, data, front) {
  const mime = pictureType(data)
  if (mime && (!out.picture || (front && !out.front))) {
    out.picture = { mime, data }
    Object.defineProperty(out, 'front', { value: front, writable: true, configurable: true, enumerable: false })
  }
}

// ID3v2
// =

async function id3 (read, head, out) {
  const ver = head[3]
  const size = synchsafe(head, 6)
  if (ver < 2 || ver > 4 || size > MAX_TAG) return
  let b = await read(10, size)
  if (ver < 4 && head[5] & 0x80) b = deunsync(b)
  let i = 0
  if (head[5] & 0x40 && ver > 2) i = ver === 4 ? synchsafe(b, 0) : 4 + u32(b, 0)
  const idLen = ver === 2 ? 3 : 4
  const headLen = ver === 2 ? 6 : 10
  while (i + headLen < b.length && b[i]) {
    const id = ascii(b, i, idLen)
    const n = ver === 2 ? u24(b, i + 3) : ver === 4 ? synchsafe(b, i + 4) : u32(b, i + 4)
    const flags = ver === 2 ? 0 : b[i + 9]
    i += headLen
    if (!n || i + n > b.length) break
    let f = b.subarray(i, i + n)
    i += n
    if (ver === 4) {
      if (flags & 0x0c) continue // compressed or encrypted
      if (flags & 0x01) f = f.subarray(4)
      if (flags & 0x02) f = deunsync(f)
    } else if (flags & 0xc0) continue
    if (id === 'TIT2' || id === 'TT2') out.title = id3Text(f)
    else if (id === 'TPE1' || id === 'TP1') out.artist = id3Text(f)
    else if (id === 'TALB' || id === 'TAL') out.album = id3Text(f)
    else if (id === 'APIC' || id === 'PIC') {
      let at = 1
      if (ver === 2) at += 3
      else { while (at < f.length && f[at]) at++; at++ }
      const kind = f[at++]
      const wide = f[0] === 1 || f[0] === 2
      if (wide) { while (at + 1 < f.length && (f[at] || f[at + 1])) at += 2; at += 2 } else { while (at < f.length && f[at]) at++; at++ }
      offer(out, f.subarray(at), kind === 3)
    }
  }
}

function id3Text (f) {
  const b = f.subarray(1)
  const s = f[0] === 1 || f[0] === 2 ? utf16(b, f[0] === 2) : f[0] === 3 ? utf8(b) : ascii(b, 0, b.length)
  // oxlint-disable-next-line no-control-regex
  return s.replace(/\0+$/, '').split('\0')[0] // v2.4 may list several: the first
}

function deunsync (b) {
  const out = new Uint8Array(b.length)
  let n = 0
  for (let i = 0; i < b.length; i++) {
    out[n++] = b[i]
    if (b[i] === 0xff && b[i + 1] === 0) i++
  }
  return out.subarray(0, n)
}

// FLAC and Vorbis comments
// =

async function flac (read, start, out) {
  let at = start + 4
  for (let n = 0; n < 64; n++) {
    const h = await read(at, 4)
    if (h.length < 4) return
    const len = u24(h, 1)
    const type = h[0] & 127
    if (type === 4 || type === 6) {
      const b = await read(at + 4, len)
      if (type === 4) comments(b, 0, out)
      else flacPicture(b, out)
    }
    if (h[0] & 128) return
    at += 4 + len
  }
}

function flacPicture (b, out) {
  const kind = u32(b, 0)
  let i = 8 + u32(b, 4)
  i += 4 + u32(b, i) + 16
  const n = u32(b, i)
  if (i + 4 + n <= b.length) offer(out, b.subarray(i + 4, i + 4 + n), kind === 3)
}

function comments (b, i, out) {
  i += 4 + le32(b, i)
  const count = le32(b, i)
  i += 4
  for (let k = 0; k < count && i + 4 <= b.length; k++) {
    const n = le32(b, i)
    i += 4
    if (i + n > b.length) return
    const line = b.subarray(i, i + n)
    i += n
    const eq = line.indexOf(61)
    const name = ascii(line, 0, Math.max(0, Math.min(eq, 30))).toUpperCase()
    const value = line.subarray(eq + 1)
    if (name === 'TITLE') out.title ||= utf8(value)
    else if (name === 'ARTIST') out.artist ||= utf8(value)
    else if (name === 'ALBUM') out.album ||= utf8(value)
    else if (name === 'METADATA_BLOCK_PICTURE') flacPicture(base64(value), out)
  }
}

function base64 (b) {
  const out = new Uint8Array(Math.floor((b.length * 3) / 4))
  let n = 0
  let bits = 0
  let have = 0
  for (const c of b) {
    const v = c >= 65 && c <= 90 ? c - 65 : c >= 97 && c <= 122 ? c - 71 : c >= 48 && c <= 57 ? c + 4 : c === 43 ? 62 : c === 47 ? 63 : -1
    if (v < 0) continue
    bits = ((bits << 6) | v) & 0xffffff
    have += 6
    if (have >= 8) { have -= 8; out[n++] = (bits >> have) & 255 }
  }
  return out.subarray(0, n)
}

// Ogg: the second packet of the first stream holds the comments. It may run over many pages.
async function ogg (read, out) {
  const parts = []
  let total = 0
  let packet = 0
  let at = 0
  while (total < MAX_TAG) {
    const h = await read(at, 27)
    if (h.length < 27 || ascii(h, 0, 4) !== 'OggS') return
    const lacing = await read(at + 27, h[26])
    let body = at + 27 + h[26]
    let run = 0
    for (let k = 0; k < lacing.length; k++) {
      run += lacing[k]
      const ends = lacing[k] < 255
      if (!ends && k < lacing.length - 1) continue
      if (packet === 1) { parts.push(await read(body, run)); total += run }
      body += run
      run = 0
      if (!ends) continue
      if (packet === 1) return oggComments(join(parts, total), out)
      packet++
    }
    at = body
  }
}

function oggComments (b, out) {
  if (ascii(b, 0, 8) === 'OpusTags') comments(b, 8, out)
  else if (ascii(b, 1, 6) === 'vorbis') comments(b, 7, out)
}

function join (parts, total) {
  const b = new Uint8Array(total)
  let n = 0
  for (const p of parts) { b.set(p, n); n += p.length }
  return b
}

// MP4
// =

async function mp4 (read, out) {
  const ilst = await atomIn(read, 0, Infinity, ['moov', 'udta', 'meta', 'ilst'])
  if (!ilst) return
  let at = ilst.start
  while (at + 8 < ilst.end) {
    const a = await atomAt(read, at, ilst.end)
    if (!a) return
    const key = { '\xa9nam': 'title', '\xa9ART': 'artist', '\xa9alb': 'album', covr: 'picture' }[a.name]
    if (key && a.end - a.start <= MAX_TAG) {
      const data = await atomAt(read, a.start, a.end) // 'data': 4 bytes type, 4 locale
      if (data && data.name === 'data') {
        const v = await read(data.start + 8, data.end - data.start - 8)
        if (key === 'picture') offer(out, v, true)
        else out[key] = utf8(v)
      }
    }
    at = a.end
  }
}

async function atomIn (read, start, end, names) {
  const name = names[0]
  const rest = names.slice(1)
  for (let n = 0; n < 200 && start + 8 <= end; n++) {
    const a = await atomAt(read, start, end)
    if (!a) return null
    // 'meta' has 4 bytes of version before what's in it.
    if (a.name === name) return rest.length ? atomIn(read, a.start + (name === 'meta' ? 4 : 0), a.end, rest) : a
    start = a.end
  }
  return null
}

async function atomAt (read, at, end) {
  const h = await read(at, 16)
  if (h.length < 8) return null
  let size = u32(h, 0)
  let head = 8
  if (size === 1 && h.length === 16) { size = u32(h, 8) * 2 ** 32 + u32(h, 12); head = 16 }
  if (size === 0) size = end - at // to the end of what holds it
  if (size < head || at + size > end) return null
  return { name: ascii(h, 4, 4), start: at + head, end: at + size }
}
