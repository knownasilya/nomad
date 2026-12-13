import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Animated, Easing, Modal, PanResponder, Pressable, StyleSheet, View, useWindowDimensions, type StyleProp, type ViewStyle } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useTheme, radius } from '../lib/theme'
import KeyboardInset from './KeyboardInset'
import ToastHost from './ToastHost'

interface Props {
  visible: boolean
  onClose: () => void
  // Look of the sheet itself (background, padding, maxHeight). Its paddingBottom is kept, and the
  // bottom safe-area inset is added on top of it.
  style?: StyleProp<ViewStyle>
  // The grab handle at the top. Drag it (or the strip around it) down to close the sheet.
  handle?: boolean
  // Called once the sheet's window is up: the moment a field in it can take the keyboard on Android.
  onShow?: () => void
  children: ReactNode
}

const OPEN_MS = 240
const CLOSE_MS = 180

// A sheet pinned to the bottom of the screen over a dimmed backdrop. It slides up from the bottom
// edge, as Android's sheets do; tap outside, press Android back, or drag the handle down to close.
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
// sheet through the same value, set from JS (setValue reaches a native-driven value too).
export default function BottomSheet ({ visible, onClose, style, handle = true, onShow, children }: Props) {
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

  useEffect(() => {
    if (visible) {
      setMounted(true)
      Animated.timing(progress, { toValue: 1, duration: OPEN_MS, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start()
    } else if (mounted) {
      Animated.timing(progress, { toValue: 0, duration: CLOSE_MS, easing: Easing.in(Easing.cubic), useNativeDriver: true })
        .start(({ finished }) => { if (finished) setMounted(false) })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible])

  const pan = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: (_, g) => g.dy > 4 && Math.abs(g.dy) > Math.abs(g.dx),
    onPanResponderMove: (_, g) => progress.setValue(1 - Math.max(0, g.dy) / screenHRef.current),
    onPanResponderRelease: (_, g) => {
      if (g.dy > Math.min(120, sheetH.current * 0.3) || g.vy > 0.8) closeRef.current()
      else Animated.spring(progress, { toValue: 1, useNativeDriver: true, bounciness: 0 }).start()
    },
    onPanResponderTerminate: () => Animated.spring(progress, { toValue: 1, useNativeDriver: true, bounciness: 0 }).start()
  }), [progress])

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
            onLayout={(e) => { sheetH.current = e.nativeEvent.layout.height }}
            style={[
              s.sheet,
              { backgroundColor: t.surface },
              style,
              { paddingBottom: basePad + (lifted ? 0 : insets.bottom), transform: [{ translateY: slide }] }
            ]}
          >
            {handle ? (
              <View style={s.grabZone} {...pan.panHandlers} accessibilityLabel='Drag down to close'>
                <View style={[s.handle, { backgroundColor: t.border }]} />
              </View>
            ) : null}
            {children}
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
