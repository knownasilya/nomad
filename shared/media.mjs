// What TV mode (nomad://tv, ADR-0063) shows and remembers: a Space's Assets as movies, music and
// things to read, and where the user left each one. The phone can use this as it is (Bare-safe).
// Tests: tests/unit/media.test.js.
//
// Progress is the user's own, one Vault record per Asset, so it follows them across their Devices and
// nobody else in a shared Space sees it:
//   /.vault/media/<assetId>.json  { type: 'nomad/media-progress', id, kind: 'time' | 'read', at, of, updatedAt }
// `at` of `of` is seconds of a video or song, or the sentence of a text being read aloud.

export const PROGRESS_TYPE = 'nomad/media-progress'
export const PROGRESS_PREFIX = '/.vault/media/'

const ID_RE = /^[a-z0-9][a-z0-9_-]{3,80}$/i
export const progressPath = (id) => {
  if (!ID_RE.test(String(id))) throw new Error('Not something to remember')
  return `${PROGRESS_PREFIX}${id}.json`
}

const num = (v) => (Number.isFinite(Number(v)) ? Math.max(0, Number(v)) : 0)

export function makeProgress ({ id, kind, at, of }, now = new Date()) {
  progressPath(id)
  const total = num(of)
  return {
    type: PROGRESS_TYPE,
    id: String(id),
    kind: kind === 'read' ? 'read' : 'time',
    at: Math.round(Math.min(num(at), total || Infinity) * 10) / 10,
    of: Math.round(total * 10) / 10,
    updatedAt: now.toISOString()
  }
}

export const isProgress = (r) => !!r && r.type === PROGRESS_TYPE && typeof r.id === 'string' && ID_RE.test(r.id) &&
  Number.isFinite(r.at) && Number.isFinite(r.of)

// Watched or read to the end, or near enough: the credits, a last page.
export function isFinished (p) {
  if (!p || !p.of) return false
  if (p.kind === 'read') return p.at >= p.of - 1
  return p.at / p.of > 0.96 || (p.of > 1200 && p.of - p.at < 120)
}

// Far enough in to be worth going on with.
export function isStarted (p) {
  if (!p || !p.at || isFinished(p)) return false
  return p.kind === 'read' ? p.at >= 1 : p.at >= Math.min(30, (p.of || 0) * 0.05)
}

// Where to start: where the user left off, or the beginning once it's finished.
export const resumeAt = (p) => (isStarted(p) ? p.at : 0)

// "1 hr 20 min", "6 min", "45 sec".
export function duration (seconds) {
  const s = Math.round(num(seconds))
  if (s < 60) return `${s} sec`
  const m = Math.round(s / 60)
  if (m < 60) return `${m} min`
  return m % 60 ? `${Math.floor(m / 60)} hr ${m % 60} min` : `${m / 60} hr`
}

// "51 min left", "40% read".
export function progressText (p) {
  if (!p || !p.of) return ''
  if (isFinished(p)) return p.kind === 'read' ? 'Finished' : 'Watched'
  if (!isStarted(p)) return ''
  return p.kind === 'read' ? `${Math.max(1, Math.round((p.at / p.of) * 100))}% read` : `${duration(p.of - p.at)} left`
}

// Names
// =

// A file's name as a title: "The.Long.Ferry.2019.1080p.mkv" is "The Long Ferry". Only names written
// with dots or underscores for spaces are cut at the year or the quality; anything else was typed by
// a person and is kept.
export function titleOf (name) {
  const base = String(name || '').replace(/\.[a-z0-9]{1,5}$/i, '')
  if (!base) return String(name || '')
  if (/\s/.test(base) || !/[._]/.test(base)) return base.trim()
  const words = base.split(/[._]+/).filter(Boolean)
  const end = words.findIndex((w, i) => (/^\(?(19|20)\d\d\)?$/.test(w) && (i > 1 || (i === 1 && words.length > 2))) ||
    (i > 0 && /^(480p|576p|720p|1080p|2160p|4k|x26[45]|h26[45]|hevc|bluray|brrip|webrip|web-dl|hdtv|dvdrip)$/i.test(w)))
  return (end > 0 ? words.slice(0, end) : words).join(' ')
}

const natural = (a, b) => String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' })

// Kinds
// =

// Which shelf an Asset goes on: 'video', 'audio', 'read', or null for what TV mode doesn't open.
export function shelfOf (asset) {
  const k = asset && asset.kind
  if (k === 'video' || k === 'audio') return k
  return k === 'pdf' || k === 'book' || k === 'markdown' || (k === 'text' && !isSubtitles(asset)) ? 'read' : null
}

export const isSubtitles = (a) => /\.(srt|vtt)$/i.test((a && a.name) || '')

const folderOf = (a) => a.folder || ''

// The picture kept beside a film or a song: "Film.jpg" for "Film.mkv", and for a song its folder's
// "cover", "folder", "front" or "album". Only one that has a thumbnail to draw. -> the Asset or null
export function coverFileFor (item, assets) {
  const stem = (a) => String(a.name || '').replace(/\.[^.]+$/, '').toLowerCase()
  const near = assets.filter((a) => a.kind === 'image' && a.thumb && folderOf(a) === folderOf(item))
  return near.find((a) => stem(a) === stem(item)) ||
    (item.kind === 'audio' && item.folder && near.find((a) => /^(cover|folder|front|album)$/.test(stem(a)))) || null
}

// The subtitle files that belong to a video: beside it, named like it ("Film.srt", "Film.en.srt").
// -> [{ id, label }]
export function subtitlesFor (video, assets) {
  const stem = video.name.replace(/\.[^.]+$/, '').toLowerCase()
  const out = []
  for (const a of assets) {
    if (!isSubtitles(a) || folderOf(a) !== folderOf(video)) continue
    const name = a.name.replace(/\.[^.]+$/, '')
    if (!name.toLowerCase().startsWith(stem)) continue
    const rest = name.slice(stem.length)
    if (rest && !/^[._ -]/.test(rest)) continue
    out.push({ id: a.id, label: languageName(rest.replace(/^[._ -]+/, '')) })
  }
  return out.sort((a, b) => natural(a.label, b.label))
}

function languageName (tag) {
  if (!tag) return 'On'
  if (/^[a-z]{2,3}(-[a-z0-9]+)*$/i.test(tag)) {
    try {
      const name = new Intl.DisplayNames(['en'], { type: 'language' }).of(tag)
      if (name) return name
    } catch {}
  }
  return tag.replace(/[._]+/g, ' ')
}

// SubRip as WebVTT, which is all <track> reads.
export function toVtt (text) {
  const t = String(text || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  if (/^WEBVTT/.test(t)) return t
  return 'WEBVTT\n\n' + t.replace(/(\d{1,2}:\d{2}:\d{2}),(\d{1,3})/g, '$1.$2')
}

// What plays after this one: the next file of its kind in its folder, by name. A file in no folder
// has nothing after it, except a song, which goes on through the others in no folder.
export function nextAfter (asset, assets) {
  if (!folderOf(asset) && asset.kind !== 'audio') return null
  const list = assets.filter((a) => a.kind === asset.kind && folderOf(a) === folderOf(asset)).sort((a, b) => natural(a.name, b.name))
  const i = list.findIndex((a) => a.id === asset.id)
  return i >= 0 ? list[i + 1] || null : null
}

// The home screen
// =

// { hero, continue, video, audio, read } from a Space's Assets and the user's progress (a Map or an
// object by id). `hero` is the thing to go on with, else the newest video, else the newest of anything.
export function homeRows (assets, progress) {
  const of = (id) => (progress instanceof Map ? progress.get(id) : progress && progress[id]) || null
  const shelves = { video: [], audio: [], read: [] }
  for (const a of assets || []) {
    const shelf = shelfOf(a)
    if (shelf) shelves[shelf].push(a)
  }
  const going = [...shelves.video, ...shelves.audio, ...shelves.read]
    .filter((a) => isStarted(of(a.id)))
    .sort((a, b) => String(of(b.id).updatedAt).localeCompare(String(of(a.id).updatedAt)))
  const hero = going[0] || shelves.video[0] || shelves.read[0] || shelves.audio[0] || null
  return { hero, continue: going, ...shelves }
}

// Games and apps
// =

// A drive's index.json can say what it is for a TV: `"app": { "kind": "game", "players": 4, "input": "controller" }`.
// -> { kind: 'game' | 'app', players, input: 'remote' | 'controller' } or null.
const COVER = /^\/(?!.*\.\.)[^?#]{1,200}\.(svg|png|jpe?g|webp)$/i
export function driveApp (manifest) {
  const a = manifest && manifest.app
  if (!a || typeof a !== 'object' || (a.kind !== 'game' && a.kind !== 'app')) return null
  const players = Math.floor(Number(a.players))
  return {
    kind: a.kind,
    players: players >= 1 && players <= 16 ? players : 1,
    input: a.input === 'controller' ? 'controller' : 'remote',
    // Its picture on a shelf, a file in the drive.
    ...(COVER.test(a.cover) ? { cover: a.cover } : {})
  }
}

export const playersText = (app) => (app.players > 1 ? `1 to ${app.players} players` : '1 player')

// What the user says
// =

const WORDS = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, fifteen: 15, twenty: 20, thirty: 30, forty: 40, 'forty-five': 45, fifty: 50, sixty: 60 }
const fold = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()

// How far, in seconds: "30 seconds", "two minutes", "a minute and a half" is not worth the trouble.
function amount (s) {
  const m = /(\d+|[a-z-]+)\s*(seconds?|secs?|minutes?|mins?|hours?)/.exec(s)
  if (!m) return null
  const n = /^\d+$/.test(m[1]) ? Number(m[1]) : WORDS[m[1]]
  if (!n) return null
  return n * (/^h/.test(m[2]) ? 3600 : /^m/.test(m[2]) ? 60 : 1)
}

// A few words said to TV mode as a command:
//   { do: 'pause' | 'play' | 'home' | 'back' | 'next' }, { do: 'skip', by: seconds },
//   { do: 'go', to: tab }, { do: 'open', words }  (play / read / open something by name),
//   { do: 'search', words }, with `loose` when nothing said what to do with the words.
// `watching`: something is playing or being read, so "stop", "go on" and "back" are about it.
export function spokenCommand (said, { watching = false } = {}) {
  const s = fold(said).replace(/[.,!?¿¡;:"“”]+/g, ' ').replace(/\s+/g, ' ').trim()
    .replace(/^(hey |ok |okay )?(nomad )?(please |can you |could you )?/, '').replace(/ please$/, '')
  if (!s) return null
  if (watching) {
    if (/^(pause|stop|wait|hold on)( it| that| the (film|movie|video|music|song|reading))?$/.test(s)) return { do: 'pause' }
    if (/^(play|resume|continue|go on|keep going|keep reading|start|unpause)$/.test(s)) return { do: 'play' }
    if (/^(next|skip)( (one|song|track|episode|video))?$/.test(s)) return { do: 'next' }
    const by = amount(s)
    if (/^(go |skip |jump |move )?(back|rewind)/.test(s) || /^rewind/.test(s)) {
      if (by) return { do: 'skip', by: -by }
      if (/^(go |skip |jump )?back (a bit|a little)$|^rewind$/.test(s)) return { do: 'skip', by: -10 }
    }
    if (/^(go |skip |jump |move |fast )?(forward|ahead)/.test(s) || (/^skip /.test(s) && by)) return { do: 'skip', by: by || 30 }
    if (/^start over$|^from the (start|beginning)$/.test(s)) return { do: 'skip', by: -Infinity }
  }
  if (/^(go )?(back|home|go home|go to home)$/.test(s)) return { do: /home/.test(s) ? 'home' : 'back' }
  const go = /^(?:go to|show(?: me)?|open)(?: my| the)? (.+)$/.exec(s) || [null, s]
  const tab = { movies: 'video', films: 'video', videos: 'video', 'movies and videos': 'video', music: 'audio', songs: 'audio', books: 'read', documents: 'read', notes: 'read', reading: 'read', games: 'apps', apps: 'apps', 'games and apps': 'apps', home: 'home' }[go[1]]
  if (tab) return tab === 'home' ? { do: 'home' } : { do: 'go', to: tab }
  const find = /^(?:search|look|find)(?: for)? (.+)$/.exec(s)
  if (find) return { do: 'search', words: find[1] }
  const open = /^(?:play|watch|read|open|resume|continue|start|listen to|put on|(?:rid|red|reed)(?= me ))(?: me| to me)?(?: the (?:film|movie|video|song|book|document|pdf|note|game|app))? (.+?)(?: to me| aloud| out loud)?$/.exec(s)
  if (open) return { do: 'open', words: open[1] }
  return { do: 'search', words: s, loose: true }
}

// The things whose title has the words, best first. The recognizer hears words, not spelling, so a
// title also matches when most of its words were said, or said nearly (one letter out in a long word).
export function matchSpoken (words, things) {
  const skip = new Set(['the', 'a', 'an', 'my', 'of', 'and'])
  const split = (s) => fold(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean)
  const want = split(words).filter((w) => !skip.has(w))
  if (!want.length) return []
  const scored = []
  for (const t of things) {
    const have = split(t.title)
    const hits = want.filter((w) => have.some((h) => h === w || (w.length > 2 && h.startsWith(w)) || (w.length > 3 && alike(w, h)))).length
    if (!hits || hits / want.length < 0.6) continue
    const key = have.filter((w) => !skip.has(w)).length || 1
    scored.push({ t, score: hits / want.length + 0.5 * Math.min(1, hits / key) })
  }
  return scored.sort((a, b) => b.score - a.score).map((x) => x.t)
}

// The thing whose whole name is in what was said, whatever came before it ("rid me a small kitchen
// garden", heard for "read me…"). A one-word name has to be all that was said.
export function namedIn (words, things) {
  const split = (s) => fold(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean)
  const said = split(words)
  let best = null
  let most = 0
  for (const t of things) {
    const name = split(t.title)
    if (!name.length || (name.length === 1 && said.length > 1) || name.length <= most) continue
    if (name.every((w) => said.some((h) => h === w || (w.length > 3 && alike(h, w))))) {
      best = t
      most = name.length
    }
  }
  return best
}

// Two words a recognizer takes for each other: a letter apart, or the same consonants ("fairy", "ferry").
const alike = (a, b) => nearly(a, b) || (sound(a).length > 1 && sound(a) === sound(b))
const sound = (w) => w.replace(/ph/g, 'f').replace(/c(?=[eiy])|z/g, 's').replace(/[cq]/g, 'k').replace(/ght/g, 't')
  .replace(/(?!^)[aeiouyhw]/g, '').replace(/(.)\1+/g, '$1')

// One letter added, missing or different.
function nearly (a, b) {
  if (Math.abs(a.length - b.length) > 1) return false
  let i = 0
  while (i < a.length && a[i] === b[i]) i++
  let j = 0
  while (j < a.length - i && j < b.length - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++
  return Math.max(a.length, b.length) - i - j <= 1
}
