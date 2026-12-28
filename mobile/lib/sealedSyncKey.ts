import { useEffect, useRef } from 'react'
import { AppState } from 'react-native'
import * as SecureStore from 'expo-secure-store'
import type { Backend } from './useBackend'

// The key that opens the phone's copy of the user's saved passwords (backend/lib/sealed-sync.mjs,
// ADR-0056 amendment). It lives in Android's keystore through expo-secure-store and is handed to
// the backend, in memory only, as the app starts and each time it comes back. The first time, the
// backend makes one and the app keeps it. The backend runs nothing until it has it.

export const SEALED_SYNC_KEY = 'nomad.sealed-sync.key'

export async function handOverSealedSyncKey (apps: Backend['apps']): Promise<boolean> {
  let key: string | null = null
  try {
    key = await SecureStore.getItemAsync(SEALED_SYNC_KEY)
  } catch {
    // An entry the keystore can't open any more (a restored backup, a reset lock screen): start over.
    try { await SecureStore.deleteItemAsync(SEALED_SYNC_KEY) } catch {}
  }
  if (!key) {
    const made = await apps<string>('passwords', 'newKey')
    if (!made.ok || typeof made.value !== 'string') return false
    try {
      await SecureStore.setItemAsync(SEALED_SYNC_KEY, made.value)
      // Read back: only a key the keystore really kept may encrypt anything.
      key = await SecureStore.getItemAsync(SEALED_SYNC_KEY)
    } catch {
      return false
    }
    if (key !== made.value) return false
  }
  const res = await apps('passwords', 'setKey', { key })
  return res.ok
}

export function useSealedSyncKey (backend: Pick<Backend, 'apps'>) {
  const appsRef = useRef(backend.apps)
  appsRef.current = backend.apps
  useEffect(() => {
    let busy = false
    const run = () => {
      if (busy) return
      busy = true
      handOverSealedSyncKey(appsRef.current).catch(() => false).finally(() => { busy = false })
    }
    run()
    const sub = AppState.addEventListener('change', (s) => { if (s === 'active') run() })
    return () => sub.remove()
  }, [])
}
