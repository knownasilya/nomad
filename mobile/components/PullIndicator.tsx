import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { AccessibilityInfo, ActivityIndicator, Animated, Easing, StyleSheet, View } from 'react-native'
import Icon from './Icon'
import { useTheme, type Theme } from '../lib/theme'
import { PULL_MAX_SPIN, PULL_MIN_SPIN, PULL_REST_OFFSET, pullOffset, pullProgress, shouldRefresh } from '../lib/pullToRefresh'

// The circle that comes down over a page as you pull it down at its top (lib/pullToRefresh.ts),
// as in Chrome: its arrow turns as you pull, turns blue once letting go will reload, then spins
// while the page loads again. It sits over the content area and never takes a touch.

export interface PullIndicatorHandle {
  // A pull message from the page on screen: how far the finger has pulled, and whether it let go.
  pull: (y: number, end: boolean) => void
  // Another tab came on screen: put the circle away.
  reset: () => void
}

interface Props {
  // The tab's page is loading: the circle spins until it isn't.
  loading: boolean
  onRefresh: () => void
}

const SIZE = 40
type Phase = 'idle' | 'pull' | 'spin'

const PullIndicator = forwardRef<PullIndicatorHandle, Props>(function PullIndicator ({ loading, onRefresh }, ref) {
  const t = useTheme()
  const s = useMemo(() => makeStyles(t), [t])
  const offset = useRef(new Animated.Value(0)).current
  const progress = useRef(new Animated.Value(0)).current
  const [phase, setPhaseState] = useState<Phase>('idle')
  const phaseRef = useRef<Phase>('idle')
  const [armed, setArmedState] = useState(false)
  const armedRef = useRef(false)
  const spunAt = useRef(0)
  const refreshRef = useRef(onRefresh)
  refreshRef.current = onRefresh

  const setPhase = useCallback((p: Phase) => { phaseRef.current = p; setPhaseState(p) }, [])
  const setArmed = useCallback((a: boolean) => {
    if (armedRef.current === a) return
    armedRef.current = a
    setArmedState(a)
  }, [])

  const hide = useCallback((now = false) => {
    offset.stopAnimation()
    if (now) {
      offset.setValue(0)
      progress.setValue(0)
      setArmed(false)
      setPhase('idle')
      return
    }
    // Pulling again while it goes back up takes it from where it is.
    phaseRef.current = 'idle'
    Animated.parallel([
      Animated.timing(offset, { toValue: 0, duration: 200, easing: Easing.out(Easing.quad), useNativeDriver: true }),
      Animated.timing(progress, { toValue: 0, duration: 200, useNativeDriver: true })
    ]).start(({ finished }) => {
      if (!finished || phaseRef.current !== 'idle') return
      setArmed(false)
      setPhase('idle')
    })
  }, [offset, progress, setArmed, setPhase])

  useImperativeHandle(ref, () => ({
    pull (y, end) {
      if (phaseRef.current === 'spin') return
      if (!end) {
        if (phaseRef.current !== 'pull') { offset.stopAnimation(); progress.stopAnimation(); setPhase('pull') }
        offset.setValue(pullOffset(y))
        progress.setValue(pullProgress(y))
        setArmed(shouldRefresh(y))
        return
      }
      if (phaseRef.current !== 'pull') return
      if (!shouldRefresh(y)) { hide(); return }
      spunAt.current = Date.now()
      setPhase('spin')
      progress.setValue(1)
      Animated.spring(offset, { toValue: PULL_REST_OFFSET, useNativeDriver: true, friction: 7 }).start()
      AccessibilityInfo.announceForAccessibility('Reloading')
      refreshRef.current()
    },
    reset () { hide(true) }
  }), [hide, offset, progress, setArmed, setPhase])

  // While it spins: at least PULL_MIN_SPIN (the reload's first navigation event can come a moment
  // after reload()), then until the page has loaded, and never past PULL_MAX_SPIN.
  useEffect(() => {
    if (phase !== 'spin') return
    const now = Date.now()
    const wait = loading
      ? spunAt.current + PULL_MAX_SPIN - now
      : spunAt.current + PULL_MIN_SPIN - now
    const timer = setTimeout(() => hide(), Math.max(0, wait))
    return () => clearTimeout(timer)
  }, [phase, loading, hide])

  if (phase === 'idle') return null
  const translateY = Animated.subtract(offset, SIZE + 4)
  const opacity = progress.interpolate({ inputRange: [0, 0.25, 1], outputRange: [0, 1, 1] })
  const scale = progress.interpolate({ inputRange: [0, 1], outputRange: [0.6, 1] })
  const rotate = progress.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '300deg'] })
  return (
    <View style={s.wrap} pointerEvents='none' accessibilityElementsHidden importantForAccessibility='no-hide-descendants'>
      <Animated.View style={[s.circle, { opacity, transform: [{ translateY }, { scale }] }]}>
        {phase === 'spin'
          ? <ActivityIndicator size='small' color={t.accent} />
          : (
            <Animated.View style={{ transform: [{ rotate }] }}>
              <Icon name='redo-alt' size={16} color={armed ? t.accent : t.textMuted} />
            </Animated.View>
            )}
      </Animated.View>
    </View>
  )
})

export default PullIndicator

const makeStyles = (t: Theme) =>
  StyleSheet.create({
    wrap: { position: 'absolute', top: 0, left: 0, right: 0, alignItems: 'center' },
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
    }
  })
