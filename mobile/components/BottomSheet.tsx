import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Animated, Easing, Modal, PanResponder, Pressable, StyleSheet, View, useWindowDimensions, type PanResponderGestureState, type StyleProp, type ViewStyle } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useTheme, radius } from '../lib/theme'
import KeyboardInset from './KeyboardInset'
import ToastHost from './ToastHost'
import { SheetDragContext, type SheetDrag } from './SheetScroll'
import { claimsDrag, closeDuration, closesOnRelease, handleClaims } from '../lib/sheetDrag'

interface Props {
  visible: boolean
  onClose: () => void
  // Look of the sheet itself (background, padding, maxHeight). Its paddingBottom is kept, and the
  // bottom safe-area inset is added on top of it.
  style?: StyleProp<ViewStyle>
  // The grab handle at the top. Drag it (or the strip around it) down to close the sheet.
  handle?: boolean
  // A drag down anywhere on the sheet closes it too, as Android's sheets do, once every list in it
  // is scrolled to its top. Lists in the sheet must be SheetScrollView or SheetFlatList, so the
  // sheet knows where they are; sideways ScrollViews (chips) can stay plain. Off: only the handle.
  dragAnywhere?: boolean
  // Called once the sheet's window is up: the moment a field in it can take the keyboard on Android.
  onShow?: () => void
  children: ReactNode
}

const OPEN_MS = 240
const CLOSE_MS = 180

// A sheet pinned to the bottom of the screen over a dimmed backdrop. It slides up from the bottom
// edge, as Android's sheets do; tap outside, press Android back, or drag it down to close: by the
// handle, or anywhere on it once its lists are at their top (see dragAnywhere).
//
// Use this for any bottom-pinned panel instead of building a transparent Modal by hand. On Android
// (Expo 55 is edge-to-edge) a transparent Modal draws behind the navigation bar and gets NO inset,
// so a hand-built sheet ends up under the back/home buttons. This component adds the inset once.
//
// It also keeps the sheet above the keyboard. The Modal hears nothing from React Native's Keyboard
// events on Android and isn't resized for the keyboard either (see KeyboardInset), so when an input
// in the sheet opens the keyboard, the sheet rises to sit on top of it, and shrinks if it no longer
// fits below the status bar (a ScrollView in it gives up its height first).
//
// The Modal stays up until the slide-out finishes, so `visible` going false animates the sheet away
// rather than cutting it. The slide and the backdrop's fade run on the native driver, so they start at
// once and play smoothly even while JavaScript is busy drawing what is in the sheet. A drag moves the
// sheet through the same value, set from JS (setValue reaches a native-driven value too). A drag let
// go far or fast enough slides out at once, at the finger's speed, without waiting for the owner to
// set `visible` false (a sheet whose state lives in a big screen can take a while to draw again).
// The rules (how far, how fast) are lib/sheetDrag.ts.
export default function BottomSheet ({ visible, onClose, style, handle = true, dragAnywhere = true, onShow, children }: Props) {
  const t = useTheme()
  const insets = useSafeAreaInsets()
  const { height: screenH } = useWindowDimensions()
  const flat = StyleSheet.flatten(style) || {}
  const basePad = typeof flat.paddingBottom === 'number'
    ? flat.paddingBottom
    : typeof flat.paddingVertical === 'number' ? flat.paddingVertical : 0

  const [mounted, setMounted] = useState(visible)
  // 0 = hidden, 1 = open; the sheet sits (1 - progress) * screenH below its place, so a drag of dy
  // px is progress 1 - dy / screenH.
  const progress = useRef(new Animated.Value(0)).current
  const screenHRef = useRef(screenH)
  screenHRef.current = screenH
  const sheetH = useRef(screenH)
  // How far the keyboard reaches up from the bottom of the screen. It covers the navigation bar,
  // so while it is open the sheet sits on it and leaves out the bar's inset.
  const [keyboard, setKeyboard] = useState(0)
  const lifted = keyboard > insets.bottom
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  const dragAnywhereRef = useRef(dragAnywhere)
  dragAnywhereRef.current = dragAnywhere

  const visibleRef = useRef(visible)
  visibleRef.current = visible
  // A drag let go far or fast enough slides the sheet out at once, from where the finger left it,
  // and only then tells the owner (onClose). 'sliding' until the slide ends, then 'gone'.
  const dragClose = useRef<'no' | 'sliding' | 'gone'>('no')
  const refuseTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => { if (refuseTimer.current) clearTimeout(refuseTimer.current) }, [])

  useEffect(() => {
    if (visible) {
      // Opened again (even while a drag's slide out is still going): open from where it is.
      dragClose.current = 'no'
      if (refuseTimer.current) { clearTimeout(refuseTimer.current); refuseTimer.current = null }
      setMounted(true)
      Animated.timing(progress, { toValue: 1, duration: OPEN_MS, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start()
    } else if (mounted) {
      if (refuseTimer.current) { clearTimeout(refuseTimer.current); refuseTimer.current = null }
      // Already sliding out after a drag: let that slide finish, don't start a slower one.
      if (dragClose.current === 'sliding') return
      if (dragClose.current === 'gone') { dragClose.current = 'no'; setMounted(false); return }
      Animated.timing(progress, { toValue: 0, duration: CLOSE_MS, easing: Easing.in(Easing.cubic), useNativeDriver: true })
        .start(({ finished }) => { if (finished) setMounted(false) })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible])

  // The lists in the sheet (SheetScrollView, SheetFlatList) say whether they are at their top.
  const listsAway = useRef(new Set<number>())
  const springBack = useRef(() => Animated.spring(progress, { toValue: 1, useNativeDriver: true, bounciness: 0, speed: 20 }).start())
  // No new drag while the sheet is on its way out (a drag would stop the slide that unmounts it).
  const canDrag = useRef(() => visibleRef.current && dragClose.current === 'no')
  const slideOut = useRef((dy: number, vy: number) => {
    if (!canDrag.current()) return
    dragClose.current = 'sliding'
    Animated.timing(progress, {
      toValue: 0,
      duration: closeDuration(dy, vy, sheetH.current),
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true
    }).start(({ finished }) => {
      // Stopped by a new drag or by opening again: whatever stopped it carries on from here.
      if (!finished || dragClose.current !== 'sliding') return
      if (!visibleRef.current) { dragClose.current = 'no'; setMounted(false); return }
      dragClose.current = 'gone'
      // The owner didn't close it (it may still be drawing): give it a moment, then bring it back.
      refuseTimer.current = setTimeout(() => {
        refuseTimer.current = null
        if (!visibleRef.current || dragClose.current !== 'gone') return
        dragClose.current = 'no'
        springBack.current()
      }, 800)
    })
    closeRef.current()
  })

  const drag = useMemo(() => {
    const move = (_: unknown, g: PanResponderGestureState) => progress.setValue(1 - Math.max(0, g.dy) / screenHRef.current)
    const release = (_: unknown, g: PanResponderGestureState) => {
      if (closesOnRelease(g.dy, g.vy, sheetH.current)) slideOut.current(g.dy, g.vy)
      else springBack.current()
    }
    const common = {
      onPanResponderGrant: () => progress.stopAnimation(),
      onPanResponderMove: move,
      onPanResponderRelease: release,
      onPanResponderTerminate: () => springBack.current()
    }
    return {
      // The grab handle is only for dragging: it takes the touch as it starts and keeps it.
      handle: PanResponder.create({
        onStartShouldSetPanResponder: () => canDrag.current(),
        onMoveShouldSetPanResponder: (_, g) => canDrag.current() && handleClaims(g.dx, g.dy),
        onPanResponderTerminationRequest: () => false,
        ...common
      }),
      // Anywhere else, a move down takes the touch from what is under it (in the capture phase, so
      // before a row or a field can keep it), once every list in the sheet is at its top. Taps and
      // sideways swipes stay with the rows.
      sheet: PanResponder.create({
        onMoveShouldSetPanResponderCapture: (_, g) => dragAnywhereRef.current && canDrag.current() && claimsDrag(g.dx, g.dy, listsAway.current.size === 0),
        ...common
      })
    }
  }, [progress])

  const lists = useMemo<SheetDrag>(() => ({
    atTop: (id, top) => { if (top) listsAway.current.delete(id); else listsAway.current.add(id) },
    forget: (id) => { listsAway.current.delete(id) },
    flick: (vy) => slideOut.current(0, vy)
  }), [])

  const slide = progress.interpolate({ inputRange: [0, 1], outputRange: [screenH, 0] })

  return (
    <Modal visible={mounted} transparent animationType='none' onRequestClose={onClose} onShow={onShow}>
      <View style={s.root}>
        <KeyboardInset onChange={setKeyboard} />
        <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: t.backdrop, opacity: progress }]}>
          <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel='Close' />
        </Animated.View>
        <View style={[s.frame, { paddingTop: insets.top, paddingBottom: lifted ? keyboard : 0 }]} pointerEvents='box-none'>
          <Animated.View
            {...drag.sheet.panHandlers}
            onLayout={(e) => { sheetH.current = e.nativeEvent.layout.height }}
            style={[
              s.sheet,
              { backgroundColor: t.surface },
              style,
              { paddingBottom: basePad + (lifted ? 0 : insets.bottom), transform: [{ translateY: slide }] }
            ]}
          >
            {handle ? (
              <View style={s.grabZone} {...drag.handle.panHandlers} accessibilityLabel='Drag down to close'>
                <View style={[s.handle, { backgroundColor: t.border }]} />
              </View>
            ) : null}
            <SheetDragContext.Provider value={lists}>
              {children}
            </SheetDragContext.Provider>
          </Animated.View>
        </View>
      </View>
      <ToastHost />
    </Modal>
  )
}

const s = StyleSheet.create({
  root: { flex: 1 },
  // The room the sheet has: between the status bar and the keyboard (or the screen's bottom edge).
  frame: { flex: 1, justifyContent: 'flex-end' },
  // flexShrink lets the sheet give up height when the keyboard leaves it less room than it wants.
  sheet: { flexShrink: 1, borderTopLeftRadius: radius.lg + 6, borderTopRightRadius: radius.lg + 6, overflow: 'hidden' },
  // A taller strip than the handle itself, so the drag is easy to start.
  grabZone: { alignSelf: 'stretch', alignItems: 'center', paddingTop: 10, paddingBottom: 8 },
  handle: { width: 36, height: 4, borderRadius: radius.pill }
})
