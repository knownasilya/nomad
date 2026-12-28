import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Modal, View, Text, TextInput, ScrollView, ActivityIndicator, Alert, StyleSheet } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import * as Clipboard from 'expo-clipboard'
import * as LocalAuthentication from 'expo-local-authentication'
import { useTheme, radius, space, type Theme } from '../lib/theme'
import type { Backend } from '../lib/useBackend'
import { ListSection, ListRow, ListEmpty, SwitchRow } from './List'
import ActionSheet from './ActionSheet'
import LinkPhone from './LinkPhone'
import ScreenHeader from './ScreenHeader'
import ToastHost from './ToastHost'
import { toast } from '../lib/toast'
import { handOverSealedSyncKey } from '../lib/sealedSyncKey'
import { groupBySite, matchesLogin, siteOf, statusLine, ago, type PasswordList, type PasswordStatus, type PhoneLogin } from '../lib/passwordsView'

// The user's saved passwords on the phone (ADR-0056 amendment): the same logins as desktop's My
// Library → Passwords, synced sealed from the user's computers (backend/lib/sealed-sync.mjs).
// Copy or show one after the phone's lock (fingerprint, face or PIN; one unlock lasts a minute,
// like desktop's Touch ID), copy a username, or delete one everywhere. Saving and filling in web
// pages stay on the computers for now.

const UNLOCK_MS = 60 * 1000

interface Props {
  visible: boolean
  onClose: () => void
  apps: Backend['apps']
  onVaultChange: Backend['onVaultChange']
  onOpenDevices: () => void
}

export default function Passwords ({ visible, onClose, apps, onVaultChange, onOpenDevices }: Props) {
  const t = useTheme()
  const s = useMemo(() => makeStyles(t), [t])
  const [status, setStatus] = useState<PasswordStatus | null>(null)
  const [list, setList] = useState<PasswordList | null>(null)
  const [noVault, setNoVault] = useState(false)
  const [query, setQuery] = useState('')
  const [picked, setPicked] = useState<PhoneLogin | null>(null)
  const [busy, setBusy] = useState(false)
  const unlockedUntil = useRef(0)

  const load = useCallback(async () => {
    const [st, ls] = await Promise.all([
      apps<PasswordStatus>('passwords', 'status'),
      apps<PasswordList>('passwords', 'list')
    ])
    if (st.ok && st.value) {
      setStatus(st.value)
      setNoVault(st.value.state === 'no-vault')
      // A key that never reached the backend (the keystore was slow at launch): hand it over now.
      if (st.value.state === 'locked') handOverSealedSyncKey(apps).catch(() => {})
    }
    if (ls.ok && ls.value) setList(ls.value)
  }, [apps])

  useEffect(() => {
    if (!visible) return
    load()
    // The sync writes to the Vault, so a Vault change is when there may be something new; the
    // timer covers the status line ("a minute ago") and a key handed over by a computer.
    const timer = setInterval(load, 5000)
    const stop = onVaultChange(load)
    return () => { clearInterval(timer); stop() }
  }, [visible, load, onVaultChange])

  useEffect(() => { if (!visible) { setQuery(''); setPicked(null) } }, [visible])

  // One row per login, sorted by site, then username.
  const rows = useMemo(() => groupBySite((list?.logins || []).filter((l) => matchesLogin(l, query)))
    .flatMap((g) => g.logins.map((login) => ({ site: g.site, login }))), [list, query])
  const total = list?.logins.length || 0

  // The phone's lock before a password is read: none set up means the phone itself is open, as
  // desktop goes on without Touch ID.
  const unlock = async (why: string): Promise<boolean> => {
    if (Date.now() < unlockedUntil.current) return true
    try {
      const level = await LocalAuthentication.getEnrolledLevelAsync()
      if (level === LocalAuthentication.SecurityLevel.NONE) return true
      const res = await LocalAuthentication.authenticateAsync({ promptMessage: why, cancelLabel: 'Cancel', disableDeviceFallback: false })
      if (!res.success) return false
    } catch {
      return false
    }
    unlockedUntil.current = Date.now() + UNLOCK_MS
    return true
  }

  const reveal = async (l: PhoneLogin): Promise<string | null> => {
    const res = await apps<string>('passwords', 'reveal', { origin: l.origin, username: l.username })
    if (!res.ok || typeof res.value !== 'string') {
      Alert.alert('Couldn’t read it', res.message || '')
      return null
    }
    return res.value
  }

  const copyPassword = async (l: PhoneLogin) => {
    if (!(await unlock(`Copy the password for ${siteOf(l.origin)}`))) return
    const pw = await reveal(l)
    if (pw === null) return
    await Clipboard.setStringAsync(pw).catch(() => {})
    toast('Password copied')
  }

  const showPassword = async (l: PhoneLogin) => {
    if (!(await unlock(`Show the password for ${siteOf(l.origin)}`))) return
    const pw = await reveal(l)
    if (pw === null) return
    Alert.alert(l.username || siteOf(l.origin), pw, [{ text: 'Done' }])
  }

  const remove = (l: PhoneLogin) => {
    Alert.alert(`Delete the password for ${l.username || siteOf(l.origin)}?`, `It goes from ${siteOf(l.origin)} on all your devices.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          const res = await apps('passwords', 'delete', { origin: l.origin, username: l.username })
          if (!res.ok) Alert.alert('Couldn’t delete it', res.message || '')
          load()
        }
      }
    ])
  }

  const forgetNever = (origin: string) => {
    Alert.alert(`Offer to save passwords on ${siteOf(origin)} again?`, 'Your computers will ask the next time you sign in there.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Offer again', onPress: async () => { await apps('passwords', 'forgetNever', { origin }); load() } }
    ])
  }

  const setOn = async (on: boolean) => {
    if (!on) {
      Alert.alert('Stop keeping passwords on this phone?', 'The copy here is deleted. Your computers keep theirs.', [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Stop', style: 'destructive', onPress: () => apply(false) }
      ])
      return
    }
    apply(true)
  }
  const apply = async (on: boolean) => {
    setBusy(true)
    const res = await apps<PasswordStatus>('passwords', 'setOn', { on })
    setBusy(false)
    if (!res.ok) Alert.alert('Couldn’t change it', res.message || '')
    load()
  }

  const on = status ? status.on : true
  return (
    <Modal visible={visible} animationType='slide' onRequestClose={onClose} presentationStyle='fullScreen'>
      <SafeAreaView style={s.root} edges={['top', 'bottom']}>
        <ScreenHeader title='Passwords' subtitle={on && total ? `${total} saved` : undefined} onBack={onClose} />
        {noVault ? (
          <LinkPhone what='Passwords' onOpenDevices={onOpenDevices} />
        ) : !status ? (
          <View style={s.center}><ActivityIndicator color={t.accent} /></View>
        ) : (
          <ScrollView contentContainerStyle={s.page} keyboardShouldPersistTaps='handled'>
            <ListSection footer='Sealed with a key only your devices hold. Your computers save new passwords; this phone shows and copies them.'>
              <SwitchRow
                title='Keep my passwords on this phone'
                subtitle={statusLine(status)}
                subtitleLines={3}
                icon='key'
                value={on}
                disabled={busy}
                onValueChange={setOn}
              />
            </ListSection>
            {on ? (
              <>
                {total > 5 ? (
                  <TextInput
                    style={s.search}
                    placeholder='Search passwords'
                    placeholderTextColor={t.textMuted}
                    value={query}
                    onChangeText={setQuery}
                    autoCorrect={false}
                    autoCapitalize='none'
                    accessibilityLabel='Search passwords'
                  />
                ) : null}
                {rows.length ? (
                  <ListSection title='Saved passwords'>
                    {rows.map(({ site, login: l }, i) => (
                      <ListRow
                        key={l.origin + '\n' + l.username}
                        title={site}
                        subtitle={[l.username || 'No username', l.updatedAt ? `saved ${ago(l.updatedAt)}` : ''].filter(Boolean).join(' · ')}
                        icon='key'
                        divider={i > 0}
                        onPress={() => setPicked(l)}
                        onLongPress={() => setPicked(l)}
                      />
                    ))}
                  </ListSection>
                ) : (
                  <ListSection>
                    <ListEmpty text={query ? `No matches for “${query}”` : status.state === 'on' ? 'No saved passwords yet. When you sign in to a site in Nomad on your computer, it offers to save the password, and it shows up here.' : 'Your passwords show here once this phone has the key.'} />
                  </ListSection>
                )}
                {list?.never.length ? (
                  <ListSection title='Never saved for' footer='Your computers don’t offer to save passwords on these sites.'>
                    {list.never.map((o, i) => (
                      <ListRow key={o} title={siteOf(o)} icon='ban' divider={i > 0} onPress={() => forgetNever(o)} />
                    ))}
                  </ListSection>
                ) : null}
              </>
            ) : null}
          </ScrollView>
        )}
        <ActionSheet
          visible={!!picked}
          onClose={() => setPicked(null)}
          title={picked ? picked.username || '(no username)' : undefined}
          subtitle={picked ? siteOf(picked.origin) : undefined}
          groups={picked ? [
            [
              { label: 'Copy password', icon: 'copy', onPress: () => copyPassword(picked) },
              { label: 'Show password', icon: 'eye', onPress: () => showPassword(picked) },
              { label: 'Copy username', icon: 'user', hidden: !picked.username, onPress: () => { Clipboard.setStringAsync(picked.username).catch(() => {}); toast('Username copied') } }
            ],
            [
              { label: 'Delete', icon: 'trash-alt', destructive: true, onPress: () => remove(picked) }
            ]
          ] : []}
        />
        <ToastHost />
      </SafeAreaView>
    </Modal>
  )
}

function makeStyles (t: Theme) {
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: t.bg },
    page: { padding: space.lg },
    center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
    search: { marginBottom: space.xl, backgroundColor: t.surface, borderWidth: 1, borderColor: t.border, borderRadius: radius.md, paddingHorizontal: space.md, minHeight: 48, fontSize: 15, color: t.text }
  })
}
