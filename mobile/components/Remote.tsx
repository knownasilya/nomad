import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { AppState, Modal, Platform, Pressable, StyleSheet, Text, TextInput, Vibration, View, type GestureResponderEvent } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { useKeepAwake } from 'expo-keep-awake'
import ActionSheet from './ActionSheet'
import Icon, { type IconName } from './Icon'
import IconButton from './IconButton'
import KeyboardInset from './KeyboardInset'
import DictationButton from './DictationButton'
import ScreenHeader from './ScreenHeader'
import Tabs from './Tabs'
import ToastHost from './ToastHost'
import { useTheme, radius, space, touch, type Theme } from '../lib/theme'
import { toast } from '../lib/toast'
import { dictationUnavailable, useDictation } from '../lib/useDictation'
import { createHaptics, HAPTICS_KEY, type Feel, type Haptics } from '../lib/haptics'
import NomadHaptics from '../modules/nomad-haptics'
import { padLayout, padState, samePad, turned, type PadState, type Touch } from '../lib/gamePad'
import type { Backend, RemoteComputer } from '../lib/useBackend'

const LAST = 'hb:remote-computer'
const SEND_EVERY_MS = 33 // a moving stick; a button always goes at once
const TAP_MS = 60 // the shortest press sent: a game looks at its buttons once a frame

// Without the module (an older build), React Native's plain buzz.
const CLICK_MS: Record<Feel, number> = { press: 12, release: 5, edge: 6 }
const motor = NomadHaptics ?? {
  feel: (kind: Feel) => Vibration.vibrate(CLICK_MS[kind]),
  rumble: (ms: number) => Vibration.vibrate(ms),
  stop: () => Vibration.cancel()
}

// A tablet may have no motor.
const canShake = (() => { try { return NomadHaptics ? NomadHaptics.motor().has : Platform.OS !== 'web' } catch { return false } })()

interface Props {
  visible: boolean
  onClose: () => void
  remote: Backend['remote']
  onRemote: Backend['onRemote']
  onOpenDevices: () => void
}

// This phone as the remote or the game controller of one of the user's computers (ADR-0064). Presses
// go over the user's own Devices' link (backend/lib/remote-pad.mjs) to the page in front there.
export default function Remote (props: Props) {
  return (
    <Modal visible={props.visible} animationType='slide' onRequestClose={props.onClose}>
      {props.visible ? <RemoteScreen {...props} /> : null}
    </Modal>
  )
}

function RemoteScreen ({ onClose, remote, onRemote, onOpenDevices }: Props) {
  useKeepAwake()
  const t = useTheme()
  const s = useMemo(() => makeStyles(t), [t])
  const [computers, setComputers] = useState<RemoteComputer[] | null>(null)
  const [key, setKey] = useState<string | null>(null)
  const [tab, setTab] = useState<'remote' | 'pad'>('remote')
  const [choosing, setChoosing] = useState(false)
  const [typing, setTyping] = useState(false)
  const [keyboard, setKeyboard] = useState(0)
  const [speaking, setSpeaking] = useState(false)
  const last = useRef<string | null>(null)
  const haptics = useMemo(() => createHaptics(motor), [])
  const [feels, setFeels] = useState(true)
  const press = usePresses(remote, haptics)

  useEffect(() => {
    AsyncStorage.getItem(HAPTICS_KEY).then((v) => { if (v === 'off') { haptics.setOn(false); setFeels(false) } }, () => {})
    return () => haptics.stop()
  }, [haptics])
  const toggleFeels = () => {
    haptics.setOn(!feels)
    if (!feels) haptics.press()
    setFeels(!feels)
    AsyncStorage.setItem(HAPTICS_KEY, feels ? 'off' : 'on').catch(() => {})
    toast(feels ? 'Vibration off' : 'Vibration on')
  }

  useEffect(() => {
    let gone = false
    const stop = onRemote((e) => {
      if (e.kind === 'computers') setComputers(e.computers)
      else if (e.kind === 'rumble') haptics.rumble(e.ms, e.strong)
    })
    AsyncStorage.getItem(LAST).catch(() => null).then(async (v) => {
      last.current = v
      const res = await remote<RemoteComputer[]>('computers')
      if (!gone) setComputers((c) => c || res.value || [])
    })
    return () => { gone = true; stop(); remote('leave') }
  }, [])

  // The computer used last when it's in reach, else the first that is.
  const ready = (computers || []).filter((c) => c.screen)
  const current = ready.find((c) => c.key === key) || ready.find((c) => c.key === last.current) || ready[0] || null
  const currentKey = current?.key || null
  useEffect(() => {
    if (!currentKey) return
    setKey(currentKey)
    last.current = currentKey
    AsyncStorage.setItem(LAST, currentKey).catch(() => {})
    remote('use', { key: currentKey })
    const sub = AppState.addEventListener('change', (st) => {
      if (st === 'active') remote('use', { key: currentKey })
      else if (st === 'background') { press.letGo(); remote('leave') }
    })
    return () => sub.remove()
  }, [currentKey])

  const screen = current?.screen || null
  const working = !!screen?.on
  const field = screen?.field || null
  const tv = screen?.screen === 'tv'
  const openTyping = () => {
    if (!field && !tv) return toast('Select a text field on the screen first')
    setTyping(true)
  }

  return (
    <SafeAreaView style={s.page} edges={['top', 'bottom', 'left', 'right']}>
      <ScreenHeader
        title={current ? current.name : 'Remote'}
        subtitle={working ? (screen?.title || (tv ? 'TV mode' : 'Nothing open')) : undefined}
        onBack={onClose}
        actions={ready.length > 1 ? [{ icon: 'desktop' as IconName, label: 'Use another screen', onPress: () => setChoosing(true) }] : []}
        right={working && canShake
          ? <IconButton label={feels ? 'Turn vibration off' : 'Turn vibration on'} onPress={toggleFeels}><Shakes on={feels} s={s} t={t} /></IconButton>
          : null}
      />
      {working ? <Tabs tabs={[{ key: 'remote', label: 'Remote' }, { key: 'pad', label: 'Controller' }]} value={tab} onChange={(k) => { press.letGo(); setTyping(false); setSpeaking(false); setTab(k) }} /> : null}

      {!working
        ? <NoComputer computers={computers} current={current} onOpenDevices={onOpenDevices} s={s} t={t} />
        : tab === 'pad'
          ? <Controller press={press} s={s} t={t} />
          : (
            <View style={[s.remote, keyboard ? { paddingBottom: keyboard } : null]}>
              {speaking
                ? <Speaking name={current!.name} remote={remote} onDone={() => setSpeaking(false)} s={s} t={t} />
                : typing
                ? <Typing name={current!.name} field={field} tv={tv} remote={remote} onDone={() => setTyping(false)} s={s} t={t} />
                : <>
                  {field ? (
                    <Pressable style={s.fieldBar} onPress={openTyping} android_ripple={{ color: t.ripple }} accessibilityRole='button' accessibilityLabel={`Type in ${field.label || 'the field'} on ${current?.name || 'the computer'}`}>
                      <Icon name='keyboard' size={18} color={t.accent} />
                      <Text style={s.fieldText} numberOfLines={1}>{field.text || `Type in ${field.label || 'this field'}`}</Text>
                    </Pressable>
                  ) : <View style={s.fieldGap} />}
                  <View style={s.middle}>
                    <View style={s.ring}>
                      <PadKey button='up' icon='chevron-up' label='Up' style={s.up} press={press} s={s} t={t} />
                      <PadKey button='left' icon='chevron-left' label='Left' style={s.left} press={press} s={s} t={t} />
                      <PadKey button='ok' label='Select' style={s.ok} press={press} s={s} t={t}><Text style={s.okText}>OK</Text></PadKey>
                      <PadKey button='right' icon='chevron-right' label='Right' style={s.right} press={press} s={s} t={t} />
                      <PadKey button='down' icon='chevron-down' label='Down' style={s.down} press={press} s={s} t={t} />
                    </View>
                  </View>
                  <View style={s.row}>
                    <PadKey button='back' icon='arrow-left' label='Back' text='Back' style={s.key} press={press} s={s} t={t} />
                    {canSpeak ? (
                      <Pressable style={s.key} onPress={() => { press.letGo(); setSpeaking(true) }} android_ripple={{ color: t.ripple }} accessibilityRole='button'>
                        <Icon name='microphone' size={20} color={t.text} />
                        <Text style={s.keyText}>Speak</Text>
                      </Pressable>
                    ) : null}
                    <PadKey button='home' icon='tv' label='TV mode' text='TV mode' style={s.key} press={press} s={s} t={t} />
                    <Pressable style={s.key} onPress={openTyping} android_ripple={{ color: t.ripple }} accessibilityRole='button'>
                      <Icon name={tv && !field ? 'search' : 'keyboard'} size={20} color={t.text} />
                      <Text style={s.keyText}>{tv && !field ? 'Search' : 'Type'}</Text>
                    </Pressable>
                  </View>
                  <View style={s.row}>
                    <PadKey button='l1' icon='undo' label='Back 10 seconds' text='10 s' style={s.key} press={press} s={s} t={t} />
                    <PadKey button='play' icon='play' label='Play or pause' text='Play / Pause' style={s.key} press={press} s={s} t={t} />
                    <PadKey button='r1' icon='redo' label='Forward 30 seconds' text='30 s' style={s.key} press={press} s={s} t={t} />
                  </View>
                  <View style={s.volume}>
                    <IconButton icon='volume-down' label='Quieter' color={t.text} onPress={() => remote('volume', { by: -0.1 })} />
                    <Text style={s.keyText}>Volume</Text>
                    <IconButton icon='volume-up' label='Louder' color={t.text} onPress={() => remote('volume', { by: 0.1 })} />
                  </View>
                </>}
            </View>
            )}

      <KeyboardInset onChange={setKeyboard} />
      <ActionSheet
        visible={choosing}
        onClose={() => setChoosing(false)}
        title='Use another screen'
        groups={[ready.map((c) => ({ label: c.name, icon: 'desktop' as IconName, active: c.key === currentKey, onPress: () => { press.letGo(); setKey(c.key) } }))]}
      />
      <ToastHost />
    </SafeAreaView>
  )
}

type Styles = ReturnType<typeof makeStyles>
type Presses = ReturnType<typeof usePresses>

// Everything held, sent whole on each change.
function usePresses (remote: Backend['remote'], haptics: Haptics) {
  const ref = useRef({ held: new Map<string, number>(), stick: { x: 0, y: 0 }, sent: 0, later: null as ReturnType<typeof setTimeout> | null, buttons: '' })
  const send = useCallback(() => {
    const r = ref.current
    if (r.later) { clearTimeout(r.later); r.later = null }
    const buttons = [...r.held.keys()]
    // A stick on the move goes at most 30 times a second; its last place always goes.
    const wait = buttons.join() === r.buttons ? SEND_EVERY_MS - (Date.now() - r.sent) : 0
    if (wait > 0) { r.later = setTimeout(send, wait); return }
    r.sent = Date.now()
    r.buttons = buttons.join()
    remote('pad', { pad: { buttons, ...r.stick } })
  }, [remote])
  return useMemo(() => ({
    down (button: string) {
      if (ref.current.held.has(button)) return
      ref.current.held.set(button, Date.now())
      haptics.press()
      send()
    },
    up (button: string) {
      const at = ref.current.held.get(button)
      if (at === undefined) return
      haptics.release()
      const short = TAP_MS - (Date.now() - at)
      const let_ = () => { if (ref.current.held.get(button) === at) { ref.current.held.delete(button); send() } }
      if (short > 0) setTimeout(let_, short)
      else let_()
    },
    stick (x: number, y: number) {
      ref.current.stick = { x, y }
      haptics.stick(x, y)
      send()
    },
    letGo () {
      ref.current.held.clear()
      ref.current.stick = { x: 0, y: 0 }
      send()
    }
  }), [send, haptics])
}

// A button of the Remote tab. Held as long as it's touched, so a direction repeats.
function PadKey ({ button, icon, label, text, style, press, s, t, children }: { button: string; icon?: IconName; label: string; text?: string; style?: object; press: Presses; s: Styles; t: Theme; children?: ReactNode }) {
  return (
    <Pressable
      style={style}
      onPressIn={() => press.down(button)}
      onPressOut={() => press.up(button)}
      // TalkBack's tap is an action, with no touch of its own.
      onAccessibilityTap={() => { press.down(button); press.up(button) }}
      android_ripple={{ color: t.ripple, borderless: !text, radius: text ? undefined : 44 }}
      accessibilityRole='button'
      accessibilityLabel={label}
    >
      {children ?? <Icon name={icon!} size={text ? 20 : 26} color={t.text} />}
      {text ? <Text style={s.keyText}>{text}</Text> : null}
    </Pressable>
  )
}

// What's typed here shows in the computer's field as it's typed.
function Typing ({ name, field, tv, remote, onDone, s, t }: { name: string; field: NonNullable<RemoteComputer['screen']>['field']; tv: boolean; remote: Backend['remote']; onDone: () => void; s: Styles; t: Theme }) {
  const [text, setText] = useState(field?.text || '')
  const label = field ? field.label || 'Text' : tv ? 'Search' : 'Text'
  const change = (v: string) => { setText(v); remote('text', { text: v }) }
  return (
    <View style={s.typing}>
      <Text style={s.typingLabel}>{label}, on {name}</Text>
      <View style={s.typingRow}>
        <TextInput
          style={s.input}
          value={text}
          onChangeText={change}
          onSubmitEditing={() => { remote('text', { text, done: true }); onDone() }}
          placeholder={label}
          placeholderTextColor={t.textMuted}
          selectionColor={t.selection}
          secureTextEntry={!!field?.secret}
          autoFocus
          autoCapitalize='none'
          returnKeyType={tv ? 'search' : 'done'}
          accessibilityLabel={label}
        />
        {text ? <IconButton icon='times-circle' label='Clear' onPress={() => change('')} /> : null}
        <IconButton icon='check' label='Done' color={t.accent} onPress={() => { remote('text', { text, done: true }); onDone() }} />
      </View>
    </View>
  )
}

// A phone that shakes, or doesn't: Font Awesome 5 has no icon for it.
function Shakes ({ on, s, t }: { on: boolean; s: Styles; t: Theme }) {
  const c = on ? t.text : t.textDim
  return (
    <View style={s.shakes}>
      {on ? <><View style={[s.shake, s.shakeOuter, { backgroundColor: c }]} /><View style={[s.shake, { backgroundColor: c }]} /></> : null}
      <Icon name='mobile-alt' size={18} color={c} />
      {on ? <><View style={[s.shake, { backgroundColor: c }]} /><View style={[s.shake, s.shakeOuter, { backgroundColor: c }]} /></> : <View style={[s.slash, { backgroundColor: c, borderColor: t.bg }]} />}
    </View>
  )
}

const canSpeak = (() => { try { return !dictationUnavailable() } catch { return false } })()
const QUIET_MS = 1500 // after the last word, as TV mode's own microphone

// What's said here goes to TV mode on the screen, which does it or looks for it. Recognized on the phone
// (lib/useDictation.ts), so only the words leave it.
function Speaking ({ name, remote, onDone, s, t }: { name: string; remote: Backend['remote']; onDone: () => void; s: Styles; t: Theme }) {
  const [text, setText] = useState('')
  const d = useDictation({ value: text, onChange: setText })
  const was = useRef('idle')
  const ending = useRef(false)
  const said = useRef('')
  said.current = text
  useEffect(() => { d.start() }, [])
  // It ended, or never began: the phone asked for something and heard no.
  useEffect(() => {
    if (d.state === 'idle' && was.current !== 'idle') {
      const words = said.current.trim()
      if (words) remote('say', { text: words })
      else if (was.current !== 'preparing') toast('I didn’t hear anything')
      onDone()
    }
    was.current = d.state
  }, [d.state])
  useEffect(() => {
    if (d.state !== 'listening' || ending.current) return
    const timer = setTimeout(() => { ending.current = true; void d.stop() }, text ? QUIET_MS : 8000)
    return () => clearTimeout(timer)
  }, [d.state, text])
  return (
    <View style={s.speaking}>
      <Text style={s.speakingText} accessibilityLiveRegion='polite'>{text || d.hint || 'Getting ready…'}</Text>
      <Text style={[s.emptyText, text ? s.unseen : null]} accessibilityElementsHidden={!!text} importantForAccessibility={text ? 'no' : 'auto'}>Try “Play” and a film’s name, “Show my music”, “Pause” or “Skip two minutes”.</Text>
      <DictationButton d={d} size={28} />
      <Text style={s.typingLabel}>To {name}</Text>
      <Pressable style={s.cancel} onPress={() => { said.current = ''; setText(''); if (d.active) d.cancel(); else onDone() }} android_ripple={{ color: t.ripple }} accessibilityRole='button'><Text style={s.keyText}>Cancel</Text></Pressable>
    </View>
  )
}

// The phone on its side: a stick for the left thumb, buttons for the right. One surface, read by
// where the fingers are (lib/gamePad.ts).
function Controller ({ press, s, t }: { press: Presses; s: Styles; t: Theme }) {
  const [box, setBox] = useState({ w: 0, h: 0 }) // the upright surface
  const [now, setNow] = useState<PadState & { at: { x: number; y: number } | null }>({ buttons: [], x: 0, y: 0, at: null })
  const starts = useRef(new Map<string | number, { x: number; y: number }>())
  const held = useRef<PadState>({ buttons: [], x: 0, y: 0 })
  const [W, H] = [box.h, box.w] // turned
  const { spots, stick } = padLayout(W || 1, H || 1)

  const read = (e: GestureResponderEvent, lifted: boolean) => {
    const gone = new Set(lifted ? Array.from(e.nativeEvent.changedTouches, (x) => x.identifier) : [])
    const touches: Touch[] = Array.from(e.nativeEvent.touches)
      .filter((x) => !gone.has(x.identifier))
      .map((x) => ({ id: x.identifier, ...turned(x.locationX, x.locationY, box.w) }))
    for (const id of [...starts.current.keys()]) if (!touches.some((x) => x.id === id)) starts.current.delete(id)
    for (const x of touches) if (!starts.current.has(x.id)) starts.current.set(x.id, { x: x.x, y: x.y })
    const next = padState(touches, starts.current, W, H)
    const before = held.current
    if (samePad(before, next)) return
    held.current = next
    for (const b of before.buttons) if (!next.buttons.includes(b)) press.up(b)
    for (const b of next.buttons) if (!before.buttons.includes(b)) press.down(b)
    if (before.x !== next.x || before.y !== next.y) press.stick(next.x, next.y)
    const thumb = touches.find((x) => starts.current.get(x.id)!.x < W * 0.45)
    setNow({ ...next, at: thumb ? starts.current.get(thumb.id)! : null })
  }
  useEffect(() => () => press.letGo(), [])

  const center = now.at && (now.x || now.y) ? now.at : stick
  return (
    <View
      style={s.surface}
      onLayout={(e) => setBox({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height })}
      onStartShouldSetResponder={() => true}
      onResponderTerminationRequest={() => false}
      onTouchStart={(e) => read(e, false)}
      onTouchMove={(e) => read(e, false)}
      onTouchEnd={(e) => read(e, true)}
      onTouchCancel={(e) => read(e, true)}
      accessibilityLabel='Game controller. Hold the phone on its side.'
    >
      {W ? (
        <View pointerEvents='none' style={{ position: 'absolute', width: W, height: H, left: (H - W) / 2, top: (W - H) / 2, transform: [{ rotate: '90deg' }] }}>
          <View style={[s.round, s.stickBase, at(center, stick.r)]} />
          <View style={[s.round, s.stickTop, at({ x: center.x + now.x * stick.r * 0.6, y: center.y + now.y * stick.r * 0.6 }, stick.r * 0.5)]} />
          {spots.map((p) => {
            const on = now.buttons.includes(p.button)
            const small = p.label.length > 1
            return (
              <View key={p.button} style={[s.round, s.spot, at(p, p.r), on && s.spotOn]}>
                <Text style={[s.spotText, small && s.spotSmall, on && s.spotTextOn]}>{p.label}</Text>
              </View>
            )
          })}
          <Text style={[s.turnHint, { top: H * 0.88, width: W }]}>A selects, B goes back. The stick moves.</Text>
        </View>
      ) : null}
    </View>
  )
}

const at = (p: { x: number; y: number }, r: number) => ({ left: p.x - r, top: p.y - r, width: r * 2, height: r * 2, borderRadius: r })

// No computer to control, and what would give one.
function NoComputer ({ computers, current, onOpenDevices, s, t }: { computers: RemoteComputer[] | null; current: RemoteComputer | null; onOpenDevices: () => void; s: Styles; t: Theme }) {
  if (!computers) return <View style={s.empty}><Text style={s.emptyText}>Looking for your TVs and computers…</Text></View>
  const off = current && !current.screen?.on
  const [title, text] = off
    ? ['Turned off on that computer', `On ${current!.name}, open Settings → Devices and turn on “Let your phones control this computer”.`]
    : computers.length
      ? [computers.length === 1 ? `${computers[0].name} isn’t in reach` : 'None of your TVs or computers is in reach', 'Open Nomad there, with the newest version, and keep it awake. It shows up here by itself.']
      : ['No TV or computer yet', 'Link this phone to your TV or computer, then use it as the remote for TV mode and as a game controller.']
  return (
    <View style={s.empty}>
      <Icon name='tv' size={32} color={t.textMuted} />
      <Text style={s.emptyTitle}>{title}</Text>
      <Text style={s.emptyText}>{text}</Text>
      {!computers.length ? (
        <Pressable style={s.emptyBtn} onPress={onOpenDevices} android_ripple={{ color: t.ripple }} accessibilityRole='button'>
          <Text style={s.emptyBtnText}>Open Devices</Text>
        </Pressable>
      ) : null}
    </View>
  )
}

const RING = 264

function makeStyles (t: Theme) {
  const arm = { position: 'absolute' as const, width: 88, height: 88, alignItems: 'center' as const, justifyContent: 'center' as const }
  return StyleSheet.create({
    page: { flex: 1, backgroundColor: t.bg },
    remote: { flex: 1, padding: space.lg, gap: space.md, maxWidth: 480, width: '100%', alignSelf: 'center' },
    fieldGap: { height: touch },
    fieldBar: { flexDirection: 'row', alignItems: 'center', gap: space.md, height: touch, paddingHorizontal: space.lg, borderRadius: radius.md, backgroundColor: t.surface, borderWidth: 1, borderColor: t.accent, overflow: 'hidden' },
    fieldText: { flex: 1, color: t.text, fontSize: 15 },
    middle: { flex: 1, alignItems: 'center', justifyContent: 'center' },
    ring: { width: RING, height: RING, borderRadius: RING / 2, backgroundColor: t.surface, borderWidth: 1, borderColor: t.border },
    up: { ...arm, top: 0, left: (RING - 88) / 2 },
    down: { ...arm, bottom: 0, left: (RING - 88) / 2 },
    left: { ...arm, left: 0, top: (RING - 88) / 2 },
    right: { ...arm, right: 0, top: (RING - 88) / 2 },
    ok: { ...arm, left: (RING - 90) / 2, top: (RING - 90) / 2, borderRadius: 44, backgroundColor: t.accent, overflow: 'hidden' },
    okText: { color: t.onAccent, fontSize: 18, fontWeight: '700' },
    row: { flexDirection: 'row', gap: space.md },
    key: { flex: 1, height: 64, borderRadius: radius.lg, backgroundColor: t.surface, borderWidth: 1, borderColor: t.border, alignItems: 'center', justifyContent: 'center', gap: 4, overflow: 'hidden' },
    keyText: { color: t.textDim, fontSize: 12, fontWeight: '500' },
    volume: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', height: 56, paddingHorizontal: space.md, borderRadius: radius.lg, backgroundColor: t.surface, borderWidth: 1, borderColor: t.border },
    speaking: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: space.xl, paddingHorizontal: space.xl },
  speakingText: { color: t.text, fontSize: 24, lineHeight: 32, fontWeight: '600', textAlign: 'center' },
  cancel: { minHeight: touch, paddingHorizontal: space.xl, alignItems: 'center', justifyContent: 'center', borderRadius: radius.md, overflow: 'hidden', borderWidth: StyleSheet.hairlineWidth, borderColor: t.border },
  typing: { flex: 1, justifyContent: 'flex-end', gap: space.sm },
    typingLabel: { color: t.textDim, fontSize: 13 },
    typingRow: { flexDirection: 'row', alignItems: 'center', borderRadius: radius.md, borderWidth: 1, borderColor: t.accent, backgroundColor: t.inputBg, paddingLeft: space.md },
    input: { flex: 1, minHeight: 52, color: t.text, fontSize: 17, ...(Platform.OS === 'web' ? { outlineStyle: 'none' } as object : null) },
    surface: { flex: 1, overflow: 'hidden' },
    round: { position: 'absolute', alignItems: 'center', justifyContent: 'center' },
    stickBase: { backgroundColor: t.surface, borderWidth: 1, borderColor: t.border },
    stickTop: { backgroundColor: t.surfaceAlt, borderWidth: 1, borderColor: t.textMuted },
    spot: { backgroundColor: t.surface, borderWidth: 1, borderColor: t.border },
    spotOn: { backgroundColor: t.accent, borderColor: t.accent },
    spotText: { color: t.text, fontSize: 22, fontWeight: '700' },
    spotSmall: { fontSize: 13, fontWeight: '600' },
    spotTextOn: { color: t.onAccent },
    turnHint: { position: 'absolute', textAlign: 'center', color: t.textMuted, fontSize: 12 },
    empty: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.xl, gap: space.md },
    emptyTitle: { color: t.text, fontSize: 18, fontWeight: '600', textAlign: 'center' },
    unseen: { opacity: 0 },
    shakes: { flexDirection: 'row', alignItems: 'center', gap: 2.5 },
    shake: { width: 2, height: 11, borderRadius: 1 },
    shakeOuter: { height: 6 },
    slash: { position: 'absolute', left: -6, top: 7, width: 25, height: 5, borderWidth: 1.5, borderRadius: 3, transform: [{ rotate: '45deg' }] },
    emptyText: { color: t.textDim, fontSize: 15, lineHeight: 21, textAlign: 'center', maxWidth: 340 },
    emptyBtn: { minHeight: touch, paddingHorizontal: space.lg, borderRadius: radius.md, backgroundColor: t.accent, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
    emptyBtnText: { color: t.onAccent, fontSize: 15, fontWeight: '600' }
  })
}
