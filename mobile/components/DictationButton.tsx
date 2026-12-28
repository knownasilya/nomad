import { useEffect, useRef } from 'react'
import { ActivityIndicator, Animated, Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native'
import { useTheme, touch } from '../lib/theme'
import { showLabel } from '../lib/tooltip'
import { languageByCode, levelRing } from '../lib/dictation'
import { stopDownload, type useDictation } from '../lib/useDictation'
import Icon from './Icon'

type Dictation = ReturnType<typeof useDictation>

// The microphone beside a text field (lib/useDictation.ts). Idle: a microphone. While it gets
// ready: a spinner, or how much of the speech model has downloaded (a tap stops the download).
// While listening: a red stop button with a ring that swells with your voice; a tap ends it, and
// the last words go in.
export default function DictationButton ({ d, size = 18, style }: { d: Dictation; size?: number; style?: StyleProp<ViewStyle> }) {
  const t = useTheme()
  const ring = useRef(new Animated.Value(0)).current
  useEffect(() => {
    Animated.timing(ring, { toValue: d.active ? levelRing(d.level) : 0, duration: 90, useNativeDriver: true }).start()
  }, [d.active, d.level, ring])

  const lang = languageByCode(d.lang)?.name ?? d.lang
  const dl = d.downloading
  const pct = d.pct
  const label = d.active
    ? 'Stop dictation'
    : dl ? `Downloading the speech model${pct != null ? `, ${pct}%` : ''}. Tap to stop`
      : d.state === 'preparing' ? 'Getting dictation ready'
        : `Dictate in ${lang}`
  const onPress = dl ? stopDownload : d.state === 'preparing' ? undefined : d.toggle

  return (
    <Pressable
      onPress={onPress}
      onLongPress={() => showLabel(label)}
      accessibilityRole='button'
      accessibilityLabel={label}
      accessibilityState={{ busy: d.state === 'preparing' || d.state === 'finishing', selected: d.active }}
      android_ripple={{ color: t.ripple, borderless: true, radius: touch / 2 }}
      hitSlop={4}
      style={[s.btn, style]}
    >
      {d.active ? (
        <View style={s.center}>
          <Animated.View
            pointerEvents='none'
            style={[s.ring, { backgroundColor: t.danger, opacity: 0.22, transform: [{ scale: ring.interpolate({ inputRange: [0, 1], outputRange: [1, 1.55] }) }] }]}
          />
          <View style={[s.stop, { backgroundColor: t.danger }]}>
            {d.state === 'finishing'
              ? <ActivityIndicator size='small' color='#fff' />
              : <Icon name='stop' size={11} color='#fff' />}
          </View>
        </View>
      ) : dl ? (
        <View style={[s.progress, { borderColor: t.accent }]}>
          <Text style={[s.pct, { color: t.accent }]}>{pct != null ? `${pct}%` : '…'}</Text>
        </View>
      ) : d.state === 'preparing' ? (
        <ActivityIndicator size='small' color={t.accent} />
      ) : (
        <Icon name='microphone' size={size} color={t.textDim} />
      )}
    </Pressable>
  )
}

const s = StyleSheet.create({
  btn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  center: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center' },
  ring: { position: 'absolute', width: 32, height: 32, borderRadius: 16 },
  stop: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  progress: { width: 32, height: 32, borderRadius: 16, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  pct: { fontSize: 9, fontWeight: '700' }
})
