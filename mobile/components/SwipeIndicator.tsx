import { forwardRef, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { AccessibilityInfo, Animated, Easing, StyleSheet, View } from 'react-native'
import Icon from './Icon'
import { useTheme, type Theme } from '../lib/theme'
import { type SwipeDir, swipeDir, swipeOffset, swipeProgress, swipeTarget } from '../lib/swipeNav'

// The arrow that slides in from the side of a page while you swipe across it (lib/swipeNav.ts):
// on the left for back, on the right for forward. It turns blue once letting go will go. It shows
// only when the tab can go that way, sits over the content area and never takes a touch.

export interface SwipeIndicatorHandle {
  // A swipe message from the page on screen: how far the finger went sideways, and whether it let go.
  swipe: (x: number, end: boolean) => void
  // Another tab came on screen: put the arrow away.
  reset: () => void
}

interface Props {
  // Which ways the tab on screen can go, asked as the swipe moves.
  canGo: () => { back: boolean, forward: boolean }
  onGo: (dir: SwipeDir) => void
}

const SIZE = 40

const SwipeIndicator = forwardRef<SwipeIndicatorHandle, Props>(function SwipeIndicator ({ canGo, onGo }, ref) {
  const t = useTheme()
  const s = useMemo(() => makeStyles(t), [t])
  const offset = useRef(new Animated.Value(0)).current
  const progress = useRef(new Animated.Value(0)).current
  const [dir, setDirState] = useState<SwipeDir | null>(null)
  const dirRef = useRef<SwipeDir | null>(null)
  const [armed, setArmed] = useState(false)
  const goRef = useRef(onGo)
  goRef.current = onGo
  const canRef = useRef(canGo)
  canRef.current = canGo

  const setDir = (d: SwipeDir | null) => {
    if (dirRef.current === d) return
    dirRef.current = d
    setDirState(d)
  }
  const hide = (now = false) => {
    offset.stopAnimation()
    if (now) { offset.setValue(0); progress.setValue(0); setArmed(false); setDir(null); return }
    Animated.parallel([
      Animated.timing(offset, { toValue: 0, duration: 160, easing: Easing.out(Easing.quad), useNativeDriver: true }),
      Animated.timing(progress, { toValue: 0, duration: 160, useNativeDriver: true })
    ]).start(({ finished }) => { if (finished && offset) { setArmed(false); setDir(null) } })
  }

  useImperativeHandle(ref, () => ({
    swipe (x, end) {
      const can = canRef.current()
      if (end) {
        const go = swipeTarget(x, can)
        hide()
        if (go) {
          AccessibilityInfo.announceForAccessibility(go === 'back' ? 'Back' : 'Forward')
          goRef.current(go)
        }
        return
      }
      const d = swipeDir(x)
      if (!d || !can[d]) { if (dirRef.current) hide(true); return }
      offset.stopAnimation()
      setDir(d)
      offset.setValue(swipeOffset(x))
      progress.setValue(swipeProgress(x))
      setArmed(swipeProgress(x) >= 1)
    },
    reset () { hide(true) }
  }))

  if (!dir) return null
  const sign = dir === 'back' ? 1 : -1
  const translateX = Animated.multiply(Animated.subtract(offset, SIZE + 4), sign)
  const opacity = progress.interpolate({ inputRange: [0, 0.25, 1], outputRange: [0, 1, 1] })
  const scale = progress.interpolate({ inputRange: [0, 1], outputRange: [0.6, 1] })
  return (
    <View style={[s.wrap, dir === 'back' ? s.left : s.right]} pointerEvents='none' accessibilityElementsHidden importantForAccessibility='no-hide-descendants'>
      <Animated.View style={[s.circle, armed && s.armed, { opacity, transform: [{ translateX }, { scale }] }]}>
        <Icon name={dir === 'back' ? 'arrow-left' : 'arrow-right'} size={16} color={armed ? t.onAccent : t.textMuted} />
      </Animated.View>
    </View>
  )
})

export default SwipeIndicator

const makeStyles = (t: Theme) =>
  StyleSheet.create({
    wrap: { position: 'absolute', top: 0, bottom: 0, justifyContent: 'center' },
    left: { left: 0 },
    right: { right: 0 },
    circle: {
      width: SIZE,
      height: SIZE,
      borderRadius: SIZE / 2,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: t.surface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.border,
      elevation: 4,
      shadowColor: '#000',
      shadowOpacity: 0.2,
      shadowRadius: 4,
      shadowOffset: { width: 0, height: 2 }
    },
    armed: { backgroundColor: t.accent, borderColor: t.accent }
  })
