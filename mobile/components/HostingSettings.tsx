import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, Alert, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import ScreenHeader from './ScreenHeader'
import { ListEmpty, ListRow, ListSection, SwitchRow } from './List'
import KeyboardInset from './KeyboardInset'
import ToastHost from './ToastHost'
import { radius, space, useTheme, type Theme } from '../lib/theme'
import type { HostingAction, HostingMsg } from '../lib/useBackend'
import type { DriveType } from '../lib/hyperUrl'
import { hostedDrives, hostedName, hostedStatus, hostedUrl, pauseNotice, pauseOf, type HostedDrive } from '../lib/hosting'
import { onHostedCount } from '../lib/hostingService'
import { toast } from '../lib/toast'

interface Props {
  visible: boolean
  onClose: () => void
  hosting: (action: HostingAction, opts?: { driveType?: DriveType; key?: string; on?: boolean; dailyLimitMB?: number; pauseInBatterySaver?: boolean }) => Promise<HostingMsg>
  // Reports the latest hosted state so the caller can sync the foreground service.
  onStatus: (msg: HostingMsg) => void
  // Open a hosted drive in the current tab (a tap on its row).
  onOpenDrive: (url: string, type: DriveType) => void
}

function fmtMB (bytes: number): string {
  return (bytes / (1024 * 1024)).toFixed(bytes >= 100 * 1024 * 1024 ? 0 : 1)
}

// The drives this phone hosts (seeds), and the daily budget for it. A tap on the Android
// notification that says "Hosting N drives for peers" opens it (nomad-widget://hosting), as does
// Settings → Hosting. Each drive opens with a tap and stops with its Stop button; a drive is hosted
// again from its menu (Host this drive).
//
// Hosting costs the phone real bandwidth (mirroring content in and serving peers out), so the user
// can cap the metered bytes per day. At the cap, hosting pauses (drives stop announcing and
// mirroring, the hosted list is kept) and resumes on the next day, or at once if the cap is raised.
// Battery Saver pauses it the same way while it's on, unless its switch here is off.
export default function HostingSettings ({ visible, onClose, hosting, onStatus, onOpenDrive }: Props) {
  const t = useTheme()
  const s = useMemo(() => makeStyles(t), [t])
  const [status, setStatus] = useState<HostingMsg | null>(null)
  const [drives, setDrives] = useState<HostedDrive[] | null>(null)
  const [stopping, setStopping] = useState<Set<string>>(() => new Set())
  const [limitInput, setLimitInput] = useState('')
  const [keyboard, setKeyboard] = useState(0)
  const scrollRef = useRef<ScrollView>(null)

  const take = useCallback((r: HostingMsg) => {
    if (!r.ok) return
    setStatus(r)
    onStatus(r)
  }, [onStatus])

  const load = useCallback(async () => {
    const r = await hosting('list')
    if (!r.ok) {
      setDrives((d) => d ?? [])
      return
    }
    take(r)
    setDrives(hostedDrives(r.drives))
  }, [hosting, take])

  useEffect(() => {
    if (!visible) {
      setDrives(null)
      return
    }
    load()
    hosting('settings').then((r) => {
      if (r.ok) setLimitInput(r.dailyLimitMB ? String(r.dailyLimitMB) : '')
    })
    // The notification's Stop hosting while this is open: list again.
    return onHostedCount(() => { load() })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible])

  const stop = useCallback(async (d: HostedDrive) => {
    const id = `${d.type}:${d.key}`
    setStopping((prev) => new Set(prev).add(id))
    const r = await hosting('set', { driveType: d.type, key: d.key, on: false })
    setStopping((prev) => { const next = new Set(prev); next.delete(id); return next })
    if (!r.ok) {
      toast(`Couldn’t stop hosting ${hostedName(d)}`)
      return
    }
    take(r)
    setDrives((list) => (list || []).filter((x) => !(x.key === d.key && x.type === d.type)))
    toast(`Stopped hosting ${hostedName(d)}`)
  }, [hosting, take])

  const stopAll = useCallback(() => {
    const n = drives?.length ?? 0
    Alert.alert(
      'Stop hosting all drives?',
      `This phone stops keeping a copy of ${n === 1 ? 'the drive' : `the ${n} drives`} for peers. You can host each again from its menu.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Stop all',
          style: 'destructive',
          onPress: async () => {
            const r = await hosting('stopAll')
            if (!r.ok) { toast('Couldn’t stop hosting'); return }
            take(r)
            setDrives([])
          }
        }
      ]
    )
  }, [drives, hosting, take])

  const saveLimit = async () => {
    const mb = Math.max(0, Math.floor(Number(limitInput) || 0)) // blank/invalid → 0 = unlimited
    const r = await hosting('settings', { dailyLimitMB: mb })
    if (!r.ok) { toast('Couldn’t save the limit'); return }
    take(r)
    setLimitInput(r.dailyLimitMB ? String(r.dailyLimitMB) : '')
    toast(mb ? `Hosting may use ${mb} MB a day` : 'Hosting has no daily limit')
  }

  const setPauseInSaver = async (on: boolean) => {
    // Shown at once; put back if the backend says no.
    setStatus((st) => (st ? { ...st, pauseInBatterySaver: on } : st))
    const r = await hosting('settings', { pauseInBatterySaver: on })
    if (!r.ok) {
      setStatus((st) => (st ? { ...st, pauseInBatterySaver: !on } : st))
      toast('Couldn’t save the setting')
      return
    }
    take(r)
    toast(on ? 'Hosting pauses in Battery Saver' : 'Hosting goes on in Battery Saver')
  }

  const usage = status?.usageBytes ?? 0
  const pauseInSaver = status?.pauseInBatterySaver !== false
  const limit = status?.dailyLimitMB ?? 0
  const pause = pauseOf(status)
  const paused = !!pause
  const savedLimit = limit ? String(limit) : ''
  const count = drives?.length ?? 0

  return (
    <Modal visible={visible} animationType='slide' onRequestClose={onClose} presentationStyle='fullScreen'>
      <SafeAreaView style={s.root} edges={['top', 'bottom']}>
        <ScreenHeader
          title='Hosting'
          subtitle={drives == null ? undefined : count === 0 ? 'No drives' : count === 1 ? '1 drive' : `${count} drives`}
          onBack={onClose}
        />
        <ScrollView ref={scrollRef} contentContainerStyle={[s.page, { paddingBottom: space.lg + keyboard }]} keyboardShouldPersistTaps='handled'>
          {pause ? (
            <View style={s.notice}>
              <Text style={s.noticeText}>{pauseNotice(pause)}</Text>
            </View>
          ) : null}
          <ListSection
            title='Drives this phone hosts'
            footer='This phone keeps a full copy of each and shares it with peers, so they can reach it while its owner is offline. Host a drive from its menu.'
          >
            {drives == null ? (
              <View style={s.loading}><ActivityIndicator color={t.textMuted} /></View>
            ) : drives.length === 0 ? (
              <ListEmpty text='This phone isn’t hosting any drives.' />
            ) : drives.map((d, i) => {
              const name = hostedName(d)
              const busy = stopping.has(`${d.type}:${d.key}`)
              return (
                <ListRow
                  key={`${d.type}:${d.key}`}
                  icon='server'
                  iconColor={paused ? t.textMuted : d.synced ? t.secure : t.accent}
                  title={name}
                  subtitle={hostedStatus(d, pause)}
                  divider={i > 0}
                  onPress={() => onOpenDrive(hostedUrl(d), d.type)}
                  accessibilityLabel={`${name}, ${hostedStatus(d, pause)}. Opens the drive.`}
                  right={busy ? <ActivityIndicator color={t.textMuted} style={s.stopBtn} /> : (
                    <Pressable
                      onPress={() => stop(d)}
                      accessibilityRole='button'
                      accessibilityLabel={`Stop hosting ${name}`}
                      hitSlop={8}
                      android_ripple={{ color: t.ripple, borderless: false }}
                      style={s.stopBtn}
                    >
                      <Text style={s.stopText}>Stop</Text>
                    </Pressable>
                  )}
                />
              )
            })}
            {count > 1 ? (
              <ListRow icon='stop-circle' title='Stop hosting all drives' destructive divider onPress={stopAll} />
            ) : null}
          </ListSection>
          <ListSection title='Battery Saver' footer='Your own drives keep syncing either way.'>
            <SwitchRow
              icon='battery-quarter'
              title='Pause in Battery Saver'
              subtitle='Stop sharing these drives while Battery Saver is on, and start again when it’s off.'
              value={pauseInSaver}
              onValueChange={setPauseInSaver}
              disabled={!status}
            />
          </ListSection>
          <ListSection title='Daily data limit' footer='Leave it empty for no limit. At the limit, hosting pauses until tomorrow.'>
            <View style={s.limit}>
              <Text style={s.used}>Used today: {fmtMB(usage)} MB{limit > 0 ? ` of ${limit} MB` : ''}</Text>
              <View style={s.limitRow}>
                <TextInput
                  style={s.input}
                  value={limitInput}
                  onChangeText={setLimitInput}
                  onFocus={() => setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 250)}
                  onSubmitEditing={saveLimit}
                  keyboardType='number-pad'
                  placeholder='No limit'
                  placeholderTextColor={t.textMuted}
                  accessibilityLabel='Daily limit in megabytes'
                />
                <Text style={s.unit}>MB</Text>
                <Pressable
                  onPress={saveLimit}
                  disabled={limitInput.trim() === savedLimit}
                  accessibilityRole='button'
                  accessibilityState={{ disabled: limitInput.trim() === savedLimit }}
                  style={[s.save, limitInput.trim() === savedLimit && s.saveOff]}
                >
                  <Text style={s.saveText}>Save</Text>
                </Pressable>
              </View>
            </View>
          </ListSection>
        </ScrollView>
        <KeyboardInset onChange={setKeyboard} />
      </SafeAreaView>
      <ToastHost />
    </Modal>
  )
}

function makeStyles (t: Theme) {
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: t.bg },
    page: { padding: space.lg },
    loading: { paddingVertical: space.xl },
    notice: {
      borderWidth: 1,
      borderColor: t.warn,
      borderRadius: radius.lg,
      padding: space.md,
      marginBottom: space.lg
    },
    noticeText: { color: t.warn, fontSize: 14, lineHeight: 20 },
    stopBtn: { minWidth: 64, minHeight: 36, paddingHorizontal: space.md, borderRadius: radius.pill, borderWidth: 1, borderColor: t.border, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
    stopText: { color: t.danger, fontSize: 14, fontWeight: '600' },
    limit: { padding: space.lg, gap: space.md },
    used: { color: t.textDim, fontSize: 14 },
    limitRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
    input: {
      flex: 1,
      minWidth: 0,
      color: t.text,
      backgroundColor: t.inputBg,
      borderWidth: 1,
      borderColor: t.border,
      borderRadius: radius.md,
      paddingHorizontal: 12,
      minHeight: 48,
      fontSize: 16
    },
    unit: { color: t.textDim, fontSize: 15 },
    save: { minHeight: 44, paddingHorizontal: 20, borderRadius: radius.pill, backgroundColor: t.accent, justifyContent: 'center' },
    saveOff: { opacity: 0.4 },
    saveText: { color: t.onAccent, fontSize: 15, fontWeight: '600' }
  })
}
