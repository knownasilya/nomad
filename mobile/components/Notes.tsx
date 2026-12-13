import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Modal, View, Text, TouchableOpacity, Pressable, ScrollView, ActivityIndicator, Alert, KeyboardAvoidingView, Platform, StyleSheet } from 'react-native'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { WebView, type WebViewMessageEvent } from 'react-native-webview'
import { useTheme, radius, type Theme } from '../lib/theme'
import type { Backend, Note, AssetsList } from '../lib/useBackend'
import { showLabel } from '../lib/tooltip'
import editorHtml from '../lib/noteEditorHtml'
import LinkPhone from './LinkPhone'
import ScreenHeader from './ScreenHeader'
import IconButton from './IconButton'
import Icon from './Icon'
import { ListSection } from './List'
import Canvas, { type CanvasHandle, type CanvasSnapshot } from './Canvas'
import NoteTopicsSheet from './NoteTopicsSheet'
import AiOrigins from './AiOrigins'
import TopicFilterSheet from './TopicFilterSheet'
import SearchField, { Marked } from './SearchField'
import KeyboardInset from './KeyboardInset'
import { queryWords, matchesWords, matchSnippet } from '../lib/search'
import { parseItemLink } from '../lib/itemLinks'
import { useRefreshControl } from './PullRefresh'
import ToastHost from './ToastHost'

const SAVE_DELAY = 800
const VIEW_KEY = 'nomad-notes-view' // 'list' or 'canvas', the last one used

interface Props {
  visible: boolean
  onClose: () => void
  apps: Backend['apps']
  onVaultChange: Backend['onVaultChange']
  noteLive: Backend['noteLive']
  onNoteLive: Backend['onNoteLive']
  space?: string // the active Space's Root Drive key: a Space can keep notes of its own (ADR-0029)
  spaceName?: string
  onOpenDevices: () => void
  // A link to a page; noteId is the note it was in, which openNoteId gets back when back returns here.
  onOpenUrl: (url: string, noteId?: string) => void
  onOpenAsset: (place: { id?: string; folder?: string; tag?: string }) => void // a link to a file, folder or tag in Assets
  openNoteId?: string // a note to open as Notes shows
  onOpenJob?: (id: string) => void // the AI Job that made a note (ADR-0047)
  onOpenAiChat?: (id: string) => void // carry on the AI chat that made it, in the AI panel
}

// The note in the editor. One object per open note, changed in place, so a save that finishes after
// more typing still gives the new note its id. base: the updatedAt of the version it started from.
// inSpace: the note is kept only in the active Space.
interface Draft { id: string | null; body: string; title: string; base: string | null; openedTitle: string | null; conflictOf: string | null; inSpace: boolean }

// Who else has the open note, from the editor page: the AI while it types, the user's computers.
interface Peer { name: string; color: string; ai: boolean }
// The session's status (shared/note-live-session.mjs status()).
interface LiveStatus { saving?: boolean; unsaved?: boolean; error?: string | null; ai?: boolean; updatedAt?: string | null }

// The editor's formatting buttons: [command in app/userland/notes/js/editor/commands.js, label].
const TOOLS: [string, string][] = [['heading', 'H'], ['bold', 'B'], ['italic', 'I'], ['strike', 'S'], ['bullet', '•'], ['task', '☑'], ['quote', '❝'], ['code', '</>'], ['link', '[[ ]]']]

// The phone's Notes (ADR-0017): the same Markdown notes as desktop's nomad://notes, kept in the Vault,
// edited the same way: Obsidian-style Live Preview, [[ links between notes, and linked mentions. The
// editor is desktop's, bundled into a page (lib/noteEditorHtml.ts, from app/userland/notes/js/mobile.js)
// and run in a WebView. Edits save a moment after typing stops. An edit that crosses another Device's
// becomes a conflict copy. A new note left empty is never stored; an emptied one is deleted when you
// leave it. Retitling a note updates the links to it. Another Device's edits show while this is open.
// Back from a note reached by a [[link]] returns to the note the link was in, then to the list.
// An open note is edited live (ADR-0041): the editor joins the note's session in the backend, which
// joins the same note open on the user's computers, so their edits and the AI's show as they're
// typed, with a cursor for each, and avatars in the header say who's there. The session saves the
// note then; the save path here is for a new note's first save and for when live editing isn't
// available (an older backend, or a note this phone can only read).
// A note is the user's, shown in every Space, or kept only in the active Space (ADR-0029): the list
// shows the Space's first, and the pin in the editor moves a note between the two. A new note is
// kept in the active Space.
// The header's Canvas button swaps the list for desktop's canvas (Canvas.tsx): every note a dot, a
// line with an arrowhead for each link. Tap a note to light up its links and see it below; tap it
// again, or Open, to edit it. Back from the note returns to the canvas as it was.
// A note can have topics (ADR-0035): the row under the editor's tools shows them and opens a sheet
// to change them; a computer's AI also sorts notes into topics by itself. The Topics dropdown above
// the list (All by default) shows the notes with any of the topics ticked in it (TopicFilterSheet),
// and on the canvas each topic is a hub with its notes around it.
// The search box finds notes with every word typed, in their text or topics, in any order and
// ignoring accents (lib/search.ts, desktop's rules): the list shows the line that matched with the
// words marked, and the canvas lights up the notes that match.
export default function Notes ({ visible, onClose, apps, onVaultChange, noteLive, onNoteLive, space, spaceName, onOpenDevices, onOpenUrl, onOpenAsset, openNoteId, onOpenJob, onOpenAiChat }: Props) {
  const t = useTheme()
  const s = useMemo(() => makeStyles(t), [t])
  const insets = useSafeAreaInsets()
  // backend.apps is a new function on every parent render. Calling through a ref keeps the effects
  // below from re-running (and reloading) on each one. Every call names the active Space, and a new
  // Space reloads the list.
  const appsRef = useRef(apps)
  appsRef.current = apps
  const call = useCallback(((app, action, args = {}) => appsRef.current(app, action, { space, ...args })) as Backend['apps'], [space])

  const [notes, setNotes] = useState<Note[] | null>(null)
  const [writable, setWritable] = useState(true)
  const [noVault, setNoVault] = useState(false)
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  // How far the keyboard covers the list, so its last notes can still scroll into view.
  const [keyboard, setKeyboard] = useState(0)
  const [editorOpen, setEditorOpen] = useState(false)
  const [status, setStatus] = useState('')
  const [banner, setBanner] = useState<string | null>(null)
  const [listLoaded, setListLoaded] = useState(false) // since Notes last opened
  const [inSpace, setInSpace] = useState(false) // the open note's place, for the pin
  // A shared Space (ADR-0029): its Notes are its members'. canWriteSpace is false for a viewer.
  const [shared, setShared] = useState(false)
  const [canWriteSpace, setCanWriteSpace] = useState(true)
  // How many items of the open note are ticked, for Clear done (shared/note-lists.mjs).
  const [doneCount, setDoneCount] = useState(0)
  // The open note can be changed: the Vault writes, and a Space note needs the Space to, too.
  const editable = writable && (!inSpace || canWriteSpace)

  // The list, or the canvas of notes and their links. The last one used comes back next time.
  const [view, setView] = useState<'list' | 'canvas'>('list')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  // The topics ticked in the Topics dropdown, none for All, and whether its sheet is open; the open
  // note (for its topics); the sheet that changes them.
  const [topics, setTopics] = useState<string[]>([])
  const [filterOpen, setFilterOpen] = useState(false)
  const [openId, setOpenId] = useState<string | null>(null)
  const [topicsOpen, setTopicsOpen] = useState(false)
  const canvasRef = useRef<CanvasHandle>(null)
  const snapshot = useRef<CanvasSnapshot | null>(null)
  useEffect(() => {
    AsyncStorage.getItem(VIEW_KEY).then((v) => { if (v === 'canvas') setView('canvas') }).catch(() => {})
  }, [])
  const switchView = () => {
    const next = view === 'list' ? 'canvas' : 'list'
    setView(next)
    setSelectedId(null)
    AsyncStorage.setItem(VIEW_KEY, next).catch(() => {})
  }

  const notesRef = useRef<Note[]>([])
  const draft = useRef<Draft | null>(null)
  const dirty = useRef(false)
  const saving = useRef<Promise<void> | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const web = useRef<WebView>(null)
  const ready = useRef(false)
  const pendingHeading = useRef('')
  // The notes [[links]] were followed from to reach the open one, oldest first: back walks them.
  const trail = useRef<string[]>([])
  // The open note's live session, as the editor page joined it, and whether the page is in step
  // with it (from then on the session saves the note, not save() here).
  const live = useRef<{ id: string; conn: string; synced: boolean } | null>(null)
  // The AI's cursor shows wherever it types from (a computer), so it's what says the AI is editing.
  const [peers, setPeers] = useState<Peer[]>([])
  const noteLiveRef = useRef(noteLive)
  noteLiveRef.current = noteLive

  // Who ticked which item of a note: only a shared Space's notes say (everyone else who ticks your
  // own notes is you).
  const ticksOf = useCallback((d: { id: string | null; inSpace: boolean } | null) => {
    if (!shared || !d || !d.id || !d.inSpace) return null
    return notesRef.current.find((n) => n.id === d.id)?.ticks || null
  }, [shared])

  const keepNotes = (list: Note[]) => {
    notesRef.current = list
    setNotes(list)
  }

  // Tell the editor page something: window.__noteEditor in app/userland/notes/js/mobile.js.
  const send = useCallback((msg: Record<string, unknown>) => {
    web.current?.injectJavaScript(`window.__noteEditor && window.__noteEditor(${JSON.stringify(msg)});true;`)
  }, [])

  // The session's messages and status, for the editor page's connection.
  useEffect(() => onNoteLive((ev) => {
    const l = live.current
    if (!l || ev.conn !== l.conn) return
    send({ type: 'liveEvent', conn: ev.conn, kind: ev.kind, data: ev.data, status: ev.status })
  }), [onNoteLive, send])

  // Leave the open note's session (the backend saves what was typed first, when it leads).
  const endLive = useCallback(async () => {
    const l = live.current
    live.current = null
    setPeers([])
    if (l) await noteLiveRef.current('close', { id: l.id, conn: l.conn })
  }, [])

  // The Space's files, folders and tags in Assets, which [[ in the editor offers to link.
  const assetsRef = useRef<{ assets: { id: string; name: string; kind: string; folder?: string; tags?: string[] }[]; folders: string[] } | null>(null)
  const loadAssets = useCallback(async () => {
    const res = await call<AssetsList>('assets', 'list')
    assetsRef.current = res.ok && res.value
      ? { assets: res.value.assets.map(({ id, name, kind, folder, tags }) => ({ id, name, kind, folder, tags })), folders: res.value.folders || [] }
      : null
    if (ready.current) send({ type: 'assets', assets: assetsRef.current })
  }, [call, send])

  const load = useCallback(async () => {
    setError('')
    const res = await call<{ notes: Note[]; writable: boolean; shared?: boolean; canWriteSpace?: boolean }>('notes', 'list')
    if (res.noVault) { setNoVault(true); setNotes(null); return }
    setNoVault(false)
    if (!res.ok || !res.value) { setError(res.message || 'Couldn’t load your notes'); return }
    keepNotes(res.value.notes)
    setWritable(res.value.writable)
    setShared(!!res.value.shared)
    setCanWriteSpace(res.value.canWriteSpace !== false)
    setListLoaded(true)
    if (ready.current) send({ type: 'notes', notes: res.value.notes })
    loadAssets()
  }, [call, send, loadAssets])
  const refreshControl = useRefreshControl(load)


  useEffect(() => { if (visible) load(); else setListLoaded(false) }, [visible, load])

  // Another Device added, edited or deleted a note (our own saves land here too, and change
  // nothing). The open note takes the new text unless there are edits here not saved yet: those
  // win, and saving them makes a conflict copy if the note changed (planNoteSave).
  useEffect(() => {
    if (!visible) return
    return onVaultChange(async () => {
      await load()
      const d = draft.current
      if (d && d.id) send({ type: 'ticks', ticks: ticksOf(d) })
      if (!d || !d.id || dirty.current || saving.current) return
      const fresh = notesRef.current.find((n) => n.id === d.id)
      if (!fresh) {
        // Deleted on another Device.
        endLive()
        trail.current = []
        draft.current = null
        ready.current = false
        setEditorOpen(false)
      } else if (live.current?.synced && live.current.id === d.id) {
        d.base = fresh.updatedAt // the live session already has the text
      } else if (fresh.updatedAt !== d.base) {
        Object.assign(d, { body: fresh.body, title: fresh.title, base: fresh.updatedAt, openedTitle: fresh.title })
        send({ type: 'setText', body: fresh.body })
      }
    })
  }, [visible, onVaultChange, load, send, endLive, ticksOf])

  const showDraft = useCallback((focus: boolean) => {
    const d = draft.current
    if (!d) return
    const readOnly = !writable || (d.inSpace && !canWriteSpace)
    send({ type: 'load', theme: t, id: d.id, body: d.body, notes: notesRef.current, ticks: ticksOf(d), readOnly, focus, heading: pendingHeading.current, live: !!d.id && !readOnly })
    pendingHeading.current = ''
  }, [send, t, writable, canWriteSpace, ticksOf])

  const save = useCallback(async (): Promise<void> => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null }
    if (saving.current) { await saving.current; return save() }
    const target = draft.current
    if (!target || !dirty.current) return
    dirty.current = false
    if (!target.id && !target.body.trim()) return // an empty new note is never stored

    setStatus('Saving…')
    const wasId = target.id
    const run = (async () => {
      const res = await call<Note>('notes', 'save', { id: target.id || undefined, body: target.body, baseUpdatedAt: target.base || undefined, inSpace: target.inSpace })
      if (!res.ok || !res.value) {
        dirty.current = true
        setStatus('Not saved: ' + (res.message || 'unknown error'))
        return
      }
      const note = res.value
      if (wasId && note.id !== wasId) {
        // Another Device saved this note while we edited it: our text is now a conflict copy.
        Object.assign(target, { id: note.id, body: note.body, title: note.title, openedTitle: note.title, conflictOf: wasId })
        if (draft.current === target) {
          send({ type: 'setText', body: note.body })
          send({ type: 'setId', id: note.id })
          setBanner('This note changed on another device while you edited it. Your version is saved as a copy.')
        }
      } else if (!wasId) {
        Object.assign(target, { id: note.id, openedTitle: note.title })
        if (draft.current === target) send({ type: 'setId', id: note.id })
      }
      if (draft.current === target) setOpenId(note.id)
      target.base = note.updatedAt
      const list = [note, ...notesRef.current.filter((n) => n.id !== note.id)]
      keepNotes(list)
      send({ type: 'notes', notes: list })
      setStatus('Saved')
    })()
    saving.current = run
    await run
    saving.current = null
  }, [call, send])

  // Save, then let go of the open note. An emptied note is deleted rather than kept blank; a note
  // whose title changed gets the links to it updated (like a rename in Obsidian).
  const leave = useCallback(async () => {
    const target = draft.current
    await endLive()
    await save()
    if (!target || !target.id || !writable) return
    if (!target.body.trim()) {
      const res = await call('notes', 'delete', { id: target.id })
      if (res.ok) keepNotes(notesRef.current.filter((n) => n.id !== target.id))
      return
    }
    if (target.openedTitle && target.title && target.title !== target.openedTitle) {
      const res = await call<number>('notes', 'renameLinks', { id: target.id, from: target.openedTitle, to: target.title })
      if (res.ok && res.value) await load()
    }
  }, [call, save, writable, load, endLive])

  const openEditor = (note: Note | null, { body = '', heading = '' } = {}) => {
    draft.current = note
      ? { id: note.id, body: note.body, title: note.title, base: note.updatedAt, openedTitle: note.title, conflictOf: note.conflictOf || null, inSpace: !!note.space }
      : { id: null, body, title: '', base: null, openedTitle: null, conflictOf: null, inSpace: !!space && canWriteSpace } // a new note is kept in this Space
    setInSpace(draft.current.inSpace)
    setOpenId(note ? note.id : null)
    dirty.current = !note && !!body
    pendingHeading.current = heading
    setStatus('')
    setBanner(null)
    setPeers([])
    if (ready.current) showDraft(!note)
    else setEditorOpen(true) // the page loads, says 'ready', and then gets the note
    if (dirty.current) save()
  }

  // A note opened from the list, the canvas (or the New note button) starts a new trail.
  const openFromList = (note: Note | null) => {
    trail.current = []
    setSelectedId(null)
    openEditor(note)
  }

  const showList = useCallback(() => {
    draft.current = null
    ready.current = false
    setEditorOpen(false)
    load()
  }, [load])

  const closeEditor = useCallback(async () => {
    await leave()
    showList()
  }, [leave, showList])

  // Back from the editor: to the note the [[link]] was followed from, else to the list.
  const backFromEditor = async () => {
    while (trail.current.length && !notesRef.current.some((n) => n.id === trail.current[trail.current.length - 1])) trail.current.pop()
    const id = trail.current.pop()
    if (!id) return closeEditor()
    await leave()
    // Found again after leave(), which can rewrite links in it when the open note was retitled.
    const note = notesRef.current.find((n) => n.id === id)
    if (note) openEditor(note)
    else showList()
  }

  // Follow a [[link]] from the editor: to another note, or to a new one with that title. The note
  // it was in goes on the trail, so back returns to it.
  const openLinked = async (id: string, heading: string) => {
    const from = draft.current?.id
    await leave()
    const note = notesRef.current.find((n) => n.id === id)
    if (!note) return
    if (from && from !== id) trail.current.push(from)
    openEditor(note, { heading })
  }

  const createLinked = async (title: string) => {
    const from = draft.current?.id
    await leave()
    if (!writable) return
    if (from) trail.current.push(from)
    openEditor(null, { body: `# ${title}\n\n` })
  }

  // Open the note Notes was asked for, once each time it opens, after the list has loaded. A note
  // the AI just wrote on the computer may reach this phone a moment later: it opens when it arrives.
  const openedFor = useRef<string | null>(null)
  useEffect(() => {
    if (!visible) { openedFor.current = null; return }
    if (!openNoteId || !listLoaded || openedFor.current === openNoteId) return
    const note = notesRef.current.find((n) => n.id === openNoteId)
    if (!note) return
    openedFor.current = openNoteId
    if (!draft.current) openEditor(note)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, openNoteId, listLoaded, notes])

  const onMessage = (e: WebViewMessageEvent) => {
    let msg: any
    try { msg = JSON.parse(e.nativeEvent.data) } catch { return }
    const d = draft.current
    if (msg.type === 'ready') {
      ready.current = true
      send({ type: 'assets', assets: assetsRef.current })
      showDraft(!d?.id)
    } else if (msg.type === 'change' && d && msg.live && live.current?.synced) {
      // Anyone's edit, in the live session: it saves them.
      d.body = msg.body
      d.title = msg.title
    } else if (msg.type === 'change' && d) {
      d.body = msg.body
      d.title = msg.title
      dirty.current = true
      setStatus('')
      if (timer.current) clearTimeout(timer.current)
      timer.current = setTimeout(save, SAVE_DELAY)
    } else if (msg.type === 'liveOpen' && d && d.id === msg.id) {
      const l = { id: msg.id, conn: msg.conn, synced: false }
      live.current = l
      noteLive<{ me: { name: string; key: string } }>('open', { id: msg.id, conn: msg.conn, space }).then((res) => {
        if (live.current !== l) return
        if (res.ok && res.value) send({ type: 'liveMe', conn: l.conn, me: res.value.me })
        else send({ type: 'liveEvent', conn: l.conn, kind: 'failed', message: res.message || 'Live editing is not available' })
      })
    } else if (msg.type === 'liveSend') {
      if (live.current && live.current.conn === msg.conn) noteLive('send', { id: msg.id, conn: msg.conn, data: msg.data })
    } else if (msg.type === 'liveClose') {
      if (live.current && live.current.conn === msg.conn) endLive()
    } else if (msg.type === 'liveSynced' && live.current && live.current.id === msg.id) {
      // The session saves from here on. Anything typed before it's in step went into it.
      live.current.synced = true
      if (timer.current) { clearTimeout(timer.current); timer.current = null }
      dirty.current = false
    } else if (msg.type === 'liveOff') {
      // No live editing: save the note from here, as before.
      if (live.current && live.current.id === msg.id) { live.current = null; setPeers([]) }
    } else if (msg.type === 'liveStatus' && d && d.id === msg.id) {
      const st: LiveStatus = msg.status || {}
      if (st.updatedAt) d.base = st.updatedAt
      if (st.error) setStatus('Not saved: ' + st.error)
      else if (st.ai) setStatus('AI is editing…')
      else if (st.saving || st.unsaved) setStatus('Saving…')
      else setStatus((prev) => (prev === 'Saving…' || prev === 'AI is editing…' ? 'Saved' : prev))
    } else if (msg.type === 'livePeers' && d && d.id === msg.id) {
      setPeers(Array.isArray(msg.others) ? msg.others : [])
    } else if (msg.type === 'done') {
      setDoneCount(Number(msg.count) || 0)
    } else if (msg.type === 'tick' && d && d.id && d.inSpace && shared) {
      // In a shared Space, note who ticked it, so the others see.
      const id = d.id
      call<Note>('notes', 'setTick', { id, text: String(msg.text || ''), checked: !!msg.checked }).then((res) => {
        if (!res.ok || !res.value) return
        const note = res.value
        keepNotes(notesRef.current.map((n) => (n.id === note.id ? note : n)))
        if (draft.current?.id === id) send({ type: 'ticks', ticks: note.ticks || null })
      })
    } else if (msg.type === 'openNote') {
      openLinked(msg.id, msg.heading || '')
    } else if (msg.type === 'createNote') {
      createLinked(msg.title)
    } else if (msg.type === 'openUrl') {
      // A file, folder or tag in Assets opens the Assets screen over the note; back comes here.
      const item = parseItemLink(String(msg.href || ''))
      if (item && item.kind === 'asset') {
        save()
        onOpenAsset({ id: item.id, folder: item.folder, tag: item.tag })
        return
      }
      // The note's id is read after closing: a new note gets one when that saves it.
      const from = draft.current
      closeEditor().then(() => onOpenUrl(msg.href, from?.id || undefined))
    }
  }

  // The pin: keep the open note only in this Space, or show it in every Space. A note not saved yet
  // is saved there when it first is.
  const toggleScope = async () => {
    const target = draft.current
    if (!target || !space) return
    const next = !target.inSpace
    if (!target.id) { target.inSpace = next; setInSpace(next); return }
    await save()
    const res = await call<Note>('notes', 'move', { id: target.id, inSpace: next })
    if (!res.ok || !res.value) return Alert.alert('Couldn’t move the note', res.message || 'Unknown error')
    const note = res.value
    target.inSpace = !!note.space
    setInSpace(target.inSpace)
    keepNotes(notesRef.current.map((n) => (n.id === note.id ? { ...n, space: note.space } : n)))
    setStatus(note.space ? (shared ? `Shared in ${spaceName || 'this Space'}` : `Only in ${spaceName || 'this Space'}`) : shared ? 'Only yours' : 'In every Space')
  }

  const deleteNote = () => {
    const target = draft.current
    if (!target) return
    if (!target.id) { trail.current = []; draft.current = null; ready.current = false; setEditorOpen(false); return }
    Alert.alert('Delete this note?', 'It is removed from all your linked devices.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          if (timer.current) clearTimeout(timer.current)
          if (saving.current) await saving.current
          dirty.current = false
          await endLive()
          const res = await call('notes', 'delete', { id: target.id })
          if (!res.ok) return Alert.alert('Couldn’t delete', res.message || 'Unknown error')
          keepNotes(notesRef.current.filter((n) => n.id !== target.id))
          trail.current = []
          draft.current = null
          ready.current = false
          setEditorOpen(false)
        }
      }
    ])
  }

  const closeAll = useCallback(async () => {
    if (editorOpen) await closeEditor()
    onClose()
  }, [editorOpen, closeEditor, onClose])

  // Every topic the notes use, most used first (shared/note-topics.mjs noteTopicCounts).
  const topicList = useMemo(() => topicCounts(notes || []), [notes])
  // The ticked topics the notes still use: one that lost its last note drops out.
  const ticked = useMemo(() => topics.filter((x) => topicList.some((k) => k.topic.toLowerCase() === x.toLowerCase())), [topics, topicList])
  const tickedKeys = ticked.map((x) => x.toLowerCase())
  const words = useMemo(() => queryWords(query), [query])
  const q = words.length > 0
  const shown = (notes || []).filter((n) =>
    matchesWords([n.body, ...(n.topics || [])].join('\n'), words) &&
    (!tickedKeys.length || (n.topics || []).some((x) => tickedKeys.includes(x.toLowerCase()))))
  const openNote = openId ? (notes || []).find((n) => n.id === openId) || null : null

  // A note's topics, set by hand: the AI on a computer leaves them alone after this.
  const saveTopics = async (list: string[]) => {
    const target = openNote
    if (!target) return
    const res = await call<Note>('notes', 'setTopics', { id: target.id, topics: list })
    if (!res.ok || !res.value) return Alert.alert('Couldn’t change the topics', res.message || 'Unknown error')
    const note = res.value
    const next = notesRef.current.map((n) => (n.id === note.id ? note : n))
    keepNotes(next)
  }

  // A topic hub picked on the canvas lists that topic's notes.
  const showTopic = (id: string) => {
    const hub = topicList.find((x) => 'topic:' + x.topic.toLowerCase() === id)
    if (!hub) return
    setTopics([hub.topic])
    setSelectedId(null)
    setView('list')
  }
  // The Space's own notes first, under its name, when it has any.
  const sections: { title: string | null; notes: Note[] }[] =
    space && shown.some((n) => n.space)
      ? [
          { title: shared ? `Shared in ${spaceName || 'this Space'}` : `Only in ${spaceName || 'this Space'}`, notes: shown.filter((n) => n.space) },
          { title: shared ? 'Only yours' : 'All Spaces', notes: shown.filter((n) => !n.space) }
        ].filter((sec) => sec.notes.length)
      : [{ title: null, notes: shown }]
  const selected = view === 'canvas' && selectedId ? (notes || []).find((n) => n.id === selectedId) || null : null
  const selectedTopic = view === 'canvas' && selectedId?.startsWith('topic:') ? topicList.find((x) => 'topic:' + x.topic.toLowerCase() === selectedId) || null : null
  const conflictOf = draft.current?.conflictOf
  const original = conflictOf ? notesRef.current.find((n) => n.id === conflictOf) : null

  return (
    <Modal visible={visible} animationType='slide' onRequestClose={editorOpen ? backFromEditor : onClose} presentationStyle='fullScreen'>
      <SafeAreaView style={s.root} edges={['top', 'bottom']}>
        {editorOpen ? (
          <KeyboardAvoidingView style={s.root} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
            <View style={s.header}>
              <IconButton icon='arrow-left' label='Back' onPress={backFromEditor} color={t.text} />
              <Text numberOfLines={1} style={s.status}>{editable ? (peers.some((p) => p.ai) ? 'AI is editing…' : status) : writable ? 'You can view this Space’s notes' : 'Read only for now'}</Text>
              {peers.length ? (
                <View style={s.peers}>
                  {peers.map((p) => {
                    const label = p.ai ? 'AI is editing this note' : `${p.name} has this note open`
                    return (
                      <Pressable
                        key={(p.ai ? 'ai:' : 'dev:') + p.name}
                        style={[s.avatar, { backgroundColor: p.color }]}
                        onPress={() => showLabel(label)}
                        onLongPress={() => showLabel(label)}
                        accessibilityRole='image'
                        accessibilityLabel={label}
                        hitSlop={6}
                      >
                        {p.ai ? <Icon name='robot' size={12} color='#fff' /> : <Text style={s.avatarText}>{initials(p.name)}</Text>}
                      </Pressable>
                    )
                  })}
                </View>
              ) : null}
              {space ? (
                shared ? (
                  <IconButton
                    icon={inSpace ? 'user-friends' : 'lock'}
                    label={inSpace ? `Shared in ${spaceName || 'this Space'}. Keep it to yourself` : `Only yours. Share it in ${spaceName || 'this Space'}`}
                    onPress={toggleScope}
                    disabled={!writable || !canWriteSpace}
                    active={inSpace}
                    size={17}
                  />
                ) : (
                  <IconButton
                    icon={inSpace ? 'thumbtack' : 'globe'}
                    label={inSpace ? `Only in ${spaceName || 'this Space'}. Show it in every Space` : `In every Space. Keep it only in ${spaceName || 'this Space'}`}
                    onPress={toggleScope}
                    disabled={!writable}
                    active={inSpace}
                    size={17}
                  />
                )
              ) : null}
              <IconButton icon='trash-alt' label='Delete note' onPress={deleteNote} disabled={!editable} color={t.danger} />
            </View>
            {(banner || conflictOf) && (
              <View style={s.banner}>
                <Text style={s.bannerText}>
                  {banner || 'This is a conflict copy, made when two devices edited the same note at once.'} Merge what you need, then delete the copy.
                </Text>
                {original && (
                  <TouchableOpacity onPress={() => openLinked(original.id, '')} hitSlop={8}>
                    <Text style={s.bannerAction}>Open original</Text>
                  </TouchableOpacity>
                )}
              </View>
            )}
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={s.tools} contentContainerStyle={s.toolsContent} keyboardShouldPersistTaps='always'>
              {doneCount > 0 && editable ? (
                <TouchableOpacity style={s.clearDone} onPress={() => send({ type: 'command', name: 'clearDone' })} accessibilityRole='button' accessibilityLabel={`Clear done, ${doneCount} ticked`}>
                  <Icon name='broom' size={13} color={t.accent} />
                  <Text style={s.clearDoneText}>Clear done ({doneCount})</Text>
                </TouchableOpacity>
              ) : null}
              {TOOLS.map(([cmd, label]) => (
                <TouchableOpacity key={cmd} style={s.tool} disabled={!editable} onPress={() => send({ type: 'command', name: cmd })}>
                  <Text style={[s.toolText, cmd === 'bold' && s.bold, cmd === 'italic' && s.italic, cmd === 'strike' && s.strike, !editable && { color: t.textMuted }]}>{label}</Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
            {openNote ? (
              <Pressable style={s.topicBar} onPress={() => setTopicsOpen(true)} android_ripple={{ color: t.ripple }} accessibilityRole='button' accessibilityLabel='Topics'>
                <Icon name='tag' size={12} color={t.textMuted} />
                {(openNote.topics || []).length ? (
                  <View style={s.topicRow}>
                    {(openNote.topics || []).map((x) => (
                      <View key={x} style={s.topic}><Text numberOfLines={1} style={s.topicText}>{x}</Text></View>
                    ))}
                    {openNote.topicsBy === 'ai' ? <Icon name='magic' size={10} color={t.textMuted} /> : null}
                  </View>
                ) : (
                  <Text style={s.topicAdd}>{editable ? 'Add a topic' : 'No topics'}</Text>
                )}
                {/* The AI chats that made or changed the note (ADR-0047): a small chip at the end of the bar. */}
                {openNote.ai?.length ? (
                  <AiOrigins collapsed list={openNote.ai} apps={call} onOpenJob={(id) => onOpenJob?.(id)} onOpenChat={onOpenAiChat} onOpenUrl={(url) => onOpenUrl(url, openNote.id)} />
                ) : null}
              </Pressable>
            ) : null}
            <WebView
              ref={web}
              style={s.web}
              originWhitelist={['*']}
              source={{ html: editorHtml }}
              onMessage={onMessage}
              keyboardDisplayRequiresUserAction={false}
              hideKeyboardAccessoryView
              setSupportMultipleWindows={false}
              // Links are handled in onMessage, so never let the page itself go to a site. (The page
              // loads as about:blank or a data: URL depending on the platform; those must pass.)
              onShouldStartLoadWithRequest={(req) => !/^(https?|hyper):/i.test(req.url)}
            />
          </KeyboardAvoidingView>
        ) : (
          <>
            <ScreenHeader
              title='Notes'
              onBack={closeAll}
              actions={notes && !noVault && !error ? [view === 'list' ? { icon: 'project-diagram', label: 'Canvas', onPress: switchView } : { icon: 'list-ul', label: 'List', onPress: switchView }] : undefined}
            />

            {noVault ? (
              <LinkPhone what='Notes' onOpenDevices={onOpenDevices} />
            ) : error ? (
              <View style={s.page}><Text style={s.errText}>{error}</Text></View>
            ) : !notes ? (
              <View style={s.center}><ActivityIndicator color={t.accent} /></View>
            ) : view === 'canvas' ? (
              <View style={s.root}>
                <View style={s.canvasSearch}>
                  <SearchField value={query} onChangeText={setQuery} placeholder='Search notes' onSubmit={() => canvasRef.current?.fit()} />
                </View>
                {notes.length === 0 ? (
                  <Text style={[s.empty, s.page]}>No notes yet. Tap New note to write one. Your notes and the links between them show here.</Text>
                ) : (
                  <Canvas
                    ref={canvasRef}
                    kind='notes'
                    data={notes}
                    query={query}
                    info={({ nodes, links, topics }) => [plural(nodes, 'note'), plural(links, 'link'), topics ? plural(topics, 'topic') : ''].filter(Boolean).join(' · ')}
                    snapshot={snapshot.current}
                    onSnapshot={(snap) => { snapshot.current = snap }}
                    onSelect={setSelectedId}
                    onOpen={(id) => {
                      if (id.startsWith('topic:')) return showTopic(id)
                      const n = notesRef.current.find((x) => x.id === id)
                      if (n) openFromList(n)
                    }}
                  />
                )}
                {selectedTopic ? (
                  <View style={s.picked}>
                    <Pressable style={s.pickedText} onPress={() => showTopic(selectedId!)} android_ripple={{ color: t.ripple }}>
                      <Text numberOfLines={1} style={s.rowDate}>Topic</Text>
                      <Text numberOfLines={1} style={s.rowTitle}>{selectedTopic.topic}</Text>
                      <Text style={s.rowSub}>{plural(selectedTopic.count, 'note')}</Text>
                    </Pressable>
                    <Pressable style={s.openBtn} onPress={() => showTopic(selectedId!)} android_ripple={{ color: t.ripple }} accessibilityRole='button'>
                      <Text style={s.openBtnText}>List</Text>
                    </Pressable>
                  </View>
                ) : null}
                {selected ? (
                  <View style={s.picked}>
                    <Pressable style={s.pickedText} onPress={() => openFromList(selected)} android_ripple={{ color: t.ripple }}>
                      <Text numberOfLines={1} style={s.rowTitle}>{selected.title}</Text>
                      <Text numberOfLines={2} style={s.rowSub}>
                        <Text style={s.rowDate}>{relativeDate(selected.updatedAt)}</Text>
                        {selected.snippet ? `  ${selected.snippet}` : ''}
                      </Text>
                    </Pressable>
                    <Pressable style={s.openBtn} onPress={() => openFromList(selected)} android_ripple={{ color: t.ripple }} accessibilityRole='button'>
                      <Text style={s.openBtnText}>Open</Text>
                    </Pressable>
                  </View>
                ) : null}
              </View>
            ) : (
              <ScrollView contentContainerStyle={[s.page, keyboard > insets.bottom && { paddingBottom: 96 + keyboard - insets.bottom }]} keyboardShouldPersistTaps='handled' refreshControl={refreshControl}>
                <SearchField value={query} onChangeText={setQuery} placeholder='Search notes' style={s.searchField} />
                {topicList.length > 0 && (
                  <View style={s.filterRow}>
                    <Pressable
                      style={[s.topicSelect, ticked.length > 0 && s.topicSelectOn]}
                      onPress={() => setFilterOpen(true)}
                      android_ripple={{ color: t.ripple }}
                      accessibilityRole='button'
                      accessibilityLabel={ticked.length ? `Topics: ${ticked.join(', ')}` : 'Topics: all'}
                      accessibilityHint='Choose the topics to show'
                    >
                      <Icon name='tag' size={13} color={ticked.length ? t.trustText : t.textMuted} />
                      <Text numberOfLines={1} style={[s.topicSelectText, ticked.length > 0 && s.topicSelectTextOn]}>{topicFilterLabel(ticked)}</Text>
                      <Icon name='chevron-down' size={11} color={ticked.length ? t.trustText : t.textMuted} />
                    </Pressable>
                    {ticked.length ? <IconButton icon='times' label='Show all notes' onPress={() => setTopics([])} size={16} /> : null}
                  </View>
                )}
                {!writable && (
                  <Text style={s.hint}>This phone can’t save changes to your Vault yet. Keep your other device online until it syncs.</Text>
                )}
                {shown.length === 0 ? (
                  <Text style={s.empty}>{q || ticked.length ? 'No notes match.' : 'No notes yet. Tap New note to write one. It shows on your computer too.'}</Text>
                ) : (
                  sections.map((sec) => (
                    <ListSection key={sec.title || 'all'} title={sec.title || undefined}>
                        {sec.notes.map((n, i) => (
                          <Pressable key={n.id} style={[s.row, i > 0 && s.rowDivider]} android_ripple={{ color: t.ripple }} onPress={() => openFromList(n)}>
                            <Text numberOfLines={1} style={s.rowTitle}><Marked text={n.title} words={words} /></Text>
                            <Text numberOfLines={q ? 2 : 1} style={s.rowSub}>
                              <Text style={s.rowDate}>{relativeDate(n.updatedAt)}</Text>
                              <Marked text={(() => { const line = matchSnippet(n.body, words) || n.snippet; return line ? `  ${line}` : '' })()} words={words} />
                            </Text>
                            {(n.topics || []).length > 0 && (
                              <View style={[s.topicRow, s.rowTopics]}>
                                {(n.topics || []).map((x) => (
                                  <TouchableOpacity key={x} style={s.topic} onPress={() => setTopics([x])} hitSlop={4}>
                                    <Text numberOfLines={1} style={s.topicText}><Marked text={x} words={words} /></Text>
                                  </TouchableOpacity>
                                ))}
                              </View>
                            )}
                          </Pressable>
                        ))}
                    </ListSection>
                  ))
                )}
              </ScrollView>
            )}
            {/* Material's extended floating action button: the one thing this page is for. Out of
                the way while the keyboard is up (a search). */}
            <KeyboardInset onChange={setKeyboard} />
            {notes && !noVault && !error && !selected && !selectedTopic && !keyboard ? (
              <Pressable
                // Absolute, so the SafeAreaView's padding doesn't lift it: add the inset itself.
                style={[s.fab, { bottom: 16 + insets.bottom }, !writable && s.fabOff]}
                onPress={() => openFromList(null)}
                disabled={!writable}
                android_ripple={{ color: t.ripple }}
                accessibilityRole='button'
              >
                <Icon name='pen' size={15} color={t.onAccent} />
                <Text style={s.fabText}>New note</Text>
              </Pressable>
            ) : null}
          </>
        )}
      </SafeAreaView>
      <TopicFilterSheet
        visible={filterOpen && topicList.length > 0}
        onClose={() => setFilterOpen(false)}
        topics={topicList}
        total={(notes || []).length}
        selected={ticked}
        onChange={setTopics}
      />
      <NoteTopicsSheet
        visible={topicsOpen && !!openNote}
        onClose={() => setTopicsOpen(false)}
        topics={openNote?.topics || []}
        byAi={openNote?.topicsBy === 'ai'}
        known={topicList.map((x) => x.topic)}
        editable={editable}
        onChange={saveTopics}
      />
      <ToastHost />
    </Modal>
  )
}

const plural = (n: number, word: string) => `${n} ${n === 1 ? word : word + 's'}`

// Every topic the notes use, most used first (shared/note-topics.mjs noteTopicCounts; mobile/ keeps
// its React Native bundle to itself).
function topicCounts (notes: Note[]): Array<{ topic: string; count: number }> {
  const counts = new Map<string, { topic: string; count: number }>()
  for (const n of notes) {
    for (const x of n.topics || []) {
      const c = counts.get(x.toLowerCase()) || { topic: x, count: 0 }
      c.count++
      counts.set(x.toLowerCase(), c)
    }
  }
  return [...counts.values()].sort((a, b) => b.count - a.count || a.topic.localeCompare(b.topic))
}

// What the Topics dropdown says: "All topics", "Garden", "Garden, Work", "Garden + 2 more" (as on
// desktop: app/userland/notes/js/topic-filter.js topicFilterLabel).
function topicFilterLabel (ticked: string[]): string {
  if (!ticked.length) return 'All topics'
  if (ticked.length <= 2) return ticked.join(', ')
  return `${ticked[0]} + ${ticked.length - 1} more`
}

function relativeDate (iso: string): string {
  const d = new Date(iso)
  if (isNaN(d.getTime())) return ''
  const mins = Math.round((Date.now() - d.getTime()) / 60000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins} min ago`
  const today = new Date()
  if (d.toDateString() === today.toDateString()) return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  const yesterday = new Date(today)
  yesterday.setDate(today.getDate() - 1)
  if (d.toDateString() === yesterday.toDateString()) return 'yesterday'
  return d.toLocaleDateString(undefined, d.getFullYear() === today.getFullYear() ? { month: 'short', day: 'numeric' } : { year: 'numeric', month: 'short', day: 'numeric' })
}

// A person's or device's initials, for its avatar.
function initials (name: string) {
  const parts = String(name || '?').trim().split(/\s+/)
  return ((parts[0] || '?')[0] + (parts[1] ? parts[1][0] : '')).toUpperCase()
}

function makeStyles (t: Theme) {
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: t.bg },
    header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 4, height: 56, gap: 8 },
    status: { flex: 1, color: t.textMuted, fontSize: 12, textAlign: 'center' },
    peers: { flexDirection: 'row', alignItems: 'center', gap: 4 },
    avatar: { width: 26, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderColor: t.bg },
    avatarText: { color: '#fff', fontSize: 11, fontWeight: '700' },
    banner: { flexDirection: 'row', alignItems: 'center', gap: 10, marginHorizontal: 12, marginBottom: 8, padding: 10, borderRadius: radius.md, backgroundColor: t.surfaceAlt },
    bannerText: { flex: 1, color: t.text, fontSize: 13, lineHeight: 18 },
    bannerAction: { color: t.accent, fontSize: 13, fontWeight: '600' },
    tools: { flexGrow: 0, borderTopWidth: StyleSheet.hairlineWidth, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: t.border, backgroundColor: t.surface },
    toolsContent: { paddingHorizontal: 6, alignItems: 'center' },
    tool: { minWidth: 40, height: 40, paddingHorizontal: 8, alignItems: 'center', justifyContent: 'center' },
    toolText: { color: t.textDim, fontSize: 15, fontWeight: '600' },
    clearDone: { height: 32, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, marginHorizontal: 4, borderRadius: radius.lg, backgroundColor: t.trustBg },
    clearDoneText: { color: t.accent, fontSize: 13, fontWeight: '600' },
    bold: { fontWeight: '800' },
    italic: { fontStyle: 'italic' },
    strike: { textDecorationLine: 'line-through' },
    web: { flex: 1, backgroundColor: t.surface },
    center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
    page: { padding: 16, paddingBottom: 96 },
    canvasSearch: { paddingHorizontal: 16, paddingBottom: 8 },
    searchField: { marginBottom: 16 },
    // The note picked on the canvas, over its bottom edge.
    picked: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      marginHorizontal: 12,
      marginVertical: 10,
      paddingRight: 10,
      borderRadius: radius.lg,
      backgroundColor: t.surface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.border,
      overflow: 'hidden',
      elevation: 3,
      shadowColor: '#000',
      shadowOpacity: 0.12,
      shadowRadius: 6,
      shadowOffset: { width: 0, height: 2 }
    },
    pickedText: { flex: 1, paddingHorizontal: 16, paddingVertical: 12, minHeight: 64, justifyContent: 'center' },
    openBtn: { height: 40, paddingHorizontal: 18, borderRadius: radius.pill, backgroundColor: t.accent, justifyContent: 'center', overflow: 'hidden' },
    openBtnText: { color: t.onAccent, fontSize: 14, fontWeight: '600' },
    fab: {
      position: 'absolute',
      right: 16,
      bottom: 16,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      height: 56,
      paddingHorizontal: 20,
      borderRadius: radius.lg + 2,
      backgroundColor: t.accent,
      overflow: 'hidden',
      elevation: 4,
      shadowColor: '#000',
      shadowOpacity: 0.2,
      shadowRadius: 6,
      shadowOffset: { width: 0, height: 3 }
    },
    fabOff: { opacity: 0.4 },
    fabText: { color: t.onAccent, fontSize: 15, fontWeight: '600' },
    hint: { color: t.textMuted, fontSize: 12, lineHeight: 17, marginBottom: 12 },
    errText: { color: t.danger, fontSize: 14, textAlign: 'center', marginTop: 30 },
    empty: { color: t.textMuted, fontSize: 13, textAlign: 'center', marginTop: 30, lineHeight: 19 },
    card: { backgroundColor: t.surface, borderRadius: radius.lg, borderWidth: StyleSheet.hairlineWidth, borderColor: t.border, overflow: 'hidden' },
    row: { paddingHorizontal: 16, paddingVertical: 12, minHeight: 64, justifyContent: 'center' },
    rowDivider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.border },
    rowTitle: { color: t.text, fontSize: 15, fontWeight: '600' },
    rowSub: { color: t.textMuted, fontSize: 13, marginTop: 2 },
    rowDate: { color: t.textDim },
    // Topics (ADR-0035): the Topics dropdown, a note's tags, and the editor's topic row.
    filterRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: -4, marginBottom: 12 },
    topicSelect: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      height: 44,
      paddingLeft: 16,
      paddingRight: 14,
      borderRadius: radius.pill,
      borderWidth: 1,
      borderColor: t.border,
      backgroundColor: t.surface,
      overflow: 'hidden'
    },
    topicSelectOn: { backgroundColor: t.trustBg, borderColor: t.trustBg },
    topicSelectText: { flex: 1, color: t.textDim, fontSize: 14 },
    topicSelectTextOn: { color: t.trustText, fontWeight: '600' },
    topicRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6, flex: 1 },
    rowTopics: { marginTop: 6, flex: 0 },
    topic: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: radius.pill, backgroundColor: t.trustBg, maxWidth: 160 },
    topicText: { color: t.trustText, fontSize: 11, fontWeight: '600' },
    topicBar: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 40, paddingHorizontal: 16, paddingVertical: 6, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.border, backgroundColor: t.surface },
    topicAdd: { flex: 1, color: t.textMuted, fontSize: 13 }
  })
}
