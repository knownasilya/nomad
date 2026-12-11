// My Library's drive names (lib/driveTitles.ts): the kept titles, loaded at launch, and `refresh`,
// which asks the backend (RPC_APPS `drives`/`titles`, backend/lib/drive-titles.mjs) about the
// drives that need it and keeps what comes back.

import { useCallback, useEffect, useRef, useState } from 'react'
import AsyncStorage from '@react-native-async-storage/async-storage'
import type { Backend } from './useBackend'
import { TITLES_KEY, parseTitleCache, mergeTitles, drivesToAsk, keyOfDrive, type TitleCache, type TitleAnswer, type LibraryDrive } from './driveTitles'

export function useDriveTitles (apps: Backend['apps']) {
  const [titles, setTitles] = useState<TitleCache>({})
  const titlesRef = useRef(titles)
  titlesRef.current = titles
  // Nothing is written until the kept titles are read, so a quick answer never writes over them.
  const loaded = useRef(false)
  const asking = useRef(new Set<string>())

  useEffect(() => {
    let live = true
    AsyncStorage.getItem(TITLES_KEY).then((raw) => {
      if (!live) return
      loaded.current = true
      setTitles((prev) => {
        const next = { ...parseTitleCache(raw), ...prev }
        if (Object.keys(prev).length) AsyncStorage.setItem(TITLES_KEY, JSON.stringify(next)).catch(() => {})
        return next
      })
    }).catch(() => { loaded.current = true })
    return () => { live = false }
  }, [])

  const refresh = useCallback(async (drives: LibraryDrive[]) => {
    const ask = drivesToAsk(drives, titlesRef.current, Date.now(), asking.current)
    if (!ask.length) return
    const keys = ask.map((d) => keyOfDrive(d.url))
    keys.forEach((k) => asking.current.add(k))
    try {
      const res = await apps<{ titles: TitleAnswer[] }>('drives', 'titles', {
        drives: ask.map((d) => ({ key: keyOfDrive(d.url), type: d.type, ns: d.ns }))
      })
      const answers = res.ok ? res.value?.titles : null
      if (!answers?.length) return
      setTitles((prev) => {
        const next = mergeTitles(prev, answers, Date.now())
        if (loaded.current) AsyncStorage.setItem(TITLES_KEY, JSON.stringify(next)).catch(() => {})
        return next
      })
    } finally {
      keys.forEach((k) => asking.current.delete(k))
    }
  }, [apps])

  return { titles, refresh }
}
