import { forwardRef, memo, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { View, Text, TextInput, Pressable, Keyboard, Platform, Share, StyleSheet, useWindowDimensions, type ListRenderItem } from 'react-native'
import * as Clipboard from 'expo-clipboard'
import BottomSheet from './BottomSheet'
import { SheetFlatList } from './SheetScroll'
import Icon from './Icon'
import IconButton from './IconButton'
import SiteIcon from './SiteIcon'
import SwipeToDelete from './SwipeToDelete'
import { useTheme, radius, space, type Theme } from '../lib/theme'
import type { SavedSite } from '../lib/usePersistence'
import { useNameMatches, type Names } from '../lib/useNames'
import { useSelectAllOnFocus } from '../lib/selectAllOnFocus'
import { showLabel } from '../lib/tooltip'
import { latestPerSite, sitePages } from '../lib/recents'

// The browser screen opens and closes the card through this handle, so opening it draws only the
// card, never the whole browser screen behind it (its tabs, kept WebViews and address bar).
export interface RecentsSheetHandle {
  // Open the card. `query` is the tab's address: the field starts with it, all selected, so typing
  // replaces it; until it is changed the list isn't filtered by it. `page` is the page the tab
  // shows (none on a new tab): the card's top row is that page, with Copy link, Share and Edit.
  open: (query: string, page?: CurrentPage | null) => void
  close: () => void
}

export interface CurrentPage {
  url: string
  title: string
}

interface Props {
  names: Names
  suggest: (query: string, limit?: number, opts?: { keepExact?: boolean }) => SavedSite[]
  iconFor: (url: string) => string | undefined
  onOpen: (url: string) => void
  // Go (the button or the keyboard's key): open what was typed, an address, a name or a search.
  onGo: (text: string) => void
  // A row swiped away: forget these visits (a drive stays in My Library). Before anything is typed a
  // row stands for its whole site, so that's every page of the site; while typing, just that page.
  onForget: (urls: string[]) => void
}

type Item = SavedSite & { name?: string }

// How many rows to draw as the card opens: more than fit above the keyboard. The rest are drawn
// as the list scrolls to them.
const FIRST_ROWS = 8

// Where an address is typed: a tap on the address bar opens this card with its field focused and the
// keyboard up. Typing filters the recent sites under it; Go (the button at the field's end, or the
// keyboard's key) opens what was typed, and a tap on a row opens that site. The user's names that
// match come first, as on desktop, then the sites and drives visited in this Space, newest first:
// one row per site (its newest page) until something is typed, every matching page after. A recent
// site swiped sideways is forgotten; the user's names can't be swiped (they're kept in Names).
//
// Kept light so it opens at once: it holds its own open state (RecentsSheetHandle), it is drawn
// again only when its props change (the browser screen passes stable ones), it builds its list only
// while open, and the list draws the rows on screen first (FlatList), each row only when it changes.
const RecentsSheet = forwardRef<RecentsSheetHandle, Props>(function RecentsSheet ({ names, suggest, iconFor, onOpen, onGo, onForget }, ref) {
  const t = useTheme()
  const s = useMemo(() => makeStyles(t), [t])
  const { height: screenH } = useWindowDimensions()
  const [visible, setVisible] = useState(false)
  const [query, setQuery] = useState('')
  // The field still holds the tab's address as it came: the list shows every recent site.
  const [edited, setEdited] = useState(false)
  const [page, setPage] = useState<CurrentPage | null>(null)
  const selectAll = useSelectAllOnFocus()
  const armSelectAll = selectAll.arm
  useImperativeHandle(ref, () => ({
    open: (q: string, p?: CurrentPage | null) => { setQuery(q); setEdited(false); setPage(p?.url ? p : null); armSelectAll(); setVisible(true) },
    close: () => setVisible(false)
  }), [armSelectAll])
  const close = useCallback(() => setVisible(false), [])
  const change = useCallback((text: string) => { setQuery(text); setEdited(true) }, [])
  const filter = edited ? query : ''

  // Focus the field once the card's window is up, so the keyboard opens with it. Android drops a
  // focus asked for before that window has focus, hence onShow and a short wait.
  const inputRef = useRef<TextInput>(null)
  const focusTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const focusField = useCallback(() => {
    if (focusTimer.current) clearTimeout(focusTimer.current)
    focusTimer.current = setTimeout(() => { focusTimer.current = null; inputRef.current?.focus() }, 60)
  }, [])
  useEffect(() => () => { if (focusTimer.current) clearTimeout(focusTimer.current) }, [])

  const nameMatches = useNameMatches(names, visible ? filter : '')
  // Every recent page while the list shows one per site, for forgetting a whole site's row.
  const allRecent = useRef<SavedSite[]>([])
  // Built only while the card is open; while it slides away it keeps the list it had.
  const built = useMemo((): Item[] | null => {
    if (!visible) return null
    const named = nameMatches.map((r) => ({ url: `hyper://${r.name}/`, title: r.title || r.url, ts: 0, name: r.name }))
    const seen = new Set(named.map((n) => n.url.toLowerCase()))
    // The page the tab shows is the row at the top, so the list leaves it out until the field changes.
    if (page && !edited) seen.add(page.url.toLowerCase())
    // Before anything is typed, one row per site: the newest page visited there. Typing searches
    // every page.
    let recent: SavedSite[]
    if (filter) {
      allRecent.current = []
      recent = suggest(filter, 50, { keepExact: true })
    } else {
      allRecent.current = suggest('', Infinity, { keepExact: true })
      recent = latestPerSite(allRecent.current)
    }
    recent = recent.filter((r) => !seen.has(r.url.toLowerCase())).slice(0, 50)
    return [...named, ...recent]
  }, [visible, suggest, filter, nameMatches, page, edited])
  const lastItems = useRef<Item[]>([])
  if (built) lastItems.current = built
  const items = built || lastItems.current

  // Through refs, so the rows' tap handler never changes and a row is drawn again only when it does.
  const onOpenRef = useRef(onOpen)
  onOpenRef.current = onOpen
  const onGoRef = useRef(onGo)
  onGoRef.current = onGo
  const onForgetRef = useRef(onForget)
  onForgetRef.current = onForget
  const forget = useCallback((url: string) => {
    const all = allRecent.current
    onForgetRef.current(all.length ? sitePages(all, url) : [url])
  }, [])
  const open = useCallback((url: string) => { Keyboard.dismiss(); setVisible(false); onOpenRef.current(url) }, [])
  const queryRef = useRef(query)
  queryRef.current = query
  const go = useCallback(() => {
    const text = queryRef.current.trim()
    if (!text) return
    Keyboard.dismiss()
    setVisible(false)
    onGoRef.current(text)
  }, [])

  // The page's own actions. Copy keeps the card open (the address is often pasted somewhere next,
  // or a new one typed); Share hands over to Android's share sheet, so the card goes. Edit keeps the
  // address but drops the selection, the cursor at its end, so a part of it can be changed.
  const copyPage = useCallback((url: string) => {
    Clipboard.setStringAsync(url).then(() => showLabel('Link copied')).catch(() => {})
  }, [])
  const sharePage = useCallback((p: CurrentPage) => {
    Keyboard.dismiss()
    setVisible(false)
    Share.share({ message: p.url, title: p.title || undefined }).catch(() => {})
  }, [])
  const editPage = useCallback((url: string) => {
    setQuery(url)
    const input = inputRef.current
    if (!input) return
    input.focus()
    // After the value is in: the field may be laid out again with it first.
    requestAnimationFrame(() => input.setSelection?.(url.length, url.length))
  }, [])

  const q = filter.trim()
  const renderItem: ListRenderItem<Item> = useCallback(({ item, index }) => (
    <Row item={item} divider={index > 0} icon={iconFor(item.url)} onOpen={open} onForget={forget} s={s} t={t} />
  ), [iconFor, open, forget, s, t])

  return (
    <BottomSheet visible={visible} onClose={close} onShow={focusField} style={[s.sheet, { maxHeight: screenH * 0.85 }]}>
      {page ? (
        <PageRow page={page} icon={iconFor(page.url)} onCopy={copyPage} onShare={sharePage} onEdit={editPage} s={s} t={t} />
      ) : (
        <View style={s.head}>
          <Text style={s.title} accessibilityRole='header'>Recent sites</Text>
        </View>
      )}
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
          selectTextOnFocus={selectAll.selectTextOnFocus}
          onFocus={selectAll.onFocus}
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
      <SheetFlatList
        style={s.list}
        data={items}
        keyExtractor={keyOf}
        renderItem={renderItem}
        initialNumToRender={FIRST_ROWS}
        maxToRenderPerBatch={FIRST_ROWS}
        windowSize={3}
        keyboardShouldPersistTaps='handled'
        bounces={false}
        ListEmptyComponent={<Text style={s.empty}>{q ? `No recent sites match “${q}”.` : 'Pages you visit appear here.'}</Text>}
      />
    </BottomSheet>
  )
})

export default memo(RecentsSheet)

const keyOf = (it: Item) => it.url

interface PageRowProps {
  page: CurrentPage
  icon: string | undefined
  onCopy: (url: string) => void
  onShare: (page: CurrentPage) => void
  onEdit: (url: string) => void
  s: ReturnType<typeof makeStyles>
  t: Theme
}

// The page the tab shows, at the top of the card, as Chrome shows it over its suggestions: what it
// is, and the three things done most with its address. Copy says so for a moment (its icon turns to
// a check) as well as with Android's toast.
const PageRow = memo(function PageRow ({ page, icon, onCopy, onShare, onEdit, s, t }: PageRowProps) {
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current) }, [])
  useEffect(() => { setCopied(false) }, [page.url])
  const copy = () => {
    onCopy(page.url)
    setCopied(true)
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => { timer.current = null; setCopied(false) }, 1500)
  }
  const title = page.title && page.title !== page.url ? page.title : ''
  return (
    <View style={s.page}>
      <SiteIcon url={page.url} title={page.title || page.url} uri={icon} size={28} />
      <View style={s.text} accessible accessibilityLabel={title ? `This page: ${title}, ${page.url}` : `This page: ${page.url}`}>
        <Text numberOfLines={1} style={s.rowTitle}>{title || page.url}</Text>
        {title ? <Text numberOfLines={1} style={s.rowUrl}>{page.url}</Text> : null}
      </View>
      <View style={s.pageActions}>
        <IconButton icon={copied ? 'check' : 'copy'} regular={!copied} label={copied ? 'Link copied' : 'Copy link'} onPress={copy} size={17} color={copied ? t.accent : t.textDim} />
        <IconButton icon='share-alt' label='Share…' onPress={() => onShare(page)} size={17} />
        <IconButton icon='pen' label='Edit address' onPress={() => onEdit(page.url)} size={16} />
      </View>
    </View>
  )
})

interface RowProps {
  item: Item
  divider: boolean
  icon: string | undefined
  onOpen: (url: string) => void
  onForget: (url: string) => void
  s: ReturnType<typeof makeStyles>
  t: Theme
}

const FORGET_ACTION = [{ name: 'delete', label: 'Remove from recent sites' }]

// One site. Typing makes new items for the same sites, so a row compares what it shows. A recent
// site can be swiped away (TalkBack: the row's Remove action); a name can't.
const Row = memo(function Row ({ item: it, divider, icon, onOpen, onForget, s, t }: RowProps) {
  const row = (
    <Pressable
      style={({ pressed }) => [s.row, divider && s.divider, pressed && Platform.OS !== 'android' && s.pressed]}
      android_ripple={{ color: t.ripple }}
      onPress={() => onOpen(it.url)}
      accessibilityRole='button'
      accessibilityLabel={it.name ? `${it.title}, your name ${it.name}` : `${it.title}, ${it.url}`}
      accessibilityActions={it.name ? undefined : FORGET_ACTION}
      onAccessibilityAction={(e) => { if (e.nativeEvent.actionName === 'delete') onForget(it.url) }}
    >
      <SiteIcon url={it.url} title={it.title} uri={icon} size={28} />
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
  )
  return it.name ? row : <SwipeToDelete onDelete={() => onForget(it.url)} background={t.surface}>{row}</SwipeToDelete>
}, (a, b) => a.item.url === b.item.url && a.item.title === b.item.title && a.item.name === b.item.name &&
  a.divider === b.divider && a.icon === b.icon && a.onOpen === b.onOpen && a.onForget === b.onForget && a.s === b.s && a.t === b.t)

function makeStyles (t: Theme) {
  return StyleSheet.create({
    sheet: { backgroundColor: t.surface, paddingBottom: space.sm },
    head: { paddingHorizontal: space.xl, paddingBottom: space.md },
    title: { color: t.text, fontSize: 16, fontWeight: '600' },
    page: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingLeft: space.xl - 4, paddingRight: space.xs, marginTop: -space.sm, marginBottom: space.xs },
    pageActions: { flexDirection: 'row', alignItems: 'center' },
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
