import { useMemo, type Ref } from 'react'
import { View, TextInput, Text, StyleSheet } from 'react-native'
import { useTheme, radius, type Theme } from '../lib/theme'
import IconButton from './IconButton'

interface Props {
  query: string
  onChangeText: (text: string) => void
  // What the page answered for the query: how many matches, and which one is on screen (from 0).
  // null while it hasn't answered yet.
  result: { count: number; index: number } | null
  onNext: () => void
  onPrev: () => void
  onClose: () => void
  topInset?: number
  inputRef?: Ref<TextInput>
}

// Find in page, in place of the address bar as in Chrome: the words to find, "3/12", up and down
// to step through the matches, and back to close. The page draws the matches (lib/findInPage.ts).
export default function FindBar ({ query, onChangeText, result, onNext, onPrev, onClose, topInset = 0, inputRef }: Props) {
  const t = useTheme()
  const s = useMemo(() => makeStyles(t), [t])
  const count = result?.count ?? 0
  const none = !!query && !!result && count === 0
  const where = !query || !result ? '' : count ? `${result.index + 1}/${count}` : '0/0'
  return (
    <View style={[s.bar, { paddingTop: topInset }]}>
      <View style={s.row}>
        <IconButton icon='arrow-left' label='Close find in page' onPress={onClose} color={t.textDim} />
        <View style={[s.inputWrap, none && s.inputNone]}>
          <TextInput
            ref={inputRef}
            style={s.input}
            value={query}
            onChangeText={onChangeText}
            onSubmitEditing={onNext}
            placeholder='Find in page'
            placeholderTextColor={t.textMuted}
            selectionColor={t.selection}
            cursorColor={t.text}
            autoCapitalize='none'
            autoCorrect={false}
            returnKeyType='search'
            submitBehavior='submit'
            autoFocus
            accessibilityLabel='Find in page'
          />
          {where ? (
            <Text style={[s.count, none && s.countNone]} accessibilityLiveRegion='polite' accessibilityLabel={count ? `Match ${result!.index + 1} of ${count}` : 'No matches'}>
              {where}
            </Text>
          ) : null}
        </View>
        <IconButton icon='chevron-up' label='Previous match' onPress={onPrev} disabled={!count} size={16} style={s.step} />
        <IconButton icon='chevron-down' label='Next match' onPress={onNext} disabled={!count} size={16} style={s.step} />
      </View>
    </View>
  )
}

function makeStyles (t: Theme) {
  return StyleSheet.create({
    bar: { backgroundColor: t.bg },
    // The address bar's height, so the page doesn't move when one takes the other's place.
    row: { flexDirection: 'row', alignItems: 'center', paddingLeft: 2, paddingTop: 4, paddingBottom: 6, height: 58 },
    inputWrap: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: t.inputBg,
      borderRadius: radius.pill,
      borderWidth: 1,
      borderColor: t.accent,
      paddingLeft: 14,
      paddingRight: 12,
      height: 44
    },
    inputNone: { borderColor: t.danger },
    input: { flex: 1, color: t.text, fontSize: 15, padding: 0 },
    count: { color: t.textMuted, fontSize: 13, marginLeft: 8, fontVariant: ['tabular-nums'] },
    countNone: { color: t.danger },
    step: { width: 42 }
  })
}
