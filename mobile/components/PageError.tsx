import { useMemo } from 'react'
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { useTheme, radius, space, touch, type Theme } from '../lib/theme'
import { describePageError } from '../lib/pageErrors'
import Icon from './Icon'

interface Props {
  // The address the tab was loading.
  url: string
  // What the WebView reported (react-native-webview's renderError arguments).
  code?: number
  description?: string
  onRetry: () => void
  // Opens an address in this tab: the https:// version of a failed http:// page.
  onNavigate: (url: string) => void
}

// The page a web tab shows when its page doesn't load, in place of react-native-webview's raw
// "Error loading page / Domain / Error Code" view. It says what went wrong in words
// (lib/pageErrors.ts), keeps the error's own name small underneath as Chrome does, and offers
// Try again and, for an http:// page, the secure address. It covers the WebView, in the app's colors.
export default function PageError ({ url, code, description, onRetry, onNavigate }: Props) {
  const t = useTheme()
  const s = useMemo(() => makeStyles(t), [t])
  const view = describePageError({ url, code, description })
  return (
    <ScrollView style={s.root} contentContainerStyle={s.content}>
      <Icon name={view.icon} size={40} color={view.kind === 'certificate' ? t.danger : t.textMuted} style={s.icon} />
      <Text style={s.title} accessibilityRole='header'>{view.title}</Text>
      <Text style={s.message}>{view.message}</Text>
      {url ? <Text style={s.url} numberOfLines={2} selectable>{url}</Text> : null}
      {view.detail ? <Text style={s.detail} selectable>{view.detail}</Text> : null}
      <View style={s.actions}>
        <Pressable
          style={[s.btn, s.btnPrimary]}
          onPress={onRetry}
          android_ripple={{ color: t.ripple }}
          accessibilityRole='button'
        >
          <Icon name='redo' size={13} color={t.onAccent} />
          <Text style={s.btnPrimaryText}>Try again</Text>
        </Pressable>
        {view.secureUrl ? (
          <Pressable
            style={[s.btn, s.btnGhost]}
            onPress={() => onNavigate(view.secureUrl!)}
            android_ripple={{ color: t.ripple }}
            accessibilityRole='button'
            accessibilityHint={view.secureUrl}
          >
            <Icon name='lock' size={13} color={t.text} />
            <Text style={s.btnGhostText}>Open with https://</Text>
          </Pressable>
        ) : null}
      </View>
    </ScrollView>
  )
}

function makeStyles (t: Theme) {
  return StyleSheet.create({
    // react-native-webview lays the error view over the WebView; this one fills it.
    root: { ...StyleSheet.absoluteFillObject, backgroundColor: t.bg },
    content: { flexGrow: 1, justifyContent: 'center', paddingHorizontal: space.xl + space.sm, paddingVertical: space.xl * 2 },
    icon: { marginBottom: space.lg },
    title: { fontSize: 22, fontWeight: '700', color: t.text, marginBottom: space.sm },
    message: { fontSize: 15, lineHeight: 22, color: t.textDim },
    url: { fontSize: 13, lineHeight: 18, color: t.textMuted, marginTop: space.md },
    detail: { fontSize: 12, color: t.textMuted, marginTop: space.xs, fontFamily: 'monospace' },
    actions: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, marginTop: space.xl },
    btn: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: touch, borderRadius: radius.pill, paddingHorizontal: space.lg + space.xs, overflow: 'hidden' },
    btnPrimary: { backgroundColor: t.accent },
    btnPrimaryText: { color: t.onAccent, fontSize: 15, fontWeight: '600' },
    btnGhost: { backgroundColor: t.surfaceAlt },
    btnGhostText: { color: t.text, fontSize: 15, fontWeight: '600' }
  })
}
