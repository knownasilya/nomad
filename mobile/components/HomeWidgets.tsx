// The widget cards of the Space's home page on the phone (ADR-0060 amendment): each a drive's own
// page from the loopback gateway in its own WebView, kept fresh the way its drive says.
//
// - live:   the phone asks how far each live widget's drive has got every LIVE_RELOAD_MS while
//           the home tab shows (RPC_APPS home/widgetVersions), and loads it again after a change,
//           at most once every LIVE_RELOAD_MS, unless it says it updates itself (`reload: false`).
// - polled: loaded again every `interval` seconds, and when the app comes back after it was due.
// - static: loaded once; Refresh loads it again.
//
// The cards are the ones desktop's home page keeps: the phone draws them and never adds, removes or
// moves one. The WebView gets no nomad.* API, opens no windows and reads no files; a tap on a link
// opens it in a tab (lib/widgetFrame.ts widgetNavigation).

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { AppState, StyleSheet, Text, View } from 'react-native'
import { WebView, type WebViewMessageEvent } from 'react-native-webview'
import { useTheme, radius, space, type Theme } from '../lib/theme'
import type { AppName, AppsResult } from '../lib/useBackend'
import {
  LIVE_RELOAD_MS,
  WIDGET_PAGE_JS,
  frameHeight,
  heightRequest,
  liveReloadAt,
  nextLoadAt,
  refreshLabel,
  widgetNavigation,
  type HomeWidgetCard
} from '../lib/widgetFrame'
import { ListSection } from './List'
import Icon from './Icon'
import IconButton from './IconButton'

type Apps = <T = unknown>(app: AppName, action: string, args?: Record<string, unknown>) => Promise<AppsResult<T>>

interface Props {
  apps: Apps
  space?: string
  // Bumped when the dashboard loads again (a Vault change, a pull down), to read the cards again.
  epoch: number
  onOpenUrl: (url: string) => void
  ago: (iso: string) => string
}

export default function HomeWidgets ({ apps, space: spaceKey, epoch, onOpenUrl, ago }: Props) {
  const [cards, setCards] = useState<HomeWidgetCard[]>([])
  // drive key -> when its drive was last seen to change (ms)
  const [changed, setChanged] = useState<Record<string, number>>({})
  const versions = useRef<Record<string, number | null>>({})

  const list = useCallback(async () => {
    if (!spaceKey) { setCards([]); return }
    const res = await apps<HomeWidgetCard[]>('home', 'widgets', { space: spaceKey })
    if (res.ok && Array.isArray(res.value)) setCards(res.value)
  }, [apps, spaceKey])
  useEffect(() => { list().catch(() => {}) }, [list, epoch])

  // Live widgets: how far their drives have got, while the app is in front.
  const liveDrives = useMemo(() => {
    const seen = new Map<string, { key: string; type: string }>()
    for (const c of cards) {
      const w = c.widget
      if (w && !w.gone && c.url && c.type && w.refresh === 'live' && w.reload !== false) seen.set(c.drive, { key: c.drive, type: c.type })
    }
    return [...seen.values()]
  }, [cards])
  const liveKey = liveDrives.map((d) => d.key).join(' ')
  useEffect(() => {
    if (!liveDrives.length) return
    let live = true
    const ask = () => {
      if (AppState.currentState !== 'active') return
      apps<Record<string, number | null>>('home', 'widgetVersions', { drives: liveDrives }).then((res) => {
        if (!live || !res.ok || !res.value) return
        const now = Date.now()
        const moved: Record<string, number> = {}
        for (const [key, v] of Object.entries(res.value)) {
          const was = versions.current[key]
          if (typeof v === 'number' && typeof was === 'number' && v !== was) moved[key] = now
          if (typeof v === 'number') versions.current[key] = v
        }
        if (Object.keys(moved).length) setChanged((m) => ({ ...m, ...moved }))
      }).catch(() => {})
    }
    ask()
    const every = setInterval(ask, LIVE_RELOAD_MS)
    return () => { live = false; clearInterval(every) }
    // liveKey stands for liveDrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apps, liveKey])

  if (!cards.length) return null
  return (
    <>
      {cards.map((c) => (
        <WidgetCard key={c.id} card={c} changedAt={changed[c.drive] || 0} onOpenUrl={onOpenUrl} onRetry={list} ago={ago} />
      ))}
    </>
  )
}

function WidgetCard ({ card, changedAt, onOpenUrl, onRetry, ago }: {
  card: HomeWidgetCard
  changedAt: number
  onOpenUrl: (url: string) => void
  onRetry: () => Promise<void>
  ago: (iso: string) => string
}) {
  const t = useTheme()
  const s = useMemo(() => makeStyles(t), [t])
  const w = card.widget
  const title = card.title || w?.title || 'Widget'
  const from = w?.driveTitle || 'a drive'
  const [nonce, setNonce] = useState(0) // a new one loads the page again
  const [loading, setLoading] = useState(true)
  const [loadedAt, setLoadedAt] = useState(0)
  const [asked, setAsked] = useState<number | null>(null)
  const [, setTick] = useState(0)
  const loaded = useRef(false) // past its first load: a link now opens in a tab
  const due = useRef(false) // a polled widget that came due while the app was away
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const reload = useCallback(() => {
    if (timer.current) clearTimeout(timer.current)
    due.current = false
    loaded.current = false
    setLoading(true)
    setNonce((n) => n + 1)
  }, [])
  const whenDue = useCallback(() => {
    if (AppState.currentState === 'active') reload()
    else due.current = true
  }, [reload])

  // Polled: due again `interval` seconds after it loaded.
  useEffect(() => {
    const at = loadedAt ? nextLoadAt(w, loadedAt) : null
    if (at == null) return
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(whenDue, Math.max(0, at - Date.now()))
  }, [w, loadedAt, whenDue])
  // Live: its drive changed since it loaded.
  useEffect(() => {
    if (!changedAt || !loadedAt || changedAt <= loadedAt) return
    const at = liveReloadAt(w, loadedAt, changedAt)
    if (at == null) return
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(whenDue, Math.max(0, at - Date.now()))
  }, [w, loadedAt, changedAt, whenDue])
  // Back in front after it was due; and "Updated 2 min ago" moves on.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (st) => { if (st === 'active' && due.current) reload() })
    const every = setInterval(() => setTick((n) => n + 1), 60e3)
    return () => { sub.remove(); clearInterval(every); if (timer.current) clearTimeout(timer.current) }
  }, [reload])

  const onMessage = (e: WebViewMessageEvent) => {
    let data: unknown = null
    try { data = JSON.parse(e.nativeEvent.data) } catch {}
    const h = heightRequest(data)
    if (h != null) setAsked(h)
  }

  const openDrive = w ? () => onOpenUrl(`hyper://${card.drive}/`) : undefined
  const section = (body: ReactNode) => (
    <ListSection title={title} action={openDrive ? { label: from, onPress: openDrive } : undefined}>
      {body}
    </ListSection>
  )

  if (!w) return null
  if (w.gone) {
    return section(<Text style={s.note}>{from} no longer offers this widget. Remove it from the home page on your computer.</Text>)
  }
  if (!card.url) {
    return section(
      <View style={s.bar}>
        <Text style={[s.note, { flex: 1, padding: 0 }]}>Couldn’t reach {from} just now.</Text>
        <IconButton icon='sync-alt' size={14} label={`Try ${title} again`} onPress={() => { onRetry().catch(() => {}) }} />
      </View>
    )
  }
  const pageUrl = card.url
  const when = loading ? 'Loading…' : loadedAt ? `Updated ${ago(new Date(loadedAt).toISOString())}` : ''
  return section(
    <>
      <WebView
        key={`${pageUrl}:${nonce}`}
        source={{ uri: pageUrl }}
        style={[s.frame, { height: asked ?? frameHeight(w) }]}
        containerStyle={s.frameBox}
        originWhitelist={['*']}
        injectedJavaScriptBeforeContentLoaded={WIDGET_PAGE_JS}
        onMessage={onMessage}
        setSupportMultipleWindows={false}
        javaScriptCanOpenWindowsAutomatically={false}
        allowFileAccess={false}
        allowsFullscreenVideo={false}
        mediaPlaybackRequiresUserAction
        geolocationEnabled={false}
        nestedScrollEnabled
        accessibilityLabel={`${title}, from ${from}`}
        onShouldStartLoadWithRequest={(req) => {
          const go = widgetNavigation(req, pageUrl, card.drive, loaded.current)
          if (go === 'load') return true
          if (go !== 'block') onOpenUrl(go.open)
          return false
        }}
        onLoadStart={() => setLoading(true)}
        onLoadEnd={() => { loaded.current = true; setLoading(false); setLoadedAt(Date.now()) }}
        onRenderProcessGone={reload}
        onContentProcessDidTerminate={reload}
      />
      <View style={s.bar} accessibilityRole='summary'>
        {w.refresh === 'live'
          ? <View style={s.liveDot} />
          : <Icon name={w.refresh === 'polled' ? 'clock' : 'hand-pointer'} size={12} color={t.textMuted} />}
        <Text style={s.barText} numberOfLines={1}>{refreshLabel(w)}{when ? ` · ${when}` : ''}</Text>
        <IconButton icon='sync-alt' size={14} label={`Refresh ${title}`} disabled={loading} onPress={reload} />
      </View>
    </>
  )
}

function makeStyles (t: Theme) {
  return StyleSheet.create({
    frameBox: { margin: space.sm, marginBottom: 0, borderRadius: radius.sm, overflow: 'hidden' },
    frame: { backgroundColor: 'transparent' },
    bar: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingLeft: space.lg, paddingRight: space.xs, minHeight: 40 },
    barText: { flex: 1, color: t.textMuted, fontSize: 12 },
    liveDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: t.secure },
    note: { color: t.textDim, fontSize: 14, padding: space.lg }
  })
}
