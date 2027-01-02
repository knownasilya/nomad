// The TV's own speech recognizer for TV mode's voice commands (ADR-0065 amendment, modules/nomad-tv). It hears through the
// remote's microphone, which Android keeps from every app that asks for the microphone itself, and
// TinyASR (lib/useDictation.ts) would. Most TVs' recognizer is Google's, and it may send what is said
// to Google: TV mode says so where it listens.

import { PermissionsAndroid } from 'react-native'
import native, { type Heard } from '../modules/nomad-tv'

const listeners = new Set<(e: Heard) => void>()
const tell = (e: Heard) => { for (const l of [...listeners]) l(e) }

export function onHeard (listener: (e: Heard) => void): () => void {
  listeners.add(listener)
  const sub = native?.addListener('onHeard', listener)
  return () => { listeners.delete(listener); sub?.remove() }
}

export const tvCanListen = (): boolean => { try { return !!native?.canListen() } catch { return false } }

export async function tvListen (): Promise<void> {
  if (!native) throw new Error('This TV can’t listen')
  const perm = PermissionsAndroid.PERMISSIONS.RECORD_AUDIO
  const ok = (await PermissionsAndroid.check(perm)) || (await PermissionsAndroid.request(perm)) === PermissionsAndroid.RESULTS.GRANTED
  if (!ok) return tell({ kind: 'end', why: 'permission' })
  native.listen(Intl.DateTimeFormat().resolvedOptions().locale || 'en-US')
}

export const tvStopListening = () => native?.stopListening()
export const tvCancel = () => native?.cancelListening()
