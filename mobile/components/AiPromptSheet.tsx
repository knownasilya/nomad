import { useEffect, useMemo, useRef, useState } from 'react'
import { View, Text, Pressable, StyleSheet, useWindowDimensions } from 'react-native'
import BottomSheet from './BottomSheet'
import { SheetScrollView } from './SheetScroll'
import Icon from './Icon'
import { useTheme, radius, space, touch, type Theme } from '../lib/theme'
import type { AiPromptText } from '../lib/aiPrompts'
import type { AiPromptAnswer } from '../lib/useBackend'

export interface AiPrompt extends AiPromptText {
  // The label of the box that makes the yes last longer, as desktop's prompt shows it (the
  // Provider sends it): "Allow api.example.com for 3 months…", or "Don't ask again on …" for a
  // permission desktop keeps for the site. None: the yes is for this answer only.
  similar?: string | null
  // A second, wider choice beside `similar`, which is then the narrower one: "Allow all Linux
  // commands…" beside "Allow commands that start with `git status`…". With it, the sheet offers
  // three choices (this one only, `similar`, `wider`) instead of a box.
  wider?: string | null
  // What the AI says it is doing, in its own few words (ADR-0055): shown first, one short line.
  doing?: string | null
}

type Keep = 'once' | 'similar' | 'wider'

interface Props {
  prompt: AiPrompt | null
  onAnswer: (answer: AiPromptAnswer) => void
}

// The phone's prompt for a relayed AI permission (ADR-0013 §6), drawn like desktop's: what the AI
// wants, the request it would send, the box that makes the yes last longer when the Provider offers
// one, then Deny and Allow. Allow with the box ticked answers 'similar', and the Provider keeps the
// yes where desktop keeps it (send-grants.js for a site the AI sends to, sitedata for the rest, the
// chat for a Linux command). With `wider` too, the box is three choices, and Allow answers the one
// picked. Text in backticks in a label (a command) is drawn as code.
// Closing the sheet any other way (back, a tap outside, dragging it down) denies.
export default function AiPromptSheet ({ prompt, onAnswer }: Props) {
  const t = useTheme()
  const s = useMemo(() => makeStyles(t), [t])
  const { height } = useWindowDimensions()
  const [keep, setKeep] = useState<Keep>('once')
  // The sheet slides away after an answer, still showing the prompt it answered.
  const shown = useRef<AiPrompt | null>(null)
  if (prompt) shown.current = prompt
  const p = prompt || shown.current
  useEffect(() => { setKeep('once') }, [prompt])
  const choices: { value: Keep; label: string }[] = p?.similar && p.wider
    ? [{ value: 'once', label: 'Only this time' }, { value: 'similar', label: p.similar }, { value: 'wider', label: p.wider }]
    : []
  const answer = (): AiPromptAnswer => {
    if (!p?.similar || keep === 'once') return true
    if (keep === 'wider') return p.wider ? 'wider' : true
    return 'similar'
  }

  return (
    <BottomSheet visible={!!prompt} onClose={() => onAnswer(false)} style={s.sheet}>
      {p ? (
        <>
          <SheetScrollView style={{ maxHeight: height * 0.55 }} contentContainerStyle={s.body}>
            {p.doing ? (
              <View style={s.doing} accessibilityLabel={`The AI says it is: ${p.doing}`}>
                <Icon name='robot' size={12} color={t.accent} style={s.doingIcon} />
                <Text style={s.doingText} numberOfLines={2}>{p.doing}</Text>
              </View>
            ) : null}
            <View style={s.head}>
              <View style={s.iconWrap}>
                <Icon name={p.icon} size={16} color={t.accent} />
              </View>
              <Text style={s.title} accessibilityRole='header'>{p.title}</Text>
            </View>
            <Text style={s.message}>{p.message}</Text>
            {p.request.length ? (
              <View style={s.request}>
                {p.request.map((line, i) => (
                  <View key={i} style={s.requestLine}>
                    {line.warn
                      ? (i === 0 || !p.request[i - 1].warn)
                          ? <Icon name='exclamation-triangle' size={12} color={t.warn} style={s.warnIcon} />
                          : <View style={s.warnIcon} />
                      : null}
                    <Text style={[s.requestText, i === 0 && s.requestFirst, line.warn && s.warnText]} selectable>{line.text}</Text>
                  </View>
                ))}
              </View>
            ) : null}
          </SheetScrollView>
          {choices.length ? (
            <View accessibilityRole='radiogroup' style={s.choices}>
              {choices.map((c) => {
                const on = keep === c.value
                return (
                  <Pressable
                    key={c.value}
                    style={s.check}
                    onPress={() => setKeep(c.value)}
                    accessibilityRole='radio'
                    accessibilityState={{ checked: on }}
                    android_ripple={{ color: t.ripple }}
                  >
                    <Icon name={on ? 'dot-circle' : 'circle'} regular size={20} color={on ? t.accent : t.textMuted} />
                    <Text style={s.checkText}>{withCode(c.label, s.code)}</Text>
                  </Pressable>
                )
              })}
            </View>
          ) : p.similar ? (
            <Pressable
              style={s.check}
              onPress={() => setKeep((k) => (k === 'similar' ? 'once' : 'similar'))}
              accessibilityRole='checkbox'
              accessibilityState={{ checked: keep === 'similar' }}
              android_ripple={{ color: t.ripple }}
            >
              <Icon name={keep === 'similar' ? 'check-square' : 'square'} regular={keep !== 'similar'} size={20} color={keep === 'similar' ? t.accent : t.textMuted} />
              <Text style={s.checkText}>{withCode(p.similar, s.code)}</Text>
            </Pressable>
          ) : null}
          <View style={s.actions}>
            <Pressable style={[s.btn, s.btnGhost]} onPress={() => onAnswer(false)} android_ripple={{ color: t.ripple }} accessibilityRole='button'>
              <Text style={s.btnGhostText}>Deny</Text>
            </Pressable>
            <Pressable style={[s.btn, s.btnPrimary]} onPress={() => onAnswer(answer())} android_ripple={{ color: t.ripple }} accessibilityRole='button'>
              <Text style={s.btnText}>Allow</Text>
            </Pressable>
          </View>
        </>
      ) : null}
    </BottomSheet>
  )
}

// A label with `code` in backticks: the code drawn in monospace.
function withCode (label: string, code: object) {
  const parts = label.split('`')
  if (parts.length < 3) return label
  return parts.map((part, i) => (i % 2 ? <Text key={i} style={code}>{part}</Text> : part))
}

function makeStyles (t: Theme) {
  return StyleSheet.create({
    sheet: { backgroundColor: t.surface, paddingHorizontal: space.xl, paddingBottom: space.lg },
    body: { gap: space.md, paddingBottom: space.sm },
    doing: { flexDirection: 'row', alignItems: 'flex-start', gap: space.sm, paddingBottom: space.md, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.border },
    doingIcon: { marginTop: 3 },
    doingText: { flex: 1, fontSize: 14, lineHeight: 19, color: t.textDim },
    head: { flexDirection: 'row', alignItems: 'center', gap: space.md },
    iconWrap: { width: 32, height: 32, borderRadius: radius.pill, backgroundColor: t.trustBg, alignItems: 'center', justifyContent: 'center' },
    title: { flex: 1, fontSize: 17, fontWeight: '600', color: t.text },
    message: { fontSize: 14, lineHeight: 20, color: t.textDim },
    request: { backgroundColor: t.bg, borderWidth: StyleSheet.hairlineWidth, borderColor: t.border, borderRadius: radius.md, padding: space.md, gap: space.xs },
    requestLine: { flexDirection: 'row', alignItems: 'flex-start' },
    requestText: { flex: 1, fontSize: 13, lineHeight: 18, color: t.textDim, fontFamily: 'monospace' },
    requestFirst: { color: t.text },
    warnIcon: { width: 16, marginTop: 3 },
    warnText: { color: t.warn },
    check: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: touch, paddingVertical: space.sm, borderRadius: radius.md, marginTop: space.xs },
    checkText: { flex: 1, color: t.text, fontSize: 14, lineHeight: 19 },
    choices: { marginTop: space.xs },
    code: { fontFamily: 'monospace', fontSize: 13, color: t.text },
    actions: { flexDirection: 'row', gap: space.sm, marginTop: space.md },
    btn: { flex: 1, minHeight: touch, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
    btnGhost: { backgroundColor: t.surfaceAlt },
    btnGhostText: { color: t.text, fontSize: 15, fontWeight: '600' },
    btnPrimary: { backgroundColor: t.accent },
    btnText: { color: t.onAccent, fontSize: 15, fontWeight: '600' }
  })
}
