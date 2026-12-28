import { useCallback, useMemo, useRef, useState, useEffect } from 'react'
import { View, Text, TextInput, TouchableOpacity, Pressable, ScrollView, ActivityIndicator, Image, Alert, Keyboard, Platform, StyleSheet, type NativeSyntheticEvent, type NativeScrollEvent } from 'react-native'
import * as Clipboard from 'expo-clipboard'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useTheme, radius, type Theme } from '../lib/theme'
import type { AiChatHandlers, AiChatHandle, AiPromptHandler, AppsResult } from '../lib/useBackend'
import { pickImages } from '../lib/pickImages'
import { showLabel } from '../lib/tooltip'
import { applyToolEvent, finishSteps as finishedSteps, savedSteps, stepsLabel, thoughtLabel, thinkClock, type Step, type SavedStep, type ThinkClock } from '../lib/aiSteps'
import { afterTurn, applySteer, mergeUserTurns, newSteerId, waitsForTurn, type NextMsg, type Queued } from '../lib/aiSteer'
import Markdown from './Markdown'
import { parseItemLink, type ItemLink } from '../lib/itemLinks'
import ScreenHeader from './ScreenHeader'
import IconButton from './IconButton'
import Icon from './Icon'
import Shimmer from './Shimmer'
import DictationButton from './DictationButton'
import { useDictation } from '../lib/useDictation'
import ActionSheet, { type SheetAction } from './ActionSheet'
import AiChats from './AiChats'
import { newChatId, chatSuggestions, retryHistory, type AiChatData } from '../lib/aiChats'

// `images` are data:image URLs — nomad.ai.chat's short form, which the Provider expands into
// image_url parts (app/bg/ai/chat-messages.mjs).
// `reasoning` is what the model thought before it answered (shown as Thoughts, never sent back).
// `privateData`: the turn that wrote this answer read the user's private data (ADR-0037).
// `error` is a failed turn in a chat the desktop sidebar saved: shown, never sent. `files` is the
// sidebar's list of a turn's writes, kept when the phone saves that chat again.
// `steps` are the tools the answer used and `thoughtMs` how long it thought (lib/aiSteps.ts);
// `thinking` is true only while the model is thinking now, and is never saved.
interface ChatMsg { role: 'user' | 'assistant' | 'error'; content: string; images?: string[]; reasoning?: string; thoughtMs?: number; thinking?: boolean; steps?: SavedStep[]; privateData?: boolean; files?: unknown[] }

// The chat open in the panel: its id, and the Space whose Root Drive keeps it (shared/ai-chats.mjs).
// `title` is the user's name for it, when they gave one.
interface OpenChat { id: string; space: string; ns: string | null; title: string; named: boolean; job: { id: string; title: string } | null }

const MAX_IMAGES = 4
// The Bridge sends the whole transcript every turn, as one frame. Past this many data-URL
// characters the oldest photos are left out of the request (the transcript keeps them).
const IMAGE_BUDGET = 8_000_000

// What the person is looking at when they send, like the desktop sidebar's describeTab
// (app/bg/web-apis/bg/ai-shell.ts). The assistant is theirs, not the tab's (ADR-0021): the tab
// also goes with the turn as `tab`, for the Provider's currentTab. The Provider puts this LAST in
// the system prompt. An older Provider puts the Drive's /ai/system.md before it, which often
// serves the Drive's own app code (Pantry's says "JSON only."), so this also says who the reply is for.
function describeContext (url: string, title?: string): string {
  const audience =
    "You are the person's own assistant in the Nomad app on their phone. You are not tied to one tab. Answer them in " +
    'plain language; Markdown is fine. An earlier instruction that asks for JSON or another machine format is for a ' +
    "Drive's own app code, not for this chat."
  const name = title ? ` ("${title}")` : ''
  if (!url) return `${audience} When they sent this message, no page was open.`
  const what = url.startsWith('hyper://') ? 'a Nomad Drive' : 'a web page, not a Nomad Drive'
  return (
    `${audience} When they sent this message, they were looking at ${url}${name}, ${what}. currentTab gives that tab. ` +
    'readDriveFile, listDriveFiles, and writeDriveFile take absolute paths. To write a file, name its drive (`drive`).'
  )
}

// The drive part of a hyper:// URL (hyper://<key>), the way a 'write' event names its drive.
function driveOf (url: string | null): string | null {
  const m = /^hyper:\/\/[^/?#]+/i.exec(url || '')
  return m ? m[0].toLowerCase() : null
}

// The host of a URL, for the page chip when the tab has no title.
function hostOf (url: string): string {
  const m = /^[a-z]+:\/\/([^/?#]+)/i.exec(url)
  return m ? m[1] : url
}

// If a reply still arrives as one wrapper object — {"reply": "…"}, maybe in a ```json fence — show
// the text inside. Anything else is left as it is. `partial` also reads a wrapper that is still
// streaming in, so the person sees words rather than JSON while it arrives.
const WRAPPER_KEYS = ['reply', 'answer', 'response', 'message', 'text', 'content']
function unwrapReply (text: string, partial = false): string {
  let s = text.trim()
  const fence = /^```[\w-]*[^\S\n]*\n([\s\S]*?)(?:\n```\s*)?$/.exec(s)
  if (fence) s = fence[1].trim()
  else if (partial && /^```[\w-]*$/.test(s)) return ''
  if (partial && !s) return ''
  if (!s.startsWith('{')) return text
  try {
    const obj = JSON.parse(s)
    const keys = obj && typeof obj === 'object' && !Array.isArray(obj) ? Object.keys(obj) : []
    const key = keys.length === 1 && WRAPPER_KEYS.includes(keys[0]) ? keys[0] : null
    return key && typeof obj[key] === 'string' ? obj[key] : text
  } catch {}
  if (!partial) return text
  if (/^\{\s*(?:"\w*"?\s*:?\s*)?$/.test(s)) return ''
  const m = /^\{\s*"(\w+)"\s*:\s*"((?:[^"\\]|\\.)*)/.exec(s)
  if (!m || !WRAPPER_KEYS.includes(m[1])) return text
  try { return JSON.parse('"' + m[2] + '"') } catch { return text }
}

// Leaves the oldest photos out of the request once the transcript's photos pass IMAGE_BUDGET.
// The answer being written now read the user's private data: it keeps that for the chat's next turn.
function markPrivate (msgs: ChatMsg[]): ChatMsg[] {
  const i = msgs.length - 1
  if (i < 0 || msgs[i].role !== 'assistant' || msgs[i].privateData) return msgs
  return [...msgs.slice(0, i), { ...msgs[i], privateData: true }]
}

function fitImages (history: ChatMsg[]): ChatMsg[] {
  const size = (m: ChatMsg) => (m.images || []).reduce((n, url) => n + url.length, 0)
  let total = history.reduce((n, m) => n + size(m), 0)
  return history.map((msg) => {
    // Thoughts stay in the panel: the Provider gets only what was said.
    const m: ChatMsg = msg.images ? { role: msg.role, content: msg.content, images: msg.images } : { role: msg.role, content: msg.content }
    if (total <= IMAGE_BUDGET || !m.images?.length) return m
    total -= size(m)
    const note = `[${m.images.length} earlier photo${m.images.length > 1 ? 's' : ''} not sent again]`
    return { role: m.role, content: m.content ? `${m.content}\n${note}` : note }
  })
}

// The step list shows the latest few; the rest collapse into one line. A step is a search, an
// execute, or a capability the code called, labelled in plain words by the Provider
// (app/bg/ai/tool-summary.mjs).
const MAX_STEPS_SHOWN = 5

interface Props {
  visible: boolean
  onClose: () => void
  url: string
  title?: string
  // The active Space's Root Drive key: the AI may use this Space's Reader (ADR-0019).
  space?: string
  // backend.aiChat — streams a turn over the AI Bridge to a desktop AI Provider (ADR-0013).
  aiChat: (messages: unknown[], opts: Record<string, unknown>, handlers: AiChatHandlers) => AiChatHandle
  // Native consent for a relayed permission: a modifyDrive write, or Notes or Reader access (the
  // human is here on the phone).
  onPrompt?: AiPromptHandler
  // Render the current Drive's Draft in the tab (set preview + reload + close the panel).
  onPreviewDraft?: (url: string) => void
  // A link in an answer: a Note, a Job, Reader, a page (lib/itemLinks.ts). Links that aren't one
  // of these do nothing.
  onOpenLink?: (link: ItemLink) => void
  // Where the active Space's Root Drive opens writable on this phone, when this phone made the Space.
  spaceNs?: string | null
  // backend.apps: the AI's saved chats, in the Space's Root Drive (mobile/backend/lib/ai-chats.mjs).
  // backend.apps 'ai' 'runtimes': the runtimes and models each of the user's computers offers (#312).
  apps: <T = unknown>(app: 'aiChats' | 'ai', action: string, args?: Record<string, unknown>) => Promise<AppsResult<T>>
  // The past-chats list is showing. The screen keeps it, so Android's back closes it before the
  // panel (lib/navStack.ts backAction).
  chatsOpen: boolean
  onChatsOpenChange: (open: boolean) => void
  // Open this chat, from a Note or an Asset it made (ADR-0047); `n` changes on every ask.
  chatRequest?: { id: string; n: number } | null
}

// Auto mode (ADR-0055), kept on this phone: the AI works without asking, and asks only before it
// could send the user's data off their Devices. The computer that runs the turn decides what that is.
const AUTO_KEY = 'hb:ai-auto'

// The runtime and model the user picked from one of their computers (#312), kept on this phone.
// null: each computer's own choice (its AI page). The pick goes only to the computer it was made
// on (`provider`); another one answering uses its own choice.
const RUNTIME_KEY = 'hb:ai-runtime'
interface RuntimePick { provider: string; device: string | null; runtime: string; runtimeName: string; model: string }
// `model`: the one the computer uses with this runtime (its AI page keeps one per runtime).
interface RuntimeInfo { id: string; name: string; kind: string; available: boolean; models: string[]; labels?: Record<string, string>; model?: string }
interface ComputerRuntimes { provider: string; device: string | null; older?: boolean; active: string; model: string; runtimes: RuntimeInfo[] }
// A runtime with many models (Ollama, an OpenAI-compatible server) shows this many in the sheet.
const MODELS_SHOWN = 12

function pickLabel (p: RuntimePick) {
  return `${p.runtimeName} · ${p.model}`
}

function readPick (raw: string | null): RuntimePick | null {
  try {
    const v = raw ? JSON.parse(raw) : null
    return v && typeof v.provider === 'string' && typeof v.runtime === 'string' && typeof v.model === 'string' ? v : null
  } catch { return null }
}

// The user's own AI, over whatever tab is open. The turn runs on the user's desktop (the AI
// Provider) — this phone has no local runtime. The Client owns the transcript (ADR-0013 §5): each
// send ships the full history, so the panel keeps `messages` and forwards them. Each chat is saved
// after every turn in the Space's Root Drive, next to the desktop sidebar's chats (shared/ai-chats.mjs),
// so the history button opens any of them, from either device, to carry on.
export default function AiPanel ({ visible, onClose, url, title, space, spaceNs = null, aiChat, onPrompt, onPreviewDraft, onOpenLink, apps, chatsOpen, onChatsOpenChange, chatRequest }: Props) {
  const t = useTheme()
  const s = useMemo(() => makeStyles(t), [t])
  const insets = useSafeAreaInsets()
  // Keyboard tracking. The panel lifts its own content by the keyboard height rather than relying
  // on KeyboardAvoidingView (which can spin in an onLayout loop here) or on Android's adjustResize
  // (a no-op under edge-to-edge). iOS gets the `will` events so the lift animates with the keyboard.
  const [keyboardHeight, setKeyboardHeight] = useState(0)
  useEffect(() => {
    if (!visible) { setKeyboardHeight(0); return }
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow'
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide'
    const show = Keyboard.addListener(showEvent, (e) => setKeyboardHeight(e.endCoordinates?.height ?? 0))
    const hide = Keyboard.addListener(hideEvent, () => setKeyboardHeight(0))
    return () => { show.remove(); hide.remove() }
  }, [visible])
  // Auto mode: the ref is what a turn sends; the state draws the switch.
  const [auto, setAutoState] = useState(false)
  const autoRef = useRef(false)
  useEffect(() => {
    AsyncStorage.getItem(AUTO_KEY).then((v) => { autoRef.current = v === '1'; setAutoState(v === '1') }).catch(() => {})
  }, [])
  const toggleAuto = () => {
    const next = !autoRef.current
    autoRef.current = next
    setAutoState(next)
    AsyncStorage.setItem(AUTO_KEY, next ? '1' : '0').catch(() => {})
    showLabel(next ? 'Auto mode on: asks only before sending your data out' : 'Auto mode off: asks before each new kind of action')
  }
  // The runtime picker (#312): the ref is what a turn sends; `computers` is what the sheet lists
  // (null while it asks, 'error' when the backend couldn't).
  const [runtimePick, setRuntimePickState] = useState<RuntimePick | null>(null)
  const runtimeRef = useRef<RuntimePick | null>(null)
  const [runtimeOpen, setRuntimeOpen] = useState(false)
  const [computers, setComputers] = useState<ComputerRuntimes[] | null | 'error'>(null)
  useEffect(() => {
    AsyncStorage.getItem(RUNTIME_KEY).then((v) => { const p = readPick(v); runtimeRef.current = p; setRuntimePickState(p) }).catch(() => {})
  }, [])
  const setRuntimePick = (p: RuntimePick | null) => {
    runtimeRef.current = p
    setRuntimePickState(p)
    if (p) AsyncStorage.setItem(RUNTIME_KEY, JSON.stringify(p)).catch(() => {})
    else AsyncStorage.removeItem(RUNTIME_KEY).catch(() => {})
    showLabel(p ? `The AI uses ${pickLabel(p)}${p.device ? ` on ${p.device}` : ''}` : "The AI uses each computer's own choice")
  }
  const openRuntimes = () => {
    setComputers(null)
    setRuntimeOpen(true)
    apps<ComputerRuntimes[]>('ai', 'runtimes')
      .then((res) => setComputers(res.ok && Array.isArray(res.value) ? res.value : 'error'))
      .catch(() => setComputers('error'))
  }
  // One conversation, whatever tab is open (ADR-0021). In memory for the session.
  const [messages, setMessages] = useState<ChatMsg[]>([])
  const [input, setInput] = useState('')
  // Photos waiting in the composer for the next send (data:image URLs).
  const [attachments, setAttachments] = useState<string[]>([])
  const [attaching, setAttaching] = useState(false)
  const [busy, setBusy] = useState(false)
  // Messages sent while the AI works, waiting for its next step (mobile/lib/aiSteer.ts). The ref
  // is the truth: a turn's done can arrive before React has rendered the last 'steer' event.
  const [queued, setQueuedState] = useState<Queued[]>([])
  const queuedRef = useRef<Queued[]>([])
  const setQueued = (next: Queued[]) => { queuedRef.current = next; setQueuedState(next) }
  // Messages the Provider never read (and ones with photos, which wait), sent as the next turn once
  // this one has ended.
  const [followUp, setFollowUp] = useState<NextMsg[] | null>(null)
  // What the agent did and is doing in this turn, so a long tool phase (drive I/O + model
  // round-trips, no streamed text) doesn't look frozen. A step runs until its tool ends or the
  // next text arrives (mobile/lib/aiSteps.ts).
  const [steps, setSteps] = useState<Step[]>([])
  // The ref is the truth for the turn's handlers; the state draws them.
  const stepsRef = useRef<Step[]>([])
  const putSteps = (next: Step[]) => { stepsRef.current = next; setSteps(next) }
  // How long the model thinks, for "Thought for 4s". Each answer has its own.
  const clockRef = useRef<ThinkClock>(thinkClock())
  // Which answers' Thoughts and steps the user opened or closed, by message index.
  const [openThoughts, setOpenThoughts] = useState<Record<number, boolean>>({})
  const [openSteps, setOpenSteps] = useState<Record<number, boolean>>({})
  // Paths the AI has staged into each Drive's Draft, by drive (hyper://<key>) — drives the review
  // banner for the open tab's Drive. Publishing/discarding runs on the desktop Provider (it can
  // write the Drive); preview is local.
  const [drafts, setDrafts] = useState<Record<string, string[]>>({})
  const [draftBusy, setDraftBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Copying a message: the long-press sheet's message, kept apart from `copyOpen` so the sheet keeps
  // its title while it slides away, and the answer whose copy button just copied (shows a check).
  const [copyTarget, setCopyTarget] = useState<{ text: string; role: ChatMsg['role'] } | null>(null)
  const [copyOpen, setCopyOpen] = useState(false)
  const [copied, setCopied] = useState<number | null>(null)
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => { if (copiedTimer.current) clearTimeout(copiedTimer.current) }, [])
  const handleRef = useRef<AiChatHandle | null>(null)
  const scrollRef = useRef<ScrollView | null>(null)
  // The saved chat these messages are (null until the first send). The ref is what a turn's end
  // saves to, whatever the screen shows by then.
  const [chat, setChatState] = useState<OpenChat | null>(null)
  const chatRef = useRef<OpenChat | null>(null)
  const setChat = (next: OpenChat | null) => { chatRef.current = next; setChatState(next) }
  const messagesRef = useRef<ChatMsg[]>([])
  useEffect(() => { messagesRef.current = messages }, [messages])
  // Why the last save failed (e.g. this phone can't write the Space yet), shown in the chats list.
  const [saveError, setSaveError] = useState<string | null>(null)
  // Bumped after each save, so the empty panel's recent chats reload.
  const [savedCount, setSavedCount] = useState(0)
  // A chat to open (an id) or 'new', once the turn that was running has stopped and been saved.
  const [pendingOpen, setPendingOpen] = useState<string | null>(null)
  // Follow the answer down only while the person is at the bottom; scrolled up to read, they stay
  // put and get a button back to the newest message.
  const atBottom = useRef(true)
  const dragging = useRef(false)
  const [showJump, setShowJump] = useState(false)
  const driveUrl = url && url.startsWith('hyper://') ? url : null
  const tabDrive = driveOf(driveUrl)

  // Note: closing the panel does NOT cancel the turn — it keeps running in the background and its
  // thinking/streamed state is still here when the panel reopens (the component stays mounted). Only
  // the explicit Stop button cancels.
  const draftPaths = (tabDrive && drafts[tabDrive]) || []

  useEffect(() => {
    if (atBottom.current) scrollRef.current?.scrollToEnd({ animated: true })
  }, [messages, steps, queued])

  const onScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent
    const near = contentSize.height - contentOffset.y - layoutMeasurement.height < 80
    if (near) atBottom.current = true
    else if (dragging.current) atBottom.current = false
    setShowJump((prev) => (prev === !atBottom.current ? prev : !atBottom.current))
  }
  const jumpToEnd = () => {
    atBottom.current = true
    setShowJump(false)
    scrollRef.current?.scrollToEnd({ animated: true })
  }

  // Append streamed text to the trailing (assistant) message.
  const appendToLast = (chunk: string) =>
    setMessages((prev) => {
      if (!prev.length) return prev
      const copy = prev.slice()
      const last = copy[copy.length - 1]
      copy[copy.length - 1] = { ...last, content: last.content + chunk }
      return copy
    })

  const appendReasoning = (chunk: string) => {
    clockRef.current.think()
    setMessages((prev) => {
      const last = prev[prev.length - 1]
      if (!last || last.role !== 'assistant') return prev
      return [...prev.slice(0, -1), { ...last, reasoning: (last.reasoning || '') + chunk, thinking: true }]
    })
  }

  // The model did something other than think (words, a tool): its stretch of thinking ended.
  const stopThinking = () => {
    if (!clockRef.current.thinking) return
    const ms = clockRef.current.stop()
    setMessages((prev) => {
      const last = prev[prev.length - 1]
      if (!last || last.role !== 'assistant') return prev
      return [...prev.slice(0, -1), { ...last, thinking: false, thoughtMs: ms }]
    })
  }

  // The answer is done (or a steered message starts the next one): it keeps its steps, folded into
  // "Used 3 tools", and how long it thought.
  const settleAnswer = () => {
    const ms = clockRef.current.thinking ? clockRef.current.stop() : null
    const kept = savedSteps(stepsRef.current)
    setMessages((prev) => {
      const last = prev[prev.length - 1]
      if (!last || last.role !== 'assistant') return prev
      const { thinking, ...rest } = last
      return [...prev.slice(0, -1), { ...rest, ...(ms !== null ? { thoughtMs: ms } : {}), ...(kept.length ? { steps: kept } : {}) }]
    })
  }

  // Store the reply without a JSON wrapper, so the next turn's history doesn't teach the model to
  // keep wrapping.
  const settleLast = () =>
    setMessages((prev) => {
      const last = prev[prev.length - 1]
      if (!last || last.role !== 'assistant') return prev
      const content = unwrapReply(last.content)
      return content === last.content ? prev : [...prev.slice(0, -1), { ...last, content }]
    })

  // While the AI works, a message steers it; one with photos waits for the next turn (afterTurn).
  const canSend = !attaching && (!!input.trim() || attachments.length > 0)

  // Dictation types into the message box. Send while it listens ends it, then sends what was said.
  const dictation = useDictation({ value: input, onChange: setInput })
  const [sendAfterDictation, setSendAfterDictation] = useState(false)

  const finishSteps = () => putSteps(finishedSteps(stepsRef.current))
  const endTurn = () => { settleAnswer(); settleLast(); setBusy(false); putSteps([]); handleRef.current = null }
  // Stopped or failed: what the AI never read goes back in the input, photos too, for the person to
  // send or not. A Send now on a message with photos stopped the answer to send it: it all goes.
  const returnQueued = () => {
    const plan = afterTurn(queuedRef.current, { answered: false, room: MAX_IMAGES - attachments.length })
    setQueued([])
    if (!plan) return
    if ('send' in plan) { setFollowUp(plan.send); return }
    const { text, images } = plan.back
    if (text) setInput((prev) => [text, prev.trim()].filter(Boolean).join('\n\n'))
    if (images.length) setAttachments((prev) => [...prev, ...images].slice(0, MAX_IMAGES))
  }

  const send = () => {
    if (dictation.active) {
      setSendAfterDictation(true)
      dictation.stop()
      return
    }
    const text = input.trim()
    if (!canSend) return
    if (busy && attachments.length) {
      // Steering takes text only: a message with photos waits for this answer to end.
      setQueued([...queuedRef.current, { id: newSteerId(), text, images: attachments }])
      setInput('')
      setAttachments([])
      return
    }
    if (busy) {
      // The AI reads it at its next step: after the tool it's running, or before it would stop.
      const id = newSteerId()
      setQueued([...queuedRef.current, { id, text }])
      setInput('')
      handleRef.current?.steer(id, text)
      return
    }
    const userMsg: ChatMsg = attachments.length ? { role: 'user', content: text, images: attachments } : { role: 'user', content: text }
    setInput('')
    setAttachments([])
    startTurn([...messages, userMsg])
  }

  useEffect(() => {
    if (!sendAfterDictation || dictation.active) return
    setSendAfterDictation(false)
    send()
  }, [sendAfterDictation, dictation.active]) // eslint-disable-line react-hooks/exhaustive-deps

  // A suggestion on the empty panel goes as it is.
  const sendText = (text: string) => {
    if (busy || attaching) return
    startTurn([...messages, { role: 'user', content: text }])
  }

  // After an error: ask again, from the last thing the person said.
  const retry = () => {
    const history = retryHistory(messages)
    if (history && !busy) startTurn(history)
  }

  // Send now: the Provider stops the AI's current step, and it reads this message at once. One
  // with photos can't go into this turn: the answer stops, and it goes as the next one.
  const sendNow = (id: string) => {
    const item = queuedRef.current.find((q) => q.id === id)
    setQueued(queuedRef.current.map((q) => (q.id === id ? { ...q, now: true } : q)))
    if (waitsForTurn(item)) { stop(); return }
    handleRef.current?.steerNow(id)
  }

  const unqueue = (id: string) => {
    const item = queuedRef.current.find((q) => q.id === id)
    setQueued(queuedRef.current.filter((q) => q.id !== id))
    if (!waitsForTurn(item)) handleRef.current?.unsteer(id)
  }

  // Messages the last turn never read: they go now, as one turn.
  useEffect(() => {
    if (!followUp || busy) return
    setFollowUp(null)
    startTurn([...messages, ...followUp])
  }, [followUp, busy])

  const startTurn = (history: ChatMsg[]) => {
    setError(null)
    atBottom.current = true
    setShowJump(false)
    // The first send makes the chat, in the Space that is open now.
    if (!chatRef.current && space) setChat({ id: newChatId(), space, ns: spaceNs, title: '', named: false, job: null })
    // The chat's id goes with the turn, so a Note or an Asset the AI makes links back to it (ADR-0047).
    const chatId = chatRef.current?.id
    setMessages([...history, { role: 'assistant', content: '' }])
    // A regenerated answer takes the place of the one it replaces: it starts with the defaults.
    const keep = (prev: Record<number, boolean>) => Object.fromEntries(Object.entries(prev).filter(([k]) => Number(k) < history.length))
    setOpenThoughts(keep)
    setOpenSteps(keep)
    setBusy(true)
    putSteps([])
    clockRef.current = thinkClock()
    // A write with no drive on the event (an older Provider) went to the drive that was open.
    const sendDrive = tabDrive
    // The panel is the user's own AI: a personal turn, with their names, Notes, and this Space's
    // Reader (ADR-0018, ADR-0019). It is not tied to a tab: `tab` is what the person is looking at
    // now, for the Provider's currentTab (ADR-0021).
    const tab = url ? { url, title: title || '' } : null
    // An earlier answer read the user's private data: requests to sites they didn't name ask first
    // from the start of this turn (ADR-0037).
    const privateData = history.some((m) => m.privateData === true)
    handleRef.current = aiChat(fitImages(mergeUserTurns(history.filter((m) => m.role !== 'error'))), { context: describeContext(url, title), personal: true, space, tab, privateData, chat: chatId, auto: autoRef.current, ...(runtimeRef.current ? { provider: runtimeRef.current.provider, runtime: runtimeRef.current.runtime, model: runtimeRef.current.model } : {}) }, {
      onChunk: (chunk) => { stopThinking(); finishSteps(); appendToLast(chunk) },
      onReasoning: appendReasoning,
      onTool: (event: any) => {
        if (event?.phase === 'private') {
          setMessages((prev) => markPrivate(prev))
          return
        }
        if (event?.phase === 'start') stopThinking()
        putSteps(applyToolEvent(stepsRef.current, event))
        // A staged write → track it for its Drive's draft review banner.
        const drive = driveOf(event?.drive) || sendDrive
        if (event && event.phase === 'write' && event.path && event.draft !== false && drive) {
          setDrafts((prev) => {
            const cur = (prev[drive] || []).filter((p) => p !== event.path)
            return { ...prev, [drive]: [...cur, event.path] }
          })
        }
      },
      // The Provider read these messages: they go in the transcript here, and a new answer starts.
      onSteer: ({ ids, texts }) => {
        setQueued(queuedRef.current.filter((q) => !ids.includes(q.id)))
        settleAnswer()
        putSteps([])
        clockRef.current = thinkClock()
        setMessages((prev) => applySteer(prev, texts, unwrapReply))
      },
      onDone: () => {
        endTurn()
        const plan = afterTurn(queuedRef.current, { answered: true, room: MAX_IMAGES })
        setQueued([])
        if (plan && 'send' in plan) setFollowUp(plan.send)
      },
      onError: (message) => { endTurn(); returnQueued(); setError(message) },
      onPrompt: onPrompt
    })
  }

  const stop = () => { handleRef.current?.cancel(); endTurn(); returnQueued() }

  // Save the chat once a turn ends (answered, failed or stopped), the way the sidebar does. An empty
  // answer slot isn't kept.
  const wasBusy = useRef(false)
  useEffect(() => {
    const ended = wasBusy.current && !busy
    wasBusy.current = busy
    const c = chatRef.current
    if (!ended || !c) return
    const msgs = messagesRef.current
      .filter((m) => !(m.role === 'assistant' && !m.content && !(m.reasoning || '').trim() && !m.steps?.length))
      .map(({ thinking, ...m }) => m)
    if (!msgs.some((m) => m.role === 'user')) return
    apps('aiChats', 'save', { space: c.space, ns: c.ns, id: c.id, messages: msgs, job: c.job })
      .then((r) => {
        setSaveError(r.ok ? null : r.message || 'Couldn’t save the chat')
        if (r.ok) setSavedCount((n) => n + 1)
      })
      .catch((err) => setSaveError(err?.message || String(err)))
  }, [busy])

  const showChat = (next: OpenChat | null, msgs: ChatMsg[]) => {
    setChat(next)
    setMessages(msgs)
    setOpenThoughts({})
    setOpenSteps({})
    setError(null)
    putSteps([])
    atBottom.current = true
    setShowJump(false)
    onChatsOpenChange(false)
  }

  const loadChat = async (id: string) => {
    if (!space) return
    const res = await apps<AiChatData>('aiChats', 'load', { space, ns: spaceNs, id })
    if (!res.ok || !res.value) {
      Alert.alert('Couldn’t open the chat', res.message || 'It may have been deleted on another device.')
      return
    }
    const d = res.value
    showChat({ id: d.id, space, ns: spaceNs, title: d.named ? d.title : '', named: d.named, job: d.job }, d.messages)
  }

  // A running answer is stopped (and saved) first; the switch happens once it has.
  const openChat = (id: string) => {
    if (id === chatRef.current?.id) { onChatsOpenChange(false); return }
    if (busy) { stop(); setPendingOpen(id); return }
    loadChat(id)
  }
  const newChat = () => {
    if (busy) { stop(); setPendingOpen('new'); return }
    showChat(null, [])
  }
  useEffect(() => {
    if (!pendingOpen || busy) return
    const next = pendingOpen
    setPendingOpen(null)
    if (next === 'new') showChat(null, [])
    else loadChat(next)
  }, [pendingOpen, busy])

  useEffect(() => {
    if (chatRequest) openChat(chatRequest.id)
  }, [chatRequest?.n]) // eslint-disable-line react-hooks/exhaustive-deps

  // Deleted from the list: it isn't saved again. The panel empties unless an answer is running.
  const onChatDeleted = (id: string) => {
    if (chatRef.current?.id !== id) return
    setChat(null)
    if (!busy) { setMessages([]); setOpenThoughts({}); setOpenSteps({}); setError(null) }
  }
  const onChatRenamed = (id: string, newTitle: string, named: boolean) => {
    const c = chatRef.current
    if (c && c.id === id) setChat({ ...c, title: named ? newTitle : '', named })
  }

  const openLink = useCallback((href: string) => {
    const link = parseItemLink(href)
    if (link) onOpenLink?.(link)
  }, [onOpenLink])

  // An answer is copied as the Markdown it arrived in, a prompt as typed.
  const copy = (text: string, index?: number) => {
    Clipboard.setStringAsync(text).catch((err) => setError(err?.message || String(err)))
    if (index === undefined) return
    setCopied(index)
    if (copiedTimer.current) clearTimeout(copiedTimer.current)
    copiedTimer.current = setTimeout(() => setCopied(null), 1500)
  }
  const openCopy = (text: string, role: ChatMsg['role']) => { setCopyTarget({ text, role }); setCopyOpen(true) }

  const attach = (source: 'camera' | 'library') => {
    setAttaching(true)
    setError(null)
    pickImages(source, MAX_IMAGES - attachments.length)
      .then((urls) => setAttachments((prev) => [...prev, ...urls].slice(0, MAX_IMAGES)))
      .catch((err) => setError(err?.message || String(err)))
      .finally(() => setAttaching(false))
  }

  const chooseAttach = () => {
    if (attaching || attachments.length >= MAX_IMAGES) return
    Alert.alert('Add a photo', undefined, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Take photo', onPress: () => attach('camera') },
      { text: 'Choose photos', onPress: () => attach('library') }
    ])
  }

  const clearDraft = () => setDrafts((prev) => { const c = { ...prev }; if (tabDrive) delete c[tabDrive]; return c })

  // Publish/Discard run on the desktop Provider (which can write the Drive) via a no-chat Bridge
  // request; the staged Draft lives in the Vault and syncs both ways.
  const draftAction = (action: 'publishDraft' | 'discardDraft') => {
    if (!driveUrl || draftBusy) return
    setDraftBusy(true)
    setError(null)
    aiChat([], { driveUrl, [action]: true }, {
      onDone: () => { setDraftBusy(false); clearDraft() },
      onError: (message) => { setDraftBusy(false); setError(message) }
    })
  }

  // Before the answer's first words: "Thinking…" while the model works out what to do next, unless
  // its Thoughts already say so or a step is running (Nuxt UI's ChatShimmer).
  const renderSteps = () => {
    const last = messages[messages.length - 1]
    if (last?.role !== 'assistant' || unwrapReply(last.content, true) || last.thinking) return null
    if (!steps.every((x) => x.done)) return null
    return <View style={s.steps}><Shimmer style={s.statusText}>Thinking…</Shimmer></View>
  }

  // An answer's steps, as Nuxt UI's ChatTool: open while the turn runs (a spinner and breathing
  // words on a running step, a check or a cross once it ended), folded into one line ("Used 3
  // tools") once the answer is done. What the person opened or closed stays that way.
  const renderUsedSteps = (i: number, list: Array<Step | SavedStep>, live: boolean) => {
    const open = openSteps[i] ?? live
    const running = live ? [...list].reverse().find((x) => 'done' in x && !x.done) : undefined
    // While it runs, the newest few; the rest collapse into one line.
    const hidden = live ? Math.max(0, list.length - MAX_STEPS_SHOWN) : 0
    return (
      <View style={s.fold}>
        <Pressable
          style={s.foldHead}
          onPress={() => setOpenSteps((prev) => ({ ...prev, [i]: !open }))}
          accessibilityRole='button'
          accessibilityState={{ expanded: open }}
          accessibilityHint={open ? 'Hides the steps' : 'Shows each step the AI took'}
          hitSlop={8}
        >
          <Icon name='wrench' size={11} color={t.textMuted} />
          {/* Open, the list shows the running step; folded, the line does. */}
          {running
            ? <Shimmer style={s.foldLabel} numberOfLines={1}>{open ? 'Using tools…' : running.label}</Shimmer>
            : <Text style={s.foldLabel} numberOfLines={1}>{stepsLabel(list)}</Text>}
          <Icon name={open ? 'chevron-down' : 'chevron-right'} size={9} color={t.textMuted} />
        </Pressable>
        {open && (
          <View style={s.foldBody}>
            {hidden > 0 && <Text style={s.stepMore}>{hidden} earlier step{hidden > 1 ? 's' : ''}</Text>}
            {list.slice(hidden).map((x, j) => {
              const going = live && 'done' in x && !x.done
              return (
                <View key={hidden + j} style={[s.stepRow, x.child && s.stepChild]}>
                  <View style={s.stepIcon}>
                    {going
                      ? <ActivityIndicator size='small' color={t.accent} />
                      : x.error
                        ? <Icon name='times-circle' size={12} color={t.danger} />
                        : <Icon name='check' size={11} color={t.secure} />}
                  </View>
                  {going
                    ? <Shimmer style={s.stepText} numberOfLines={2}>{x.label}</Shimmer>
                    : <Text style={[s.stepText, s.stepDoneText, x.error && s.stepFailed]} selectable={!live}>{x.label}</Text>}
                </View>
              )
            })}
          </View>
        )}
      </View>
    )
  }

  // How much room to leave below the input row.
  //
  // This panel fills the whole window and owns BOTH safe-area insets itself: it is an
  // absoluteFillObject overlay rendered outside the screen's SafeAreaView (see app/index.tsx), so
  // nothing above it pads anything. Under Expo 55's mandatory edge-to-edge that means the Android
  // navigation bar is ours to clear — otherwise the composer sits underneath the back buttons.
  // AiPanel is deliberately not a Modal (see the render comment below). A Modal would not fix this
  // anyway: a transparent Modal is edge-to-edge too, which is why bottom sheets use BottomSheet.
  //
  // The keyboard is then measured differently per platform:
  //   Android — keyboardDidShow reports `imeInsets.bottom - systemBars.bottom`, i.e. the nav-bar
  //             inset is ALREADY taken out, so the gap from the screen edge up to the keyboard is
  //             that height plus the inset. With no keyboard the same sum leaves exactly the inset.
  //   iOS     — `endCoordinates.height` runs to the bottom of the screen, home indicator included,
  //             so it IS the gap; with no keyboard, fall back to the home-indicator inset.
  const bottomPad = Platform.OS === 'ios'
    ? (keyboardHeight > 0 ? keyboardHeight : insets.bottom)
    : keyboardHeight + insets.bottom

  // Rendered as an in-tree overlay, NOT a Modal. On Android a Modal is its own Dialog window, and
  // RN only emits keyboardDidShow/Hide from the activity's root view — so a Modal never hears the
  // keyboard and its input row stays buried under it. `elevation` keeps the overlay above the
  // page WebView, which ignores zIndex. Because nothing above it pads anything, it applies the
  // safe-area insets by hand (above).
  if (!visible) return null
  const firstAsk = messages.find((m) => m.role === 'user' && m.content.trim())?.content.replace(/\s+/g, ' ').trim()
  const chatTitle = chat?.named ? chat.title : chat?.job?.title || firstAsk || ''
  const suggestions = chatSuggestions(url)
  const canRetry = !!error && !busy && !!retryHistory(messages)
  // Ask again, from the last thing the person said: Regenerate on the latest answer, Try again after
  // a failure. Not over an answer whose edits the desktop sidebar keeps (its Checkpoint would go).
  const lastMsg = messages[messages.length - 1]
  const canRegenerate = !busy && !attaching && !!lastMsg && lastMsg.role !== 'user' && !lastMsg.files?.length && !!retryHistory(messages)
  const failed = !!error || lastMsg?.role === 'error'
  return (
    <View style={[s.overlay, { paddingTop: insets.top }]}>
      {chatsOpen ? (
        <ScreenHeader
          title='Chats'
          subtitle='In this Space, on all your devices'
          onBack={() => onChatsOpenChange(false)}
          backLabel='Back to the chat'
          actions={[{ icon: 'plus', label: 'New chat', onPress: newChat }]}
        />
      ) : (
        <ScreenHeader
          title='AI'
          subtitle={chatTitle || undefined}
          onBack={onClose}
          backLabel='Close the AI'
          actions={[
            { icon: 'microchip', label: runtimePick ? `AI model: ${pickLabel(runtimePick)}` : 'AI model', onPress: openRuntimes },
            { icon: 'history', label: 'Past chats', onPress: () => onChatsOpenChange(true) },
            ...(messages.length > 0 ? [{ icon: 'plus' as const, label: 'New chat', onPress: newChat }] : [])
          ]}
        />
      )}

      {chatsOpen ? (
        <View style={[s.flex, { paddingBottom: bottomPad }]}>
          <AiChats
            apps={apps}
            space={space}
            ns={spaceNs}
            currentId={chat?.id ?? null}
            onOpen={openChat}
            onDeleted={onChatDeleted}
            onRenamed={onChatRenamed}
            saveError={saveError}
          />
        </View>
      ) : (
      <View style={[s.flex, bottomPad > 0 ? { paddingBottom: bottomPad } : null]}>
        <View style={s.flex}>
        <ScrollView
          ref={scrollRef}
          style={s.body}
          contentContainerStyle={s.bodyPad}
          onScroll={onScroll}
          scrollEventThrottle={64}
          onScrollBeginDrag={() => { dragging.current = true }}
          onScrollEndDrag={() => { dragging.current = false }}
          onMomentumScrollBegin={() => { dragging.current = true }}
          onMomentumScrollEnd={() => { dragging.current = false }}
          // A tap on a link, a copy button or a suggestion works with the keyboard up.
          keyboardShouldPersistTaps='handled'
          keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
        >
          {messages.length === 0 ? (
            <View style={s.emptyWrap}>
              <View style={s.emptyIcon}><Icon name='robot' size={22} color={t.trustText} /></View>
              <Text style={s.emptyTitle}>How can I help?</Text>
              <Text style={s.empty}>
                The AI runs on your computer and answers here. It can see the tab you’re on, and it can read your drives and, with your OK, edit them.
              </Text>
              <View style={s.suggestions}>
                {suggestions.map((sg) => (
                  <Pressable
                    key={sg.label}
                    style={({ pressed }) => [s.suggestion, pressed && s.suggestionPressed]}
                    android_ripple={{ color: t.ripple }}
                    onPress={() => sendText(sg.prompt)}
                    accessibilityRole='button'
                  >
                    <Icon name={sg.icon} size={13} color={t.textDim} style={s.suggestionIcon} />
                    <Text style={s.suggestionText}>{sg.label}</Text>
                  </Pressable>
                ))}
              </View>
              <AiChats
                key={`${space || ''}:${savedCount}`}
                apps={apps}
                space={space}
                ns={spaceNs}
                currentId={null}
                onOpen={openChat}
                onDeleted={onChatDeleted}
                onRenamed={onChatRenamed}
                limit={3}
                onSeeAll={() => onChatsOpenChange(true)}
              />
            </View>
          ) : (
            messages.map((m, i) => {
              if (m.role === 'error') {
                // A failed turn in a chat the desktop sidebar saved, after the steps it took.
                const lastOne = i === messages.length - 1
                return (
                  <View key={i} style={s.aiMsg}>
                    {!!m.steps?.length && renderUsedSteps(i, m.steps, false)}
                    <View style={[s.errorRow, s.selfStretch]}>
                      <Icon name='exclamation-circle' size={13} color={t.danger} style={s.errorIcon} />
                      <View style={s.errorBody}>
                        <Text style={s.error}>{m.content.replace(/^Error:\s*/, '')}</Text>
                        {lastOne && !error && canRegenerate && (
                          <Pressable style={({ pressed }) => [s.retryBtn, pressed && s.sendNowPressed]} onPress={retry} hitSlop={6} accessibilityRole='button'>
                            <Icon name='redo' size={11} color={t.accent} />
                            <Text style={s.retryText}>Try again</Text>
                          </Pressable>
                        )}
                      </View>
                    </View>
                  </View>
                )
              }
              const streaming = busy && i === messages.length - 1
              const shown = m.role === 'assistant' ? unwrapReply(m.content, streaming) : m.content
              // The trailing empty assistant message is the response slot. renderSteps() below
              // stands in for it until the first words land.
              const thoughts = m.role === 'assistant' ? (m.reasoning || '').trim() : ''
              // The tools the answer used: live ones while it runs, saved ones after.
              const used: Array<Step | SavedStep> = streaming ? steps : (m.steps || [])
              if (m.role === 'assistant' && !shown && !thoughts && !used.length) return null
              if (m.role === 'assistant') {
                // Thoughts are open while the model is still thinking, then fold into "Thought for 4s"
                // (Nuxt UI's ChatReasoning). What the person opened or closed stays that way.
                const thinkingNow = streaming && !!m.thinking
                const thoughtsOpen = openThoughts[i] ?? thinkingNow
                const latest = i === messages.length - 1
                return (
                  <View key={i} style={s.aiMsg}>
                    {!!thoughts && (
                      <View style={s.fold}>
                        <Pressable
                          style={s.foldHead}
                          onPress={() => setOpenThoughts((prev) => ({ ...prev, [i]: !thoughtsOpen }))}
                          accessibilityRole='button'
                          accessibilityState={{ expanded: thoughtsOpen }}
                          accessibilityHint={thoughtsOpen ? 'Hides what the AI thought' : 'Shows what the AI thought'}
                          hitSlop={8}
                        >
                          <Icon name='lightbulb' size={11} color={t.textMuted} />
                          {thinkingNow
                            ? <Shimmer style={s.foldLabel}>Thinking…</Shimmer>
                            : <Text style={s.foldLabel}>{thoughtLabel(m.thoughtMs)}</Text>}
                          <Icon name={thoughtsOpen ? 'chevron-down' : 'chevron-right'} size={9} color={t.textMuted} />
                        </Pressable>
                        {thoughtsOpen && (
                          <ScrollView style={s.thoughtsScroll} nestedScrollEnabled>
                            <Text style={s.thoughtsBody} selectable>{thoughts}</Text>
                          </ScrollView>
                        )}
                      </View>
                    )}
                    {used.length > 0 && renderUsedSteps(i, used, streaming)}
                    {/* An answer runs the width of the panel, as on desktop: room for lists and code. */}
                    {!!shown && <Pressable
                      style={s.answer}
                      onLongPress={() => openCopy(shown, 'assistant')}
                      accessibilityHint='Long-press to copy the answer'
                    >
                      <Markdown text={shown} onLink={openLink} />
                    </Pressable>}
                    {!streaming && !!shown && (
                      <View style={s.actions}>
                        <IconButton
                          icon={copied === i ? 'check' : 'copy'}
                          regular={copied !== i}
                          label={copied === i ? 'Copied' : 'Copy the answer'}
                          size={14}
                          color={copied === i ? t.secure : t.textMuted}
                          onPress={() => copy(shown, i)}
                          style={s.actionBtn}
                        />
                        {latest && canRegenerate && (
                          <IconButton
                            icon='redo'
                            label='Regenerate the answer'
                            size={13}
                            color={t.textMuted}
                            onPress={retry}
                            style={s.actionBtn}
                          />
                        )}
                      </View>
                    )}
                  </View>
                )
              }
              return (
                <View key={i} style={s.userMsg}>
                  {!!m.images?.length && (
                    <View style={s.userImages}>
                      {m.images.map((uri, j) => <Image key={j} source={{ uri }} style={s.userImage} />)}
                    </View>
                  )}
                  {!!m.content && (
                    <Pressable
                      style={[s.bubble, s.userBubble]}
                      onLongPress={() => openCopy(m.content, 'user')}
                      accessibilityHint='Long-press to copy your message'
                    >
                      <Text style={s.userText}>{m.content}</Text>
                    </Pressable>
                  )}
                </View>
              )
            })
          )}
          {busy && renderSteps()}
          {queued.map((q) => (
            <View key={q.id} style={s.userMsg}>
              {waitsForTurn(q) && (
                <View style={[s.userImages, s.queuedImages]}>
                  {q.images!.map((uri, j) => <Image key={j} source={{ uri }} style={s.userImage} />)}
                </View>
              )}
              {!!q.text && (
                <View style={[s.bubble, s.userBubble, s.queuedBubble]}>
                  <Text style={s.userText}>{q.text}</Text>
                </View>
              )}
              <View style={s.queuedRow}>
                {q.now ? (
                  <>
                    <ActivityIndicator size='small' color={t.accent} />
                    <Text style={s.queuedLabel}>Sending now…</Text>
                  </>
                ) : (
                  <>
                    <Icon name='clock' regular size={11} color={t.textMuted} />
                    <Text style={s.queuedLabel}>{waitsForTurn(q) ? 'Sent when the AI is done' : 'Queued for the next step'}</Text>
                    <Pressable
                      style={({ pressed }) => [s.sendNowBtn, pressed && s.sendNowPressed]}
                      onPress={() => sendNow(q.id)}
                      hitSlop={8}
                      accessibilityRole='button'
                      accessibilityLabel={waitsForTurn(q)
                        ? 'Send now. Stops the AI’s answer and sends this with its photos.'
                        : 'Send now. Stops what the AI is doing so it reads this at once.'}
                    >
                      <Icon name='paper-plane' size={11} color={t.accent} />
                      <Text style={s.sendNowText}>Send now</Text>
                    </Pressable>
                  </>
                )}
                <IconButton icon='times' label='Take back this message' size={12} color={t.textMuted} onPress={() => unqueue(q.id)} style={s.queuedRemove} />
              </View>
            </View>
          ))}
          {error && (
            <View style={s.errorRow}>
              <Icon name='exclamation-triangle' size={13} color={t.danger} style={s.errorIcon} />
              <View style={s.errorBody}>
                <Text style={s.error}>{error}</Text>
                {canRetry && (
                  <Pressable style={({ pressed }) => [s.retryBtn, pressed && s.sendNowPressed]} onPress={retry} hitSlop={6} accessibilityRole='button'>
                    <Icon name='redo' size={11} color={t.accent} />
                    <Text style={s.retryText}>Try again</Text>
                  </Pressable>
                )}
              </View>
            </View>
          )}
        </ScrollView>

        {showJump && (
          <IconButton
            icon='arrow-down'
            label='Jump to the newest message'
            size={16}
            color={t.text}
            onPress={jumpToEnd}
            style={s.jumpBtn}
          />
        )}
        </View>

        {driveUrl && draftPaths.length > 0 && !busy && (
          <View style={s.draftBanner}>
            <View style={s.draftHead}>
              <Icon name='pen-nib' size={13} color={t.accent} />
              <Text style={s.draftText}>
                Draft ready: {draftPaths.length} change{draftPaths.length > 1 ? 's' : ''} to this page
              </Text>
            </View>
            {draftBusy ? (
              <ActivityIndicator size='small' color={t.accent} />
            ) : (
              <View style={s.draftBtns}>
                <TouchableOpacity onPress={() => onPreviewDraft?.(url)} style={s.draftBtn}>
                  <Text style={s.draftLink}>Preview</Text>
                </TouchableOpacity>
                <TouchableOpacity onPress={() => draftAction('discardDraft')} style={s.draftBtn}>
                  <Text style={s.draftDanger}>Discard</Text>
                </TouchableOpacity>
                <TouchableOpacity onPress={() => draftAction('publishDraft')} style={[s.draftBtn, s.draftPrimaryBtn]}>
                  <Text style={s.draftPrimary}>Publish</Text>
                </TouchableOpacity>
              </View>
            )}
          </View>
        )}

        {/* One box, as on desktop: the text runs the full width, the tools sit under it. */}
        <View style={s.composer}>
          <View style={s.box}>
            {(attachments.length > 0 || attaching) && (
              <ScrollView horizontal style={s.attachRow} contentContainerStyle={s.attachRowPad} keyboardShouldPersistTaps='handled'>
                {attachments.map((uri, i) => (
                  <View key={i} style={s.attachItem}>
                    <Image source={{ uri }} style={s.attachImage} />
                    <TouchableOpacity
                      style={s.attachRemove}
                      hitSlop={8}
                      onPress={() => setAttachments((prev) => prev.filter((_, j) => j !== i))}
                      onLongPress={() => showLabel('Remove photo')}
                      accessibilityRole='button'
                      accessibilityLabel='Remove photo'
                    >
                      <Icon name='times' size={10} color='#fff' />
                    </TouchableOpacity>
                  </View>
                ))}
                {attaching && (
                  <View style={[s.attachImage, s.attachLoading]}>
                    <ActivityIndicator size='small' color={t.accent} />
                  </View>
                )}
              </ScrollView>
            )}
            <TextInput
              style={s.input}
              value={input}
              onChangeText={(text) => { setInput(text); dictation.edited(text) }}
              placeholder={dictation.hint ?? (busy ? 'Steer the AI while it works…' : url ? 'Ask about this page, or anything…' : 'Ask anything…')}
              placeholderTextColor={t.textMuted}
              multiline
              accessibilityLabel='Message the AI'
            />
            <View style={s.boxRow}>
              <IconButton
                icon='image'
                label='Add a photo'
                onPress={chooseAttach}
                disabled={attaching || attachments.length >= MAX_IMAGES}
                color={t.textDim}
                size={18}
                style={s.toolBtn}
              />
              <DictationButton d={dictation} style={s.toolBtn} />
              {url ? (
                // The tab the AI sees as the current one. The mark is green for a Drive.
                <Pressable
                  style={s.pageChip}
                  onPress={() => showLabel(`The AI can see ${url}`)}
                  accessibilityRole='text'
                  accessibilityLabel={`The AI can see ${title || url}`}
                >
                  <Icon name={driveUrl ? 'share-alt' : 'globe'} size={11} color={driveUrl ? t.secure : t.textMuted} />
                  <Text style={s.pageChipText} numberOfLines={1}>{title || hostOf(url)}</Text>
                </Pressable>
              ) : <View style={s.flex} />}
              <Pressable
                style={[s.autoChip, auto && s.autoChipOn]}
                onPress={toggleAuto}
                onLongPress={() => showLabel('Auto mode: the AI asks only before it could send your data off your devices')}
                disabled={busy}
                accessibilityRole='switch'
                accessibilityState={{ checked: auto, disabled: busy }}
                accessibilityLabel='Auto mode: ask only before sending data out'
                android_ripple={{ color: t.ripple, borderless: false }}
                hitSlop={6}
              >
                <Icon name='bolt' size={11} color={auto ? t.accent : t.textMuted} />
                <Text style={[s.autoChipText, auto && s.autoChipTextOn]}>Auto</Text>
              </Pressable>
              {busy && (
                <TouchableOpacity style={[s.sendBtn, s.stopBtn]} onPress={stop} onLongPress={() => showLabel('Stop')} accessibilityRole='button' accessibilityLabel='Stop'>
                  <Icon name='stop' size={13} color={t.onAccent} />
                </TouchableOpacity>
              )}
              {!busy && !canSend && failed && canRegenerate ? (
                // The turn failed: Send asks again, from the last thing the person said.
                <TouchableOpacity
                  style={[s.sendBtn, s.retrySendBtn]}
                  onPress={retry}
                  onLongPress={() => showLabel('Try again')}
                  accessibilityRole='button'
                  accessibilityLabel='Try again'
                >
                  <Icon name='redo' size={14} color={t.danger} />
                </TouchableOpacity>
              ) : (!busy || canSend) && (
                <TouchableOpacity
                  style={[s.sendBtn, !canSend && !dictation.active && s.sendDisabled]}
                  onPress={send}
                  onLongPress={() => showLabel(!busy ? 'Send' : attachments.length ? 'Send when the AI is done' : 'Send now')}
                  disabled={!canSend && !dictation.active}
                  accessibilityRole='button'
                  accessibilityLabel={!busy ? 'Send' : attachments.length ? 'Send when the AI is done, with its photos' : 'Send now; the AI reads it at its next step'}
                >
                  <Icon name='arrow-up' size={15} color={t.onAccent} />
                </TouchableOpacity>
              )}
            </View>
          </View>
        </View>
      </View>
      )}

      <ActionSheet
        visible={runtimeOpen}
        onClose={() => setRuntimeOpen(false)}
        title='AI model'
        subtitle={computers === null ? 'Asking your computers…' : runtimePick ? `Now: ${pickLabel(runtimePick)}${runtimePick.device ? ` on ${runtimePick.device}` : ''}` : "Now: your computer's own choice"}
        header={computers === 'error' || (Array.isArray(computers) && !computers.length) ? (
          <Text style={s.runtimeNote}>
            {computers === 'error' ? "Couldn't ask your computers. Try again in a moment." : 'None of your computers is online with its AI turned on.'}
          </Text>
        ) : null}
        groups={runtimeGroups(computers, runtimePick, setRuntimePick)}
      />

      <ActionSheet
        visible={copyOpen}
        onClose={() => setCopyOpen(false)}
        title={copyTarget?.role === 'user' ? 'Your message' : 'AI answer'}
        subtitle={copyTarget?.text.replace(/\s+/g, ' ').trim()}
        groups={[[{ label: 'Copy text', icon: 'copy', regular: true, onPress: () => { if (copyTarget) copy(copyTarget.text) } }]]}
      />
    </View>
  )
}

// The picker's rows: the computer's own choice, then each computer's runtimes and their models.
// Rows are keyed by label, so every label names its runtime (and its computer when there are two).
function runtimeGroups (computers: ComputerRuntimes[] | null | 'error', pick: RuntimePick | null, onPick: (p: RuntimePick | null) => void): SheetAction[][] {
  const groups: SheetAction[][] = [[{ label: "Your computer's own choice", icon: 'desktop', active: !pick, onPress: () => onPick(null) }]]
  if (!Array.isArray(computers)) return groups
  const many = computers.length > 1
  for (const c of computers) {
    const where = many && c.device ? ` (${c.device})` : ''
    if (c.older) {
      groups.push([{ label: `Update Nomad on ${c.device || 'your computer'} to pick its AI`, icon: 'info-circle', disabled: true, onPress: () => {} }])
      continue
    }
    const rows: SheetAction[] = []
    for (const r of c.runtimes) {
      if (!r.available) {
        rows.push({ label: `${r.name}: not set up${where}`, icon: 'microchip', disabled: true, onPress: () => {} })
        continue
      }
      // The model the computer uses with this runtime first, then the rest.
      const its = r.model || (r.id === c.active ? c.model : '')
      const models = [...r.models].sort((a, b) => (a === its ? -1 : b === its ? 1 : 0)).slice(0, MODELS_SHOWN)
      for (const m of models) {
        const isPick = !!pick && pick.provider === c.provider && pick.runtime === r.id && pick.model === m
        const isTheirs = m === its && r.id === c.active
        rows.push({
          label: `${r.name} · ${r.labels?.[m] || m}${isTheirs ? ' (its choice)' : ''}${where}`,
          icon: 'microchip',
          active: isPick,
          onPress: () => onPick({ provider: c.provider, device: c.device, runtime: r.id, runtimeName: r.name, model: m })
        })
      }
    }
    if (rows.length) groups.push(rows)
  }
  return groups
}

type Styles = ReturnType<typeof makeStyles>

function makeStyles (t: Theme) {
  return StyleSheet.create({
    // Covers the whole screen area inside the app's safe-area padding (Yoga lays an absolute child
    // out from its parent's padding box), so the panel never sits under the status or nav bar.
    overlay: { ...StyleSheet.absoluteFillObject, backgroundColor: t.bg, zIndex: 50, elevation: 50 },
    flex: { flex: 1 },
    runtimeNote: { color: t.textMuted, fontSize: 14, lineHeight: 20, paddingHorizontal: 20, paddingVertical: 12 },
    body: { flex: 1 },
    bodyPad: { padding: 14, gap: 10 },
    emptyWrap: { alignItems: 'center', gap: 12, paddingTop: 32, paddingHorizontal: 4 },
    emptyIcon: { width: 56, height: 56, borderRadius: radius.pill, backgroundColor: t.trustBg, alignItems: 'center', justifyContent: 'center' },
    emptyTitle: { color: t.text, fontSize: 18, fontWeight: '600' },
    empty: { color: t.textMuted, fontSize: 14, lineHeight: 20, textAlign: 'center' },
    suggestions: { alignSelf: 'stretch', gap: 8, marginTop: 4 },
    suggestion: { flexDirection: 'row', alignItems: 'center', minHeight: 48, paddingHorizontal: 16, borderRadius: radius.md, borderWidth: 1, borderColor: t.border, backgroundColor: t.surface, overflow: 'hidden' },
    suggestionPressed: { backgroundColor: t.surfaceAlt },
    suggestionIcon: { width: 22 },
    suggestionText: { color: t.text, fontSize: 15 },
    bubble: { maxWidth: '88%', paddingHorizontal: 14, paddingVertical: 8, borderRadius: radius.lg + 4 },
    userBubble: { alignSelf: 'flex-end', backgroundColor: t.trustBg },
    userMsg: { alignSelf: 'flex-end', alignItems: 'flex-end', maxWidth: '88%', gap: 6 },
    // An answer and its copy button, under it on the left.
    aiMsg: { alignSelf: 'stretch', alignItems: 'flex-start' },
    answer: { alignSelf: 'stretch', paddingHorizontal: 2 },
    // Thoughts and steps: one quiet line each, that opens.
    fold: { alignSelf: 'stretch', marginBottom: 6 },
    foldHead: { flexDirection: 'row', alignItems: 'center', gap: 7, minHeight: 32, alignSelf: 'flex-start', maxWidth: '100%' },
    foldLabel: { color: t.textMuted, fontSize: 13, flexShrink: 1 },
    foldBody: { gap: 6, marginTop: 4, marginLeft: 4, paddingLeft: 10, paddingVertical: 2, borderLeftWidth: 2, borderLeftColor: t.border },
    thoughtsScroll: { maxHeight: 260, marginTop: 4, marginLeft: 4, borderLeftWidth: 2, borderLeftColor: t.border },
    thoughtsBody: { color: t.textMuted, fontSize: 13, lineHeight: 19, paddingLeft: 10 },
    actions: { flexDirection: 'row', alignItems: 'center', marginLeft: 2, marginBottom: -6 },
    actionBtn: { width: 40, height: 40 },
    selfStretch: { alignSelf: 'stretch' },
    userImages: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 6 },
    userImage: { width: 120, height: 120, borderRadius: radius.md, backgroundColor: t.surfaceAlt },
    aiBubble: { alignSelf: 'flex-start', backgroundColor: t.surface },
    userText: { color: t.trustText, fontSize: 15, lineHeight: 21 },
    aiText: { color: t.text, fontSize: 15, lineHeight: 21 },
    errorRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, paddingVertical: 8, paddingHorizontal: 12, borderRadius: radius.md, borderWidth: 1, borderColor: t.danger },
    errorBody: { flex: 1, gap: 8, alignItems: 'flex-start' },
    retryBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 32, paddingHorizontal: 12, borderRadius: radius.pill, borderWidth: 1, borderColor: t.accent },
    retryText: { color: t.accent, fontSize: 13, fontWeight: '600' },
    jumpBtn: { position: 'absolute', right: 14, bottom: 12, width: 40, height: 40, borderRadius: radius.pill, backgroundColor: t.surface, borderWidth: StyleSheet.hairlineWidth, borderColor: t.border, elevation: 3, shadowColor: '#000', shadowOpacity: 0.15, shadowRadius: 4, shadowOffset: { width: 0, height: 2 } },
    errorIcon: { marginTop: 2 },
    error: { color: t.danger, fontSize: 13, lineHeight: 18 },
    steps: { alignSelf: 'stretch', gap: 6, paddingVertical: 4, paddingHorizontal: 2 },
    stepRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    stepChild: { paddingLeft: 18 },
    stepIcon: { width: 20, alignItems: 'center' },
    stepText: { color: t.textDim, fontSize: 14, flexShrink: 1 },
    stepDoneText: { color: t.textMuted },
    stepFailed: { color: t.danger },
    statusText: { color: t.textMuted, fontSize: 14, paddingVertical: 2 },
    stepMore: { color: t.textMuted, fontSize: 12 },
    draftBanner: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.border, backgroundColor: t.surface, paddingHorizontal: 16, paddingVertical: 10, gap: 10 },
    draftHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    draftText: { flex: 1, color: t.text, fontSize: 13, fontWeight: '600' },
    draftBtns: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 8 },
    draftBtn: { minHeight: 36, paddingHorizontal: 14, borderRadius: radius.pill, justifyContent: 'center' },
    draftPrimaryBtn: { backgroundColor: t.accent },
    draftLink: { color: t.accent, fontSize: 14, fontWeight: '600' },
    draftDanger: { color: t.danger, fontSize: 14, fontWeight: '600' },
    draftPrimary: { color: t.onAccent, fontSize: 14, fontWeight: '700' },
    composer: { paddingHorizontal: 10, paddingTop: 6, paddingBottom: 8 },
    box: { borderRadius: 22, borderWidth: 1, borderColor: t.border, backgroundColor: t.inputBg, overflow: 'hidden' },
    attachRow: { flexGrow: 0 },
    attachRowPad: { paddingHorizontal: 10, paddingTop: 10, gap: 8 },
    attachItem: { position: 'relative' },
    attachImage: { width: 64, height: 64, borderRadius: radius.sm, backgroundColor: t.surfaceAlt },
    attachLoading: { alignItems: 'center', justifyContent: 'center' },
    attachRemove: { position: 'absolute', top: 3, right: 3, width: 20, height: 20, borderRadius: 10, backgroundColor: 'rgba(0,0,0,0.6)', alignItems: 'center', justifyContent: 'center' },
    input: { minHeight: 44, maxHeight: 160, color: t.text, fontSize: 16, lineHeight: 22, paddingHorizontal: 16, paddingTop: 12, paddingBottom: 4, textAlignVertical: 'top' },
    boxRow: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingLeft: 2, paddingRight: 6, paddingBottom: 6 },
    toolBtn: { width: 44, height: 44 },
    // The tab the AI sees, between the tools and Send.
    pageChip: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 32, paddingHorizontal: 4 },
    pageChipText: { flexShrink: 1, color: t.textMuted, fontSize: 13 },
    autoChip: { flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 32, paddingHorizontal: 10, borderRadius: radius.pill, borderWidth: StyleSheet.hairlineWidth, borderColor: t.border, overflow: 'hidden' },
    autoChipOn: { borderColor: t.accent, backgroundColor: t.trustBg },
    autoChipText: { color: t.textMuted, fontSize: 13, fontWeight: '500' },
    autoChipTextOn: { color: t.accent },
    sendBtn: { width: 38, height: 38, borderRadius: radius.pill, backgroundColor: t.accent, alignItems: 'center', justifyContent: 'center' },
    stopBtn: { backgroundColor: t.danger },
    retrySendBtn: { backgroundColor: 'transparent', borderWidth: 1, borderColor: t.danger },
    // A message waiting for the AI's next step: the user's bubble, dimmed, with a dashed edge.
    queuedImages: { opacity: 0.7 },
    queuedBubble: { opacity: 0.7, borderWidth: 1, borderStyle: 'dashed', borderColor: t.trustText },
    queuedRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    queuedLabel: { color: t.textMuted, fontSize: 12 },
    queuedRemove: { width: 40, height: 40, marginLeft: -8 },
    sendNowBtn: { flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 32, paddingHorizontal: 12, borderRadius: radius.pill, borderWidth: 1, borderColor: t.accent },
    sendNowPressed: { backgroundColor: t.trustBg },
    sendNowText: { color: t.accent, fontSize: 13, fontWeight: '600' },
    sendDisabled: { opacity: 0.4 }
  })
}
