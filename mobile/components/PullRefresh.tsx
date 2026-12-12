import { useCallback, useRef, useState } from 'react'
import { RefreshControl } from 'react-native'
import { useTheme } from '../lib/theme'
import { settleRefresh } from '../lib/pullToRefresh'

// Pull down at the top of a list screen to load it again: Android's own circle, in the app's
// colors. Pass it to a ScrollView or FlatList as refreshControl. `run` may return a promise; the
// circle spins until it settles (lib/pullToRefresh.ts settleRefresh).
export function useRefreshControl (run: () => unknown) {
  const t = useTheme()
  const [refreshing, setRefreshing] = useState(false)
  const runRef = useRef(run)
  runRef.current = run
  const busy = useRef(false)
  const onRefresh = useCallback(() => {
    if (busy.current) return
    busy.current = true
    setRefreshing(true)
    settleRefresh(() => runRef.current()).then(() => {
      busy.current = false
      setRefreshing(false)
    })
  }, [])
  return (
    <RefreshControl
      refreshing={refreshing}
      onRefresh={onRefresh}
      colors={[t.accent]}
      progressBackgroundColor={t.surface}
      tintColor={t.accent}
    />
  )
}
