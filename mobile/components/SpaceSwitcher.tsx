import { useEffect, useMemo, useRef, useState } from 'react'
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  Pressable,
  ScrollView,
  ActivityIndicator,
  Alert,
  StyleSheet
} from 'react-native'
import BottomSheet from './BottomSheet'
import { SheetScrollView } from './SheetScroll'
import Icon from './Icon'
import IconButton from './IconButton'
import { useTheme, radius, space, touch, type Theme } from '../lib/theme'
import { SPACE_COLORS, SPACE_NAME_MAX, PERSONAL_ID, type Space } from '../lib/useSpaces'
import { ListRow } from './List'
import SiteIcon from './SiteIcon'
import type { IconName } from './Icon'
import type { SavedDrive, SavedSite } from '../lib/usePersistence'
import type { DriveType } from '../lib/hyperUrl'
import { spaceApps, spacePlaces, isEmpty, type SpaceApp } from '../lib/spacePlaces'

const COLOR_NAMES: Record<string, string> = {
  '#6c6cff': 'Blue',
  '#e85d4a': 'Red',
  '#e8a025': 'Orange',
  '#3ab36e': 'Green',
  '#2b9fd4': 'Sky blue',
  '#9b59b6': 'Purple',
  '#e91e8c': 'Pink',
  '#607d8b': 'Gray'
}

interface Props {
  visible: boolean
  onClose: () => void
  spaces: Space[]
  activeSpaceId: string
  vaultKeys: string[]
  peopleKeys?: string[] // Spaces shared with other people (ADR-0029)
  onSwitch: (id: string) => void
  onCreate: (opts: { name: string; color: string }) => Promise<unknown> | unknown
  // Join a shared Space with a code from its owner. Resolves once they approve; rejects with why not.
  onJoin?: (opts: { code: string; name: string }) => Promise<unknown>
  // Rename and recolor a Space; delete it, or leave a shared one. Each resolves to an error, or null.
  onEdit?: (id: string, edit: { name: string; color: string }) => Promise<string | null>
  onRemove?: (id: string, action: 'delete' | 'leave') => Promise<string | null>
  // What an invite link says (ADR-0040), shown before joining. Rejects when it can't be read.
  onReadInvite?: (link: string) => Promise<InvitePreview>
  // An invite link the user opened from outside: the sheet opens on the join form with it filled in.
  initialInvite?: string | null
  // Invite people to a Space shared with other people (InviteSheet).
  onInvite?: (space: { rootDriveKey: string; name: string }) => void
  // The places in the Space you're in, shown above the list to change Space (lib/spacePlaces.ts).
  places?: PlacesProps
}

export interface PlacesProps {
  pins: SavedSite[]
  drives: SavedDrive[] // with their titles (My Library's list)
  bookmarks: SavedSite[]
  iconFor: (url: string) => string | undefined
  onOpen: (url: string, type?: DriveType) => void
  onApp: (app: SpaceApp) => void
  onLibrary: (page: 'drives' | 'bookmarks') => void
}

export interface InvitePreview {
  title: string
  role: string
  check: 'ok' | 'unknown' | 'unsigned'
  expired: boolean
  from?: { name: string; profileTitle: string; nameDiffers: boolean } | null
}

// An invite link rather than a bare code: nomad-invite:… or the invite page with its # payload.
const isLink = (v: string) => /^nomad-invite:|^https?:\/\/[^/\s]+\/invite\/?#/i.test(v.trim())

function checkText (p: InvitePreview) {
  if (p.check === 'ok') return p.from?.nameDiffers ? `Signed by the Persona whose profile is named ${p.from.profileTitle}.` : 'Signed by their Persona. Nomad checked it.'
  if (p.check === 'unknown') return 'Nomad couldn’t reach their profile to check who sent it. Join only if you know who did.'
  return 'This invite isn’t signed, so nobody can check who sent it. Join only if you know who did.'
}

interface Editing { id: string; name: string; color: string; personal: boolean; shared: boolean; rootDriveKey?: string }

// The Spaces card, in two parts. First the Space you're in: its apps and the places in its library
// (pinned pages, drives, bookmarks) to open from wherever you are. Then changing Space: a chip per
// Space (touch and hold one to edit it), and making or joining one, as in nomad desktop's spaces
// menu (app/fg/shell-menus/spaces.js).
export default function SpaceSwitcher ({ visible, onClose, spaces, activeSpaceId, vaultKeys, peopleKeys = [], onSwitch, onCreate, onJoin, onEdit, onRemove, onReadInvite, initialInvite, onInvite, places }: Props) {
  const t = useTheme()
  const current = spaces.find((sp) => sp.id === activeSpaceId)
  const s = useMemo(() => makeStyles(t), [t])
  const shared = new Set(vaultKeys)
  const withPeople = new Set(peopleKeys)
  const anyShared = spaces.some((sp) => sp.rootDriveKey && shared.has(sp.rootDriveKey) && !withPeople.has(sp.rootDriveKey))
  const anyPeople = spaces.some((sp) => sp.rootDriveKey && withPeople.has(sp.rootDriveKey))

  // Joining a shared Space: a code, the name the others see, then a wait for an owner to approve.
  const [joining, setJoining] = useState(false)
  const [code, setCode] = useState('')
  const [ownName, setOwnName] = useState('')
  const [waiting, setWaiting] = useState(false)
  const [joinError, setJoinError] = useState('')
  const [preview, setPreview] = useState<InvitePreview | null>(null)
  const [reading, setReading] = useState(false)

  // A link opened from outside Nomad lands here, ready to join.
  useEffect(() => {
    if (!visible || !initialInvite) return
    setEditing(null)
    setCreating(false)
    setJoining(true)
    setCode(initialInvite)
    setJoinError('')
  }, [visible, initialInvite])

  // Read a pasted invite link so the user sees who it's from before joining.
  useEffect(() => {
    setPreview(null)
    if (!joining || !onReadInvite || !isLink(code)) return
    let live = true
    setReading(true)
    const timer = setTimeout(() => {
      onReadInvite(code.trim())
        .then((p) => { if (live) setPreview(p) })
        .catch((err) => { if (live) setJoinError((err as Error)?.message || String(err)) })
        .finally(() => { if (live) setReading(false) })
    }, 300)
    return () => { live = false; clearTimeout(timer); setReading(false) }
  }, [code, joining, onReadInvite])

  const [creating, setCreating] = useState(false)
  const [name, setName] = useState('')
  const [color, setColor] = useState(SPACE_COLORS[0])
  const [busy, setBusy] = useState(false)

  // Editing one Space: its name and color, and Delete (Leave, for a Space shared with other people).
  const [editing, setEditing] = useState<Editing | null>(null)
  const [editError, setEditError] = useState('')

  // Neither form is open: the card shows the Space you're in and the Spaces to change to.
  const browsing = !creating && !joining
  const chipsRef = useRef<ScrollView>(null)

  const reset = () => {
    setEditing(null)
    setEditError('')
    setJoining(false)
    setCode('')
    setWaiting(false)
    setJoinError('')
    setPreview(null)
    setCreating(false)
    setName('')
    setColor(SPACE_COLORS[0])
    setBusy(false)
  }

  const close = () => {
    reset()
    onClose()
  }

  const submit = async () => {
    const trimmed = name.trim()
    if (!trimmed) return
    setBusy(true)
    try {
      await onCreate({ name: trimmed, color })
      reset()
      onClose()
    } finally {
      setBusy(false)
    }
  }

  const startEdit = (sp: Space) => {
    setCreating(false)
    setJoining(false)
    setEditError('')
    setEditing({
      id: sp.id,
      name: sp.name,
      color: sp.color,
      personal: sp.id === PERSONAL_ID,
      shared: !!sp.rootDriveKey && withPeople.has(sp.rootDriveKey),
      rootDriveKey: sp.rootDriveKey || undefined
    })
  }

  const save = async () => {
    if (!editing || !onEdit || !editing.name.trim()) return
    setBusy(true)
    setEditError('')
    const err = await onEdit(editing.id, { name: editing.name, color: editing.color })
    setBusy(false)
    if (err) setEditError(err)
    else setEditing(null)
  }

  const remove = () => {
    if (!editing || !onRemove) return
    const ed = editing
    const leave = ed.shared
    Alert.alert(
      leave ? `Leave ${ed.name}?` : `Delete ${ed.name}?`,
      leave
        ? 'It goes from all your devices. The others keep it, and you need a new invite to come back.'
        : 'Its tabs close and it goes from all your devices. This can’t be undone.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: leave ? 'Leave' : 'Delete',
          style: 'destructive',
          onPress: async () => {
            setBusy(true)
            setEditError('')
            const err = await onRemove(ed.id, leave ? 'leave' : 'delete')
            setBusy(false)
            if (err) setEditError(err)
            else setEditing(null)
          }
        }
      ]
    )
  }

  const join = async () => {
    if (!onJoin || !code.trim()) return
    setWaiting(true)
    setJoinError('')
    try {
      await onJoin({ code: code.trim(), name: ownName.trim() })
      reset()
      onClose()
    } catch (err) {
      setJoinError((err as Error)?.message || String(err))
      setWaiting(false)
    }
  }

  return (
    <BottomSheet visible={visible} onClose={close} style={s.sheet}>
      {editing ? (
        <View>
          <View style={s.editHeader}>
            <IconButton icon='arrow-left' label='Back to spaces' size={16} onPress={() => { setEditing(null); setEditError('') }} disabled={busy} />
            <Text style={s.editTitle}>Edit space</Text>
          </View>
          <View style={s.form}>
            <TextInput
              style={s.input}
              placeholder='Space name'
              placeholderTextColor={t.textMuted}
              accessibilityLabel='Space name'
              value={editing.name}
              maxLength={SPACE_NAME_MAX}
              onChangeText={(v) => { setEditing({ ...editing, name: v }); setEditError('') }}
              editable={!busy}
              onSubmitEditing={save}
            />
            <View style={s.swatches}>
              {SPACE_COLORS.map((c) => (
                <TouchableOpacity
                  key={c}
                  style={[s.swatch, { backgroundColor: c }, editing.color === c && s.swatchActive]}
                  onPress={() => setEditing({ ...editing, color: c })}
                  accessibilityRole='button'
                  accessibilityLabel={COLOR_NAMES[c] || c}
                  accessibilityState={{ selected: editing.color === c }}
                />
              ))}
            </View>
            {editError ? <Text style={s.error}>{editError}</Text> : null}
            <View style={s.formActions}>
              <TouchableOpacity style={s.btnGhost} onPress={() => { setEditing(null); setEditError('') }} disabled={busy}>
                <Text style={s.btnGhostText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity style={[s.btn, (!editing.name.trim() || busy) && s.btnDisabled]} onPress={save} disabled={!editing.name.trim() || busy}>
                {busy ? <ActivityIndicator color={t.onAccent} /> : <Text style={s.btnText}>Save</Text>}
              </TouchableOpacity>
            </View>
          </View>
          {editing.shared && editing.rootDriveKey && onInvite ? (
            <Pressable
              style={s.newBtn}
              onPress={() => { const ed = editing; reset(); onInvite({ rootDriveKey: ed.rootDriveKey!, name: ed.name }) }}
              disabled={busy}
              android_ripple={{ color: t.ripple }}
              accessibilityRole='button'
            >
              <View style={s.newIcon}><Icon name='user-plus' size={13} color={t.accent} /></View>
              <Text style={s.newBtnText}>Invite people</Text>
            </Pressable>
          ) : null}
          {editing.personal ? (
            <Text style={s.note}>Your Personal space can be renamed but not deleted.</Text>
          ) : onRemove ? (
            <Pressable style={s.newBtn} onPress={remove} disabled={busy} android_ripple={{ color: t.ripple }} accessibilityRole='button'>
              <View style={s.newIcon}><Icon name={editing.shared ? 'sign-out-alt' : 'trash-alt'} size={13} color={t.danger} /></View>
              <Text style={s.dangerText}>{editing.shared ? 'Leave space' : 'Delete space'}</Text>
            </Pressable>
          ) : null}
        </View>
      ) : (
      <>
      {/* Part one: the Space you're in and its places. It scrolls; part two stays in view under it.
          Hidden while a form for a new or joined Space is open. */}
      {browsing && current ? (
        <SheetScrollView style={s.scroll} keyboardShouldPersistTaps='handled'>
          <ThisSpace
            space={current}
            sharedWithPeople={!!current.rootDriveKey && withPeople.has(current.rootDriveKey)}
            sharedWithDevices={!!current.rootDriveKey && shared.has(current.rootDriveKey)}
            places={places}
            onEdit={onEdit ? () => startEdit(current) : undefined}
            onClose={close}
            s={s}
            t={t}
          />
        </SheetScrollView>
      ) : null}

      {/* Part two: changing Space. A chip per Space (touch and hold one to edit it), and making or
          joining one. */}
      <View style={browsing && current ? s.changePart : undefined}>
        <View style={s.changeHead}>
          <Text style={browsing ? s.changeTitle : s.formTitle} accessibilityRole='header'>{creating ? 'New space' : joining ? 'Join a shared space' : 'Change space'}</Text>
          {browsing ? (
            <>
              <Pressable style={s.textBtn} onPress={() => setCreating(true)} android_ripple={{ color: t.ripple }} accessibilityRole='button' accessibilityLabel='New space'>
                <Icon name='plus' size={12} color={t.accent} />
                <Text style={s.textBtnText}>New</Text>
              </Pressable>
              {onJoin ? (
                <Pressable style={s.textBtn} onPress={() => setJoining(true)} android_ripple={{ color: t.ripple }} accessibilityRole='button' accessibilityLabel='Join a shared space'>
                  <Icon name='sign-in-alt' size={12} color={t.accent} />
                  <Text style={s.textBtnText}>Join</Text>
                </Pressable>
              ) : null}
            </>
          ) : null}
        </View>
        {browsing ? (
          <>
            <ScrollView ref={chipsRef} horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.chips} keyboardShouldPersistTaps='handled'>
              {spaces.map((sp) => {
                const on = sp.id === activeSpaceId
                const people = !!sp.rootDriveKey && withPeople.has(sp.rootDriveKey)
                const devices = !people && !!sp.rootDriveKey && shared.has(sp.rootDriveKey)
                return (
                  <Pressable
                    key={sp.id}
                    style={[s.chip, on && s.chipActive]}
                    onPress={() => { if (!on) onSwitch(sp.id); close() }}
                    onLongPress={onEdit ? () => startEdit(sp) : undefined}
                    android_ripple={{ color: t.ripple }}
                    accessibilityRole='button'
                    accessibilityLabel={`${sp.name}${people ? ', shared with other people' : devices ? ', shared across your devices' : ''}`}
                    accessibilityHint={onEdit ? 'Touch and hold to edit' : undefined}
                    accessibilityState={{ selected: on }}
                    // The Space you're in is in view, however many come before it.
                    onLayout={on ? (e) => chipsRef.current?.scrollTo({ x: Math.max(0, e.nativeEvent.layout.x - space.lg), animated: false }) : undefined}
                  >
                    <View style={[s.chipDot, { backgroundColor: sp.color }]} />
                    <Text style={[s.chipName, on && s.chipNameActive]} numberOfLines={1}>{sp.name}</Text>
                    {people
                      ? <Icon name='user-friends' size={11} color={t.accent} />
                      : devices
                        ? <Icon name='sync-alt' size={11} color={t.secure} />
                        : null}
                  </Pressable>
                )
              })}
            </ScrollView>
            {anyShared || anyPeople ? (
              <View style={s.legendRow}>
                {anyShared ? <><Icon name='sync-alt' size={11} color={t.secure} /><Text style={s.legend}>Your devices</Text></> : null}
                {anyPeople ? <><Icon name='user-friends' size={11} color={t.accent} style={anyShared ? s.legendGap : undefined} /><Text style={s.legend}>Other people</Text></> : null}
              </View>
            ) : null}
            {onEdit ? <Text style={s.hint}>Touch and hold a space to rename, recolor or delete it.</Text> : null}
          </>
        ) : null}

      {joining ? (
        <View style={s.form}>
          {waiting ? (
            <View style={s.waitRow}>
              <ActivityIndicator color={t.accent} />
              <Text style={s.waitText}>Waiting for an owner to approve you…</Text>
            </View>
          ) : (
            <>
              <TextInput
                style={s.input}
                placeholder='Invite link or code'
                placeholderTextColor={t.textMuted}
                value={code}
                onChangeText={(v) => { setCode(v); setJoinError('') }}
                autoCapitalize='none'
                autoCorrect={false}
                spellCheck={false}
                autoFocus={!initialInvite}
              />
              {reading ? <ActivityIndicator color={t.accent} /> : null}
              {preview ? (
                <View style={s.preview}>
                  <Text style={s.previewTitle}>{preview.title}.</Text>
                  {preview.role ? <Text style={s.previewText}>{preview.role}</Text> : null}
                  <Text style={[s.previewCheck, preview.check !== 'ok' && { color: t.warn }]}>{checkText(preview)}</Text>
                  {preview.expired ? <Text style={s.error}>This invite has run out. Ask for a new one.</Text> : null}
                </View>
              ) : null}
              <TextInput
                style={s.input}
                placeholder='Your name, as the others see it'
                placeholderTextColor={t.textMuted}
                value={ownName}
                onChangeText={setOwnName}
                onSubmitEditing={join}
              />
            </>
          )}
          {joinError ? <Text style={s.error}>{joinError}</Text> : null}
          <View style={s.formActions}>
            <TouchableOpacity style={s.btnGhost} onPress={reset}>
              <Text style={s.btnGhostText}>Cancel</Text>
            </TouchableOpacity>
            {waiting ? null : (
              <TouchableOpacity style={[s.btn, (!code.trim() || preview?.expired) && s.btnDisabled]} onPress={join} disabled={!code.trim() || !!preview?.expired}>
                <Text style={s.btnText}>Join</Text>
              </TouchableOpacity>
            )}
          </View>
        </View>
      ) : creating ? (
        <View style={s.form}>
          <TextInput
            style={s.input}
            placeholder='Space name'
            placeholderTextColor={t.textMuted}
            value={name}
            onChangeText={setName}
            autoFocus
            editable={!busy}
            onSubmitEditing={submit}
          />
          <View style={s.swatches}>
            {SPACE_COLORS.map((c) => (
              <TouchableOpacity
                key={c}
                style={[s.swatch, { backgroundColor: c }, color === c && s.swatchActive]}
                onPress={() => setColor(c)}
              />
            ))}
          </View>
          <View style={s.formActions}>
            <TouchableOpacity style={s.btnGhost} onPress={reset} disabled={busy}>
              <Text style={s.btnGhostText}>Cancel</Text>
            </TouchableOpacity>
            <TouchableOpacity style={[s.btn, (!name.trim() || busy) && s.btnDisabled]} onPress={submit} disabled={!name.trim() || busy}>
              {busy ? <ActivityIndicator color={t.onAccent} /> : <Text style={s.btnText}>Create</Text>}
            </TouchableOpacity>
          </View>
        </View>
      ) : null}
      </View>
      </>
      )}
    </BottomSheet>
  )
}

type Styles = ReturnType<typeof makeStyles>

// Part one of the card: the Space you're in.
function ThisSpace ({ space: sp, sharedWithPeople, sharedWithDevices, places, onEdit, onClose, s, t }: {
  space: Space
  sharedWithPeople: boolean
  sharedWithDevices: boolean
  places?: PlacesProps
  onEdit?: () => void
  onClose: () => void
  s: Styles
  t: Theme
}) {
  const list = useMemo(
    () => (places ? spacePlaces({ pins: places.pins, drives: places.drives, bookmarks: places.bookmarks }) : null),
    [places]
  )
  // The card closes first, then the place opens, so it shows over nothing.
  const go = (run: () => void) => { onClose(); run() }
  return (
    <View>
      <View style={s.here}>
        <View style={[s.hereDot, { backgroundColor: sp.color }]} />
        <View style={s.hereText}>
          <Text style={s.kicker}>You’re in</Text>
          <Text style={s.hereName} numberOfLines={1} accessibilityRole='header'>{sp.name}</Text>
        </View>
        {sharedWithPeople
          ? <Icon name='user-friends' size={13} color={t.accent} />
          : sharedWithDevices
            ? <Icon name='sync-alt' size={13} color={t.secure} />
            : null}
        {onEdit ? <IconButton icon='pen' label={`Edit ${sp.name}`} size={14} onPress={onEdit} /> : null}
      </View>

      {places && list ? (
        <>
          <View style={s.apps}>
            {spaceApps(sharedWithPeople).map((app) => (
              <Pressable
                key={app.id}
                style={s.app}
                onPress={() => go(() => places.onApp(app.id))}
                android_ripple={{ color: t.ripple, borderless: false }}
                accessibilityRole='button'
                accessibilityLabel={app.label}
              >
                <View style={s.appIcon}><Icon name={app.icon as IconName} size={17} color={t.accent} /></View>
                <Text style={s.appLabel} numberOfLines={1}>{app.label}</Text>
              </Pressable>
            ))}
          </View>

          {list.pins.length ? (
            <>
              <Text style={s.partTitle} accessibilityRole='header'>Pinned</Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.pins} keyboardShouldPersistTaps='handled'>
                {list.pins.map((pin) => (
                  <Pressable
                    key={pin.url}
                    style={s.pin}
                    onPress={() => go(() => places.onOpen(pin.url))}
                    android_ripple={{ color: t.ripple }}
                    accessibilityRole='button'
                    accessibilityLabel={pin.title || pin.url}
                  >
                    <View style={s.pinIcon}><SiteIcon url={pin.url} title={pin.title} uri={places.iconFor(pin.url)} size={26} /></View>
                    <Text style={s.appLabel} numberOfLines={1}>{pin.title || pin.url}</Text>
                  </Pressable>
                ))}
              </ScrollView>
            </>
          ) : null}

          {list.drives.length ? (
            <>
              <SectionHead title='Drives' more={list.moreDrives} onMore={() => go(() => places.onLibrary('drives'))} s={s} />
              <View style={s.card}>
                {list.drives.map((d, i) => (
                  <ListRow
                    key={d.url}
                    title={d.name}
                    subtitle={d.type === 'autobase' ? 'Collaborative drive' : 'Hyperdrive'}
                    divider={i > 0}
                    left={<View style={s.driveIcon}><Icon name={d.type === 'autobase' ? 'users' : 'hdd'} size={13} color={t.trustText} /></View>}
                    onPress={() => go(() => places.onOpen(d.url, d.type))}
                  />
                ))}
              </View>
            </>
          ) : null}

          {list.bookmarks.length ? (
            <>
              <SectionHead title='Bookmarks' more={list.moreBookmarks} onMore={() => go(() => places.onLibrary('bookmarks'))} s={s} />
              <View style={s.card}>
                {list.bookmarks.map((b, i) => (
                  <ListRow
                    key={b.url}
                    title={b.title || b.url}
                    subtitle={hostOf(b.url)}
                    divider={i > 0}
                    left={<SiteIcon url={b.url} title={b.title} uri={places.iconFor(b.url)} size={24} />}
                    onPress={() => go(() => places.onOpen(b.url))}
                  />
                ))}
              </View>
            </>
          ) : null}

          {isEmpty(list) ? (
            <Text style={s.emptyPlaces}>Pin pages, bookmark sites and add drives in this space, and they show up here.</Text>
          ) : null}
        </>
      ) : null}
    </View>
  )
}

function SectionHead ({ title, more, onMore, s }: { title: string; more: number; onMore: () => void; s: Styles }) {
  return (
    <View style={s.sectionHead}>
      <Text style={[s.partTitle, s.sectionTitle]} accessibilityRole='header'>{title}</Text>
      <Pressable onPress={onMore} hitSlop={12} accessibilityRole='button' accessibilityLabel={`All ${title.toLowerCase()} in My Library`}>
        <Text style={s.sectionAction}>{more ? `${more} more` : 'See all'}</Text>
      </Pressable>
    </View>
  )
}

function hostOf (url: string) {
  const m = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]+)/i.exec(url)
  return m ? m[1].replace(/^www\./, '') : url
}

function makeStyles (t: Theme) {
  return StyleSheet.create({
    sheet: {
      backgroundColor: t.surface,
      paddingHorizontal: space.sm,
      paddingBottom: space.lg,
      maxHeight: '80%'
    },
    scroll: { flexGrow: 0, flexShrink: 1 },
    here: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingLeft: space.lg, paddingRight: space.xs, minHeight: 52, marginTop: -space.xs },
    hereDot: { width: 16, height: 16, borderRadius: radius.pill },
    hereText: { flex: 1 },
    kicker: { color: t.textMuted, fontSize: 12 },
    hereName: { color: t.text, fontSize: 18, fontWeight: '600' },
    apps: { flexDirection: 'row', flexWrap: 'wrap', marginTop: space.sm },
    app: { width: '25%', alignItems: 'center', paddingVertical: space.sm, borderRadius: radius.md, overflow: 'hidden' },
    appIcon: { width: 44, height: 44, borderRadius: radius.pill, backgroundColor: t.trustBg, alignItems: 'center', justifyContent: 'center' },
    appLabel: { color: t.text, fontSize: 12, marginTop: 6, textAlign: 'center', maxWidth: 76 },
    partTitle: { color: t.textDim, fontSize: 13, fontWeight: '600', paddingHorizontal: space.lg, marginTop: space.lg, marginBottom: space.sm },
    sectionHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingRight: space.lg, marginTop: space.lg, marginBottom: space.sm },
    sectionTitle: { marginTop: 0, marginBottom: 0 },
    sectionAction: { color: t.accent, fontSize: 13, fontWeight: '600' },
    pins: { paddingHorizontal: space.xs, gap: space.xs },
    pin: { width: 76, alignItems: 'center', paddingVertical: space.sm, borderRadius: radius.md, overflow: 'hidden' },
    pinIcon: { width: 44, height: 44, borderRadius: radius.md, backgroundColor: t.surfaceAlt, alignItems: 'center', justifyContent: 'center' },
    card: { marginHorizontal: space.sm, borderRadius: radius.lg, borderWidth: StyleSheet.hairlineWidth, borderColor: t.border, overflow: 'hidden', backgroundColor: t.surface },
    driveIcon: { width: 24, height: 24, borderRadius: radius.pill, backgroundColor: t.trustBg, alignItems: 'center', justifyContent: 'center' },
    emptyPlaces: { color: t.textMuted, fontSize: 13, lineHeight: 19, paddingHorizontal: space.lg, marginTop: space.md },
    changePart: { marginTop: space.sm, paddingTop: space.xs, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.border },
    changeHead: { flexDirection: 'row', alignItems: 'center', minHeight: touch, paddingLeft: space.lg, paddingRight: space.xs },
    changeTitle: { flex: 1, color: t.textDim, fontSize: 13, fontWeight: '600' },
    formTitle: { flex: 1, color: t.text, fontSize: 16, fontWeight: '600' },
    textBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: touch, paddingHorizontal: space.md, borderRadius: radius.pill, overflow: 'hidden' },
    textBtnText: { color: t.accent, fontSize: 14, fontWeight: '600' },
    chips: { gap: space.sm, paddingHorizontal: space.lg, paddingVertical: space.xs },
    legendGap: { marginLeft: space.md },
    chip: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 44, paddingHorizontal: space.md, borderRadius: radius.pill, borderWidth: 1, borderColor: t.border, overflow: 'hidden', maxWidth: 220 },
    chipActive: { backgroundColor: t.surfaceAlt, borderColor: t.textMuted },
    chipDot: { width: 12, height: 12, borderRadius: radius.pill },
    chipName: { fontSize: 15, color: t.text, flexShrink: 1 },
    chipNameActive: { fontWeight: '600' },
    hint: { color: t.textMuted, fontSize: 12, paddingHorizontal: space.lg, marginTop: space.sm },
    editHeader: { flexDirection: 'row', alignItems: 'center', gap: space.xs, marginTop: -space.sm },
    editTitle: { fontSize: 16, fontWeight: '600', color: t.text },
    note: { color: t.textMuted, fontSize: 13, paddingHorizontal: space.lg, marginTop: space.md },
    dangerText: { color: t.danger, fontSize: 15, fontWeight: '600' },
    legendRow: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: space.lg, marginTop: space.sm },
    legend: { color: t.textMuted, fontSize: 12 },
    newBtn: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 52, paddingHorizontal: space.lg, marginTop: space.xs, borderRadius: radius.md, overflow: 'hidden' },
    newIcon: { width: 14, alignItems: 'center' },
    newBtnText: { color: t.accent, fontSize: 15, fontWeight: '600' },
    form: { marginTop: space.sm, gap: space.md, paddingHorizontal: space.lg },
    input: {
      backgroundColor: t.bg,
      borderWidth: 1,
      borderColor: t.border,
      borderRadius: radius.md,
      paddingHorizontal: space.md,
      minHeight: 48,
      fontSize: 15,
      color: t.text
    },
    swatches: { flexDirection: 'row', flexWrap: 'wrap', gap: space.md },
    swatch: { width: 36, height: 36, borderRadius: radius.pill, borderWidth: 3, borderColor: 'transparent' },
    swatchActive: { borderColor: t.text },
    formActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: space.sm },
    btnGhost: { minHeight: 40, justifyContent: 'center', paddingHorizontal: space.md, borderRadius: radius.pill },
    btnGhostText: { color: t.textDim, fontSize: 15, fontWeight: '500' },
    btn: { backgroundColor: t.accent, borderRadius: radius.pill, minHeight: 40, justifyContent: 'center', paddingHorizontal: space.xl, alignItems: 'center', minWidth: 88 },
    btnDisabled: { opacity: 0.5 },
    btnText: { color: t.onAccent, fontSize: 15, fontWeight: '600' },
    waitRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 48 },
    waitText: { color: t.textDim, fontSize: 14 },
    error: { color: t.danger, fontSize: 13 },
    preview: { gap: 2, padding: space.md, borderRadius: radius.md, backgroundColor: t.surfaceAlt },
    previewTitle: { color: t.text, fontSize: 15, fontWeight: '600' },
    previewText: { color: t.textDim, fontSize: 14 },
    previewCheck: { color: t.textMuted, fontSize: 13, marginTop: space.xs }
  })
}
