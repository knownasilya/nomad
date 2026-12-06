import { useEffect, useMemo, useRef, useState } from 'react'
import { View, Text, TextInput, Pressable, ScrollView, Keyboard, Platform, StyleSheet, useWindowDimensions } from 'react-native'
import BottomSheet from './BottomSheet'
import Icon from './Icon'
import IconButton from './IconButton'
import SiteIcon from './SiteIcon'
import { useTheme, radius, space, type Theme } from '../lib/theme'
import type { SavedSite } from '../lib/usePersistence'
import { useNameMatches, type Names } from '../lib/useNames'

interface Props {
  visible: boolean
  onClose: () => void
  // The tab's address when the card opens. The field starts with it, all selected, so typing
  // replaces it; until it is changed the list isn't filtered by it.
  initialQuery: string
  names: Names
  suggest: (query: string, limit?: number, opts?: { keepExact?: boolean }) => SavedSite[]
  iconFor: (url: string) => string | undefined
  onOpen: (url: string) => void
  // Go (the button or the keyboard's key): open what was typed, an address, a name or a search.
  onGo: (text: string) => void
}

// Where an address is typed: a tap on the address bar opens this card with its field focused and the
// keyboard up. Typing filters the recent sites under it; Go (the button at the field's end, or the
// keyboard's key) opens what was typed, and a tap on a row opens that site. The user's names that
// match come first, as on desktop, then the sites and drives visited in this Space, newest first.
export default function RecentsSheet ({ visible, onClose, initialQuery, names, suggest, iconFor, onOpen, onGo }: Props) {
  const t = useTheme()
  const s = useMemo(() => makeStyles(t), [t])
  const { height: screenH } = useWindowDimensions()
  const [query, setQuery] = useState(initialQuery)
  // The field still holds the tab's address as it came: the list shows every recent site.
  const [edited, setEdited] = useState(false)
  // Each opening starts from the tab's address.
  useEffect(() => { if (visible) { setQuery(initialQuery); setEdited(false) } }, [visible, initialQuery])
  const change = (text: string) => { setQuery(text); setEdited(true) }
  const filter = edited ? query : ''

  // Focus the field once the card's window is up, so the keyboard opens with it. Android drops a
  // focus asked for before that window has focus, hence onShow and a short wait.
  const inputRef = useRef<TextInput>(null)
  const focusTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const focusField = () => {
    if (focusTimer.current) clearTimeout(focusTimer.current)
    focusTimer.current = setTimeout(() => { focusTimer.current = null; inputRef.current?.focus() }, 60)
  }
  useEffect(() => () => { if (focusTimer.current) clearTimeout(focusTimer.current) }, [])

  const nameMatches = useNameMatches(names, filter)
  const items = useMemo((): Array<SavedSite & { name?: string }> => {
    const named = nameMatches.map((r) => ({ url: `hyper://${r.name}/`, title: r.title || r.url, ts: 0, name: r.name }))
    const seen = new Set(named.map((n) => n.url.toLowerCase()))
    const recent = suggest(filter, 50, { keepExact: true }).filter((r) => !seen.has(r.url.toLowerCase()))
    return [...named, ...recent]
  }, [suggest, filter, nameMatches])

  const open = (url: string) => { Keyboard.dismiss(); onClose(); onOpen(url) }
  const q = filter.trim()
  const go = () => {
    const text = query.trim()
    if (!text) return
    Keyboard.dismiss()
    onClose()
    onGo(text)
  }

  return (
    <BottomSheet visible={visible} onClose={onClose} onShow={focusField} style={[s.sheet, { maxHeight: screenH * 0.85 }]}>
      <View style={s.head}>
        <Text style={s.title} accessibilityRole='header'>Recent sites</Text>
      </View>
      <View style={s.searchWrap}>
        <Icon name='search' size={14} color={t.textMuted} />
        <TextInput
          ref={inputRef}
          style={s.search}
          value={query}
          onChangeText={change}
          onSubmitEditing={go}
          placeholder='Search or enter address'
          placeholderTextColor={t.textMuted}
          // The address is all selected on focus, so the highlight must stay see-through: a solid
          // highlight in the text's own color hid the words. The cursor and handles stay solid.
          selectionColor={t.selection}
          cursorColor={t.text}
          selectionHandleColor={t.accent}
          autoCapitalize='none'
          autoCorrect={false}
          keyboardType='url'
          returnKeyType='go'
          selectTextOnFocus
          accessibilityLabel='Search or enter address'
        />
        {query ? (
          <IconButton icon='times-circle' label='Clear' onPress={() => change('')} size={16} color={t.textMuted} ripple={t.ripple} style={s.clear} />
        ) : null}
        <IconButton
          icon='arrow-right'
          label='Go'
          onPress={go}
          disabled={!query.trim()}
          size={15}
          color={query.trim() ? t.onAccent : t.textMuted}
          ripple={t.ripple}
          style={[s.goBtn, query.trim() ? { backgroundColor: t.accent } : null]}
        />
      </View>
      <ScrollView style={s.list} keyboardShouldPersistTaps='handled' bounces={false}>
        {items.length === 0 ? (
          <Text style={s.empty}>{q ? `No recent sites match “${q}”.` : 'Pages you visit appear here.'}</Text>
        ) : items.map((it, i) => (
          <Pressable
            key={it.url}
            style={({ pressed }) => [s.row, i > 0 && s.divider, pressed && Platform.OS !== 'android' && s.pressed]}
            android_ripple={{ color: t.ripple }}
            onPress={() => open(it.url)}
            accessibilityRole='button'
            accessibilityLabel={it.name ? `${it.title}, your name ${it.name}` : `${it.title}, ${it.url}`}
          >
            <SiteIcon url={it.url} title={it.title} uri={iconFor(it.url)} size={28} />
            <View style={s.text}>
              <Text numberOfLines={1} style={s.rowTitle}>{it.title}</Text>
              {it.name ? (
                <View style={s.nameRow}>
                  <View style={s.nameTag}>
                    <Icon name='check' size={9} color={t.onAccent} />
                    <Text numberOfLines={1} style={s.nameTagText}>{it.name}</Text>
                  </View>
                </View>
              ) : (
                <Text numberOfLines={1} style={s.rowUrl}>{it.url}</Text>
              )}
            </View>
          </Pressable>
        ))}
      </ScrollView>
    </BottomSheet>
  )
}

function makeStyles (t: Theme) {
  return StyleSheet.create({
    sheet: { backgroundColor: t.surface, paddingBottom: space.sm },
    head: { paddingHorizontal: space.xl, paddingBottom: space.md },
    title: { color: t.text, fontSize: 16, fontWeight: '600' },
    searchWrap: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      height: 44,
      marginHorizontal: space.lg,
      marginBottom: space.sm,
      paddingLeft: 14,
      paddingRight: 4,
      borderRadius: radius.pill,
      backgroundColor: t.inputBg,
      borderWidth: 1,
      borderColor: t.border
    },
    search: { flex: 1, color: t.text, fontSize: 15, padding: 0 },
    clear: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
    goBtn: { width: 36, height: 36, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center' },
    list: { flexGrow: 0, flexShrink: 1 },
    row: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 56, paddingHorizontal: space.xl - 4 },
    divider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.border },
    pressed: { backgroundColor: t.surfaceAlt },
    text: { flex: 1, paddingVertical: space.sm },
    rowTitle: { color: t.text, fontSize: 15, fontWeight: '500' },
    rowUrl: { color: t.textMuted, fontSize: 12, marginTop: 1 },
    nameRow: { flexDirection: 'row', marginTop: 3 },
    nameTag: { flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: t.secure, borderRadius: radius.pill, paddingHorizontal: 7, paddingVertical: 2, maxWidth: 200 },
    nameTagText: { color: t.onAccent, fontSize: 11, fontWeight: '700' },
    empty: { color: t.textMuted, fontSize: 13, paddingHorizontal: space.xl, paddingVertical: space.lg, lineHeight: 19 }
  })
}
