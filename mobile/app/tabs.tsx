import { useEffect, useMemo, useRef, useState } from 'react'
import {
  View, Text, TouchableOpacity, ScrollView, Image, ActivityIndicator, Animated, PanResponder, LayoutAnimation, Alert,
  StyleSheet, useWindowDimensions
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { router } from 'expo-router'
import { useTheme, radius, type Theme } from '../lib/theme'
import { useTabSnapshot, tabActions, type TabCard } from '../lib/tabSwitcher'
import { closeQueue } from '../lib/tabGrid'
import SiteIcon from '../components/SiteIcon'
import Icon from '../components/Icon'
import { ago, type DeviceTabsList } from '../lib/openTabs'
import { devicesInSpace } from '../lib/deviceTabsInSpace'
import { showLabel } from '../lib/tooltip'

const GAP = 12
// Card body shape (width / height), close to a phone page so a thumbnail reads at a glance.
const BODY_ASPECT = 0.8

// Back to the browser screen. A cold start straight onto /tabs has nothing under it, so replace.
function go () {
  if (router.canGoBack()) router.back()
  else router.replace('/')
}

// The tab switcher: every open tab in the active space as a card in a two-column grid, like
// Chrome's tab grid. Tap a card to switch to it, ✕ or swipe it sideways to close it, ＋ for a new
// tab. The tabs themselves stay in the browser screen; see lib/tabSwitcher.ts.
export default function TabGrid () {
  const t = useTheme()
  const s = useMemo(() => makeStyles(t), [t])
  const { width } = useWindowDimensions()
  const { tabs, activeId, spaceName, spaceColor } = useTabSnapshot()
  const scrollRef = useRef<ScrollView>(null)
  const scrolled = useRef(false)
  // "Closed …  Undo" along the bottom for a few seconds after a close, as in Chrome.
  const [undo, setUndo] = useState<string | null>(null)
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const offerUndo = (what: string) => {
    if (undoTimer.current) clearTimeout(undoTimer.current)
    setUndo(what)
    undoTimer.current = setTimeout(() => setUndo(null), 5000)
  }
  useEffect(() => () => { if (undoTimer.current) clearTimeout(undoTimer.current) }, [])
  // A closed card goes at once; its tab closes in the browser screen once the grid's animation has
  // had its commit (lib/tabGrid.ts closeQueue), so the animation never reaches the browser's pages.
  const [gone, setGone] = useState<ReadonlySet<string>>(() => new Set())
  const closes = useRef(closeQueue((id) => tabActions()?.close(id))).current
  // Leaving the grid any way (back included) closes what's still waiting.
  useEffect(() => () => closes.flush(), [closes])
  // A tab that has closed leaves the set, so Undo can bring its card back.
  useEffect(() => {
    setGone((prev) => {
      const kept = [...prev].filter((id) => tabs.some((tb) => tb.id === id))
      return kept.length === prev.size ? prev : new Set(kept)
    })
  }, [tabs])
  const leave = () => { closes.flush(); go() }
  // No LayoutAnimation here: the card comes back in the same commit as its tab's page.
  const undoClose = () => {
    if (undoTimer.current) clearTimeout(undoTimer.current)
    setUndo(null)
    closes.flush()
    setGone(new Set())
    tabActions()?.reopen()
  }

  // Nothing to show (a cold start straight onto /tabs): back to the browser screen. Back, not a
  // redirect: replacing this route with `/` would add a second browser screen over the first.
  const empty = !tabs.length || !tabActions()
  useEffect(() => { if (empty) go() }, [empty])
  if (empty) return null

  const shown = tabs.filter((tb) => !gone.has(tb.id))
  const cardWidth = Math.floor((width - GAP * 3) / 2)
  const count = `${shown.length} ${shown.length === 1 ? 'tab' : 'tabs'}`

  const select = (id: string) => { closes.flush(); tabActions()?.select(id); go() }
  const openNew = () => { closes.flush(); tabActions()?.open(); go() }
  const close = (id: string) => {
    const tab = tabs.find((tb) => tb.id === id)
    if (!tab || gone.has(id)) return
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut)
    setGone((prev) => new Set(prev).add(id))
    closes.add(id)
    // A new tab nobody used isn't worth bringing back.
    if (tab.kind !== 'home') offerUndo(`Closed ${tab.title || 'tab'}`)
  }
  const closeAll = () => {
    Alert.alert('Close all tabs?', `This closes ${count} in ${spaceName || 'this space'}.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Close all', style: 'destructive', onPress: () => { closes.flush(); tabActions()?.closeAll(); offerUndo(`Closed ${count}`) } }
    ])
  }

  return (
    <SafeAreaView style={s.root} edges={['top', 'bottom']}>
      <View style={s.header}>
        {!!spaceColor && <View style={[s.spaceDot, { backgroundColor: spaceColor }]} />}
        <Text style={s.headerTitle} numberOfLines={1}>{spaceName || 'Tabs'}</Text>
        <Text style={s.headerCount}>{count}</Text>
      </View>

      <ScrollView ref={scrollRef} style={s.flex} contentContainerStyle={s.grid}>
        {shown.map((tab) => (
          <Card
            key={tab.id}
            tab={tab}
            active={tab.id === activeId}
            width={cardWidth}
            swipeDistance={width}
            onSelect={() => select(tab.id)}
            onClose={() => close(tab.id)}
            // Open with the current tab in view, the way Chrome does.
            onActiveLayout={(y) => {
              if (scrolled.current) return
              scrolled.current = true
              scrollRef.current?.scrollTo({ y: Math.max(0, y - GAP), animated: false })
            }}
          />
        ))}
        <OtherDevices onOpen={(url) => { closes.flush(); tabActions()?.openUrl(url); go() }} />
      </ScrollView>

      {undo ? (
        <View style={s.snackbar} accessibilityLiveRegion='polite'>
          <Text style={s.snackText} numberOfLines={1}>{undo}</Text>
          <TouchableOpacity onPress={undoClose} hitSlop={8} accessibilityRole='button' accessibilityLabel='Undo: reopen what was closed'>
            <Text style={s.snackAction}>Undo</Text>
          </TouchableOpacity>
        </View>
      ) : null}

      <View style={s.bottomBar}>
        <TouchableOpacity style={s.barSide} onPress={closeAll} hitSlop={8}>
          <Text style={s.barText}>Close all</Text>
        </TouchableOpacity>
        <TouchableOpacity style={s.newBtn} onPress={openNew} onLongPress={() => showLabel('New tab')} accessibilityRole='button' accessibilityLabel='New tab'>
          <Icon name='plus' size={20} color={t.onAccent} />
        </TouchableOpacity>
        <TouchableOpacity style={[s.barSide, s.barRight]} onPress={leave} hitSlop={8}>
          <Text style={[s.barText, s.barDone]}>Done</Text>
        </TouchableOpacity>
      </View>
    </SafeAreaView>
  )
}

function Card ({ tab, active, width, swipeDistance, onSelect, onClose, onActiveLayout }: {
  tab: TabCard
  active: boolean
  width: number
  swipeDistance: number
  onSelect: () => void
  onClose: () => void
  onActiveLayout: (y: number) => void
}) {
  const t = useTheme()
  const s = useMemo(() => makeStyles(t), [t])
  const dx = useRef(new Animated.Value(0)).current
  const closeRef = useRef(onClose)
  closeRef.current = onClose

  // Swipe sideways to close. Claims the gesture only once it is clearly horizontal, so the grid
  // still scrolls vertically. Every animation here runs on the JS driver: the pan feeds dx from JS,
  // and one value can't be shared between the two drivers.
  const pan = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dx) > 12 && Math.abs(g.dx) > Math.abs(g.dy) * 1.5,
    onPanResponderTerminationRequest: () => false,
    onPanResponderMove: Animated.event([null, { dx }], { useNativeDriver: false }),
    onPanResponderRelease: (_, g) => {
      if (Math.abs(g.dx) > width * 0.45 || Math.abs(g.vx) > 0.9) {
        const dir = Math.sign(g.dx || g.vx) || 1
        Animated.timing(dx, { toValue: dir * swipeDistance, duration: 150, useNativeDriver: false }).start(() => closeRef.current())
      } else {
        Animated.spring(dx, { toValue: 0, useNativeDriver: false }).start()
      }
    },
    onPanResponderTerminate: () => Animated.spring(dx, { toValue: 0, useNativeDriver: false }).start()
  }), [dx, width, swipeDistance])

  const opacity = dx.interpolate({ inputRange: [-width, 0, width], outputRange: [0.25, 1, 0.25], extrapolate: 'clamp' })
  const bodyHeight = Math.round(width / BODY_ASPECT)

  return (
    <Animated.View
      style={[s.card, active && s.cardActive, { width, opacity, transform: [{ translateX: dx }] }]}
      onLayout={active ? (e) => onActiveLayout(e.nativeEvent.layout.y) : undefined}
      {...pan.panHandlers}
    >
      <TouchableOpacity activeOpacity={0.85} onPress={onSelect} accessibilityLabel={`Switch to ${tab.title}`}>
        <View style={s.cardHead}>
          <View style={s.fav}>
            {tab.loading
              ? <ActivityIndicator size='small' color={t.accent} style={s.favSpinner} />
              : tab.icon && tab.url
                ? <SiteIcon url={tab.url} title={tab.title} uri={tab.icon} size={16} />
                : <View style={[s.dot, { backgroundColor: tab.kind === 'hyper' ? t.secure : t.textMuted }]} />}
          </View>
          <Text numberOfLines={1} style={[s.cardTitle, active && s.cardTitleActive]}>{tab.title || 'New tab'}</Text>
          <TouchableOpacity onPress={onClose} onLongPress={() => showLabel('Close tab')} hitSlop={12} style={s.cardClose} accessibilityRole='button' accessibilityLabel={`Close ${tab.title}`}>
            <Icon name='times' size={13} color={t.textMuted} />
          </TouchableOpacity>
        </View>
        <View style={[s.cardBody, { height: bodyHeight }]}>
          {tab.thumb
            ? <Image source={{ uri: tab.thumb.uri }} style={{ width: '100%', aspectRatio: tab.thumb.aspect }} />
            : <Placeholder tab={tab} />}
        </View>
      </TouchableOpacity>
    </Animated.View>
  )
}

// The tabs open on the user's other Devices in the Space you're in, under the grid: one row per
// Device, closed until tapped, like an accordion. Tap a tab to open it here in a new tab. Nothing
// shows until this phone is linked. Without a Space (it couldn't be told), every Space's, under
// their names.
function OtherDevices ({ onOpen }: { onOpen: (url: string) => void }) {
  const t = useTheme()
  const s = useMemo(() => makeStyles(t), [t])
  const [list, setList] = useState<DeviceTabsList | null>(null)
  // Which devices are open, by device key. Every device starts closed: a tap on its row shows its tabs.
  const [opened, setOpened] = useState<Record<string, boolean>>({})
  const toggle = (key: string) => {
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut)
    setOpened((o) => ({ ...o, [key]: !o[key] }))
  }

  useEffect(() => {
    let live = true
    tabActions()?.deviceTabs().then((v) => { if (live) setList(v) }).catch(() => {})
    return () => { live = false }
  }, [])

  if (!list || !list.linked) return null
  const inSpace = !!list.currentSpace
  const devices = inSpace ? devicesInSpace(list.devices, list.currentSpace) : list.devices
  return (
    <View style={s.others}>
      <Text style={s.othersTitle}>On your other devices</Text>
      {!devices.length && (
        <Text style={s.othersEmpty}>
          {list.devices.length > 0 && inSpace
            ? "Your other devices don't have any tabs open in this space."
            : "Your other devices don't have any tabs open."}
        </Text>
      )}
      {devices.map((d) => {
        const open = !!opened[d.deviceKey]
        const count = d.spaces.reduce((n, sp) => n + sp.tabs.length, 0)
        const tabsWord = `${count} ${count === 1 ? 'tab' : 'tabs'}`
        const when = d.connected ? 'Connected' : ago(d.updatedAt)
        return (
          <View key={d.deviceKey} style={s.deviceCard}>
            <TouchableOpacity
              style={s.deviceHead}
              onPress={() => toggle(d.deviceKey)}
              accessibilityRole='button'
              accessibilityState={{ expanded: open }}
              accessibilityLabel={`${d.name}, ${tabsWord}${when ? `, ${when}` : ''}`}
              accessibilityHint={open ? 'Hides its tabs' : 'Shows its tabs'}
            >
              <Icon name={d.platform === 'mobile' ? 'mobile-alt' : d.platform === 'tv' ? 'tv' : 'laptop'} size={15} color={t.textDim} style={s.deviceIcon} />
              <View style={s.deviceText}>
                <Text style={s.deviceName} numberOfLines={1}>{d.name}</Text>
                <Text style={s.deviceWhen} numberOfLines={1}>{when ? `${tabsWord} · ${when}` : tabsWord}</Text>
              </View>
              <Icon name={open ? 'chevron-up' : 'chevron-down'} size={13} color={t.textMuted} />
            </TouchableOpacity>
            {open && d.spaces.map((sp) => (
              <View key={sp.rootDriveKey}>
                {!inSpace && <Text style={s.spaceLabel} numberOfLines={1}>{sp.name}</Text>}
                {sp.tabs.map((tab) => (
                  <TouchableOpacity
                    key={tab.url}
                    style={s.remoteRow}
                    onPress={() => onOpen(tab.url)}
                    accessibilityLabel={`Open ${tab.title || tab.url}`}
                  >
                    <Text style={s.remoteTitle} numberOfLines={1}>{tab.title || hostOf(tab.url)}</Text>
                    <Text style={s.remoteHost} numberOfLines={1}>{hostOf(tab.url)}</Text>
                  </TouchableOpacity>
                ))}
              </View>
            ))}
          </View>
        )
      })}
    </View>
  )
}

function hostOf (url: string) {
  return url.replace(/^[a-z]+:\/\//i, '').split(/[/?#]/)[0]
}

// Shown until the tab has been on screen once, which is when its thumbnail is taken.
function Placeholder ({ tab }: { tab: TabCard }) {
  const t = useTheme()
  const s = useMemo(() => makeStyles(t), [t])
  if (tab.kind === 'home') {
    return (
      <View style={s.placeholder}>
        <Image source={require('../assets/images/nomad-logo.png')} style={s.placeholderLogo} />
      </View>
    )
  }
  const host = tab.url.replace(/^[a-z]+:\/\//i, '').split(/[/?#]/)[0]
  const letter = (tab.title && tab.title !== 'Loading…' ? tab.title : host).trim().charAt(0).toUpperCase() || '?'
  return (
    <View style={s.placeholder}>
      <View style={s.placeholderMark}><Text style={s.placeholderLetter}>{letter}</Text></View>
      <Text numberOfLines={1} style={s.placeholderHost}>{host}</Text>
    </View>
  )
}

function makeStyles (t: Theme) {
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: t.bg },
    flex: { flex: 1 },
    header: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 16, height: 52 },
    spaceDot: { width: 10, height: 10, borderRadius: radius.pill },
    headerTitle: { color: t.text, fontSize: 17, fontWeight: '700', flexShrink: 1 },
    headerCount: { color: t.textMuted, fontSize: 14 },
    grid: { flexDirection: 'row', flexWrap: 'wrap', gap: GAP, paddingHorizontal: GAP, paddingTop: 4, paddingBottom: GAP * 2 },
    card: {
      borderRadius: radius.lg,
      backgroundColor: t.surface,
      borderWidth: 2,
      borderColor: t.border,
      overflow: 'hidden'
    },
    cardActive: { borderColor: t.accent },
    cardHead: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 8, height: 34 },
    fav: { width: 16, height: 16, alignItems: 'center', justifyContent: 'center' },
    favSpinner: { transform: [{ scale: 0.7 }] },
    dot: { width: 7, height: 7, borderRadius: radius.pill },
    cardTitle: { flex: 1, color: t.textDim, fontSize: 13 },
    cardTitleActive: { color: t.text, fontWeight: '600' },
    cardClose: { width: 24, height: 24, alignItems: 'center', justifyContent: 'center' },
    cardBody: { overflow: 'hidden', backgroundColor: t.bg },
    placeholder: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 10, padding: 12 },
    placeholderLogo: { width: 52, height: 52, borderRadius: radius.pill, opacity: 0.9 },
    placeholderMark: { width: 52, height: 52, borderRadius: radius.pill, backgroundColor: t.surfaceAlt, alignItems: 'center', justifyContent: 'center' },
    placeholderLetter: { color: t.textDim, fontSize: 22, fontWeight: '700' },
    placeholderHost: { color: t.textMuted, fontSize: 12, maxWidth: '100%' },
    bottomBar: {
      flexDirection: 'row',
      alignItems: 'center',
      height: 64,
      paddingHorizontal: 20,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: t.border,
      backgroundColor: t.bg
    },
    snackbar: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      marginHorizontal: GAP,
      marginBottom: GAP,
      paddingLeft: 16,
      paddingRight: 8,
      minHeight: 48,
      borderRadius: radius.md,
      // Inverse colors, like Android's snackbars: dark on a light screen, light on a dark one.
      backgroundColor: t.text,
      elevation: 4
    },
    snackText: { flex: 1, color: t.bg, fontSize: 14 },
    snackAction: { color: t.bg, fontSize: 14, fontWeight: '700', textTransform: 'uppercase', paddingHorizontal: 8, paddingVertical: 10 },
    barSide: { flex: 1 },
    barRight: { alignItems: 'flex-end' },
    barText: { color: t.accent, fontSize: 16, paddingVertical: 12 },
    barDone: { fontWeight: '600' },
    newBtn: { width: 56, height: 56, borderRadius: radius.lg + 2, backgroundColor: t.accent, alignItems: 'center', justifyContent: 'center', elevation: 3, shadowColor: '#000', shadowOpacity: 0.2, shadowRadius: 4, shadowOffset: { width: 0, height: 2 } },
    others: { width: '100%', marginTop: 12, gap: 10 },
    othersTitle: { color: t.textDim, fontSize: 13, fontWeight: '600' },
    othersEmpty: { color: t.textMuted, fontSize: 13 },
    deviceCard: {
      backgroundColor: t.surface,
      borderRadius: radius.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.border,
      overflow: 'hidden'
    },
    deviceHead: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, minHeight: 56, paddingVertical: 8 },
    deviceIcon: { width: 18, textAlign: 'center' },
    deviceText: { flex: 1, minWidth: 0 },
    deviceName: { color: t.text, fontSize: 14, fontWeight: '600' },
    deviceWhen: { color: t.textMuted, fontSize: 12, marginTop: 2 },
    spaceLabel: {
      color: t.textMuted,
      fontSize: 11,
      fontWeight: '600',
      textTransform: 'uppercase',
      paddingHorizontal: 14,
      paddingVertical: 6,
      backgroundColor: t.surfaceAlt
    },
    remoteRow: {
      paddingHorizontal: 14,
      paddingVertical: 9,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: t.border
    },
    remoteTitle: { color: t.text, fontSize: 14 },
    remoteHost: { color: t.textMuted, fontSize: 12, marginTop: 1 }
  })
}
