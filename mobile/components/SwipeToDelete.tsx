import { useEffect, useMemo, useRef, type ReactNode } from 'react'
import { Animated, PanResponder, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native'
import Icon from './Icon'
import { useTheme } from '../lib/theme'

interface Props {
  // Called once the row has slid off the screen. The list then leaves the item out.
  onDelete: () => void
  // What the swipe does, shown behind the row as it moves ("Remove").
  label?: string
  // The row's own color, which covers the red strip until it moves. Defaults to the list card's.
  background?: string
  style?: StyleProp<ViewStyle>
  children: ReactNode
}

// The strip's red, deep enough for white words in both schemes (dark's own danger is a light red,
// made for text on dark gray).
const STRIP = { light: '#d11a1a', dark: '#c0392b' }

// How far a finger moves sideways before the row follows it (and a tap or a scroll stops counting).
const SLOP = 12
// A swipe past this share of the row's width, or a quick flick, removes it.
const DISTANCE = 0.4
const FLICK = 0.6 // px per ms

// A list row that a sideways swipe, either way, slides off and removes, as in Android's lists.
// Behind it, the way it moves, a red strip says what happens. A tap on the row and the list's
// vertical scroll still work: the row only takes a touch that moves sideways first. Screen readers
// can't swipe a row: give the row's own button an accessibility action that does the same.
//
// No gesture library: a PanResponder feeds the offset from JS, and the slide off and the spring back
// run on the native driver (setValue reaches a native-driven value too, as in BottomSheet).
export default function SwipeToDelete ({ onDelete, label = 'Remove', background, style, children }: Props) {
  const t = useTheme()
  const x = useRef(new Animated.Value(0)).current
  const width = useRef(0)
  const gone = useRef(false)
  const deleteRef = useRef(onDelete)
  deleteRef.current = onDelete
  const resetTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => { if (resetTimer.current) clearTimeout(resetTimer.current) }, [])

  const pan = useMemo(() => {
    const back = () => Animated.spring(x, { toValue: 0, useNativeDriver: true, bounciness: 0 }).start()
    return PanResponder.create({
      onMoveShouldSetPanResponder: (_, g) => !gone.current && Math.abs(g.dx) > SLOP && Math.abs(g.dx) > Math.abs(g.dy) * 2,
      // Once the row follows the finger, the list mustn't take the touch back to scroll.
      onPanResponderTerminationRequest: () => false,
      onPanResponderMove: (_, g) => x.setValue(g.dx),
      onPanResponderRelease: (_, g) => {
        const w = width.current || 360
        const far = Math.abs(g.dx) > w * DISTANCE
        const flick = Math.abs(g.vx) > FLICK && Math.abs(g.dx) > SLOP * 3 && Math.sign(g.vx) === Math.sign(g.dx)
        if (!far && !flick) return back()
        gone.current = true
        Animated.timing(x, { toValue: Math.sign(g.dx) * w, duration: 160, useNativeDriver: true }).start(() => {
          deleteRef.current()
          // The list drops the row; if it is still here (the delete didn't happen), bring it back.
          resetTimer.current = setTimeout(() => { gone.current = false; x.setValue(0) }, 600)
        })
      },
      onPanResponderTerminate: back
    })
  }, [x])

  // The strip's words sit on the side the row uncovers: the left when it moves right.
  const leftShows = x.interpolate({ inputRange: [0, SLOP * 2], outputRange: [0, 1], extrapolate: 'clamp' })
  const rightShows = x.interpolate({ inputRange: [-SLOP * 2, 0], outputRange: [1, 0], extrapolate: 'clamp' })
  const strip = (
    <>
      <Icon name='trash-alt' size={15} color='#fff' />
      <Text style={s.label}>{label}</Text>
    </>
  )

  return (
    <View style={[s.wrap, style]} onLayout={(e) => { width.current = e.nativeEvent.layout.width }}>
      <View style={[StyleSheet.absoluteFill, { backgroundColor: STRIP[t.scheme] }]} importantForAccessibility='no-hide-descendants' accessibilityElementsHidden>
        <Animated.View style={[s.side, s.left, { opacity: leftShows }]}>{strip}</Animated.View>
        <Animated.View style={[s.side, s.right, { opacity: rightShows }]}>{strip}</Animated.View>
      </View>
      <Animated.View style={{ backgroundColor: background ?? t.surface, transform: [{ translateX: x }] }} {...pan.panHandlers}>
        {children}
      </Animated.View>
    </View>
  )
}

const s = StyleSheet.create({
  wrap: { overflow: 'hidden' },
  side: { position: 'absolute', top: 0, bottom: 0, flexDirection: 'row', alignItems: 'center', gap: 8 },
  left: { left: 20 },
  right: { right: 20 },
  label: { color: '#fff', fontSize: 14, fontWeight: '600' }
})
