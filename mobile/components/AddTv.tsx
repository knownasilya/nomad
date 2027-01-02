import { useEffect, useState } from 'react'
import { ActivityIndicator, Text, TextInput, TouchableOpacity, View } from 'react-native'
import { toast } from '../lib/toast'
import type { Theme } from '../lib/theme'
import type { Backend } from '../lib/useBackend'

// Devices: links a TV that shows its code (ADR-0065). The TV's QR code opens Nomad here with `scanned`
// filled in, and nothing is linked until the button is pressed: a page or a message could hold such a
// link too, so what it gives away is said above the button.
export default function AddTv ({ apps, scanned, onAdded, s, t }: {
  apps: Backend['apps']
  scanned?: string
  onAdded: () => void
  s: Record<'sectionTitle' | 'hint' | 'input' | 'btn' | 'btnDisabled' | 'btnText' | 'error' | 'waitingRow' | 'waitingText' | 'peers', object>
  t: Theme
}) {
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => { if (scanned) { setCode(scanned.replace(/-/g, '').replace(/(.{4})(?=.)/g, '$1-')); setError('') } }, [scanned])
  const ready = code.replace(/[^a-z0-9]/gi, '').length === 12

  const add = async () => {
    setBusy(true)
    setError('')
    const res = await apps<{ name: string }>('tv', 'add', { code })
    setBusy(false)
    if (!res.ok || !res.value) return setError(res.message || 'That didn’t work. Try again.')
    setCode('')
    toast(`${res.value.name} is linked`)
    onAdded()
  }

  return (
    <View style={[s.peers, { marginBottom: 24 }]}>
      <Text style={s.sectionTitle}>{scanned && code ? 'Link this TV?' : 'Add a TV'}</Text>
      <Text style={s.hint}>
        {scanned && code
          ? 'Go on only if this is the code on your own TV right now. The TV becomes one of your devices: anyone who uses it can open everything in your Spaces.'
          : 'Open Nomad on an Android TV and scan its QR code with your camera, or type the code it shows. Anyone who uses the TV can open everything in your Spaces.'}
      </Text>
      <TextInput
        style={s.input}
        value={code}
        onChangeText={setCode}
        placeholder='K7QP-2MXD-9RTA'
        placeholderTextColor={t.textMuted}
        autoCapitalize='characters'
        autoCorrect={false}
        editable={!busy}
        accessibilityLabel='The code on the TV'
        onSubmitEditing={() => { if (ready) add() }}
      />
      {error ? <Text style={s.error} accessibilityRole='alert'>{error}</Text> : null}
      {busy
        ? <View style={s.waitingRow}><ActivityIndicator color={t.accent} /><Text style={s.waitingText}>Looking for the TV…</Text></View>
        : (
          <TouchableOpacity style={[s.btn, !ready && s.btnDisabled]} disabled={!ready} onPress={add} accessibilityRole='button'>
            <Text style={s.btnText}>Link TV</Text>
          </TouchableOpacity>
          )}
    </View>
  )
}
