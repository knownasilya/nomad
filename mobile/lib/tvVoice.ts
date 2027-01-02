// The TV's own voice for reading aloud in TV mode (ADR-0065, modules/nomad-tv): what nomad.speech's
// status says of it, and the voice and speed the user picked, kept on this TV. Speeds are desktop's
// (app/lib/speech.ts SPEEDS).

import AsyncStorage from '@react-native-async-storage/async-storage'
import native, { type TvVoice } from '../modules/nomad-tv'

const KEY = 'hb:tv-voice'
export const SPEEDS = [0.8, 0.9, 1, 1.15, 1.3, 1.5]

interface Picked { voice: string; speed: number }
let picked: Picked | null = null

async function load (): Promise<Picked> {
  if (!picked) {
    let kept: Partial<Picked> = {}
    try { kept = JSON.parse((await AsyncStorage.getItem(KEY)) || '{}') || {} } catch {}
    picked = { voice: typeof kept.voice === 'string' ? kept.voice : '', speed: SPEEDS.includes(kept.speed as number) ? kept.speed as number : 1 }
  }
  return picked
}

const base = (lang: string) => lang.toLowerCase().split('-')[0]

/** The voices to offer: those of the TV's language, by number, since engines name them in code. */
export function offered (voices: TvVoice[], locale: string): { id: string; name: string }[] {
  const mine = voices.filter((v) => base(v.lang) === base(locale))
  // The TV's own region first.
  const near = (v: TvVoice) => (v.lang.toLowerCase() === locale.toLowerCase() ? 0 : 1)
  const list = [...mine].sort((a, b) => near(a) - near(b) || a.id.localeCompare(b.id)).slice(0, 12)
  return [{ id: '', name: 'The TV’s voice' }, ...list.map((v, i) => ({ id: v.id, name: `Voice ${i + 1}` }))]
}

let voices: TvVoice[] | null = null
const allVoices = async () => (voices?.length ? voices : (voices = (await native?.voices().catch(() => [])) || []))
const locale = () => Intl.DateTimeFormat().resolvedOptions().locale || 'en-US'

export async function speechStatus () {
  const all = await allVoices()
  const { voice, speed } = await load()
  return { supported: all.length > 0, ready: all.length > 0, needBytes: 0, downloading: null, voice, speed, voices: offered(all, locale()), speeds: SPEEDS }
}

export async function speechSet (change: Partial<Picked>) {
  picked = { ...(await load()), ...change }
  await AsyncStorage.setItem(KEY, JSON.stringify(picked))
}

/** A sentence as a WAV, base64. A picked voice reads only its own language. */
export async function speechSay (text: string, lang: string): Promise<string> {
  if (!native) throw new Error('This TV has no voice to read with')
  const { voice, speed } = await load()
  const v = voice ? (await allVoices()).find((x) => x.id === voice) : null
  return native.say(text, lang || locale(), v && (!lang || base(v.lang) === base(lang)) ? v.id : '', speed)
}

export const speechHush = () => native?.hush()
