import { useEffect, useMemo, useRef, useState } from 'react'
import { View, Text, Pressable, TextInput, Image, StyleSheet, useWindowDimensions } from 'react-native'
import BottomSheet from './BottomSheet'
import { SheetScrollView } from './SheetScroll'
import Icon from './Icon'
import { useTheme, radius, space, touch, type Theme } from '../lib/theme'
import type { LoginAnswer, LoginPersona, LoginPrompt } from '../lib/usePersonaLogin'

interface Props {
  prompt: LoginPrompt | null
  onAnswer: (answer: LoginAnswer) => void
  onOpenPersonas?: () => void
}

// The phone's login sheet (ADR-0031 §7), drawn like desktop's persona-login modal: who is asking,
// as whom you'll appear, one line per permission with its own box, and Don't allow next to Log in at
// the same size. It looks the same whether or not the user has a Persona: with none, it offers to
// make one. Closing it any other way (back, a tap outside, dragging it down) is a "no".
export default function PersonaLogin ({ prompt, onAnswer, onOpenPersonas }: Props) {
  const t = useTheme()
  const s = useMemo(() => makeStyles(t), [t])
  const { height } = useWindowDimensions()
  // The sheet slides away after an answer, still showing what it answered.
  const shown = useRef<LoginPrompt | null>(null)
  if (prompt) shown.current = prompt
  const p = prompt || shown.current
  const c = p?.choices || null

  const [pickedId, setPickedId] = useState<string | null>(null)
  const [choosing, setChoosing] = useState(false)
  const [making, setMaking] = useState(false)
  const [checked, setChecked] = useState<string[]>([])
  const [checkedVouches, setCheckedVouches] = useState<string[]>([])
  const [newTitle, setNewTitle] = useState('')
  const [newLabel, setNewLabel] = useState('')
  const [newEmail, setNewEmail] = useState('')

  useEffect(() => {
    if (!prompt) return
    const ch = prompt.choices
    const picked = ch?.personas.find((x) => x.id === ch.pickedId && x.state === 'usable') || null
    setPickedId(picked?.id || null)
    // Every Vouch starts unticked (ADR-0045 §5); the rest of what the page asks starts ticked.
    setChecked((ch?.perms || []).filter((x) => x !== 'vouches'))
    setCheckedVouches([])
    setMaking(!!ch && !ch.personas.length)
    setChoosing(!!ch && !!ch.personas.length && !picked)
    setNewTitle('')
    setNewLabel('')
    setNewEmail('')
  }, [prompt])

  const picked: LoginPersona | null = c?.personas.find((x) => x.id === pickedId && x.state === 'usable') || null
  const asks = (perm: string) => !!c?.perms.includes(perm)
  const on = (perm: string) => checked.includes(perm)
  const toggle = (perm: string, yes: boolean) => {
    setChecked((prev) => (yes ? [...new Set([...prev, perm])] : prev.filter((x) => x !== perm)))
    if (perm === 'profile' && !yes) setCheckedVouches([])
  }
  const knownEmail = making ? '' : picked?.email || ''
  const emailInvalid = !!newEmail.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(newEmail.trim())
  const canAllow = !!c && !(on('email') && !knownEmail && emailInvalid) &&
    (making ? !!newTitle.trim() && c.vaultReady : !!picked)

  const deny = () => onAnswer({ allow: false })
  const allow = () => {
    if (!c || !canAllow) return
    let perms = on('profile') ? checked : checked.filter((x) => x !== 'modifyDrive')
    // An email typed here, for a Persona that has none. No email at all: the site doesn't get one.
    const email = perms.includes('email') && !knownEmail ? newEmail.trim() : ''
    if (!knownEmail && !email) perms = perms.filter((x) => x !== 'email')
    const offered = new Set(((!making && picked && c.vouches[picked.id]) || []).map((v) => v.id))
    const vouches = perms.includes('profile') ? checkedVouches.filter((id) => offered.has(id)) : []
    if (vouches.length) perms = [...perms, 'vouches']
    if (making) onAnswer({ allow: true, create: { title: newTitle.trim(), label: newLabel.trim() || 'Me' }, perms, ...(email ? { email } : {}) })
    else onAnswer({ allow: true, personaId: picked!.id, perms, vouches, ...(email ? { email } : {}) })
  }

  const avatar = (x: { title?: string; label?: string; thumb?: string | null }, small = false) => (
    x.thumb
      ? <Image source={{ uri: x.thumb }} style={[s.avatar, small && s.avatarSmall]} accessibilityIgnoresInvertColors />
      : (
        <View style={[s.avatar, small && s.avatarSmall, s.initial]}>
          <Text style={[s.initialText, small && { fontSize: 14 }]}>{(x.title || x.label || '?').slice(0, 1).toUpperCase()}</Text>
        </View>
        )
  )

  const box = (yes: boolean, disabled = false) => (
    <Icon name={yes ? 'check-square' : 'square'} regular={!yes} size={20} color={disabled ? t.border : yes ? t.accent : t.textMuted} />
  )

  const renderSite = () => {
    const site = c?.site
    if (!site) return null
    if (site.kind === 'drive' && site.key) {
      const short = `hyper://${site.key.slice(0, 6)}…${site.key.slice(-6)}/`
      return (
        <View style={s.party}>
          <View style={s.siteIcon}><Icon name='folder' size={16} color={t.accent} /></View>
          <View style={s.who}>
            <Text style={s.name} numberOfLines={1}>{site.title || 'Untitled drive'}</Text>
            <Text style={s.code} numberOfLines={1} selectable>{short}</Text>
          </View>
        </View>
      )
    }
    return (
      <View style={s.party}>
        <View style={s.siteIcon}><Icon name='globe' size={16} color={t.accent} /></View>
        <View style={s.who}>
          <Text style={s.name} numberOfLines={1}>{site.host}</Text>
          <View style={s.secureRow}>
            <Icon name={site.secure ? 'lock' : 'exclamation-triangle'} size={11} color={site.secure ? t.textMuted : t.warn} />
            <Text style={[s.sub, !site.secure && { color: t.warn }]}>{site.secure ? 'Secure connection' : 'Not secure (http)'}</Text>
          </View>
        </View>
      </View>
    )
  }

  const renderPicked = () => picked && (
    <View style={s.party}>
      {avatar(picked)}
      <View style={s.who}>
        <Text style={s.name} numberOfLines={1}>{picked.title || picked.label}</Text>
        <Text style={s.sub} numberOfLines={1}>Your Persona “{picked.label}”</Text>
      </View>
      <Pressable
        onPress={() => { if ((c?.personas.length || 0) > 1) setChoosing(true); else { setMaking(true); setChoosing(false) } }}
        style={s.link}
        accessibilityRole='button'
        android_ripple={{ color: t.ripple }}
      >
        <Text style={s.linkText}>{(c?.personas.length || 0) > 1 ? 'Change' : 'New'}</Text>
      </Pressable>
    </View>
  )

  const renderChoices = () => (
    <View style={s.choices} accessibilityRole='radiogroup'>
      {c?.personas.map((x) => {
        const ok = x.state === 'usable'
        const sel = x.id === pickedId
        return (
          <Pressable
            key={x.id}
            style={[s.choice, sel && s.choiceOn, !ok && { opacity: 0.6 }]}
            disabled={!ok}
            onPress={() => { setPickedId(x.id); setCheckedVouches([]); setChoosing(false) }}
            accessibilityRole='radio'
            accessibilityState={{ checked: sel, disabled: !ok }}
            android_ripple={{ color: t.ripple }}
          >
            <Icon name={sel ? 'dot-circle' : 'circle'} regular size={18} color={sel ? t.accent : t.textMuted} />
            {avatar(x, true)}
            <View style={s.who}>
              <Text style={s.name} numberOfLines={1}>{x.title || x.label}</Text>
              <Text style={[s.sub, !ok && { color: t.warn }]} numberOfLines={2}>{ok ? `“${x.label}”` : x.reason}</Text>
            </View>
          </Pressable>
        )
      })}
      <Pressable style={s.makeLink} onPress={() => { setMaking(true); setChoosing(false) }} accessibilityRole='button' android_ripple={{ color: t.ripple }}>
        <Icon name='plus' size={13} color={t.accent} />
        <Text style={s.linkText}>Make a new Persona</Text>
      </Pressable>
    </View>
  )

  const renderMake = () => (
    <View style={s.make}>
      {c?.personas.length ? null : (
        <Text style={s.hint}>You don’t have a Persona yet. Make one now: it’s a profile drive of your own, kept on your devices.</Text>
      )}
      <Text style={s.fieldLabel}>Your name, as sites see it</Text>
      <TextInput
        style={s.input}
        value={newTitle}
        onChangeText={setNewTitle}
        placeholder='Ada Lovelace'
        placeholderTextColor={t.textMuted}
        maxLength={280}
        accessibilityLabel='Your name, as sites see it'
      />
      <Text style={s.fieldLabel}>A label only you see</Text>
      <TextInput
        style={s.input}
        value={newLabel}
        onChangeText={setNewLabel}
        placeholder='Me'
        placeholderTextColor={t.textMuted}
        maxLength={40}
        accessibilityLabel='A label only you see'
      />
      {c && !c.vaultReady ? <Text style={[s.hint, { color: t.warn }]}>This phone can’t write to your Vault yet. Keep your computer online until it syncs, then try again.</Text> : null}
      {c?.personas.length ? (
        <Pressable style={s.makeLink} onPress={() => { setMaking(false); setChoosing(!picked) }} accessibilityRole='button' android_ripple={{ color: t.ripple }}>
          <Text style={s.linkText}>Use an existing Persona</Text>
        </Pressable>
      ) : null}
    </View>
  )

  const renderPerms = () => {
    const title = making ? newTitle.trim() : picked ? picked.title || picked.label : ''
    const profileOn = on('profile')
    const vouchList = (!making && picked && c?.vouches[picked.id]) || []
    return (
      <View style={s.perms}>
        <View style={s.perm}>
          <Icon name='fingerprint' size={18} color={t.textMuted} />
          <Text style={s.permText}>Know it’s the same visitor each time, by a random ID made only for this site</Text>
        </View>
        {asks('profile') ? (
          <Pressable style={s.perm} onPress={() => toggle('profile', !profileOn)} accessibilityRole='checkbox' accessibilityState={{ checked: profileOn }} android_ripple={{ color: t.ripple }}>
            {box(profileOn)}
            <Text style={s.permText}>
              {title ? <>See your name, <Text style={s.strong}>{title}</Text>, your picture and your profile drive</> : 'See your name, your picture and your profile drive'}
            </Text>
          </Pressable>
        ) : null}
        {asks('modifyDrive') ? (
          <Pressable
            style={[s.perm, s.nested, !profileOn && { opacity: 0.5 }]}
            disabled={!profileOn}
            onPress={() => toggle('modifyDrive', !on('modifyDrive'))}
            accessibilityRole='checkbox'
            accessibilityState={{ checked: profileOn && on('modifyDrive'), disabled: !profileOn }}
            android_ripple={{ color: t.ripple }}
          >
            {box(profileOn && on('modifyDrive'), !profileOn)}
            <Text style={s.permText}>Change files in your profile drive</Text>
          </Pressable>
        ) : null}
        {asks('email') ? (
          <View>
            <Pressable style={s.perm} onPress={() => toggle('email', !on('email'))} accessibilityRole='checkbox' accessibilityState={{ checked: on('email') }} android_ripple={{ color: t.ripple }}>
              {box(on('email'))}
              <View style={{ flex: 1 }}>
                <Text style={s.permText}>
                  {knownEmail ? <>See your email, <Text style={s.strong}>{knownEmail}</Text></> : `See your email${making ? '' : ' (this Persona has none yet)'}`}
                </Text>
                <Text style={s.sub}>Sites that get the same email can tell it’s you.</Text>
              </View>
            </Pressable>
            {!knownEmail && on('email') ? (
              <TextInput
                style={[s.input, s.nestedInput, emailInvalid && { borderColor: t.danger }]}
                value={newEmail}
                onChangeText={setNewEmail}
                placeholder='you@example.com (optional)'
                placeholderTextColor={t.textMuted}
                keyboardType='email-address'
                autoCapitalize='none'
                autoComplete='email'
                accessibilityLabel='Your email (optional)'
              />
            ) : null}
          </View>
        ) : null}
        {asks('vouches') ? (
          <View style={s.vouches}>
            <View style={s.perm}>
              <Icon name='home' size={16} color={t.textMuted} />
              <View style={{ flex: 1 }}>
                <Text style={s.permText}>Show who vouched for you</Text>
                <Text style={s.sub}>The site will see their names. Leave them unticked to show none.</Text>
              </View>
            </View>
            {vouchList.length
              ? vouchList.map((v) => {
                const yes = checkedVouches.includes(v.id)
                return (
                  <Pressable
                    key={v.id}
                    style={[s.perm, s.nested]}
                    onPress={() => {
                      setCheckedVouches((prev) => (yes ? prev.filter((x) => x !== v.id) : [...prev, v.id]))
                      if (!yes && asks('profile')) toggle('profile', true)
                    }}
                    accessibilityRole='checkbox'
                    accessibilityState={{ checked: yes }}
                    android_ripple={{ color: t.ripple }}
                  >
                    {box(yes)}
                    <Text style={s.permText}><Text style={s.strong}>{v.hostTitle || shortKey(v.host)}</Text> vouched for you{v.note ? ` · “${v.note}”` : ''}</Text>
                  </Pressable>
                )
              })
              : <Text style={[s.sub, s.nestedText]}>{picked ? 'This Persona has no vouches you let sites see. Choose them in My Library → Personas.' : 'A new Persona has no vouches yet.'}</Text>}
          </View>
        ) : null}
      </View>
    )
  }

  return (
    <BottomSheet visible={!!prompt} onClose={deny} style={s.sheet}>
      {p ? (
        <>
          <SheetScrollView style={{ maxHeight: height * 0.62 }} contentContainerStyle={s.body} keyboardShouldPersistTaps='handled'>
            <View style={s.head}>
              <View style={s.iconWrap}><Icon name='id-badge' size={16} color={t.accent} /></View>
              <Text style={s.title} accessibilityRole='header'>Log in with a Persona</Text>
            </View>
            {c ? (
              <>
                {renderSite()}
                <Text style={s.asLabel}>will see you as</Text>
                {making ? renderMake() : choosing ? renderChoices() : renderPicked()}
                {renderPerms()}
                <View style={s.spaceNote}>
                  <View style={[s.spaceDot, { backgroundColor: p.space.color }]} />
                  <Text style={s.sub}>
                    In your {p.space.name} space.{c.personas.length ? ' Using another Persona here switches this space to it.' : ''}
                  </Text>
                </View>
              </>
            ) : (
              <>
                <Text style={s.message}>{p.message || 'Link this phone to your computer to log in with a Persona.'}</Text>
                {onOpenPersonas ? (
                  <Pressable style={s.makeLink} onPress={() => { deny(); onOpenPersonas() }} accessibilityRole='button' android_ripple={{ color: t.ripple }}>
                    <Text style={s.linkText}>Open Personas</Text>
                  </Pressable>
                ) : null}
              </>
            )}
          </SheetScrollView>
          <View style={s.actions}>
            <Pressable style={[s.btn, s.btnGhost]} onPress={deny} android_ripple={{ color: t.ripple }} accessibilityRole='button'>
              <Text style={s.btnGhostText}>Don’t allow</Text>
            </Pressable>
            <Pressable
              style={[s.btn, s.btnPrimary, !canAllow && { opacity: 0.5 }]}
              disabled={!canAllow}
              onPress={allow}
              android_ripple={{ color: t.ripple }}
              accessibilityRole='button'
              accessibilityState={{ disabled: !canAllow }}
            >
              <Text style={s.btnText} numberOfLines={1}>{making ? 'Make and log in' : 'Log in'}</Text>
            </Pressable>
          </View>
        </>
      ) : null}
    </BottomSheet>
  )
}

function shortKey (url: string) {
  const m = /^hyper:\/\/([0-9a-f]{64})/i.exec(String(url || ''))
  return m ? `hyper://${m[1].slice(0, 6)}…${m[1].slice(-4)}/` : String(url || '')
}

function makeStyles (t: Theme) {
  return StyleSheet.create({
    sheet: { backgroundColor: t.surface, paddingHorizontal: space.xl, paddingBottom: space.lg },
    body: { gap: space.md, paddingBottom: space.sm },
    head: { flexDirection: 'row', alignItems: 'center', gap: space.md },
    iconWrap: { width: 32, height: 32, borderRadius: radius.pill, backgroundColor: t.trustBg, alignItems: 'center', justifyContent: 'center' },
    title: { flex: 1, fontSize: 17, fontWeight: '600', color: t.text },
    message: { fontSize: 14, lineHeight: 20, color: t.textDim },
    party: { flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.md, borderRadius: radius.md, backgroundColor: t.bg, borderWidth: StyleSheet.hairlineWidth, borderColor: t.border },
    siteIcon: { width: 36, height: 36, borderRadius: radius.sm, backgroundColor: t.trustBg, alignItems: 'center', justifyContent: 'center' },
    who: { flex: 1, minWidth: 0 },
    name: { fontSize: 15, fontWeight: '600', color: t.text },
    sub: { fontSize: 12.5, lineHeight: 17, color: t.textMuted },
    code: { fontSize: 12, color: t.textMuted, fontFamily: 'monospace' },
    secureRow: { flexDirection: 'row', alignItems: 'center', gap: 5 },
    asLabel: { fontSize: 12.5, color: t.textMuted, textAlign: 'center', marginVertical: -space.xs },
    avatar: { width: 36, height: 36, borderRadius: radius.pill, backgroundColor: t.surfaceAlt },
    avatarSmall: { width: 28, height: 28 },
    initial: { alignItems: 'center', justifyContent: 'center', backgroundColor: t.trustBg },
    initialText: { color: t.trustText, fontWeight: '700', fontSize: 16 },
    link: { minHeight: touch, minWidth: touch, paddingHorizontal: space.sm, alignItems: 'center', justifyContent: 'center', borderRadius: radius.md, overflow: 'hidden' },
    linkText: { color: t.accent, fontSize: 14, fontWeight: '600' },
    choices: { gap: space.xs },
    choice: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: touch, paddingHorizontal: space.md, paddingVertical: space.sm, borderRadius: radius.md, borderWidth: StyleSheet.hairlineWidth, borderColor: t.border, backgroundColor: t.bg, overflow: 'hidden' },
    choiceOn: { borderColor: t.accent, borderWidth: 1.5 },
    makeLink: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: touch, paddingHorizontal: space.xs, alignSelf: 'flex-start', borderRadius: radius.md, overflow: 'hidden' },
    make: { gap: space.xs },
    hint: { fontSize: 13, lineHeight: 18, color: t.textDim, marginBottom: space.xs },
    fieldLabel: { fontSize: 12.5, color: t.textDim, marginTop: space.xs },
    input: { minHeight: touch, borderWidth: 1, borderColor: t.border, borderRadius: radius.md, paddingHorizontal: space.md, color: t.text, backgroundColor: t.inputBg, fontSize: 15 },
    perms: { gap: 2 },
    perm: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: touch, paddingVertical: space.xs, borderRadius: radius.md, overflow: 'hidden' },
    permText: { flex: 1, fontSize: 14, lineHeight: 19, color: t.text },
    strong: { fontWeight: '700' },
    nested: { paddingLeft: 32 },
    nestedInput: { marginLeft: 32, marginBottom: space.xs },
    nestedText: { paddingLeft: 32, paddingBottom: space.xs },
    vouches: {},
    spaceNote: { flexDirection: 'row', alignItems: 'center', gap: space.sm, marginTop: space.xs },
    spaceDot: { width: 10, height: 10, borderRadius: 5 },
    actions: { flexDirection: 'row', gap: space.sm, marginTop: space.md },
    btn: { flex: 1, minHeight: touch, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center', overflow: 'hidden', paddingHorizontal: space.sm },
    btnGhost: { backgroundColor: t.surfaceAlt },
    btnGhostText: { color: t.text, fontSize: 15, fontWeight: '600' },
    btnPrimary: { backgroundColor: t.accent },
    btnText: { color: t.onAccent, fontSize: 15, fontWeight: '600' }
  })
}
