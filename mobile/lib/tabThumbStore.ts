import AsyncStorage from '@react-native-async-storage/async-storage'
import { File, Directory, Paths } from 'expo-file-system'
import type { TabThumb } from './tabSwitcher'
import { THUMB_INDEX_KEY, THUMB_DIR, parseThumbIndex, thumbFileName, withThumb, keepThumbs, strayFiles, validTabId, type ThumbIndex } from './tabThumbs'

// The tab grid's thumbnails on disk (rules in lib/tabThumbs.ts). Each is a JPEG in the app's cache,
// so Android may clear them when space runs low; a tab then shows its placeholder until it is on
// screen again. Every change runs in turn, after the kept index is read.

let index: ThumbIndex = {}
let queue: Promise<unknown> = Promise.resolve()
let loaded: Promise<void> | null = null

function dir (): Directory {
  const d = new Directory(Paths.cache, THUMB_DIR)
  if (!d.exists) d.create({ intermediates: true, idempotent: true })
  return d
}

function remove (files: string[]) {
  if (!files.length) return
  const d = dir()
  for (const name of files) {
    try { const f = new File(d, name); if (f.exists) f.delete() } catch {}
  }
}

function writeIndex () {
  return AsyncStorage.setItem(THUMB_INDEX_KEY, JSON.stringify(index)).catch(() => {})
}

function run<T> (fn: () => Promise<T> | T): Promise<T> {
  const next = queue.then(ensureLoaded).then(fn)
  queue = next.catch(() => {})
  return next
}

function thumbOf (d: Directory, id: string): TabThumb | null {
  const entry = index[id]
  if (!entry) return null
  const f = new File(d, entry.file)
  return f.exists ? { uri: f.uri, aspect: entry.aspect } : null
}

// Read the kept index once. Entries whose file is gone are forgotten, and files no entry names are
// deleted.
function ensureLoaded (): Promise<void> {
  if (!loaded) {
    loaded = AsyncStorage.getItem(THUMB_INDEX_KEY).then((raw) => {
      index = parseThumbIndex(raw)
      const d = dir()
      let missing = false
      for (const id of Object.keys(index)) {
        if (!new File(d, index[id].file).exists) { delete index[id]; missing = true }
      }
      const names = d.list().filter((x) => x instanceof File).map((f) => f.name)
      remove(strayFiles(index, names))
      if (missing) return writeIndex()
    }).catch((err) => { console.warn('could not read the tab thumbnails', err) })
  }
  return loaded
}

// The kept thumbnails, by tab id.
export function loadThumbs (): Promise<Record<string, TabThumb>> {
  return run(() => {
    const d = dir()
    const out: Record<string, TabThumb> = {}
    for (const id of Object.keys(index)) {
      const th = thumbOf(d, id)
      if (th) out[id] = th
    }
    return out
  })
}

// Keep a capture (a file react-native-view-shot wrote) as tab `id`'s thumbnail, in place of its last.
export function putThumb (id: string, tmpUri: string, aspect: number): Promise<TabThumb | null> {
  return run(async () => {
    const tmp = new File(tmpUri)
    if (!validTabId(id)) { try { tmp.delete() } catch {} return null }
    const at = Date.now()
    const d = dir()
    const dest = new File(d, thumbFileName(id, at))
    try {
      if (dest.exists) dest.delete()
      tmp.move(dest)
    } catch (err) {
      try { tmp.delete() } catch {}
      throw err
    }
    const next = withThumb(index, id, { file: dest.name, aspect, at })
    index = next.index
    remove(next.drop)
    await writeIndex()
    return { uri: dest.uri, aspect }
  })
}

// A capture that won't be kept (another tab came on screen while it was taken).
export function discardCapture (tmpUri: string) {
  try { const f = new File(tmpUri); if (f.exists) f.delete() } catch {}
}

// Forget the thumbnails of every tab not in `ids`. Returns the tab ids whose thumbnails went.
export function keepOnly (ids: Iterable<string>): Promise<string[]> {
  const keep = [...ids]
  return run(async () => {
    const next = keepThumbs(index, keep)
    if (!next.gone.length) return []
    index = next.index
    remove(next.drop)
    await writeIndex()
    return next.gone
  })
}
