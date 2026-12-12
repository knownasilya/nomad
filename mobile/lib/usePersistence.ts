import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { cleanFolder } from './bookmarkFolders'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { normalizeUrl, type DriveType } from './hyperUrl'
import { withoutUrls } from './recents'
import type { Backend } from './useBackend'

export interface SavedSite {
  url: string
  title: string
  ts: number
  folder?: string // a bookmark's folder path, "Work/Docs" (lib/bookmarkFolders.ts)
}

export interface SavedDrive {
  url: string // hyper://<key>/
  name: string
  type: DriveType
  ns?: string // set for drives we created (writable)
  ts: number
  // Swiped out of the recent-sites card. It stays in My Library; opening it again brings it back
  // (rememberDrive writes a new record without this).
  hiddenFromRecents?: boolean
}

const BOOKMARKS_KEY = 'hb:bookmarks'
const PINS_KEY = 'hb:pins'
const HISTORY_KEY = 'hb:history'
const DRIVES_KEY = 'hb:drives'
const HISTORY_LIMIT = 200

const driveKey = (url: string) => (url.replace('hyper://', '').split('/')[0] || '').toLowerCase()

// Bookmark records from the drive ({href,title,createdAt,folder?}) -> SavedSite ({url,title,ts,folder}).
const fromDriveBookmarks = (bms: Array<{ href: string; title: string; createdAt?: string; folder?: string }>): SavedSite[] =>
  bms.map((b) => ({ url: b.href, title: b.title || b.href, ts: b.createdAt ? Date.parse(b.createdAt) : 0, folder: cleanFolder(b.folder) }))

// A failed write to a synced space (e.g. it is read-only on this phone) is reported here.
type OnError = (message: string) => void

// Bookmarks, pinned shortcuts, browsing history, and the library of known drives (each with its
// drive type, which is fixed when the drive is created). Persisted to
// AsyncStorage; state is held in memory for reactive rendering.
//
// Pass a `spaceId` to scope everything to a Space (keys become e.g. `hb:bookmarks:<id>`); omit it
// for the legacy global behaviour. Switching spaceId reloads that space's data.
export function usePersistence (
  spaceId?: string,
  opts?: { backend?: Backend; rootDriveKey?: string; ns?: string; onError?: OnError }
) {
  const [bookmarks, setBookmarks] = useState<SavedSite[]>([])
  // Pinned shortcuts for the home page. In a synced space these are the hrefs in the Root Drive's
  // /nomad/pins.json (shared with desktop's new tab page); `pins` below adds their titles.
  const [pinHrefs, setPinHrefs] = useState<string[]>([])
  const [localPins, setLocalPins] = useState<SavedSite[]>([])
  const [history, setHistory] = useState<SavedSite[]>([])
  const [drives, setDrives] = useState<SavedDrive[]>([])

  const keys = useMemo(() => {
    const suffix = spaceId ? `:${spaceId}` : ''
    return { bookmarks: BOOKMARKS_KEY + suffix, pins: PINS_KEY + suffix, history: HISTORY_KEY + suffix, drives: DRIVES_KEY + suffix }
  }, [spaceId])
  const keysRef = useRef(keys)
  keysRef.current = keys
  const optsRef = useRef(opts)
  optsRef.current = opts
  const bookmarksRef = useRef(bookmarks)
  bookmarksRef.current = bookmarks
  const pinHrefsRef = useRef(pinHrefs)
  pinHrefsRef.current = pinHrefs
  // When the space has a Root Drive, bookmarks live there (synced); otherwise they're local.
  const rootDriveKey = opts?.rootDriveKey
  const ns = opts?.ns

  // Apply a bookmarks reply from the backend (it always carries the pins too).
  const applyDriveReply = useCallback((res: { ok: boolean; bookmarks: Array<{ href: string; title: string; createdAt?: string }>; pins?: string[]; message?: string }) => {
    if (!res.ok) {
      if (res.message) optsRef.current?.onError?.(res.message)
      return
    }
    setBookmarks(fromDriveBookmarks(res.bookmarks))
    setPinHrefs(res.pins || [])
  }, [])

  // Re-read bookmarks and pins from the Root Drive — they change on other devices too.
  const refreshSynced = useCallback(() => {
    const o = optsRef.current
    if (!o?.rootDriveKey || !o.backend) return
    o.backend.bookmarksList(o.rootDriveKey, o.ns).then((res) => { if (res.ok) applyDriveReply(res) }).catch(() => {})
  }, [applyDriveReply])

  useEffect(() => {
    // Reset so the previous space's data doesn't linger while the new space loads.
    setBookmarks([])
    setPinHrefs([])
    setLocalPins([])
    setHistory([])
    setDrives([])
    // History + the local drive list are always device-local (history isn't synced in nomad).
    AsyncStorage.multiGet([keys.history, keys.drives]).then((pairs) => {
      for (const [key, value] of pairs) {
        if (!value) continue
        try {
          const parsed = JSON.parse(value)
          if (key === keys.history) setHistory(parsed)
          else if (key === keys.drives) setDrives(parsed)
        } catch {}
      }
    })
    // Bookmarks and pins: from the Root Drive when available (synced), else local.
    if (rootDriveKey && optsRef.current?.backend) {
      refreshSynced()
    } else {
      AsyncStorage.multiGet([keys.bookmarks, keys.pins]).then((pairs) => {
        for (const [key, value] of pairs) {
          if (!value) continue
          try {
            if (key === keys.bookmarks) setBookmarks(JSON.parse(value))
            else setLocalPins(JSON.parse(value))
          } catch {}
        }
      })
    }
  }, [keys, rootDriveKey, ns, refreshSynced])

  const recordVisit = useCallback((url: string, title: string) => {
    if (!url || url === 'about:home') return
    setHistory((prev) => {
      const next = [{ url, title: title || url, ts: Date.now() }, ...prev.filter((h) => h.url !== url)].slice(0, HISTORY_LIMIT)
      AsyncStorage.setItem(keysRef.current.history, JSON.stringify(next))
      return next
    })
  }, [])

  const toggleBookmark = useCallback((url: string, title: string) => {
    if (!url || url === 'about:home') return
    const o = optsRef.current
    if (o?.rootDriveKey && o.backend) {
      const { backend, rootDriveKey: rk, ns: rns } = o
      const exists = bookmarksRef.current.some((b) => b.url === url)
      const href = normalizeUrl(url)
      const remove = () => backend.bookmarkRemove(rk, rns, url)
      const p = !exists
        ? backend.bookmarkAdd(rk, rns, url, title || url)
        // Desktop unpins a bookmark it removes; do the same, so no pin is left without its title.
        : pinHrefsRef.current.includes(href)
          ? backend.bookmarkUnpin(rk, rns, href).then(remove)
          : remove()
      p.then(applyDriveReply).catch(() => {})
      return
    }
    setBookmarks((prev) => {
      const exists = prev.some((b) => b.url === url)
      const next = exists
        ? prev.filter((b) => b.url !== url)
        : [{ url, title: title || url, ts: Date.now() }, ...prev]
      AsyncStorage.setItem(keysRef.current.bookmarks, JSON.stringify(next))
      return next
    })
  }, [applyDriveReply])

  // Pinned shortcuts, in the order they were pinned. A synced pin takes its title from the
  // bookmark with the same href — the same place desktop's new tab page gets it.
  const pins = useMemo<SavedSite[]>(() => {
    if (!rootDriveKey) return localPins
    return pinHrefs.map((href) => {
      const bm = bookmarks.find((b) => normalizeUrl(b.url) === href)
      return { url: href, title: bm?.title || href, ts: bm?.ts || 0 }
    })
  }, [rootDriveKey, localPins, pinHrefs, bookmarks])

  const isPinned = useCallback((url: string) => {
    const href = normalizeUrl(url)
    return pins.some((p) => normalizeUrl(p.url) === href)
  }, [pins])

  const setPinned = useCallback((url: string, title: string, pinned: boolean) => {
    if (!url || url === 'about:home') return
    const href = normalizeUrl(url)
    const o = optsRef.current
    if (o?.rootDriveKey && o.backend) {
      const hasBookmark = bookmarksRef.current.some((b) => normalizeUrl(b.url) === href)
      const p = pinned
        ? o.backend.bookmarkPin(o.rootDriveKey, o.ns, href, title || href, !hasBookmark)
        : o.backend.bookmarkUnpin(o.rootDriveKey, o.ns, href)
      p.then(applyDriveReply).catch(() => {})
      return
    }
    setLocalPins((prev) => {
      const rest = prev.filter((p) => normalizeUrl(p.url) !== href)
      const next = pinned ? [...rest, { url: href, title: title || href, ts: Date.now() }] : rest
      AsyncStorage.setItem(keysRef.current.pins, JSON.stringify(next))
      return next
    })
  }, [applyDriveReply])

  const isBookmarked = useCallback((url: string) => bookmarks.some((b) => b.url === url), [bookmarks])

  const clearHistory = useCallback(() => {
    setHistory([])
    AsyncStorage.setItem(keysRef.current.history, JSON.stringify([]))
  }, [])

  // Swipe to delete in the recent lists: forget these addresses' visits, and keep a known drive whose
  // address this is out of the recent-sites card (it stays in My Library).
  const forgetVisits = useCallback((urls: string[]) => {
    if (!urls.length) return
    setHistory((prev) => {
      const next = withoutUrls(prev, urls)
      if (next.length === prev.length) return prev
      AsyncStorage.setItem(keysRef.current.history, JSON.stringify(next))
      return next
    })
    const roots = new Set(urls.map((u) => u.toLowerCase()))
    setDrives((prev) => {
      if (!prev.some((d) => roots.has(d.url.toLowerCase()) && !d.hiddenFromRecents)) return prev
      const next = prev.map((d) => (roots.has(d.url.toLowerCase()) ? { ...d, hiddenFromRecents: true } : d))
      AsyncStorage.setItem(keysRef.current.drives, JSON.stringify(next))
      return next
    })
  }, [])

  // Remember a drive (and its type). Called when a drive opens, and from the
  // library's "Add drive" form. Keyed by drive key so re-opens just refresh.
  const rememberDrive = useCallback((url: string, name: string, type: DriveType, ns?: string) => {
    const k = driveKey(url)
    if (!k) return
    setDrives((prev) => {
      const root = `hyper://${k}/`
      const rest = prev.filter((d) => driveKey(d.url) !== k)
      const existing = prev.find((d) => driveKey(d.url) === k)
      const next = [{ url: root, name: name || existing?.name || k.slice(0, 6), type, ns: ns ?? existing?.ns, ts: Date.now() }, ...rest]
      AsyncStorage.setItem(keysRef.current.drives, JSON.stringify(next))
      return next
    })
  }, [])

  const removeDrive = useCallback((url: string) => {
    const k = driveKey(url)
    setDrives((prev) => {
      const next = prev.filter((d) => driveKey(d.url) !== k)
      AsyncStorage.setItem(keysRef.current.drives, JSON.stringify(next))
      return next
    })
  }, [])

  // The fixed drive type for a hyper URL, if we already know this drive.
  const driveTypeFor = useCallback(
    (url: string): DriveType | undefined => drives.find((d) => driveKey(d.url) === driveKey(url))?.type,
    [drives]
  )

  // The namespace for a drive we own (so it reopens writable), if any.
  const driveNsFor = useCallback(
    (url: string): string | undefined => drives.find((d) => driveKey(d.url) === driveKey(url))?.ns,
    [drives]
  )

  // Recently-visited sites + known drives for THIS space (history and drives are both device-local
  // and space-scoped), deduped by URL, filtered by the query (matches url or title), most-recent
  // first, capped: the address bar's recent-sites card and the Add shortcut picker. keepExact keeps
  // a site whose URL is exactly the query. On-device only — nothing leaves the phone.
  const suggest = useCallback(
    (query: string, limit = 10, opts: { keepExact?: boolean } = {}): SavedSite[] => {
      const q = query.trim().toLowerCase()
      const byUrl = new Map<string, SavedSite>()
      const add = (url: string, title: string, ts: number) => {
        if (!url || url === 'about:home') return
        const k = url.toLowerCase()
        const prev = byUrl.get(k)
        if (!prev || ts > prev.ts) byUrl.set(k, { url, title: title || url, ts })
      }
      history.forEach((h) => add(h.url, h.title, h.ts))
      drives.forEach((d) => { if (!d.hiddenFromRecents) add(d.url, d.name, d.ts || 0) })
      let list = [...byUrl.values()]
      // Unless asked, don't suggest the exact thing already typed; filter the rest by substring match.
      if (q) list = list.filter((it) => (opts.keepExact || it.url.toLowerCase() !== q) && (it.url.toLowerCase().includes(q) || it.title.toLowerCase().includes(q)))
      list.sort((a, b) => b.ts - a.ts)
      return list.slice(0, limit)
    },
    [history, drives]
  )

  return {
    bookmarks,
    pins,
    isPinned,
    setPinned,
    refreshSynced,
    history,
    drives,
    recordVisit,
    toggleBookmark,
    isBookmarked,
    clearHistory,
    forgetVisits,
    rememberDrive,
    removeDrive,
    driveTypeFor,
    driveNsFor,
    suggest
  }
}
