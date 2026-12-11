// The tab grid's thumbnails (app/tabs.tsx) are kept on this phone, so a tab shows its last look
// after the app restarts, and in a Space you come back to, without loading its page. Each one is a
// small JPEG in the app's cache (lib/tabThumbStore.ts), named by its tab's id and the time it was
// taken; this index, in AsyncStorage, says which file is whose. These are the rules: what a kept
// index may hold, what a new capture replaces, and what goes when its tab does.

export const THUMB_INDEX_KEY = 'hb:tab-thumbs'
export const THUMB_DIR = 'tab-thumbs' // under the app's cache directory
export const THUMB_WIDTH = 360 // pixels; a grid card is about half a phone wide
export const MAX_THUMBS = 200 // the newest are kept, whatever their tabs
// A tab on screen is taken again this long after its page settles, and no more often than this.
export const SETTLE_MS = 1500
export const MIN_GAP_MS = 4000

export interface ThumbEntry {
  file: string // a file name in THUMB_DIR
  aspect: number // width / height
  at: number // when it was taken (ms)
}

export type ThumbIndex = Record<string, ThumbEntry>

// What a tab id or a thumbnail's file name may be: a name with no path in it.
const ID_RE = /^[\w-]{1,64}$/
const FILE_RE = /^[\w-]{1,96}\.jpg$/

export function validTabId (id: unknown): id is string {
  return typeof id === 'string' && ID_RE.test(id)
}

// The file for a capture of tab `id` taken at `at`. A new capture gets a new name, so an image
// already drawn from the old one (Android caches images by URI) never shows the old picture.
export function thumbFileName (id: string, at: number): string {
  return `${id}-${Math.max(0, Math.floor(at)).toString(36)}.jpg`
}

function validEntry (v: any): v is ThumbEntry {
  return !!v && typeof v === 'object' &&
    typeof v.file === 'string' && FILE_RE.test(v.file) &&
    typeof v.aspect === 'number' && Number.isFinite(v.aspect) && v.aspect >= 0.1 && v.aspect <= 10 &&
    typeof v.at === 'number' && Number.isFinite(v.at)
}

// The kept index, checked: an entry that isn't a tab id and a plain file name in the folder is left out.
export function parseThumbIndex (raw: string | null | undefined): ThumbIndex {
  let v: any
  try { v = raw ? JSON.parse(raw) : null } catch { return {} }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {}
  const out: ThumbIndex = {}
  for (const [id, entry] of Object.entries<any>(v)) {
    if (validTabId(id) && validEntry(entry)) out[id] = { file: entry.file, aspect: entry.aspect, at: entry.at }
  }
  return newest(out, MAX_THUMBS).index
}

// Keep the `max` newest entries; `drop` is the files of the rest.
function newest (index: ThumbIndex, max: number): { index: ThumbIndex; drop: string[] } {
  const ids = Object.keys(index)
  if (ids.length <= max) return { index, drop: [] }
  ids.sort((a, b) => index[b].at - index[a].at)
  const out: ThumbIndex = {}
  for (const id of ids.slice(0, max)) out[id] = index[id]
  return { index: out, drop: ids.slice(max).map((id) => index[id].file) }
}

// A new capture for tab `id`. `drop` is the files it replaces, and any pushed out by MAX_THUMBS.
export function withThumb (index: ThumbIndex, id: string, entry: ThumbEntry, max = MAX_THUMBS): { index: ThumbIndex; drop: string[] } {
  const old = index[id]
  const next = newest({ ...index, [id]: entry }, max)
  if (old && old.file !== entry.file) next.drop.unshift(old.file)
  return next
}

// Only the thumbnails of tabs that are still there: open in any Space, or closed so recently that
// the tab grid's Undo can bring them back. `drop` is the files of the rest, `gone` their tab ids.
export function keepThumbs (index: ThumbIndex, keep: Iterable<string>): { index: ThumbIndex; drop: string[]; gone: string[] } {
  const wanted = new Set(keep)
  const out: ThumbIndex = {}
  const drop: string[] = []
  const gone: string[] = []
  for (const [id, entry] of Object.entries(index)) {
    if (wanted.has(id)) out[id] = entry
    else { drop.push(entry.file); gone.push(id) }
  }
  return { index: gone.length ? out : index, drop, gone }
}

// Files in the folder that no entry names: left by a capture the app closed during, or by an index
// that couldn't be written. Only our own kind of file is ever listed.
export function strayFiles (index: ThumbIndex, files: string[]): string[] {
  const named = new Set(Object.values(index).map((e) => e.file))
  return files.filter((f) => FILE_RE.test(f) && !named.has(f))
}
