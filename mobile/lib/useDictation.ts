import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Alert, Linking, PermissionsAndroid, Platform } from 'react-native'
import AsyncStorage from '@react-native-async-storage/async-storage'
import Dictation from '../modules/nomad-dictation'
import {
  EMPTY_TRANSCRIPT, LANGUAGES, VAD, applyEvents, dictationLanguage, languageByCode, megabytes, packById, packFile,
  packFor, spliceDictation, transcriptText, type Pack, type Transcript
} from './dictation'
import { libraryFile, libraryMissing, staleLibraries, type LibraryFile } from './dictationLibrary'
import { toast } from './toast'

// Dictation for a text field: the microphone button's state, and the field's text as the words
// come. Runs on the phone with TinyASR (lib/dictation.ts, modules/nomad-dictation): nothing said
// leaves it. The first time, it asks for the microphone and to download the speech model, with the
// library that runs it (lib/dictationLibrary.ts: it isn't in the APK).

const LANG_KEY = 'hb:dictation-lang'

// ---- What every dictation button shares: the language, the models on the phone, a download ----

export interface DictationStore {
  picked: string | null // the language picked in Settings; null follows the phone's
  installed: string[] // model files on the phone
  download: { pack: string; received: number; total: number } | null
}

let store: DictationStore = { picked: null, installed: [], download: null }
const listeners = new Set<() => void>()
let loaded = false

function set (patch: Partial<DictationStore>) {
  store = { ...store, ...patch }
  for (const l of listeners) l()
}

function refreshInstalled () {
  try { set({ installed: Dictation?.installed() ?? [] }) } catch {}
}

async function load () {
  if (loaded) return
  loaded = true
  refreshInstalled()
  try { set({ picked: await AsyncStorage.getItem(LANG_KEY) }) } catch {}
}

const subscribe = (l: () => void) => {
  listeners.add(l)
  load()
  return () => { listeners.delete(l) }
}

export const useDictationStore = () => useSyncExternalStore(subscribe, () => store)

// null when dictation works here, else why not, for a person.
export function dictationUnavailable (): string | null {
  if (Platform.OS !== 'android' || !Dictation) return "Dictation isn't in this version of the app."
  try {
    return libraryMissing(Dictation.abi())
  } catch {
    return "Dictation isn't in this version of the app."
  }
}

// The dictation library this phone downloads, or null.
function library (): LibraryFile | null {
  try { return libraryFile(Dictation?.abi()) } catch { return null }
}

// Loads the downloaded library; null once loaded, else why not. A library that won't load is
// removed, so the next try downloads it again.
function loadLibrary (): string | null {
  const lib = library()
  if (!Dictation || !lib) return dictationUnavailable() ?? "Dictation isn't ready"
  const why = Dictation.loadLibrary(lib.name)
  if (why) {
    console.log('dictation: library did not load', why)
    try { Dictation.remove(lib.name) } catch {}
  } else {
    for (const old of staleLibraries(store.installed, lib.name)) {
      try { Dictation.remove(old) } catch {}
    }
  }
  refreshInstalled()
  return why
}

export function phoneLocales (): string[] {
  try { return Dictation?.locales() ?? [] } catch { return [] }
}

// The language dictation uses now.
export const currentLanguage = (s: DictationStore = store) => dictationLanguage(s.picked, phoneLocales())

export async function setDictationLanguage (code: string | null) {
  set({ picked: code })
  try {
    if (code) await AsyncStorage.setItem(LANG_KEY, code)
    else await AsyncStorage.removeItem(LANG_KEY)
  } catch {}
}

// The packs on the phone (the VAD isn't one).
export const installedPacks = (s: DictationStore = store) =>
  s.installed.filter(f => f.endsWith('.tzf')).map(f => f.slice(0, -4)).filter(id => !!packById(id))

// What dictation in pack `p` still has to download: the library, the VAD and the pack's model.
export function filesMissing (p: Pack, s: DictationStore = store): { name: string; url: string; sha256: string; bytes: number }[] {
  const lib = library()
  const need = [...(lib ? [lib] : []), VAD, packFile(p)]
  return need.filter(f => !s.installed.includes(f.name))
}

export const packInstalled = (p: Pack, s: DictationStore = store) => filesMissing(p, s).length === 0

// How much the first dictation in pack `p` downloads, in bytes.
export const downloadBytes = (p: Pack, s: DictationStore = store) => filesMissing(p, s).reduce((n, f) => n + f.bytes, 0)

// The languages a pack is offered for, by name: "English, Italian, Portuguese and Spanish" (less
// `except`, the one being asked about).
export function packLanguages (p: Pack, except?: string): string {
  const names = LANGUAGES
    .filter(l => l.code !== except && p.langs.some(c => c.toLowerCase() === l.code.toLowerCase()))
    .map(l => l.name)
  const uniq = [...new Set(names)]
  return uniq.length > 1 ? `${uniq.slice(0, -1).join(', ')} and ${uniq[uniq.length - 1]}` : (uniq[0] ?? p.id)
}

// Downloads what a pack needs: the library, the VAD and the pack. true once all are on the phone.
export async function downloadPack (p: Pack): Promise<boolean> {
  if (!Dictation || store.download) return false
  const files = filesMissing(p)
  const total = files.reduce((n, f) => n + f.bytes, 0)
  let before = 0
  set({ download: { pack: p.id, received: 0, total } })
  const sub = Dictation.addListener('onModelDownload', (e) => {
    set({ download: { pack: p.id, received: before + e.received, total } })
  })
  try {
    for (const f of files) {
      await Dictation.download(f.name, f.url, f.sha256, f.bytes)
      before += f.bytes
    }
    return true
  } catch (e: any) {
    if (e?.code !== 'ERR_CANCELLED') {
      console.log('dictation: download failed', e?.message)
      toast(`Couldn't download the speech model: ${e?.message ?? e}`, true)
    }
    return false
  } finally {
    sub.remove()
    set({ download: null })
    refreshInstalled()
  }
}

export function stopDownload () {
  const d = store.download
  if (!d || !Dictation) return
  const p = packById(d.pack)
  try {
    const lib = library()
    if (lib) Dictation.stopDownload(lib.name)
    Dictation.stopDownload(VAD.name)
    if (p) Dictation.stopDownload(packFile(p).name)
  } catch {}
}

export function removePack (p: Pack) {
  try { Dictation?.remove(packFile(p).name) } catch {}
  refreshInstalled()
}

// Asks before the first download, with its size: true to go ahead.
function askDownload (p: Pack, lang: string): Promise<boolean> {
  const name = languageByCode(lang)?.name ?? lang
  return new Promise(resolve => {
    Alert.alert(
      `Download ${name} dictation?`,
      `Dictation runs on this phone, so what you say stays on it. It needs a ${megabytes(downloadBytes(p))} download, once.` +
        (p.langs.length > 1 ? ` The same model also types ${packLanguages(p, lang)}.` : ''),
      [
        { text: 'Not now', style: 'cancel', onPress: () => resolve(false) },
        { text: 'Download', onPress: () => resolve(true) }
      ],
      { cancelable: true, onDismiss: () => resolve(false) }
    )
  })
}

async function microphoneAllowed (): Promise<boolean> {
  const perm = PermissionsAndroid.PERMISSIONS.RECORD_AUDIO
  try {
    if (await PermissionsAndroid.check(perm)) return true
    const r = await PermissionsAndroid.request(perm)
    if (r === PermissionsAndroid.RESULTS.GRANTED) return true
    if (r === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN) {
      Alert.alert('Allow the microphone', 'Nomad needs the microphone to type what you say. Turn it on in Android Settings, under Permissions.', [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Open Settings', onPress: () => { Linking.openSettings().catch(() => {}) } }
      ])
    } else {
      toast('Nomad needs the microphone to dictate.')
    }
  } catch {}
  return false
}

// ---- One field's dictation ----

export type DictationState = 'idle' | 'preparing' | 'listening' | 'finishing'

interface Options {
  value: string
  onChange: (text: string) => void
  // Where the cursor is in the field; the words go there (the end when unknown).
  selection?: { start: number; end: number } | null
}

let seq = 0

export function useDictation ({ value, onChange, selection }: Options) {
  const s = useDictationStore()
  const [state, setState] = useState<DictationState>('idle')
  const [level, setLevel] = useState(0)
  const id = useRef<string | null>(null)
  const base = useRef({ value: '', sel: null as { start: number; end: number } | null })
  const transcript = useRef<Transcript>(EMPTY_TRANSCRIPT)
  const shown = useRef<string | null>(null)
  const waiters = useRef<(() => void)[]>([])
  const latest = useRef({ value, onChange, selection })
  latest.current = { value, onChange, selection }

  const show = useCallback((final: boolean) => {
    const text = transcriptText(transcript.current, final)
    const r = spliceDictation(base.current.value, base.current.sel, text)
    shown.current = r.value
    latest.current.onChange(r.value)
  }, [])

  const ended = useCallback(() => {
    id.current = null
    setState('idle')
    setLevel(0)
    const w = waiters.current
    waiters.current = []
    for (const f of w) f()
  }, [])

  useEffect(() => {
    if (!Dictation) return
    const subs = [
      Dictation.addListener('onDictationStart', (e) => {
        if (e.id === id.current) setState('listening')
      }),
      Dictation.addListener('onDictationWords', (e) => {
        if (e.id !== id.current) return
        transcript.current = applyEvents(transcript.current, e.events)
        setLevel(e.level)
        show(false)
      }),
      Dictation.addListener('onDictationError', (e) => {
        if (e.id !== id.current) return
        console.log('dictation: error', e.message)
        toast(`Dictation stopped: ${e.message}`, true)
      }),
      Dictation.addListener('onDictationEnd', (e) => {
        if (e.id !== id.current) return
        if (e.reason !== 'cancelled') show(true)
        if (e.reason === 'limit') toast('Dictation stops after 10 minutes. Tap the microphone to go on.', true)
        ended()
      })
    ]
    return () => {
      for (const sub of subs) sub.remove()
      if (id.current) {
        try { Dictation?.stop(id.current, true) } catch {}
        id.current = null
      }
    }
  }, [show, ended])

  const start = useCallback(async () => {
    const why = dictationUnavailable()
    if (why) { toast(why); return }
    if (id.current || store.download) return
    const lang = currentLanguage()
    const pack = packFor(lang, installedPacks())
    if (!pack) { toast("Dictation can't use that language."); return }
    setState('preparing')
    try {
      if (!(await microphoneAllowed())) return setState('idle')
      if (!packInstalled(pack)) {
        // Only the library missing (a newer one came with an app update): the person already
        // said yes to this language, so it downloads without asking again.
        const modelsHere = store.installed.includes(packFile(pack).name) && store.installed.includes(VAD.name)
        if (!modelsHere && !(await askDownload(pack, lang))) return setState('idle')
        if (!(await downloadPack(pack))) return setState('idle')
      }
      const why = loadLibrary()
      if (why) {
        setState('idle')
        toast(`Couldn't start dictation: ${why}`, true)
        return
      }
      const sid = `d${Date.now().toString(36)}${++seq}`
      const v = latest.current
      base.current = { value: v.value, sel: v.selection ?? null }
      transcript.current = EMPTY_TRANSCRIPT
      shown.current = v.value
      id.current = sid
      Dictation!.start(sid, packFile(pack).name, VAD.name, lang)
    } catch (e: any) {
      id.current = null
      setState('idle')
      console.log('dictation: start failed', e?.message)
      toast(e?.code === 'ERR_PERMISSION' ? 'Nomad needs the microphone to dictate.' : `Couldn't start dictation: ${e?.message ?? e}`, true)
    }
  }, [])

  // Ends dictation, keeping every word said; resolves once the last ones are in the field.
  const stop = useCallback((): Promise<void> => {
    if (!id.current) return Promise.resolve()
    setState('finishing')
    const p = new Promise<void>(resolve => waiters.current.push(resolve))
    try { Dictation?.stop(id.current, false) } catch { ended() }
    return p
  }, [ended])

  const cancel = useCallback(() => {
    if (!id.current) return
    try { Dictation?.stop(id.current, true) } catch {}
    ended()
  }, [ended])

  const toggle = useCallback(() => {
    if (state === 'listening' || state === 'finishing') stop()
    else if (state === 'idle') start()
  }, [state, start, stop])

  // The person typed while dictation was on: their text wins, the words not final yet go.
  const edited = useCallback((text: string) => {
    if (id.current && text !== shown.current) cancel()
  }, [cancel])

  const active = state === 'listening' || state === 'finishing'
  const downloading = s.download && state === 'preparing' ? s.download : null
  const pct = downloading && downloading.total > 0 ? Math.min(99, Math.floor((downloading.received / downloading.total) * 100)) : null
  // What an empty field can say meanwhile.
  const hint = state === 'listening' ? 'Listening…'
    : state === 'finishing' ? 'Finishing…'
      : downloading ? `Downloading the speech model${pct != null ? `, ${pct}%` : ''}…`
        : state === 'preparing' ? 'Getting dictation ready…'
          : null
  return { state, active, level, downloading, pct, hint, toggle, start, stop, cancel, edited, lang: currentLanguage(s) }
}
