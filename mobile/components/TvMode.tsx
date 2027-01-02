import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from 'react'
import { ActivityIndicator, Platform, StyleSheet, Text, View } from 'react-native'
import { WebView } from 'react-native-webview'
import { File, Directory, Paths } from 'expo-file-system'
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake'
import type { Backend } from '../lib/useBackend'
import type { Space } from '../lib/useSpaces'
import { DRIVE_TEMPLATES } from '../lib/driveTemplates'
import { INPUT_SHIM } from '../lib/inputShim'
import { TV_PHONE_JS, scriptJson } from '../lib/tvPhone'
import { speechHush, speechSay, speechSet, speechStatus } from '../lib/tvVoice'
import { onHeard, tvCancel, tvCanListen, tvListen, tvStopListening } from '../lib/tvEar'
import { confirmInstall, installUpdate, useUpdateState } from '../lib/updater'

// TV mode (ADR-0063) as the home screen of the app on an Android TV (ADR-0065). The page is
// desktop's nomad://tv, bundled into lib/tvPage.ts; its nomad.* (app/userland/tv/js/on-tv.ts) calls
// here. It stays loaded under a game or an app opened from it, which is a tab of the browser behind.

interface Props {
  ref?: Ref<TvModeHandle>
  backend: Backend
  spaces: Space[]
  activeSpace: Space
  setSpace: (id: string) => void
  visible: boolean
  onOpen: (url: string, title: string) => void
  onAddGame: (id: string) => Promise<void>
  onExit: () => void
  onPage: (data: string) => void // the phones' messages (lib/tvPhone.ts)
}

export interface TvModeHandle {
  back: () => void
  run: (script: string) => void
  say: (words: string) => void // what the user said into their phone
}

const GAMES = DRIVE_TEMPLATES.filter((t) => (t.manifest?.app as { kind?: string } | undefined)?.kind === 'game')
const AWAKE = 'tv-reading'
const AWAKE_MS = 90_000 // a sentence lasts less; the next one asks again

// The page's files, in the cache the backend serves them from. Written once per version of them.
function writePage (): string {
  const { TV_PAGE, TV_PAGE_VERSION } = require('../lib/tvPage') as typeof import('../lib/tvPage') // 5 MB a phone never reads
  const dir = new Directory(Paths.cache, `tv-page-${TV_PAGE_VERSION}`)
  const done = new File(dir, 'done')
  if (!done.exists) {
    for (const old of new Directory(Paths.cache).list()) if (old instanceof Directory && old.name.startsWith('tv-page-')) old.delete()
    for (const [name, text] of Object.entries(TV_PAGE)) {
      const f = new File(dir, ...name.split('/'))
      f.create({ intermediates: true, overwrite: true })
      f.write(text)
    }
    done.create()
  }
  return dir.uri
}

export default function TvMode ({ ref, backend, spaces, activeSpace, setSpace, visible, onOpen, onAddGame, onExit, onPage }: Props) {
  const [url, setUrl] = useState('')
  const [trouble, setTrouble] = useState('')
  const [epoch, setEpoch] = useState(0)
  const web = useRef<WebView>(null)
  const update = useUpdateState()
  const run = useCallback((script: string) => web.current?.injectJavaScript(script), [])
  const tell = useCallback((event: string) => run(`window.__tvEvent&&window.__tvEvent(${scriptJson(event)});true;`), [run])

  useImperativeHandle(ref, () => ({ run, back: () => run('window.__tvBack&&window.__tvBack();true;'), say: (words) => run(`window.__tvSay&&window.__tvSay(${scriptJson(words)});true;`) }), [run])

  useEffect(() => {
    let gone = false
    ;(async () => {
      const dir = writePage()
      let res = await backend.apps<string>('tv', 'page', { dir })
      // The backend starts as this screen does, and refuses calls until it is up.
      for (let i = 0; i < 40 && !res.ok && !gone; i++) {
        await new Promise((resolve) => setTimeout(resolve, 250))
        res = await backend.apps<string>('tv', 'page', { dir })
      }
      if (gone) return
      if (res.ok && res.value) setUrl(res.value)
      else setTrouble(res.message || 'TV mode couldn’t start')
    })().catch((err) => { if (!gone) setTrouble(err?.message || 'TV mode couldn’t start') })
    return () => { gone = true }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Another of the user's Devices changed something, or this TV's Spaces did.
  useEffect(() => backend.onVaultChange(() => tell('changed')), [backend, tell])
  const spacesKey = spaces.map((s) => `${s.id}:${s.name}:${s.color}:${s.rootDriveKey}`).join()
  useEffect(() => { tell('changed') }, [tell, spacesKey, activeSpace.id])
  useEffect(() => { tell('update') }, [tell, update])

  useEffect(() => backend.onRemote((e) => { if (e.kind === 'guests') tell('players') }), [backend, tell])
  useEffect(() => onHeard((e) => run(`window.__tvHeard&&window.__tvHeard(${scriptJson(e)});true;`)), [run])
  useEffect(() => { if (!visible) tvCancel() }, [visible])

  // A remote's keys reach only the view with Android's focus.
  useEffect(() => {
    if (visible && url) setTimeout(() => { web.current?.requestFocus(); tell('shown') }, 50)
    if (!visible) run('document.querySelectorAll("video,audio").forEach(function(m){m.pause()});true;')
  }, [visible, url, run, tell])

  // The screen stays on while it reads aloud, as Android keeps it on for a film.
  const awake = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const stayAwake = useCallback((on: boolean) => {
    clearTimeout(awake.current)
    if (on) {
      void activateKeepAwakeAsync(AWAKE).catch(() => {})
      awake.current = setTimeout(() => stayAwake(false), AWAKE_MS)
    } else void deactivateKeepAwake(AWAKE).catch(() => {})
  }, [])
  useEffect(() => () => stayAwake(false), [stayAwake])

  const calls = useMemo(() => {
    const space = activeSpace.rootDriveKey || undefined
    const apps = async <T,>(app: 'tv' | 'notes' | 'assets', action: string, args: Record<string, unknown> = {}) => {
      const res = await backend.apps<T>(app, action, { space, ...args })
      if (!res.ok) throw new Error(res.message || 'Something went wrong')
      return res.value as T
    }
    return {
      async home () {
        const home = await apps<any>('tv', 'home', { ns: activeSpace.ns })
        if (!home.assets) return home // not linked, or still opening
        const have = new Set(home.apps.map((d: { type: string }) => d.type))
        return {
          ...home,
          spaceName: activeSpace.name,
          color: activeSpace.color || '',
          games: GAMES.filter((t) => !have.has(t.type)).map((t) => ({ id: t.id, title: t.title, description: t.description, app: t.manifest?.app }))
        }
      },
      linkCode: () => apps('tv', 'linkCode', { name: (Platform.constants as { Model?: string }).Model || 'TV' }),
      progress: ({ id }) => apps('tv', 'progress', { id }),
      saveProgress: ({ progress }) => apps('tv', 'saveProgress', { progress }),
      forgetProgress: ({ id }) => apps('tv', 'forgetProgress', { id }),
      cover: ({ key }) => apps('tv', 'cover', { key }),
      players: () => apps('tv', 'players'),
      invitePlayers: () => apps('tv', 'invitePlayers'),
      stopPlayers: () => apps('tv', 'stopPlayers'),
      canAsk: () => apps('tv', 'canAsk'),
      ask: ({ words, things, when }) => apps('tv', 'ask', { words, things, when }),
      canListen: async () => tvCanListen(),
      listen: () => tvListen(),
      stopListening: async () => tvStopListening(),
      cancelListening: async () => tvCancel(),
      gameCover: async ({ id }) => GAMES.find((t) => t.id === id)?.files.find((f) => f.path === '/cover.svg')?.text || null,
      addGame: ({ id }) => onAddGame(String(id)),
      open: async ({ url, title }) => { if (/^hyper:\/\//.test(String(url))) onOpen(String(url), String(title || '')) },
      spaces: async () => spaces.filter((s) => s.rootDriveKey).map((s) => ({ id: s.id, name: s.name, color: s.color || '', on: s.id === activeSpace.id })),
      setSpace: async ({ id }) => setSpace(String(id)),
      exit: async () => onExit(),
      update: async () => (update.kind === 'available' || update.kind === 'downloading' || update.kind === 'installing'
        ? { version: update.release.version, busy: update.kind === 'downloading' || (update.kind === 'installing' && !update.needsConfirm) }
        : null),
      installUpdate: async () => {
        if (update.kind === 'available') void installUpdate(update.release)
        else if (update.kind === 'installing' && update.needsConfirm) confirmInstall()
      },
      listNotes: () => apps('notes', 'list'),
      assetThumb: async ({ id }) => {
        const data = await apps<string | null>('assets', 'read', { id, thumb: true })
        return data ? `data:image/jpeg;base64,${data}` : null
      },
      assetStream: ({ id }) => apps('assets', 'stream', { id }),
      endAssetStream: ({ token }) => apps('assets', 'endStream', { token }),
      setAssetThumb: ({ id, thumb }) => apps('assets', 'setThumb', { id, thumb }),
      speechStatus: () => speechStatus(),
      speechSet: ({ voice, speed }) => speechSet({ ...(voice === undefined ? {} : { voice: String(voice) }), ...(speed === undefined ? {} : { speed: Number(speed) }) }),
      speechSay: ({ text, lang }) => { stayAwake(true); return speechSay(String(text), String(lang || '')) },
      speechHush: async () => { speechHush(); stayAwake(false) }
    } as Record<string, (args: Record<string, unknown>) => Promise<unknown>>
  }, [backend, spaces, activeSpace, setSpace, onOpen, onAddGame, onExit, update, stayAwake])

  const onMessage = useCallback(async (data: string) => {
    let msg: any
    try { msg = JSON.parse(data) } catch { return }
    if (msg?.type !== 'tv') {
      if (visible) onPage(data)
      return
    }
    let ok = true
    let value: unknown
    try {
      const call = Object.hasOwn(calls, msg.name) ? calls[msg.name] : null
      if (!call) throw new Error(`Unknown call: ${msg.name}`)
      value = await call(msg.args || {})
    } catch (err: any) {
      ok = false
      value = err?.message || String(err)
    }
    run(`window.__tvReply&&window.__tvReply(${Number(msg.id)},${ok},${scriptJson(value)});true;`)
  }, [calls, onPage, run, visible])

  return (
    <View style={[StyleSheet.absoluteFill, s.root, !visible && s.hidden]} pointerEvents={visible ? 'auto' : 'none'} importantForAccessibility={visible ? 'auto' : 'no-hide-descendants'}>
      {url ? (
        <WebView
          key={epoch}
          ref={web}
          source={{ uri: url }}
          style={s.web}
          injectedJavaScriptBeforeContentLoaded={TV_PHONE_JS + INPUT_SHIM}
          // The page and the films and files it reads, all on this one address.
          originWhitelist={['http://127.0.0.1:*']}
          onShouldStartLoadWithRequest={(req) => req.url.startsWith(url)}
          mediaPlaybackRequiresUserAction={false}
          setSupportMultipleWindows={false}
          overScrollMode='never'
          onMessage={(e) => { void onMessage(e.nativeEvent.data) }}
          onLoadEnd={() => { if (visible) web.current?.requestFocus() }}
          onRenderProcessGone={() => setEpoch((n) => n + 1)}
        />
      ) : trouble ? <Text style={s.trouble}>{trouble}</Text> : <ActivityIndicator style={s.wait} color='#fff' size='large' />}
    </View>
  )
}

// Always dark, as the page is (ADR-0063).
const s = StyleSheet.create({
  root: { backgroundColor: '#141414', justifyContent: 'center' },
  hidden: { opacity: 0, left: '100%', right: '-100%' },
  web: { flex: 1, backgroundColor: '#141414' },
  wait: { alignSelf: 'center' },
  trouble: { color: '#f2f2f3', fontSize: 22, textAlign: 'center', padding: 48 }
})
