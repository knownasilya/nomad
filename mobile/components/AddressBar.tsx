import { useMemo, useRef, type Ref } from 'react'
import { View, TextInput, Text, Pressable, ActivityIndicator, Animated, PanResponder, StyleSheet } from 'react-native'
import { useTheme, radius, type Theme } from '../lib/theme'
import { tintTheme } from '../lib/siteTheme'
import type { DriveType } from '../lib/hyperUrl'
import Icon, { type IconName } from './Icon'
import IconButton from './IconButton'

interface Props {
  value: string
  onChangeText: (t: string) => void
  onSubmit: () => void
  onReload: () => void
  loading: boolean
  isHyper: boolean
  driveType: DriveType
  // The bar is in its editing layout (the field takes the whole row). The browser owns this, not the
  // field's own focus events, so leaving the bar (back, a navigation, a tab switch, the app going to
  // the background) always brings the Space, AI, tab and menu buttons back.
  editing: boolean
  onFocus?: () => void
  onBlur?: () => void
  onRecents: () => void // the clock button: a card of recent sites, filtered by what's typed
  hasDraft?: boolean // drive has unpublished draft changes (ADR-0012)
  draftPreviewing?: boolean // this tab is rendering the merged draft
  onToggleDraft?: () => void
  siteName?: string // the user's own name for this drive (ADR-0018), shown in a green tag
  inputRef?: Ref<TextInput> // lets the browser focus the field, e.g. on a new tab from the tab grid
  canReload?: boolean // false on a new tab, which has nothing to reload or connect to
  tint?: string // the site's theme color (lib/siteTheme.ts); the app's own colors without one
  topInset?: number // the status bar's height: the bar paints behind it, in its own color
  space: { name: string; color: string; onPress: () => void }
  aiOpen?: boolean
  onAi: () => void
  tabCount: number
  onTabs: () => void
  onNewTab: () => void // a long press on the tab count, as in Chrome
  onMenu: () => void
  // A swipe sideways along the bar switches to the next (1, a swipe to the left) or previous (-1)
  // tab, as in Chrome. Returns false when there is no tab that way.
  onSwipeTab?: (dir: 1 | -1) => boolean
}

// How far the finger must go along the bar before the swipe switches tabs.
const SWIPE_SWITCH = 72

// The browser's one bar, at the top as in Chrome: the Space, the address field (a leading trust icon,
// a lock for https or the peer-to-peer mark for hyper:// as on desktop, and the Draft preview
// toggle), the AI, the tab grid and the menu. Back is the system back; forward, reload and the rest
// are in the menu, as in Chrome, which leaves the address room. While the field has focus it takes
// the whole row; its trailing buttons clear it and open the recent-sites card (there's no dropdown
// under the field), and the keyboard's Go key opens what was typed. The bar takes on the site's
// theme color when it has one. A swipe along it switches to the tab beside this one.
export default function AddressBar (props: Props) {
  const { value, onChangeText, onSubmit, onReload, loading, isHyper, editing: focused, onFocus, onBlur, onRecents, hasDraft, draftPreviewing, onToggleDraft, siteName, inputRef, canReload = true, tint, topInset = 0, space, aiOpen, onAi, tabCount, onTabs, onNewTab, onMenu, onSwipeTab } = props
  const base = useTheme()
  const t = useMemo(() => tintTheme(base, tint), [base, tint])
  const s = useMemo(() => makeStyles(t, !!tint), [t, tint])
  const secure = /^https:\/\//i.test(value)
  const lead: IconName = focused || !value ? 'search' : isHyper ? 'share-alt' : secure ? 'lock' : 'info-circle'
  // On a site's color, the green and blue marks could vanish; the bar's own text color can't.
  const trustColor = tint ? t.textDim : t.secure

  // Swipe along the bar to switch tabs. The bar claims a move only once it is clearly sideways, so
  // taps still reach its buttons and the field; the field follows the finger, then springs back.
  // JS driver throughout: the pan sets the value from JS, and one value can't use both drivers.
  const dx = useRef(new Animated.Value(0)).current
  const swipe = useRef(onSwipeTab)
  swipe.current = onSwipeTab
  const editingRef = useRef(focused)
  editingRef.current = focused
  const pan = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponderCapture: (_, g) =>
      !editingRef.current && !!swipe.current && Math.abs(g.dx) > 16 && Math.abs(g.dx) > Math.abs(g.dy) * 2,
    onPanResponderTerminationRequest: () => false,
    onPanResponderMove: (_, g) => dx.setValue(Math.max(-120, Math.min(120, g.dx * 0.6))),
    onPanResponderRelease: (_, g) => {
      if (Math.abs(g.dx) > SWIPE_SWITCH || Math.abs(g.vx) > 0.8) swipe.current?.(g.dx < 0 ? 1 : -1)
      Animated.spring(dx, { toValue: 0, useNativeDriver: false, bounciness: 6 }).start()
    },
    onPanResponderTerminate: () => Animated.spring(dx, { toValue: 0, useNativeDriver: false }).start()
  }), [dx])

  return (
    <View style={[s.bar, { paddingTop: topInset }]}>
      <View style={s.row} {...pan.panHandlers}>
        {focused ? null : (
          <Pressable
            style={s.spaceBtn}
            onPress={space.onPress}
            android_ripple={{ color: t.ripple, borderless: true, radius: 22 }}
            accessibilityRole='button'
            accessibilityLabel={`Space: ${space.name}. Switch space`}
          >
            <View style={s.spaceRing}>
              <View style={[s.spaceDot, { backgroundColor: space.color }]} />
            </View>
          </Pressable>
        )}
        <Animated.View style={[s.inputWrap, focused && s.inputFocused, !focused && isHyper && !tint && s.inputHyper, { transform: [{ translateX: dx }] }]}>
          {/* A drive the user named shows its name in a green tag with a check, as on desktop. */}
          {isHyper && siteName && !focused ? (
            <View style={s.nameTag} accessibilityLabel={`Your name for this site: hyper://${siteName}/`}>
              <Icon name='check' size={10} color={base.onAccent} />
              <Text style={s.nameTagText} numberOfLines={1}>{siteName}</Text>
            </View>
          ) : (
            <Icon name={lead} size={14} color={!focused && isHyper ? trustColor : t.textMuted} style={s.lead} />
          )}
          <TextInput
            ref={inputRef}
            style={s.input}
            value={value}
            onChangeText={onChangeText}
            onSubmitEditing={onSubmit}
            onFocus={onFocus}
            onBlur={onBlur}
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
          />
          {hasDraft && !focused ? (
            <IconButton
              icon='pen-nib'
              label={draftPreviewing ? 'Stop previewing the Draft' : 'Preview the Draft'}
              onPress={onToggleDraft}
              color={draftPreviewing ? t.accent : t.textDim}
              ripple={t.ripple}
              size={15}
              style={[s.inBtn, draftPreviewing && s.draftActive]}
            />
          ) : null}
          {focused ? (
            <>
              {value ? <IconButton icon='times-circle' label='Clear' onPress={() => onChangeText('')} size={16} color={t.textMuted} ripple={t.ripple} style={s.inBtn} /> : null}
              <IconButton icon='history' label='Recent sites' onPress={onRecents} size={16} color={t.textDim} ripple={t.ripple} style={s.inBtn} />
            </>
          ) : canReload && loading ? (
            // While a drive is still connecting, a spinner is the button: tap it to try again.
            <IconButton label='Connecting. Tap to retry' onPress={onReload} ripple={t.ripple} style={s.inBtn}><ActivityIndicator size='small' color={t.accent} /></IconButton>
          ) : null}
        </Animated.View>
        {focused ? null : (
          <>
            <IconButton icon='robot' label='AI assistant' onPress={onAi} color={aiOpen ? t.accent : t.textDim} ripple={t.ripple} style={s.btn} />
            {/* Chrome's tab switcher button: the open-tab count in a rounded square. Past 99 it gives
                up and grins, as Chrome does. Touch and hold opens a new tab when the finger lifts, so
                a back swipe that starts on it opens nothing (lib/hold.ts). */}
            <IconButton onPress={onTabs} onLongPress={onNewTab} longPressLabel='New tab' label={`${tabCount} open ${tabCount === 1 ? 'tab' : 'tabs'}. Touch and hold for a new tab`} ripple={t.ripple} style={s.btn}>
              <View style={s.tabCount}>
                <Text style={s.tabCountText}>{tabCount > 99 ? ':D' : tabCount}</Text>
              </View>
            </IconButton>
            <IconButton icon='ellipsis-v' label='Menu' onPress={onMenu} color={t.textDim} ripple={t.ripple} style={s.menuBtn} />
          </>
        )}
      </View>
    </View>
  )
}

function makeStyles (t: Theme, tinted: boolean) {
  return StyleSheet.create({
    bar: { backgroundColor: t.bg },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingLeft: 4,
      paddingRight: 0,
      paddingTop: 4,
      paddingBottom: 6,
      // A fixed height: the 48dp buttons hide while the field has focus, and the bar must not
      // shrink under the finger (it did by 4dp, pulling the page up with it).
      height: 58
    },
    spaceBtn: { width: 44, height: 48, alignItems: 'center', justifyContent: 'center' },
    spaceRing: { width: 30, height: 30, borderRadius: radius.pill, backgroundColor: t.inputBg, borderWidth: StyleSheet.hairlineWidth, borderColor: t.border, alignItems: 'center', justifyContent: 'center' },
    spaceDot: { width: 12, height: 12, borderRadius: radius.pill },
    btn: { width: 42 },
    menuBtn: { width: 38 },
    inputWrap: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: t.inputBg,
      borderRadius: radius.pill,
      // Always 1dp, transparent on a site's color, so focusing (which colors it) moves nothing.
      borderWidth: 1,
      borderColor: tinted ? 'transparent' : t.border,
      paddingLeft: 14,
      marginLeft: 2,
      marginRight: 2,
      height: 44
    },
    inputFocused: { borderColor: t.accent, marginLeft: 8, marginRight: 8 },
    inputHyper: { borderColor: t.scheme === 'dark' ? t.border : t.trustBg },
    lead: { marginRight: 10, width: 16, textAlign: 'center' },
    nameTag: { flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: t.secure, borderRadius: radius.pill, paddingHorizontal: 8, paddingVertical: 3, marginRight: 8, maxWidth: 140 },
    nameTagText: { color: t.onAccent, fontSize: 12, fontWeight: '700' },
    input: { flex: 1, color: t.text, fontSize: 15, padding: 0 },
    inBtn: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
    draftActive: { backgroundColor: t.trustBg, borderRadius: radius.pill },
    tabCount: { minWidth: 22, height: 22, paddingHorizontal: 3, borderRadius: 6, borderWidth: 2, borderColor: t.textDim, alignItems: 'center', justifyContent: 'center' },
    tabCountText: { color: t.textDim, fontSize: 11, fontWeight: '700' }
  })
}
