import { useEffect, useMemo, useRef, useState } from 'react'
import { AccessibilityInfo, Animated, PanResponder, Pressable, StyleSheet, Text, useWindowDimensions } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { dismissToast, joinToasts, type ToastMsg } from '../lib/toast'
import { useTheme, radius, type Theme } from '../lib/theme'

// Draws lib/toast.ts's toast: a dark pill above the navigation bar, as Android's toast and snackbar
// sit. Swipe it to either side, or tap it, to take it away; otherwise it goes after its time.
// Put one in the app's root and as the last child of every Modal (see lib/toast.ts).
export default function ToastHost () {
  const t = useTheme()
  const s = useMemo(() => makeStyles(t), [t])
  const insets = useSafeAreaInsets()
  const { width } = useWindowDimensions()
  const [msg, setMsg] = useState<ToastMsg | null>(null)
  const x = useRef(new Animated.Value(0)).current
  const shown = useRef(new Animated.Value(0)).current
  const msgRef = useRef<ToastMsg | null>(null)
  msgRef.current = msg

  useEffect(() => joinToasts(setMsg), [])

  // A new toast fades in and starts its timer; a swipe or tap ends it early.
  useEffect(() => {
    if (!msg) return
    x.setValue(0)
    Animated.timing(shown, { toValue: 1, duration: 150, useNativeDriver: true }).start()
    AccessibilityInfo.announceForAccessibility(msg.text)
    const timer = setTimeout(() => leave(msg.id), msg.ms)
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [msg?.id])

  const leave = (id: number, toX = 0) => {
    Animated.parallel([
      Animated.timing(shown, { toValue: 0, duration: 150, useNativeDriver: true }),
      Animated.timing(x, { toValue: toX, duration: 150, useNativeDriver: true })
    ]).start(() => dismissToast(id))
  }

  const pan = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dx) > 6 && Math.abs(g.dx) > Math.abs(g.dy),
    onPanResponderMove: (_, g) => x.setValue(g.dx),
    onPanResponderRelease: (_, g) => {
      const m = msgRef.current
      if (!m) return
      if (Math.abs(g.dx) > 60 || Math.abs(g.vx) > 0.5) leave(m.id, Math.sign(g.dx || g.vx) * width)
      else Animated.spring(x, { toValue: 0, useNativeDriver: true, bounciness: 0 }).start()
    },
    onPanResponderTerminate: () => Animated.spring(x, { toValue: 0, useNativeDriver: true, bounciness: 0 }).start()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [width])

  if (!msg) return null
  const opacity = Animated.multiply(shown, x.interpolate({ inputRange: [-width, 0, width], outputRange: [0, 1, 0], extrapolate: 'clamp' }))
  return (
    <Animated.View
      pointerEvents='box-none'
      style={[s.wrap, { bottom: insets.bottom + 56, opacity, transform: [{ translateX: x }] }]}
      {...pan.panHandlers}
    >
      <Pressable
        onPress={() => leave(msg.id)}
        style={s.toast}
        accessibilityRole='alert'
        accessibilityLiveRegion='polite'
        accessibilityHint='Tap or swipe to dismiss'
      >
        <Text style={s.text}>{msg.text}</Text>
      </Pressable>
    </Animated.View>
  )
}

function makeStyles (t: Theme) {
  return StyleSheet.create({
    wrap: { position: 'absolute', left: 24, right: 24, alignItems: 'center', zIndex: 1000, elevation: 1000 },
    toast: { maxWidth: 480, paddingHorizontal: 16, paddingVertical: 10, borderRadius: radius.pill, backgroundColor: t.toastBg },
    text: { color: t.toastText, fontSize: 14, lineHeight: 20, textAlign: 'center' }
  })
}
