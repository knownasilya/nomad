import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { View, Text, Pressable, ScrollView, Image, StyleSheet, StatusBar, Alert, Keyboard, BackHandler, Platform, AppState, Linking, Share } from 'react-native'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { WebView } from 'react-native-webview'
import type { WebViewNavigation } from 'react-native-webview'
import type { ShouldStartLoadRequest } from 'react-native-webview/lib/WebViewTypes'
import { router, useFocusEffect, useNavigation } from 'expo-router'
import { captureRef } from 'react-native-view-shot'
import * as Clipboard from 'expo-clipboard'
import AsyncStorage from '@react-native-async-storage/async-storage'
import b4a from 'b4a'

import AddressBar from '../components/AddressBar'
import FindBar from '../components/FindBar'
import HyperView from '../components/HyperView'
import PageError from '../components/PageError'
import RecentsSheet, { type RecentsSheetHandle } from '../components/RecentsSheet'
import Library, { type DrivePeer, type FamilyState, type Page as LibraryPage } from '../components/Library'
import type { PlacesProps } from '../components/SpaceSwitcher'
import Reader from '../components/Reader'
import Notes from '../components/Notes'
import Calendar from '../components/Calendar'
import Assets from '../components/Assets'
import Jobs from '../components/Jobs'
import Personas from '../components/Personas'
import Messages from '../components/Messages'
import Chat, { type ChatAt } from '../components/Chat'
import NewPersona from '../components/NewPersona'
import ActionSheet from '../components/ActionSheet'
import SiteIcon from '../components/SiteIcon'
import SwipeToDelete from '../components/SwipeToDelete'
import { ListSection, ListRow, ListEmpty } from '../components/List'
import Devices from '../components/Devices'
import Remote from '../components/Remote'
import SpaceSwitcher, { type InvitePreview } from '../components/SpaceSwitcher'
import InviteSheet, { type InviteSpace } from '../components/InviteSheet'
import HouseholdContacts from '../components/HouseholdContacts'
import Passwords from '../components/Passwords'
import Settings from '../components/Settings'
import Logs from '../components/Logs'
import UpdateBanner from '../components/UpdateBanner'
import DesktopUpdateBanner from '../components/DesktopUpdateBanner'
import DevTools from '../components/DevTools'
import AiPanel from '../components/AiPanel'
import TvMode, { type TvModeHandle } from '../components/TvMode'
import { ON_TV } from '../lib/onTv'
import { tvPhoneScript, type TvPhoneEvent } from '../lib/tvPhone'
import Shortcuts from '../components/Shortcuts'
import HomeDashboard, { type HomeDashboardProps } from '../components/HomeDashboard'
import FileExplorer, { type ExplorerDrive } from '../components/FileExplorer'
import { pageFileFor } from '../lib/driveEditor'
import VersionHistory, { type HistoryDrive } from '../components/VersionHistory'
import type { HyperRender } from '../components/HyperView'
import { useBackend, type SpaceJoin, type AiPromptRequest, type AiPromptAnswer, type DriveSearch } from '../lib/useBackend'
import { aiPromptText } from '../lib/aiPrompts'
import AiPromptSheet, { type AiPrompt } from '../components/AiPromptSheet'
import PersonaLogin from '../components/PersonaLogin'
import { useJobNotifications } from '../lib/useJobNotifications'
import { useSealedSyncKey } from '../lib/sealedSyncKey'
import { useMessageNotifications } from '../lib/useMessageNotifications'
import { useChatNotifications } from '../lib/useChatNotifications'
import { useInviteJoins } from '../lib/useInviteJoins'
import { useCalendarReminders } from '../lib/useCalendarReminders'
import { useDeviceActivity } from '../lib/deviceActivity'
import { usePersonaOnboarding } from '../lib/usePersonaOnboarding'
import { usePersonaLogin } from '../lib/usePersonaLogin'
import { batterySaverOn, onBatterySaver, syncHostingService } from '../lib/hostingService'
import HostingSettings from '../components/HostingSettings'
import { usePersistence, type SavedSite, type SavedDrive } from '../lib/usePersistence'
import { useSpaces, PERSONAL_ID, SPACE_COLORS } from '../lib/useSpaces'
import { useFavicons } from '../lib/useFavicons'
import { collapseRecents, recentRun } from '../lib/recents'
import { useNames, useNamesForUrl, mayBeName } from '../lib/useNames'
import NameSheet from '../components/NameSheet'
import { resolveAddress, isHyperUrl, shortKey, hyperKeyOf, type DriveType } from '../lib/hyperUrl'
import { useTheme, radius, type Theme } from '../lib/theme'
import { CONSOLE_SHIM, WEB_NOMAD_SHIM, FAVICON_JS, THEME_COLOR_JS, PAGE_BG_JS, FULLSCREEN_JS, EXIT_FULLSCREEN_JS, VIEW_SOURCE_JS, type ContentMsg, type StatusMsg, type ErrorMsg, type LogEntry } from '../lib/types'
import { publishTabs, setTabActions, type TabThumb } from '../lib/tabSwitcher'
import { THUMB_WIDTH, SETTLE_MS, MIN_GAP_MS } from '../lib/tabThumbs'
import { loadThumbs, putThumb, keepOnly, discardCapture } from '../lib/tabThumbStore'
import { useShareOpenTabs, type DeviceTabsList, type SyncedSpace } from '../lib/openTabs'
import { checkForUpdate, onUpdateState } from '../lib/updater'
import { parseColor, tintTheme, PAGE_CANVAS } from '../lib/siteTheme'
import webViewInsets from '../modules/nomad-webview-insets'
import webViewWindows from '../modules/nomad-webview-windows'
import browserIntents, { type SharedText } from '../modules/nomad-browser-intents'
import { pagesToKeep } from '../lib/keptPages'
import { planGridTap, routesOverBrowser } from '../lib/tabGrid'
import { SAVED_TABS_KEY, parseSavedTabs, saveSpaceTabs, saveTab, isBlank, type SavedTab, type SavedTabs } from '../lib/savedTabs'
import { sharedAddress, isWebLink, isUnusedTab, desktopUserAgent, menuLink } from '../lib/browserIntents'
import { DESKTOP_SITE_JS } from '../lib/desktopSite'
import { findJs } from '../lib/findInPage'
import { backendCall, createPageLoads, eventScript, parseConn, presentEvents, tabPrefix } from '../lib/peersocketBridge'
import { backendObjectCall, callId, changeScript, resultScript, tabsForDrive } from '../lib/objectsBridge'
import { showLabel } from '../lib/tooltip'
import { toast } from '../lib/toast'
import { imageToSave, linkToDownload, parsePageFile, PAGE_FILE_JS, savedText, failedText, type PageFile, type TabDrive } from '../lib/download'
import { routeLink, tvCodeIn, FEED_JS } from '../lib/webLinks'
import { PULL_REFRESH_JS, parsePullMessage } from '../lib/pullToRefresh'
import { PAGE_TITLE_JS, titleFromPage } from '../lib/pageTitle'
import PullIndicator, { type PullIndicatorHandle } from '../components/PullIndicator'
import { SWIPE_NAV_JS, parseSwipeMessage, swipeNavOn } from '../lib/swipeNav'
import SwipeIndicator, { type SwipeIndicatorHandle } from '../components/SwipeIndicator'
import { useRefreshControl } from '../components/PullRefresh'
import { isWidgetLink, parseWidgetLink, type WidgetLink } from '../lib/widgetLinks'
import { useSearchWidget } from '../lib/useSearchWidget'
import { useDriveTitles } from '../lib/useDriveTitles'
import { withTitles } from '../lib/driveTitles'
import { useWidgetPlaces } from '../lib/useWidgetPlaces'
import { widgetBadges } from '../lib/widgetBadges'
import type { ItemLink } from '../lib/itemLinks'
import { pushScreen, closeScreen, loadEntry, startEntry, pageLoaded, planStep, backAction, type NavEntry as StackEntry, type TabHistory } from '../lib/navStack'
import { DRIVE_TEMPLATES, templateDrive } from '../lib/driveTemplates'

// Web tabs and their popups say they are Chrome. Google refuses sign-in in a WebView that names
// itself one ("; wv" in the user agent), so "Sign in with Google" failed (modules/nomad-webview-windows).
const BROWSER_UA = (() => {
  try { return webViewWindows?.browserUserAgent() || undefined } catch { return undefined }
})()
// "Desktop site" (the menu): the same Chrome, as a computer's.
const DESKTOP_UA = desktopUserAgent(BROWSER_UA)

type Kind = 'home' | 'web' | 'hyper'

// The full-screen pages over the browser. They stack (lib/navStack.ts): one opened from another
// sits on top of it, and back closes only the top one.
type Screen =
  | { name: 'library'; page?: LibraryPage } // page: the one to open on, e.g. from the Spaces card
  | { name: 'reader' | 'settings' | 'logs' | 'hosting' | 'devtools' | 'personas' | 'contacts' | 'passwords' | 'remote' }
  | { name: 'devices'; tv?: string } // tv: the code in a TV's QR code that was scanned
  | { name: 'assets'; assetId?: string; folder?: string; tag?: string } // a file, folder or tag to open, e.g. from a link in an AI answer or a note
  | { name: 'notes'; noteId?: string } // noteId: the note to open, e.g. the one a followed link was in
  | { name: 'jobs'; jobId?: string; runId?: string } // a tapped Job notification opens its run
  | { name: 'calendar'; day?: string } // day: YYYY-MM-DD to show, e.g. from a link in an AI answer
  | { name: 'messages'; personaId?: string; with?: string; link?: string } // a Conversation, or a message link to answer
  | { name: 'chat'; at?: ChatAt } // a shared Space's chat; `at`: the channel or thread a notification named
  | { name: 'explorer'; drive: ExplorerDrive; path?: string | null }
  | { name: 'versions'; drive: HistoryDrive; path?: string } // a drive's version history, or one file's
type ScreenName = Screen['name']

// One entry in a tab's back/forward history.
type NavEntry = StackEntry<Screen>

// A tab's history (stack, sp, session, …) is lib/navStack.ts's TabHistory.
interface Tab extends TabHistory<Screen> {
  id: string
  input: string // address bar text
  kind: Kind
  url: string // committed navigation target
  // The address the app last loaded into a web tab's WebView. The WebView's source stays on it while
  // the page moves on by itself: following the page's address there would load it again, adding an
  // entry to the WebView's history that back then walks into (or loops on).
  src?: string
  title: string
  driveType: DriveType
  reloadToken: number
  loading: boolean // shows a spinner on the tab
  render?: HyperRender // hyper-only view state
  driveKey?: string // for backend cleanup on close
  hasDraft?: boolean // drive has unpublished draft changes (ADR-0012)
  draftChanges?: number // how many files the Draft changes, for its sheet
  draftPreviewing?: boolean // this tab is rendering the merged draft
  webCanGoBack?: boolean // the WebView on screen has its own history to step back through
  webCanGoForward?: boolean
  themeColor?: string | null // the site's color for the top bar (THEME_COLOR_JS), until it leaves the site
  pageBg?: string | null // the color at the bottom of the page (PAGE_BG_JS), for the navigation bar
  pageFile?: PageFile | null // the page is a file by itself (PAGE_FILE_JS), for the menu's Download or Save image
  // The web page didn't load and PageError covers the WebView, in the app's colors; cleared when the
  // next load starts.
  failed?: boolean
  // Restored after the app closed, or opened in the background from a link's menu: the entry on
  // screen loads the first time the tab is shown (wakeTab), so forty restored tabs load one page.
  deferred?: boolean
  desktop?: boolean // "Desktop site": a computer's user agent and width, zoomed out (lib/desktopSite.ts)
  // Opened for another app (a link, a share, selected text): back from its first page closes the
  // tab and returns to that app, as in Chrome.
  fromApp?: boolean
  // Opened from a link in another tab (target="_blank", or Open in new tab): back from its first page
  // closes it and shows that tab again, as in Chrome.
  openerId?: string
}

// The drive a tab shows through the loopback gateway.
function driveOf (tab?: Tab | null): TabDrive | null {
  return tab?.kind === 'hyper' && tab.render?.type === 'http' ? { port: tab.render.port, keyHex: tab.render.keyHex } : null
}

// Where the WebView is in its own history, which the react-native-webview patch adds to Android's
// navigation events (lib/navStack.ts followWebView).
function webIndex (nav: WebViewNavigation): number | undefined {
  const i = (nav as WebViewNavigation & { historyIndex?: unknown }).historyIndex
  return typeof i === 'number' ? i : undefined
}

// Tab ids outlive the app (lib/savedTabs.ts keeps them, with their thumbnails), so the launch time is
// in each one: a new tab never takes the id of one kept from an earlier run.
let seq = 0
const runStamp = Date.now().toString(36)
const newId = () => `tab_${runStamp}_${++seq}_${Math.floor(Math.random() * 1e6)}`
// Each load of a history entry into a tab starts a new WebView session (see lib/navStack.ts).
let sessionSeq = 0
const newSession = () => ++sessionSeq

function blankTab (): Tab {
  return {
    id: newId(),
    input: '',
    kind: 'home',
    url: '',
    title: 'New tab',
    driveType: 'hyperdrive',
    reloadToken: 0,
    loading: false,
    stack: [{ kind: 'home', session: 0 }],
    sp: 0,
    session: 0,
    settled: true,
    pendingStep: false
  }
}

// A tab as it was kept (lib/savedTabs.ts), or a page opened in the background: nothing loads until
// the tab is first shown.
function restoredTab (saved: SavedTab): Tab {
  const base = blankTab()
  const stack: NavEntry[] = saved.stack.map((e) => (e.kind === 'hyper'
    ? { kind: 'hyper', url: e.url, driveType: e.driveType, detect: false }
    : e.kind === 'web' ? { kind: 'web', url: e.url } : { kind: 'home' }))
  const cur = saved.stack[saved.sp]
  const out: Tab = { ...base, id: saved.id || base.id, stack, sp: saved.sp, desktop: saved.desktop }
  if (cur.kind === 'home') return out
  return {
    ...out,
    kind: cur.kind,
    url: cur.url,
    input: cur.url,
    title: saved.title || cur.url,
    driveType: cur.kind === 'hyper' ? cur.driveType : 'hyperdrive',
    deferred: true
  }
}

// A Space's tabs as you leave it. Its tabs lose their WebViews (the one on screen and those kept
// loaded behind it), so a web tab waits like a restored one and loads the page it was on when the
// Space is shown again.
function leaveSpaceTabs (tabs: Tab[], activeId: string, mounted: Set<string>): { tabs: Tab[]; activeId: string } {
  return { tabs: tabs.map((tb) => ((tb.id === activeId || mounted.has(tb.id)) && tb.kind === 'web' ? { ...tb, deferred: true } : tb)), activeId }
}

// Same scheme and host (a hyper:// drive is its key): a site keeps its color across its own pages.
function sameSite (a: string, b: string): boolean {
  const site = (u: string) => (/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i.exec(u || '')?.[0] || '').toLowerCase()
  return !!site(a) && site(a) === site(b)
}

// `sameDrive` => navigating to another file in the drive that's already open:
// keep the current page (and driveKey) visible and just show a tab spinner,
// instead of flashing the full "connecting" screen.
function fieldsFor (tab: Tab, entry: NavEntry, sameDrive: boolean): Partial<Tab> {
  if (entry.kind === 'home') {
    return { kind: 'home', url: '', input: '', title: 'New tab', loading: false, render: undefined, driveKey: undefined }
  }
  if (entry.kind === 'web') {
    return { kind: 'web', url: entry.url, src: entry.url, input: entry.url, loading: true, render: undefined, driveKey: undefined, reloadToken: tab.reloadToken + 1 }
  }
  if (sameDrive) {
    return { kind: 'hyper', url: entry.url, input: entry.url, driveType: entry.driveType, loading: true }
  }
  return {
    kind: 'hyper',
    url: entry.url,
    input: entry.url,
    driveType: entry.driveType,
    loading: true,
    title: 'Loading…',
    render: { type: 'loading', status: 'Connecting…', peers: 0 },
    driveKey: undefined
  }
}

function decodeContent (msg: ContentMsg): HyperRender {
  if (msg.isDir) {
    return { type: 'dir', path: msg.path || '/', entries: msg.entries || [], keyHex: msg.key }
  }
  // Gateway-served file: the WebView loads it from the drive's loopback port (real origin, native
  // navigation/history/sub-resources) — the normal path for all file content.
  if (msg.http && msg.port) {
    return { type: 'http', uri: msg.http, keyHex: msg.key, url: msg.url, port: msg.port }
  }
  const mime = msg.mime || 'application/octet-stream'
  const b64 = msg.bodyBase64 || ''
  if (mime.startsWith('image/')) return { type: 'image', uri: `data:${mime};base64,${b64}` }
  if (mime === 'text/html' || mime === 'application/xhtml+xml') {
    return { type: 'html', html: b4a.toString(b4a.from(b64, 'base64')), keyHex: msg.key, url: msg.url }
  }
  if (mime.startsWith('text/') || /(json|javascript|xml|svg)/.test(mime)) {
    return { type: 'text', text: b4a.toString(b4a.from(b64, 'base64')), mime }
  }
  return { type: 'text', text: `Binary file (${mime})`, mime }
}

export default function Browser () {
  const t = useTheme()
  const s = useMemo(() => makeStyles(t), [t])
  const [tabs, setTabs] = useState<Tab[]>([blankTab()])
  const [activeId, setActiveId] = useState<string>(() => tabs[0].id)
  const tabsRef = useRef(tabs)
  tabsRef.current = tabs
  const activeIdRef = useRef(activeId)
  activeIdRef.current = activeId
  const webviews = useRef<Record<string, WebView | null>>({})
  // Tabs whose page is in fullscreen now (FULLSCREEN_JS), so Android's back leaves fullscreen first.
  const fullscreenTabs = useRef(new Set<string>())
  // Tabs whose page uses nomad.input (focusInput).
  const inputTabs = useRef<Set<string>>(new Set())
  // In-flight nomad.ai.chat() turns from drive pages, by stream id, so a page's cancel can abort them.
  const aiHandles = useRef<Record<string, { cancel: () => void }>>({})
  // Each tab's newest page load that used nomad.peersockets (lib/peersocketBridge.ts).
  const peerPagesRef = useRef(createPageLoads())
  // Per-space tab sets: snapshot the current space's tabs on switch, restore the target's.
  const tabsBySpace = useRef<Record<string, { tabs: Tab[]; activeId: string }>>({})
  const activeSpaceIdRef = useRef('')

  const active = useMemo(() => tabs.find((tb) => tb.id === activeId) ?? tabs[0], [tabs, activeId])

  // Resolve a 'modifyDrive:<hexKey>' permission to a name + drive-root URL for the consent prompt.
  // The relayed write is always scoped to an open tab's drive (its hex driveKey matches the key), so
  // the tab supplies the title and the URL the user recognizes; fall back to the raw key if unmatched.
  const describeDrive = useCallback((permission: string): { name: string; url: string } => {
    const key = (String(permission).split(':')[1] || '').toLowerCase()
    const tab = tabsRef.current.find((tb) => (tb.driveKey || '').toLowerCase() === key)
    const name = tab && tab.title && tab.title !== 'Loading…' ? tab.title : 'Untitled drive'
    const url = tab?.url ? `hyper://${hyperKeyOf(tab.url)}` : (key ? `hyper://${key}` : '')
    return { name, url }
  }, [])
  // Consent for a relayed AI permission (ADR-0013 §6): the turn runs on the desktop Provider, but
  // the human is here, so the prompt is a sheet on the phone (AiPromptSheet). Prompts from a page's
  // turn and the AI panel's can overlap, so they wait in line and show one at a time. `similar` is
  // the Provider's longer-yes box, and `wider` a wider choice beside it. The first answer to a prompt wins.
  const [aiPrompt, setAiPrompt] = useState<AiPrompt | null>(null)
  const aiPromptQueue = useRef<{ prompt: AiPrompt; resolve: (a: AiPromptAnswer) => void }[]>([])
  const answerAiPrompt = useCallback((answer: AiPromptAnswer) => {
    const done = aiPromptQueue.current.shift()
    done?.resolve(answer)
    setAiPrompt(aiPromptQueue.current[0]?.prompt ?? null)
  }, [])
  const confirmAiPermission = useCallback((permission: string, request?: AiPromptRequest | null, similar?: string | null, wider?: string | null, doing?: string | null): Promise<AiPromptAnswer> => {
    const drive = permission.startsWith('modifyDrive:') ? describeDrive(permission) : null
    const prompt: AiPrompt = { ...aiPromptText(permission, drive, request), similar: similar || null, wider: (similar && wider) || null, doing: doing || null }
    return new Promise((resolve) => {
      aiPromptQueue.current.push({ prompt, resolve })
      if (aiPromptQueue.current.length === 1) setAiPrompt(prompt)
    })
  }, [describeDrive])
  // persist is space-scoped, but it depends on the active space id (from useSpaces, which needs
  // backend, which uses persist in its callbacks) — so we late-bind persist via a ref to break the
  // cycle. The actual `persist` is created below, after backend + useSpaces.
  const persistRef = useRef<ReturnType<typeof usePersistence> | null>(null)

  // The open screens, bottom first (lib/navStack.ts): each is a full-screen Modal, and Android's back
  // reaches the top one through its onRequestClose, which closes just that one.
  const [screens, setScreens] = useState<Screen[]>([])
  const screensRef = useRef(screens)
  screensRef.current = screens
  const openScreen = useCallback((screen: Screen) => setScreens((prev) => pushScreen(prev, screen)), [])
  const closeScreenNamed = useCallback((name: ScreenName) => setScreens((prev) => closeScreen(prev, name)), [])
  const isOpen = (name: ScreenName) => screens.some((sc) => sc.name === name)
  // An RSS or Atom feed a page linked to: Reader opens and offers to subscribe to it, instead of the
  // phone downloading it or handing it to Chrome. A feed the tab merely shows (as XML) is offered once.
  const [feedToAdd, setFeedToAdd] = useState<string | null>(null)
  const feedsOffered = useRef(new Set<string>())
  const openFeed = useCallback((url: string, shown = false) => {
    if (shown && feedsOffered.current.has(url)) return
    feedsOffered.current.add(url)
    setFeedToAdd(url)
    openScreen({ name: 'reader' })
  }, [openScreen])
  const libraryOpen = isOpen('library')
  const libraryScreen = screens.find((sc) => sc.name === 'library')
  const explorerScreen = screens.find((sc) => sc.name === 'explorer')
  const explorerDrive = explorerScreen?.name === 'explorer' ? explorerScreen.drive : null
  const explorerPath = explorerScreen?.name === 'explorer' ? explorerScreen.path ?? null : null
  // FileExplorer renders nothing without a drive, so keep the last one while its Modal slides away.
  const lastExplorerDrive = useRef<ExplorerDrive | null>(null)
  if (explorerDrive) lastExplorerDrive.current = explorerDrive
  const versionsScreen = screens.find((sc) => sc.name === 'versions')
  const versionsOpen = versionsScreen?.name === 'versions' ? versionsScreen : null
  // VersionHistory renders nothing without a drive, so keep the last one while its Modal slides away.
  const lastVersions = useRef<{ drive: HistoryDrive; path?: string } | null>(null)
  if (versionsOpen) lastVersions.current = { drive: versionsOpen.drive, path: versionsOpen.path }
  const notesScreen = screens.find((sc) => sc.name === 'notes')
  const jobsScreen = screens.find((sc) => sc.name === 'jobs')
  const calendarScreen = screens.find((sc) => sc.name === 'calendar')
  const assetsScreen = screens.find((sc) => sc.name === 'assets')
  const messagesScreen = screens.find((sc) => sc.name === 'messages')
  const chatScreen = screens.find((sc) => sc.name === 'chat')
  // The chat's channel or thread on screen, so a notification for it doesn't show.
  const chatLooking = useRef<ChatAt | null>(null)
  const setChatLooking = useCallback((at: ChatAt | null) => { chatLooking.current = at }, [])
  // The sheets over the browser, and the AI panel.
  const [spacesOpen, setSpacesOpen] = useState(false)
  // An invite link opened from outside or followed in a tab (ADR-0040): the join form opens with it.
  const [openedInvite, setOpenedInvite] = useState<string | null>(null)
  // The shared Space whose invite sheet is open.
  const [inviteSpace, setInviteSpace] = useState<InviteSpace | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [nameSheetOpen, setNameSheetOpen] = useState(false)
  const [aiOpen, setAiOpen] = useState(false)
  // The AI panel's past chats are showing (back closes them first).
  const [aiChatsOpen, setAiChatsOpen] = useState(false)
  // A chat a Note or an Asset links to (ADR-0047), carried on in the AI panel. The panel sits under
  // the screens, so they close while it is open and come back when it closes: back goes where the
  // user came from.
  const [aiChatRequest, setAiChatRequest] = useState<{ id: string; n: number } | null>(null)
  const aiReturnRef = useRef<Screen[] | null>(null)
  const openAiChat = useCallback((id: string) => {
    aiReturnRef.current = screensRef.current
    setScreens([])
    setAiChatRequest((r) => ({ id, n: (r?.n || 0) + 1 }))
    setAiOpen(true)
  }, [])
  const closeAi = useCallback(() => {
    const back = aiReturnRef.current
    aiReturnRef.current = null
    setAiOpen(false)
    if (back?.length) setScreens(back)
  }, [])
  const [logs, setLogs] = useState<LogEntry[]>([])
  const [source, setSource] = useState('')
  // The recent-sites card (components/RecentsSheet.tsx) is where an address is typed: a tap on the
  // address bar opens it with its field focused, starting from the tab's address. The card keeps its
  // own open state (RecentsSheetHandle): opening it from here would draw this whole screen again,
  // every tab and kept WebView with it, before the card could show.
  const recentsRef = useRef<RecentsSheetHandle>(null)
  const openRecents = useCallback(() => {
    const tab = tabsRef.current.find((tb) => tb.id === activeIdRef.current)
    const page = tab && tab.kind !== 'home' && tab.url ? { url: tab.url, title: tab.title } : null
    recentsRef.current?.open(page ? page.url : '', page)
  }, [])
  // Leave typing an address: the card closes (a tab switch, the tab grid, the widget's other links).
  const leaveAddress = useCallback(() => recentsRef.current?.close(), [])
  // A link from outside the app (the search widget, a page another app opens, an invite) shows the
  // browser screen: the tab grid, if it was left open, closes, or the new tab and its card would
  // open behind it (lib/tabGrid.ts).
  const navigation = useNavigation()
  const closeOverBrowser = useCallback(() => {
    const state = navigation.getState()
    const over = routesOverBrowser(state)
    if (over > 0 && state) navigation.dispatch({ type: 'POP', payload: { count: over }, target: state.key })
  }, [navigation])
  // Open the card after `ms` (a new tab, ready to type in). Only while the app is in front: a field
  // focused in the background comes back with no keyboard. Going to the background cancels one
  // still waiting.
  const focusTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const cancelFocusAddress = useCallback(() => {
    if (focusTimer.current) clearTimeout(focusTimer.current)
    focusTimer.current = null
  }, [])
  const focusAddressSoon = useCallback((ms: number) => {
    cancelFocusAddress()
    focusTimer.current = setTimeout(() => {
      focusTimer.current = null
      if (AppState.currentState === 'active') openRecents()
    }, ms)
  }, [cancelFocusAddress, openRecents])
  // Find in page (the menu): the bar takes the address bar's place; the page draws the matches and
  // says how many (lib/findInPage.ts).
  const [findOpen, setFindOpen] = useState(false)
  const findOpenRef = useRef(findOpen)
  findOpenRef.current = findOpen
  const [findQuery, setFindQuery] = useState('')
  const [findResult, setFindResult] = useState<{ count: number; index: number } | null>(null)
  const runFind = useCallback((query: string, step: -1 | 0 | 1) => {
    webviews.current[activeIdRef.current]?.injectJavaScript(findJs(query, step))
  }, [])
  const closeFind = useCallback(() => {
    if (!findOpenRef.current) return
    runFind('', 0)
    setFindOpen(false)
    setFindQuery('')
    setFindResult(null)
  }, [runFind])
  // Each change to the words searches again, a beat after typing stops.
  useEffect(() => {
    if (!findOpen) return
    if (!findQuery) { runFind('', 0); setFindResult(null); return }
    const timer = setTimeout(() => runFind(findQuery, 0), 150)
    return () => clearTimeout(timer)
  }, [findOpen, findQuery, runFind])
  // Drives registered in the active space's Root Drive (/drives.json) — incl. drives added on other
  // devices. Merged with the locally-known drives for the Library.
  const [registryDrives, setRegistryDrives] = useState<{ key: string; type?: DriveType }[]>([])

  const patch = useCallback((id: string, fields: Partial<Tab>) => {
    setTabs((prev) => prev.map((tb) => (tb.id === id ? { ...tb, ...fields } : tb)))
  }, [])

  // --- backend message routing -------------------------------------------
  const backend = useBackend({
    onStatus: (msg: StatusMsg) => {
      setTabs((prev) =>
        prev.map((tb) =>
          tb.id === msg.tabId && tb.render?.type === 'loading'
            ? { ...tb, render: { type: 'loading', status: msg.message, peers: msg.peers } }
            : tb
        )
      )
    },
    onContent: (msg: ContentMsg) => {
      // A background refresh (instant-cache phase 2) must not clobber the page if the user has since
      // navigated the tab elsewhere — only apply it while the tab is still on that url.
      if (msg.updated) {
        const tab = tabsRef.current.find((t) => t.id === msg.tabId)
        if (!tab || tab.url !== msg.url) return
        // Gateway-served page at the same uri: the drive is fresher but the uri hasn't changed, so
        // patching the render is a no-op — reload the WebView to re-fetch through the gateway.
        if (msg.http && tab.render?.type === 'http' && tab.render.uri === msg.http) {
          webviews.current[msg.tabId]?.reload()
          return
        }
      }
      const render = decodeContent(msg)
      // Prefer the drive's own title (index.json / index.md / index.html), then
      // fall back to a short key (with the sub-path for directories).
      const driveTitle = msg.title || shortKey(msg.key)
      const title = msg.isDir && msg.path && msg.path !== '/' ? `${driveTitle}${msg.path}` : driveTitle
      // Adopt the type the backend actually detected so the badge is correct.
      patch(msg.tabId, { render, driveKey: msg.key, title, driveType: msg.driveType, loading: false })
      persistRef.current?.recordVisit(msg.url, title)
      // Remember the drive (and its detected type) in the library.
      persistRef.current?.rememberDrive(`hyper://${msg.key}/`, driveTitle, msg.driveType)
    },
    onError: (msg: ErrorMsg) => {
      patch(msg.tabId, { render: { type: 'error', message: msg.message, url: msg.url }, loading: false })
    }
  })

  // What a phone does and a TV doesn't (ADR-0065): notifications, and a copy of the user's passwords.
  // ON_TV never changes while the app runs, so neither does the order of the hooks.
  /* eslint-disable react-hooks/rules-of-hooks */
  if (!ON_TV) {
    // Tells the user's computers when they're using this phone, so a notification shows on only the
    // Device in their hands (lib/deviceActivity.ts).
    useDeviceActivity(backend)
    // A notification from an AI Job for each new run that has one; a tap opens that run.
    useJobNotifications(backend, ({ jobId, runId }) => openScreen({ name: 'jobs', jobId, runId }))
    // A notification for each new Message to a Persona (ADR-0036); a tap opens the Conversation.
    useMessageNotifications(backend, (c) => openScreen({ name: 'messages', personaId: c.personaId, with: c.with }))
    useChatNotifications(backend, (at) => openScreen({ name: 'chat', at }), () => chatLooking.current)
    // Calendar reminders scheduled a week ahead; a tap opens that day.
    useCalendarReminders(backend, (day) => openScreen({ name: 'calendar', day }))
    // The keystore's key to the phone's copy of the user's passwords (backend/lib/sealed-sync.mjs).
    useSealedSyncKey(backend)
  }
  /* eslint-enable react-hooks/rules-of-hooks */

  // Spaces — each has its own Root Drive; bookmarks/history/drives are scoped to the active space.
  const spacesApi = useSpaces(backend)
  // Someone asks to join a shared Space this phone manages; a tap opens its invite sheet.
  const spacesRef = useRef(spacesApi.spaces)
  spacesRef.current = spacesApi.spaces
  useInviteJoins(backend, (key, spaceName) => {
    const sp = spacesRef.current.find((x) => x.rootDriveKey === key)
    setInviteSpace({ rootDriveKey: key, name: sp?.name || spaceName || 'Space' })
  })
  const openInvite = useCallback((url: string) => {
    closeOverBrowser()
    setOpenedInvite(url)
    setSpacesOpen(true)
  }, [closeOverBrowser])
  // A tap on the home screen search widget or the hosting notification (lib/widgetLinks.ts), run
  // once the Spaces are loaded.
  const [widgetLink, setWidgetLink] = useState<{ link: WidgetLink } | null>(null)
  // Pages other apps hand Nomad (a link, with Nomad as the default browser; text shared to it or
  // selected in another app), in order. They open once the tabs from last time are back.
  const [incoming, setIncoming] = useState<string[]>([])
  const takeText = useCallback((shared: SharedText | null) => {
    const address = shared ? sharedAddress(shared.text, shared.subject) : null
    if (address) setIncoming((q) => [...q, address])
  }, [])
  // Links from other apps (app.json intentFilters; app/+native-intent.tsx keeps the router out),
  // and the search widget's links, which only it can send.
  useEffect(() => {
    const take = (url: string | null) => {
      if (!url) return
      if (isWidgetLink(url)) {
        const link = parseWidgetLink(url)
        if (link) setWidgetLink({ link })
        return
      }
      const route = routeLink(url)
      if (route.to === 'invite') openInvite(url)
      else if (route.to === 'tv') { closeOverBrowser(); openScreen({ name: 'devices', tv: route.code }) }
      else if (route.to === 'page' && isWebLink(url)) setIncoming((q) => [...q, url])
    }
    Linking.getInitialURL().then(take).catch(() => {})
    const sub = Linking.addEventListener('url', ({ url }) => take(url))
    return () => sub.remove()
  }, [openInvite, closeOverBrowser, openScreen])
  // Text shared to Nomad, or selected in another app (modules/nomad-browser-intents): the text it
  // started with, and any that comes while it runs.
  useEffect(() => {
    if (!browserIntents) return
    try { takeText(browserIntents.takeLaunchText()) } catch {}
    const sub = browserIntents.addListener('onText', takeText)
    return () => sub.remove()
  }, [takeText])
  const readInvite = useCallback(async (link: string): Promise<InvitePreview> => {
    const res = await backend.apps<InvitePreview>('invites', 'read', { link })
    if (!res.ok || !res.value) throw new Error(res.message || 'This invite can’t be read')
    return res.value
  }, [backend])
  // Onboarding: once this phone is linked and the user has no Persona, offer to make the first one.
  const personaStep = usePersonaOnboarding(backend.apps, backend.onVaultChange, spacesApi.activeSpace.rootDriveKey || null)
  const persist = usePersistence(spacesApi.activeSpaceId, {
    backend,
    rootDriveKey: spacesApi.activeSpace.rootDriveKey,
    ns: spacesApi.activeSpace.ns,
    onError: (message) => Alert.alert('Couldn’t save', message)
  })
  // nomad.session for the pages in this Space's tabs (ADR-0031): the login sheet and the Sessions
  // sites hold. The site is the tab's own address, never one the page sends.
  const loginTabUrl = useCallback((tabId: string) => {
    const tab = tabsRef.current.find((tb) => tb.id === tabId)
    if (!tab || !tab.url) return null
    // A drive by its hex key (the address may be typed in z32): a Session's origin names the key.
    if (tab.kind === 'hyper') {
      if (/^[0-9a-f]{64}$/.test(hyperKeyOf(tab.url))) return tab.url
      return !tab.loading && tab.driveKey && /^[0-9a-f]{64}$/i.test(tab.driveKey) ? `hyper://${tab.driveKey.toLowerCase()}/` : null
    }
    return tab.kind === 'web' ? tab.url : null
  }, [])
  const injectInTab = useCallback((tabId: string, js: string) => { webviews.current[tabId]?.injectJavaScript(js) }, [])
  const personaLogin = usePersonaLogin({
    apps: backend.apps,
    onVaultChange: backend.onVaultChange,
    space: { rootDriveKey: spacesApi.activeSpace.rootDriveKey || null, name: spacesApi.activeSpace.name, color: spacesApi.activeSpace.color },
    tabUrl: loginTabUrl,
    activeId,
    inject: injectInTab
  })
  const personaLoginRef = useRef(personaLogin)
  personaLoginRef.current = personaLogin
  const favicons = useFavicons()
  const names = useNames(backend.apps, spacesApi.activeSpace.rootDriveKey || undefined)
  // The user's own name for the drive in the active tab: the address bar shows it in a green tag.
  const activeNames = useNamesForUrl(names, active.url, active.kind !== 'home')
  persistRef.current = persist
  activeSpaceIdRef.current = spacesApi.activeSpaceId

  // Switch spaces: snapshot the current space's open tabs, restore the target space's (or a fresh
  // home tab). Tab logic is otherwise untouched — we just swap what `tabs` holds.
  const switchSpace = useCallback((id: string) => {
    const cur = activeSpaceIdRef.current
    if (id === cur) return
    tabsBySpace.current[cur] = leaveSpaceTabs(tabsRef.current, activeIdRef.current, mountedRef.current)
    const saved = tabsBySpace.current[id]
    if (saved && saved.tabs.length) {
      setTabs(saved.tabs)
      setActiveId(saved.activeId || saved.tabs[0].id)
    } else {
      const fresh = blankTab()
      setTabs([fresh])
      setActiveId(fresh.id)
    }
    spacesApi.setActive(id)
  }, [spacesApi])

  // The tabs from last time, in every Space (lib/savedTabs.ts). They come back once the Spaces are
  // loaded, as tabs that load when first shown. Links from other apps wait for them.
  const [tabsRestored, setTabsRestored] = useState(false)
  // The kept tabs couldn't be read: nothing is saved this run, so they aren't written over.
  const tabsUnreadable = useRef(false)
  useEffect(() => {
    if (!spacesApi.ready || tabsRestored) return
    let live = true
    // One more try after a moment before giving up on them.
    const read = () => AsyncStorage.getItem(SAVED_TABS_KEY)
      .catch(() => new Promise<string | null>((resolve) => setTimeout(resolve, 1000)).then(() => AsyncStorage.getItem(SAVED_TABS_KEY)))
    // A TV starts at TV mode, with no game from last time open behind it.
    ;(ON_TV ? Promise.resolve(null) : read()).then((raw) => {
      if (!live) return
      const saved = parseSavedTabs(raw)
      const here = activeSpaceIdRef.current
      for (const [spaceId, space] of Object.entries(saved)) {
        const restored = space.tabs.map(restoredTab)
        const activeTab = restored[space.active] ?? restored[0]
        if (spaceId !== here) {
          tabsBySpace.current[spaceId] = { tabs: restored, activeId: activeTab.id }
          continue
        }
        // Over the new tab the app starts with; a tab already in use stays, after them.
        const now = tabsRef.current.filter((tb) => !isUnusedTab(tb))
        tabsRef.current = [...restored, ...now]
        setTabs(tabsRef.current)
        setActiveId(now.length ? now[now.length - 1].id : activeTab.id)
      }
    }).catch((err) => {
      console.warn('could not read the saved tabs', err)
      tabsUnreadable.current = true
    }).finally(() => { if (live) setTabsRestored(true) })
    return () => { live = false }
  }, [spacesApi.ready, tabsRestored])

  // Keep every Space's tabs, a moment after they change and when the app goes to the background
  // (Android may close it from there without a word).
  const saveTabs = useCallback(() => {
    if (tabsUnreadable.current) return
    const here = activeSpaceIdRef.current
    const known = new Set(spacesRef.current.map((sp) => sp.id))
    const out: SavedTabs = {}
    for (const [spaceId, v] of Object.entries(tabsBySpace.current)) {
      if (spaceId === here || !known.has(spaceId)) continue
      const kept = saveSpaceTabs(v.tabs, v.activeId)
      if (kept.tabs.length) out[spaceId] = kept
    }
    const cur = saveSpaceTabs(tabsRef.current, activeIdRef.current)
    if (cur.tabs.length) out[here] = cur
    AsyncStorage.setItem(SAVED_TABS_KEY, JSON.stringify(out)).catch(() => {})
    // Thumbnails stay for the tabs still here, in any Space, and the ones Undo can bring back.
    const keep = new Set<string>(tabsRef.current.map((tb) => tb.id))
    for (const [spaceId, v] of Object.entries(tabsBySpace.current)) {
      if (spaceId !== here && known.has(spaceId)) for (const tb of v.tabs) keep.add(tb.id)
    }
    for (const closed of closedTabs.current) for (const { tab } of closed.tabs) if (tab.id) keep.add(tab.id)
    keepOnly(keep).then(dropThumbs).catch(() => {})
  }, [])
  useEffect(() => {
    if (!tabsRestored) return
    const timer = setTimeout(saveTabs, 800)
    return () => clearTimeout(timer)
  }, [tabs, activeId, spacesApi.activeSpaceId, tabsRestored, saveTabs])
  useEffect(() => {
    if (!tabsRestored) return
    const sub = AppState.addEventListener('change', (next) => { if (next === 'background') saveTabs() })
    return () => sub.remove()
  }, [tabsRestored, saveTabs])
  // An update installed from inside the app (lib/updater.ts) replaces it while it may still be in
  // front, and Android ends the app with no 'background' first. Keep the tabs as the download
  // starts and as it nears its end, so the update opens on the same tabs.
  useEffect(() => {
    if (!tabsRestored) return
    let saved = ''
    return onUpdateState((st) => {
      const mark = st.kind === 'installing' ? 'installing' : st.kind === 'downloading' ? (st.progress >= 0.9 ? 'ending' : 'starting') : ''
      if (!mark || mark === saved) return
      saved = mark
      saveTabs()
    })
  }, [tabsRestored, saveTabs])

  // Create a space and drop into it with a fresh tab (createSpace activates the new space).
  const onCreateSpace = useCallback(async (opts: { name: string; color: string }) => {
    const cur = activeSpaceIdRef.current
    tabsBySpace.current[cur] = leaveSpaceTabs(tabsRef.current, activeIdRef.current, mountedRef.current)
    const sp = await spacesApi.createSpace(opts)
    const fresh = blankTab()
    if (sp) tabsBySpace.current[sp.id] = { tabs: [fresh], activeId: fresh.id }
    setTabs([fresh])
    setActiveId(fresh.id)
    return sp
  }, [spacesApi])

  // Delete a Space, or leave a shared one, from the Space switcher's Edit: off the Vault first (so
  // it goes from the user's other Devices), then off this phone, moving to Personal when it was open.
  const onRemoveSpace = useCallback(async (id: string, action: 'delete' | 'leave') => {
    const err = await spacesApi.unpublishSpace(id, action)
    if (err) return err
    if (id === activeSpaceIdRef.current) switchSpace(PERSONAL_ID)
    delete tabsBySpace.current[id]
    spacesApi.removeSpace(id)
    return null
  }, [spacesApi, switchSpace])

  // Join a shared Space (ADR-0029) with a code from its owner. Once they approve, the phone makes a
  // Space for it (its own Root Drive, as desktop does) and marks it in the Vault as that Space's
  // Library, so the user's other Devices get it too. Throws with why not.
  const onJoinSpace = useCallback(async ({ code, name }: { code: string; name: string }) => {
    const res = await backend.apps<SpaceJoin>('spaces', 'join', { code, name: name || 'Someone' })
    if (!res.ok || !res.value) throw new Error(res.message || 'Couldn’t join that Space')
    const { library, memberId, index } = res.value
    const created = await onCreateSpace({ name: index.name || 'Shared space', color: index.color || SPACE_COLORS[0] })
    const rootDriveKey = created?.rootDriveKey
    if (!rootDriveKey) throw new Error('Joined, but this phone couldn’t make the Space. Try again from your computer.')
    const attached = await backend.apps('spaces', 'attach', { rootDriveKey, name: index.name, icon: index.icon, color: index.color, library, memberId })
    if (!attached.ok) throw new Error(attached.message || 'Joined, but couldn’t save it to your Vault')
    spacesApi.syncFromVault()
  }, [backend, onCreateSpace, spacesApi])

  // After unlinking this phone from the Vault: drop the shared markers, then ask whether to also
  // remove the spaces that only existed here because of the Vault (keep = local-only copies).
  const handleUnlinked = useCallback(() => {
    const left = spacesApi.leaveVault()
    if (!left.length) return
    const n = left.length
    const noun = n === 1 ? 'space' : 'spaces'
    Alert.alert(
      'Unlinked from your devices',
      `${n} ${noun} shared from your other devices ${n === 1 ? 'is' : 'are'} now local-only on this phone. Remove ${n === 1 ? 'it' : 'them'} from this device?`,
      [
        { text: 'Keep', style: 'cancel' },
        {
          text: 'Remove',
          style: 'destructive',
          onPress: () => {
            const ids = left.map((s) => s.id)
            // If the active space is being removed, switch to Personal first so its tabs swap in.
            if (ids.includes(activeSpaceIdRef.current)) switchSpace(PERSONAL_ID)
            spacesApi.removeSpaces(ids)
          }
        }
      ]
    )
  }, [spacesApi, switchSpace])

  // --- navigation --------------------------------------------------------
  // `first`: the entry is the tab's first page, in place of the new tab page it was made with
  // (lib/navStack.ts startEntry), so back from it never shows an empty tab.
  const navTo = useCallback(
    (id: string, entry: NavEntry, push: boolean, sp?: number, first?: boolean) => {
      const tab = tabsRef.current.find((tb) => tb.id === id)
      if (!tab) return
      // Same drive, different file? Keep it open — don't close/rejoin.
      const sameDrive = entry.kind === 'hyper' && !!tab.driveKey && hyperKeyOf(entry.url) === tab.driveKey.toLowerCase()
      if (tab.driveKey && !sameDrive) {
        backend.close(tab.driveType, tab.driveKey)
        // The page's topics were on that drive.
        backend.peersocket('closeTab', { prefix: tabPrefix(id) })
        peerPagesRef.current.forget(id)
      }
      // Any navigation on screen (typed URL, a recent site, back/forward, home button) resets the
      // page's console and leaves the address card and the find bar. A tab kept loaded behind it
      // (a link its page followed) leaves them be.
      if (id === activeIdRef.current) {
        setLogs([])
        setSource('')
        leaveAddress()
        closeFind()
      }
      const fields = fieldsFor(tab, entry, sameDrive)
      const session = newSession()
      setTabs((prev) =>
        prev.map((tb) => (tb.id === id
          ? { ...tb, ...fields, ...(first ? startEntry(tb, entry, session) : loadEntry(tb, entry, push, session, sp)), webCanGoBack: false, webCanGoForward: false, pageBg: null, pageFile: null, themeColor: entry.kind !== 'home' && sameSite(tb.url, entry.url) ? tb.themeColor : null }
          : tb))
      )
      if (entry.kind === 'hyper') backend.open(id, entry.url, entry.driveType, entry.ns, entry.detect ?? true)
    },
    [backend, leaveAddress, closeFind]
  )

  // A name the user gave a drive or URL (ADR-0018) goes where it points: typed ("blog" or
  // hyper://blog/posts/) or followed from a link in a page. The tab lands on the real address, so a
  // drive keeps one origin, as on desktop.
  // `first`: a tab opened straight to this address starts on it (navTo).
  const navigate = useCallback(
    (id: string, rawInput: string, first?: boolean) => {
      const go = (input: string) => {
        const tab = tabsRef.current.find((tb) => tb.id === id)
        if (!tab) return
        const r = resolveAddress(input)
        // A drive's type is fixed at creation. If we already know it (library /
        // owned), use it directly; otherwise auto-detect by trying both.
        const known = persist.driveTypeFor(r.url)
        const entry: NavEntry = r.kind === 'hyper'
          ? { kind: 'hyper', url: r.url, driveType: known ?? 'hyperdrive', ns: persist.driveNsFor(r.url), detect: !known }
          : { kind: 'web', url: r.url }
        navTo(id, entry, true, undefined, first)
      }
      // A Persona's message link typed or pasted in the address bar opens Messages to write to them.
      if (routeLink(rawInput.trim()).to === 'messages') return openScreen({ name: 'messages', link: rawInput.trim() })
      if (routeLink(rawInput.trim()).to === 'invite') return openInvite(rawInput.trim())
      const tv = tvCodeIn(rawInput.trim())
      if (tv) return openScreen({ name: 'devices', tv })
      if (!mayBeName(rawInput)) return go(rawInput)
      names.resolve(rawInput).then(go)
    },
    [navTo, persist, names.resolve, openScreen, openInvite]
  )
  // The recent-sites card's row and Go open in the tab on screen. One function for good (through a
  // ref), so the card isn't drawn again when navigate changes.
  const navigateRef = useRef(navigate)
  navigateRef.current = navigate
  const openFromRecents = useCallback((input: string) => navigateRef.current(activeIdRef.current, input), [])
  const forgetVisits = persist.forgetVisits
  const forgetRecent = useCallback((urls: string[]) => forgetVisits(urls), [forgetVisits])

  // A tab close or switch closes the recent-sites card, and the find bar goes: its matches were in
  // the page that was on screen.
  useEffect(() => { leaveAddress(); closeFind() }, [activeId, leaveAddress, closeFind])
  // Going to the background drops a card still waiting to open.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'background') cancelFocusAddress()
    })
    return () => sub.remove()
  }, [cancelFocusAddress])

  // Back (-1) or forward (+1) in a tab's history (lib/navStack.ts): inside the WebView on screen
  // when both entries are its own pages, else by loading the entry. Back from a page opened from a
  // screen (My Library, Reader, Notes) opens that screen again. Returns true if it went anywhere.
  const step = useCallback(
    (id: string, delta: -1 | 1): boolean => {
      const tab = tabsRef.current.find((tb) => tb.id === id)
      if (!tab) return false
      const plan = planStep(tab, delta, !!(delta < 0 ? tab.webCanGoBack : tab.webCanGoForward))
      if (plan.type === 'none') return false
      const wv = webviews.current[id]
      if (plan.type === 'native' && wv) {
        // The address bar and the entry follow when the WebView lands (onWebNav/onHyperNav).
        setTabs((prev) => prev.map((tb) => (tb.id === id ? { ...tb, sp: plan.sp, pendingStep: true } : tb)))
        if (delta < 0) wv.goBack()
        else wv.goForward()
      } else {
        navTo(id, tab.stack[plan.sp], false, plan.sp)
      }
      if (plan.returnTo) setScreens(plan.returnTo)
      return true
    },
    [navTo]
  )

  const goHome = useCallback((id: string) => navTo(id, { kind: 'home' }, true), [navTo])

  // A tab that hasn't loaded yet (restored, or opened in the background) loads its entry the first
  // time it is shown. A drive's type and write access come from what this phone knows now.
  const wakeTab = useCallback((id: string) => {
    const tab = tabsRef.current.find((tb) => tb.id === id)
    if (!tab?.deferred) return
    patch(id, { deferred: false })
    const entry = tab.stack[tab.sp]
    if (!entry || entry.kind === 'home') return
    if (entry.kind === 'hyper') {
      const known = persist.driveTypeFor(entry.url)
      navTo(id, { ...entry, driveType: known ?? entry.driveType, ns: persist.driveNsFor(entry.url), detect: !known }, false, tab.sp)
    } else {
      navTo(id, entry, false, tab.sp)
    }
  }, [patch, navTo, persist])
  useEffect(() => { if (active.deferred) wakeTab(active.id) }, [active.id, active.deferred, wakeTab])
  // The tabs shown most recently, newest first (pagesToKeep keeps their pages loaded).
  const [recentTabs, setRecentTabs] = useState<string[]>([])
  useEffect(() => {
    setRecentTabs((prev) => (prev[0] === activeId ? prev : [activeId, ...prev.filter((x) => x !== activeId)].slice(0, 32)))
  }, [activeId])
  const mountedIds = useMemo(() => pagesToKeep(tabs, active.id, recentTabs), [tabs, active.id, recentTabs])
  const mountedKey = mountedIds.join(' ')
  const mountedRef = useRef(new Set<string>())
  // A web tab whose WebView goes (one more tab pushed it out) loses its page. It waits like a
  // restored tab and loads the page it was on (its history entry) when you come back, in a new
  // WebView session; its WebView's source alone is the address it first loaded.
  useEffect(() => {
    const now = new Set(mountedKey ? mountedKey.split(' ') : [])
    for (const id of mountedRef.current) {
      if (now.has(id)) continue
      const tab = tabsRef.current.find((tb) => tb.id === id)
      if (tab && tab.kind === 'web' && !tab.deferred) patch(id, { deferred: true })
    }
    mountedRef.current = now
  }, [mountedKey, patch])
  // A tab's WebView keeps its ref here while it is mounted.
  const registerWebView = useCallback((id: string, ref: WebView | null) => {
    if (ref) webviews.current[id] = ref
    else {
      delete webviews.current[id]
      fullscreenTabs.current.delete(id)
      inputTabs.current.delete(id)
    }
  }, [])

  const reload = useCallback(() => {
    if (active.kind === 'web' || (active.kind === 'hyper' && active.render?.type === 'http')) {
      webviews.current[active.id]?.reload()
    } else if (active.kind === 'hyper' && active.url) {
      patch(active.id, { loading: true })
      backend.open(active.id, active.url, active.driveType, persist.driveNsFor(active.url), false)
    }
  }, [active, backend, patch, persist])

  // Draft Mode (ADR-0012): reflect whether the shown Drive has unpublished changes (synced from
  // another device via the Vault), so the address bar can offer a preview toggle. Refreshes on
  // navigate/reload.
  useEffect(() => {
    if (active.kind !== 'hyper' || active.driveType !== 'autobase' || !active.url) return
    let cancelled = false
    ;(async () => {
      try {
        const res = await backend.nomad({ api: 'fs', method: 'draftStatus', url: active.url, args: [] })
        const v: any = (res && res.value) || {}
        const changes = Array.isArray(v.changes) ? v.changes.length : 0
        if (!cancelled) patch(active.id, { hasDraft: changes > 0, draftChanges: changes })
      } catch {}
    })()
    return () => { cancelled = true }
  }, [active.id, active.url, active.driveType, active.render?.type, backend, patch])

  const onToggleDraftPreview = useCallback(async () => {
    if (active.kind !== 'hyper' || !active.url) return
    const next = !active.draftPreviewing
    try {
      await backend.nomad({ api: 'fs', method: 'setDraftPreview', url: active.url, args: [next] })
      patch(active.id, { draftPreviewing: next })
      reload()
    } catch {}
  }, [active, backend, patch, reload])

  // Preview an AI-staged Draft from the AI panel: turn preview ON, reload the tab so it renders the
  // merged Draft, and close the panel so the user sees the result.
  const onPreviewDraft = useCallback(async () => {
    if (active.kind !== 'hyper' || !active.url) return
    try {
      await backend.nomad({ api: 'fs', method: 'setDraftPreview', url: active.url, args: [true] })
      patch(active.id, { draftPreviewing: true, hasDraft: true })
      setAiOpen(false)
      reload()
    } catch {}
  }, [active, backend, patch, reload])

  // Keep a ref to the latest backend so the stable WebView message handler can
  // forward in-page nomad.* calls without changing identity every render.
  const backendRef = useRef(backend)
  backendRef.current = backend

  // Pull down at the top of a page to reload it (lib/pullToRefresh.ts): the page says how far the
  // finger pulled, the circle over the content area follows, and letting go past the line reloads.
  const pullRef = useRef<PullIndicatorHandle>(null)
  useEffect(() => { pullRef.current?.reset() }, [activeId])
  // Swipe sideways across a page to go back or forward (lib/swipeNav.ts), the same way.
  const swipeRef = useRef<SwipeIndicatorHandle>(null)
  useEffect(() => { swipeRef.current?.reset() }, [activeId])

  // Give a page that uses nomad.input Android's focus while it is on screen, never over the AI panel,
  // where the user may be typing.
  const aiOpenRef = useRef(aiOpen)
  aiOpenRef.current = aiOpen
  const focusInput = useCallback((id: string) => {
    if (id === activeIdRef.current && !aiOpenRef.current && inputTabs.current.has(id)) webviews.current[id]?.requestFocus()
  }, [])
  useEffect(() => { if (!aiOpen) focusInput(activeId) }, [activeId, aiOpen, focusInput])

  // Messages posted by a tab's page WebView (the one on screen or one kept loaded behind it): in-page
  // link navigation, captured console output, in-page nomad.* calls (the NOMAD_SHIM bridge), and
  // view-source. Each goes to the tab it came from.
  // The TV's side of the phones, below (it needs the tabs' own steps).
  const [tvShown, setTvShown] = useState(ON_TV)
  const tvShownRef = useRef(ON_TV)
  const onTvPageRef = useRef<(data: string) => void>(() => {})
  const handleWebMessage = useCallback(
    (tabId: string, data: string) => {
      let msg: any
      try { msg = JSON.parse(data) } catch { return }
      // A pull down at the page's top (PULL_REFRESH_JS), from the page on screen and not while it
      // fills the screen.
      if (msg.type === 'tv-screen' || msg.type === 'tv-rumble') {
        if (ON_TV && !tvShownRef.current && tabId === activeIdRef.current) onTvPageRef.current(data)
      }
      else if (msg.type === 'pull') {
        const pull = parsePullMessage(msg)
        if (pull && tabId === activeIdRef.current && !fullscreenTabs.current.has(tabId)) pullRef.current?.pull(pull.y, pull.end)
      }
      // A page took up nomad.input: a controller's buttons and a TV remote's keys reach only the view
      // with Android's focus (see focusInput).
      else if (msg.type === 'input-used') {
        inputTabs.current.add(tabId)
        focusInput(tabId)
      }
      // A sideways swipe across the page (SWIPE_NAV_JS), the same way, unless Settings turned it off.
      else if (msg.type === 'swipe') {
        const swipe = parseSwipeMessage(msg)
        if (swipe && swipeNavOn() && tabId === activeIdRef.current && !fullscreenTabs.current.has(tabId)) swipeRef.current?.swipe(swipe.x, swipe.end)
      }
      else if (msg.type === 'navigate' && typeof msg.url === 'string') navigate(tabId, msg.url)
      // A web tab showing an RSS or Atom feed as XML (FEED_JS).
      else if (msg.type === 'feed' && typeof msg.url === 'string' && /^https?:\/\//.test(msg.url)) {
        const tab = tabsRef.current.find((tb) => tb.id === tabId)
        if (tab?.kind === 'web') openFeed(msg.url, true)
      }
      // Find in page's answer (lib/findInPage.ts), from the page on screen.
      else if (msg.type === 'find' && findOpenRef.current && tabId === activeIdRef.current) {
        setFindResult({ count: Number(msg.count) || 0, index: Number(msg.index) || 0 })
      }
      else if (msg.type === 'console' && tabId === activeIdRef.current) setLogs((prev) => [...prev.slice(-199), { level: msg.level, text: msg.text, ts: Date.now() }])
      else if (msg.type === 'source' && tabId === activeIdRef.current) setSource(String(msg.html || ''))
      // A page's icon (FAVICON_JS). Kept per site. A drive page is served from the loopback gateway,
      // so it counts toward the tab's hyper:// drive, and only a data URL outlives the gateway port.
      else if (msg.type === 'favicon') {
        const tab = tabsRef.current.find((tb) => tb.id === tabId)
        if (!tab) return
        const dataUrl = typeof msg.dataUrl === 'string' && msg.dataUrl.startsWith('data:image/') ? msg.dataUrl : null
        if (tab.kind === 'hyper' && tab.url && dataUrl) favicons.remember(tab.url, dataUrl)
        else if (tab.kind === 'web' && typeof msg.page === 'string') {
          const href = typeof msg.href === 'string' && /^https?:\/\//.test(msg.href) ? msg.href : null
          if (dataUrl || href) favicons.remember(msg.page, (dataUrl || href)!)
        }
      }
      // The site's color for the top bar (THEME_COLOR_JS), kept on the tab whose page sent it.
      else if (msg.type === 'theme-color') {
        const color = parseColor(msg.color) ? String(msg.color) : null
        const tab = tabsRef.current.find((tb) => tb.id === tabId)
        if (tab && tab.kind !== 'home' && (tab.themeColor ?? null) !== color) patch(tab.id, { themeColor: color })
      }
      // The page's title changed after it loaded (PAGE_TITLE_JS): the tab's card and label follow.
      else if (msg.type === 'page-title') {
        const tab = tabsRef.current.find((tb) => tb.id === tabId)
        const title = tab ? titleFromPage(tab, msg) : null
        if (tab && title) patch(tab.id, { title })
      }
      // The color at the bottom of the page, for the navigation bar under it (PAGE_BG_JS).
      else if (msg.type === 'page-bg') {
        const color = parseColor(msg.color) ? String(msg.color) : null
        const tab = tabsRef.current.find((tb) => tb.id === tabId)
        if (tab && tab.kind !== 'home' && (tab.pageBg ?? null) !== color) patch(tab.id, { pageBg: color })
      }
      // Every page says, as it loads, whether it is a file by itself (PAGE_FILE_JS).
      else if (msg.type === 'page-file') {
        const tab = tabsRef.current.find((tb) => tb.id === tabId)
        if (!tab || tab.kind === 'home') return
        const file = parsePageFile(msg, driveOf(tab))
        if (file || tab.pageFile) patch(tab.id, { pageFile: file })
      }
      // The page entered or left fullscreen (FULLSCREEN_JS), for Android's back.
      else if (msg.type === 'page-fullscreen') {
        if (msg.on === true) fullscreenTabs.current.add(tabId)
        else fullscreenTabs.current.delete(tabId)
      }
      // nomad.session from the page (SESSION_SHIM): getCurrent, revoke, 'change', and the login sheet.
      else if (msg.type === 'nomad-session' && msg.payload && msg.payload.id) personaLoginRef.current.handle(tabId, msg.payload)
      else if (msg.type === 'nomad-rpc' && msg.payload && msg.payload.id) {
        const wv = webviews.current[tabId]
        backendRef.current.nomad(msg.payload).then((result) => {
          wv?.injectJavaScript(`window.__nomadResolve(${JSON.stringify(msg.payload.id)}, ${JSON.stringify(result)}); true;`)
        })
      }
      // Streaming nomad.ai.chat() from a page (ADR-0013). Each event is pushed back into the SAME
      // WebView (captured now, so a later tab switch can't misroute it). The relayed modifyDrive
      // consent is shown as a NATIVE dialog here — the page never sees it.
      else if (msg.type === 'nomad-ai-chat' && msg.payload && msg.payload.id) {
        const id = msg.payload.id
        const wv = webviews.current[tabId]
        const inject = (ev: unknown) =>
          wv?.injectJavaScript(`window.__nomadAiEvent(${JSON.stringify(id)}, ${JSON.stringify(ev)}); true;`)
        // A page's turn is never personal, whatever it posts: no names, other Drives, Notes or
        // Reader, and no tab but its own (ADR-0018, ADR-0019, ADR-0021).
        const opts = { ...(msg.payload.opts || {}), personal: false, space: null, tab: null }
        aiHandles.current[id] = backendRef.current.aiChat(msg.payload.messages || [], opts, {
          onChunk: (text) => inject({ kind: 'chunk', text }),
          onTool: (event) => inject({ kind: 'tool', event }),
          onReasoning: (text) => inject({ kind: 'reasoning', text }),
          onDone: () => { delete aiHandles.current[id]; inject({ kind: 'done' }) },
          onError: (message) => { delete aiHandles.current[id]; inject({ kind: 'error', message }) },
          onPrompt: confirmAiPermission
        })
      }
      // nomad.peersockets (PEERSOCKETS_SHIM): the tab gives the drive. A new page load in the tab
      // closes the older load's topics first.
      else if (msg.type === 'nomad-peersocket' && msg.payload) {
        const tab = tabsRef.current.find((tb) => tb.id === tabId)
        const call = backendCall(tab, msg.payload)
        if (!call) return
        const stale = peerPagesRef.current.seen(tabId, String(msg.payload.page))
        if (stale) backendRef.current.peersocket('closeTab', { prefix: stale })
        const wv = webviews.current[tabId]
        backendRef.current.peersocket(call.action, call.args).then((result) => {
          if (!result.ok || (call.action !== 'join' && call.action !== 'watch')) return
          for (const ev of presentEvents(call.action, result.value)) {
            wv?.injectJavaScript(eventScript(String(msg.payload.page), String(msg.payload.id), ev))
          }
        })
      }
      // nomad.objects (OBJECTS_SHIM): the tab gives the drive, and the answer goes back to the same
      // WebView, captured now.
      else if (msg.type === 'nomad-object' && msg.payload) {
        const id = callId(msg.payload)
        if (!id) return
        const wv = webviews.current[tabId]
        const call = backendObjectCall(tabsRef.current.find((tb) => tb.id === tabId), msg.payload)
        if ('error' in call) {
          wv?.injectJavaScript(resultScript(id, { ok: false, message: call.error }))
          return
        }
        backendRef.current.object(call.op, call.args).then((result) => {
          wv?.injectJavaScript(resultScript(id, result))
        })
      }
      else if (msg.type === 'nomad-ai-cancel' && msg.payload && msg.payload.id) {
        aiHandles.current[msg.payload.id]?.cancel()
        delete aiHandles.current[msg.payload.id]
      }
    },
    [navigate, confirmAiPermission, favicons.remember, patch, openFeed, focusInput]
  )

  // Events for a page's topics (backend/lib/peersockets.mjs) go to the WebView of the tab they name.
  useEffect(() => backend.onPeersocket((event) => {
    const to = parseConn(event.conn)
    if (!to) return
    webviews.current[to.tabId]?.injectJavaScript(eventScript(to.page, to.id, event))
  }), [backend.onPeersocket])

  // An object's change goes to every tab showing a page of its drive (backend/lib/objects.mjs).
  useEffect(() => backend.onObjectEvent((event) => {
    for (const tab of tabsForDrive(tabsRef.current, event.drive)) webviews.current[tab.id]?.injectJavaScript(changeScript(event))
  }), [backend.onObjectEvent])

  const viewSource = useCallback(() => {
    const a = tabsRef.current.find((tb) => tb.id === activeIdRef.current)
    if (a?.kind === 'hyper' && a.render && (a.render.type === 'html' || a.render.type === 'text')) {
      setSource(a.render.type === 'html' ? a.render.html : a.render.text)
    } else {
      setSource('')
      webviews.current[activeIdRef.current]?.injectJavaScript(VIEW_SOURCE_JS)
    }
  }, [])

  const copyLink = useCallback(() => {
    if (active.url) Clipboard.setStringAsync(active.url)
  }, [active.url])

  // Open a page from a screen (My Library, Reader, Notes) in the current tab. The screens close and
  // the page remembers them (`returnTo`), so back from the page opens them again.
  const openFromScreens = useCallback(
    (url: string, type?: DriveType, returnTo: Screen[] = screensRef.current) => {
      const r = resolveAddress(url)
      const known = type ?? persist.driveTypeFor(r.url)
      const entry: NavEntry = r.kind === 'hyper'
        ? { kind: 'hyper', url: r.url, driveType: known ?? 'hyperdrive', ns: persist.driveNsFor(r.url), detect: !known }
        : { kind: 'web', url: r.url }
      setScreens([])
      navTo(active.id, { ...entry, returnTo }, true)
    },
    [active.id, navTo, persist]
  )

  const openFromLibrary = useCallback((url: string, type?: DriveType) => openFromScreens(url, type), [openFromScreens])

  // A Reader post opens in the current tab, like an item from My Library.
  const openFromReader = useCallback((url: string) => openFromScreens(url), [openFromScreens])

  // A web or hyper:// link in a note opens in the current tab. Back returns to that note.
  const openFromNotes = useCallback(
    (url: string, noteId?: string) => {
      openFromScreens(url, undefined, screensRef.current.map((sc) => (sc.name === 'notes' ? { name: 'notes', noteId } : sc)))
    },
    [openFromScreens]
  )

  // Which always-on Peers keep a drive online (Library's drive actions). A Peer finds drives through
  // a Space's Drive Registry, so only a drive in the active Space's can be kept on one by itself.
  const drivePeers = useCallback(async (drive: SavedDrive): Promise<DrivePeer[] | null> => {
    const key = hyperKeyOf(drive.url)
    if (!key) return null
    const sp = spacesApi.activeSpace
    const inRegistry = registryDrives.some((d) => d.key === key)
    const res = await backend.apps<DrivePeer[]>('peers', 'forDrive', { driveKey: key, rootDriveKey: inRegistry ? sp.rootDriveKey : null })
    if (!res.ok || !res.value) return null
    return res.value.map((p) => ({ ...p, space: sp.name }))
  }, [backend.apps, spacesApi.activeSpace, registryDrives])

  // Family only (ADR-0054, backend lib/family.mjs). Like a Peer, the switch needs the drive in a
  // Space's Drive Registry: that Space's family is who may sync it.
  const familySpace = useCallback((drive: SavedDrive) => {
    const key = hyperKeyOf(drive.url)
    const sp = spacesApi.activeSpace
    const inRegistry = !!key && registryDrives.some((d) => d.key === key)
    return { key, space: inRegistry && sp.rootDriveKey ? { rootDriveKey: sp.rootDriveKey, name: sp.name } : null }
  }, [spacesApi.activeSpace, registryDrives])

  const familyDrive = useCallback(async (drive: SavedDrive): Promise<FamilyState | null> => {
    const { key, space } = familySpace(drive)
    if (!key) return null
    const res = await backend.apps<FamilyState>('family', 'status', { driveKey: key, space, autobase: drive.type === 'autobase' })
    return res.ok && res.value ? res.value : null
  }, [backend.apps, familySpace])

  const setFamilyDrive = useCallback(async (drive: SavedDrive, on: boolean): Promise<FamilyState> => {
    const { key, space } = familySpace(drive)
    const res = await backend.apps<FamilyState>('family', 'set', { driveKey: key, space, on, autobase: drive.type === 'autobase' })
    if (!res.ok || !res.value) throw new Error(res.message || 'Couldn’t change that')
    return res.value
  }, [backend.apps, familySpace])

  const setPeerDrive = useCallback(async (peerKey: string, drive: SavedDrive, on: boolean) => {
    const res = await backend.apps('peers', 'setDrive', { key: peerKey, driveKey: hyperKeyOf(drive.url), on })
    if (!res.ok) throw new Error(res.message || 'Couldn’t change the Peer')
    return true
  }, [backend.apps])

  // Create a brand-new writable drive (nomad's createNewDrive): the backend
  // generates a key + URL; we save it (with its ns, so it reopens writable) and
  // open it.
  const createDrive = useCallback(
    async (title: string, type: DriveType, description: string, template = 'blank') => {
      // A built-in template's files and manifest fields go in as the drive is made (lib/driveTemplates.ts).
      const tpl = DRIVE_TEMPLATES.find((x) => x.id === template)
      const res = await backend.create(type, title, description, tpl ? templateDrive(tpl, { collaborative: type === 'autobase' }) : undefined)
      if (!res.ok || !res.url) return
      persist.rememberDrive(res.url, title, type, res.ns)
      // Register it in the active space's Drive Registry (/drives.json) so it syncs to the user's
      // other devices, not just this phone. Best-effort: needs the space's Root Drive to be writable
      // here (we own it, or we're a Vault writer of it); a read-only space just keeps it local.
      const sp = spacesApi.activeSpace
      if (sp.rootDriveKey && res.key) {
        backend.addSpaceDrive(sp.rootDriveKey, sp.ns, res.key, type)
          .then((r) => { if (r.ok) setRegistryDrives(r.drives || []) })
          .catch(() => {})
      }
      const returnTo = screensRef.current
      setScreens([])
      navTo(active.id, { kind: 'hyper', url: res.url, driveType: type, ns: res.ns, detect: false, returnTo }, true)
    },
    [backend, persist, navTo, active.id, spacesApi.activeSpace]
  )

  // Open the file explorer/editor for a drive you own (carries an `ns`), over My Library when it
  // was opened from there.
  // With `path`, that file opens in the code editor (Edit this page).
  const openExplorer = useCallback((d: SavedDrive, path?: string | null) => {
    if (!d.ns) return
    setMenuOpen(false)
    openScreen({ name: 'explorer', drive: { url: d.url, key: hyperKeyOf(d.url), name: d.name, type: d.type, ns: d.ns }, path: path ?? null })
  }, [openScreen])

  // A collaborative drive's version history (or one file's), over the screen it was opened from.
  const openVersions = useCallback((d: { url: string; name: string; type: DriveType; ns?: string }, path?: string) => {
    openScreen({ name: 'versions', drive: { url: d.url, key: hyperKeyOf(d.url), name: d.name, type: d.type, ns: d.ns }, path })
  }, [openScreen])

  // Search in the text files of the drives My Library lists (backend/lib/drive-search.mjs).
  const searchDrives = useCallback(async (query: string, drives: SavedDrive[]) => {
    const res = await backend.apps<DriveSearch>('drives', 'search', {
      query,
      drives: drives.map((d) => ({ key: hyperKeyOf(d.url), type: d.type, ns: d.ns }))
    })
    if (!res.ok) throw new Error(res.message || 'Couldn’t search your drives')
    return res.value || null
  }, [backend.apps])

  // On close, reflect any edits in an open tab showing the same drive.
  const closeExplorer = useCallback(() => {
    const edited = explorerDrive
    closeScreenNamed('explorer')
    if (edited && active.kind === 'hyper' && active.driveKey && active.driveKey.toLowerCase() === edited.key.toLowerCase()) {
      reload()
    }
  }, [explorerDrive, closeScreenNamed, active, reload])

  // --- tab management ----------------------------------------------------
  // Each tab's last look for the tab grid: taken while it is on screen (a moment after its page
  // settles, as the grid opens, and as the app goes to the background) and kept on this phone
  // (lib/tabThumbStore.ts), so restored tabs and other Spaces' tabs show theirs without loading.
  // A closed tab's stays while Undo can bring the tab back; saveTabs forgets the rest.
  const [thumbs, setThumbs] = useState<Record<string, TabThumb>>({})
  useEffect(() => {
    let live = true
    loadThumbs().then((kept) => { if (live) setThumbs((prev) => ({ ...kept, ...prev })) }).catch(() => {})
    return () => { live = false }
  }, [])
  const contentRef = useRef<View>(null)
  const contentSize = useRef({ width: 0, height: 0 })
  const dropThumbs = (ids: string[]) =>
    setThumbs((prev) => {
      if (!ids.some((id) => prev[id])) return prev
      const next = { ...prev }
      for (const id of ids) delete next[id]
      return next
    })

  const openTab = useCallback(() => {
    const tb = blankTab()
    setTabs((prev) => [...prev, tb])
    setActiveId(tb.id)
  }, [])

  // Tabs just closed, newest last, so the tab grid's Undo can bring them back (as tabs that load
  // when shown). Each entry is one close: a tab, or every tab Close all closed.
  const closedTabs = useRef<{ tabs: { tab: SavedTab; at: number }[]; space: string }[]>([])
  const rememberClosed = (list: { tab: Tab; at: number }[]) => {
    const kept = list
      .map(({ tab, at }) => ({ tab: saveTab(tab), at }))
      .filter((x): x is { tab: SavedTab; at: number } => !!x.tab && !isBlank(x.tab))
    if (!kept.length) return
    closedTabs.current = [...closedTabs.current.slice(-9), { tabs: kept, space: activeSpaceIdRef.current }]
  }
  const reopenClosed = useCallback((): boolean => {
    const last = closedTabs.current[closedTabs.current.length - 1]
    if (!last || last.space !== activeSpaceIdRef.current) return false
    closedTabs.current = closedTabs.current.slice(0, -1)
    const back = last.tabs.map(({ tab, at }) => ({ tab: restoredTab(tab), at }))
    setTabs((prev) => {
      // Close all left one new tab behind; the closed tabs take its place.
      let next = prev.length === 1 && isUnusedTab(prev[0]) ? [] : [...prev]
      for (const { tab, at } of back) next = [...next.slice(0, at), tab, ...next.slice(at)]
      return next
    })
    setActiveId(back[back.length - 1].tab.id)
    return true
  }, [])

  // `show`: the tab to show instead when this one is on screen (back from a tab opened from a link
  // shows the tab it came from).
  const closeTab = useCallback(
    (id: string, show?: string) => {
      const at = tabsRef.current.findIndex((tb) => tb.id === id)
      if (at !== -1) rememberClosed([{ tab: tabsRef.current[at], at }])
      setTabs((prev) => {
        const closing = prev.find((tb) => tb.id === id)
        if (closing?.driveKey) backend.close(closing.driveType, closing.driveKey)
        backend.peersocket('closeTab', { prefix: tabPrefix(id) })
        peerPagesRef.current.forget(id)
        delete webviews.current[id]
        const next = prev.filter((tb) => tb.id !== id)
        if (next.length === 0) {
          const fresh = blankTab()
          setActiveId(fresh.id)
          return [fresh]
        }
        // Closing the tab on screen shows the one before it, as in Chrome.
        const at = prev.findIndex((tb) => tb.id === id)
        if (id === activeIdRef.current) setActiveId(show && next.some((tb) => tb.id === show) ? show : next[Math.max(0, at - 1)].id)
        return next
      })
    },
    [backend]
  )

  // Close every tab in the active space and start over with one new tab.
  const closeAllTabs = useCallback(() => {
    const closing = tabsRef.current
    rememberClosed(closing.map((tab, at) => ({ tab, at })))
    for (const tb of closing) {
      backend.peersocket('closeTab', { prefix: tabPrefix(tb.id) })
      peerPagesRef.current.forget(tb.id)
      if (tb.driveKey) backend.close(tb.driveType, tb.driveKey)
      delete webviews.current[tb.id]
    }
    const fresh = blankTab()
    setTabs([fresh])
    setActiveId(fresh.id)
  }, [backend])

  // Snapshot the active tab's content area for its grid card and keep it. Best-effort: a failed
  // capture leaves the card on its last look, or its placeholder. `force` skips the MIN_GAP_MS wait
  // (the grid opening, the app leaving the screen).
  const lastCapture = useRef<Record<string, number>>({})
  const captureActive = useCallback(async (force = false) => {
    const id = activeIdRef.current
    const { width, height } = contentSize.current
    if (!contentRef.current || !width || !height) return
    if (!force && Date.now() - (lastCapture.current[id] || 0) < MIN_GAP_MS) return
    lastCapture.current[id] = Date.now()
    try {
      const tmp = await captureRef(contentRef, {
        format: 'jpg',
        quality: 0.6,
        width: THUMB_WIDTH,
        height: Math.round((THUMB_WIDTH * height) / width),
        result: 'tmpfile'
      })
      // Another tab came on screen while it was taken: the picture may be of that one.
      if (activeIdRef.current !== id) {
        discardCapture(tmp)
        return
      }
      const thumb = await putThumb(id, tmp, width / height)
      if (thumb) setThumbs((prev) => ({ ...prev, [id]: thumb }))
    } catch {}
  }, [])
  // A moment after the page on screen settles, take its look, so the grid has it even if the app
  // closes before the grid is opened. Not while it waits to load, failed, or is a new tab page.
  const settled = active.kind === 'web'
    ? !active.loading && !active.deferred && !active.failed
    : active.kind === 'hyper' && !active.loading && !!active.render && active.render.type !== 'loading' && active.render.type !== 'error'
  useEffect(() => {
    if (!settled) return
    const timer = setTimeout(() => { if (AppState.currentState === 'active') captureActive() }, SETTLE_MS)
    return () => clearTimeout(timer)
  }, [settled, active.id, active.url, captureActive])
  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => { if (next === 'background') captureActive(true) })
    return () => sub.remove()
  }, [captureActive])

  // Open the tab grid (app/tabs.tsx). The capture gets a short head start so the current tab's
  // card shows what was just on screen; a slow one lands in the grid when it finishes. A grid the
  // router still holds over this screen when the tab count is tapped never showed or went away on
  // screen; it is dropped first, or the new grid would open behind it (lib/tabGrid.ts).
  const gridOpeningSince = useRef(0)
  const gridPushedAt = useRef(0)
  const openTabGrid = useCallback(async () => {
    const tap = planGridTap({
      now: Date.now(),
      openingSince: gridOpeningSince.current,
      pushedAt: gridPushedAt.current,
      over: routesOverBrowser(navigation.getState())
    })
    if (tap.action === 'wait') return
    gridOpeningSince.current = Date.now()
    try {
      Keyboard.dismiss()
      leaveAddress()
      await Promise.race([captureActive(true), new Promise((resolve) => setTimeout(resolve, 400))])
      const state = navigation.getState()
      const over = routesOverBrowser(state)
      if (over > 0 && state) {
        console.warn(`tab grid: ${over} screen(s) the router held over the browser weren't on screen; closing them`, state.routes.map((r) => r.name).join(' > '))
        navigation.dispatch({ type: 'POP', payload: { count: over }, target: state.key })
      }
      router.push('/tabs')
      gridPushedAt.current = Date.now()
    } catch (err) {
      console.warn('tab grid: could not open it', err)
    } finally {
      gridOpeningSince.current = 0
    }
  }, [captureActive, leaveAddress, navigation])

  const focusAddressOnReturn = useRef(false)

  // A URL from another Device's tabs (the tab grid) or the AI's answer opens in a new tab here, and so
  // does a link a page opens in a new window. The new tab goes next to the one that was on screen
  // (`openerId`), starts on the page itself, not on a new tab page under it, and back from that first
  // page closes it and shows the tab you came from. navTo reads tabsRef, so the new tab goes in there
  // first; its setTabs update runs after the one that adds the tab.
  const openInNewTab = useCallback((url: string, openerId: string | undefined = activeIdRef.current) => {
    const tb: Tab = { ...blankTab(), ...(openerId ? { openerId } : {}) }
    const add = (list: Tab[]) => {
      const at = openerId ? list.findIndex((x) => x.id === openerId) : -1
      return at === -1 ? [...list, tb] : [...list.slice(0, at + 1), tb, ...list.slice(at + 1)]
    }
    tabsRef.current = add(tabsRef.current)
    setTabs(add)
    setActiveId(tb.id)
    navigate(tb.id, url, true)
  }, [navigate])

  // "Open in new tab" from a link's menu: the tab goes next to this one and loads when first shown;
  // this page stays on screen, as in Chrome.
  const openInBackground = useCallback((url: string, title?: string) => {
    const r = resolveAddress(url)
    const tb: Tab = {
      ...restoredTab({
        title: title || url,
        stack: [r.kind === 'hyper' ? { kind: 'hyper', url: r.url, driveType: persist.driveTypeFor(r.url) ?? 'hyperdrive' } : { kind: 'web', url: r.url }],
        sp: 0
      }),
      openerId: activeIdRef.current
    }
    setTabs((prev) => {
      const at = prev.findIndex((x) => x.id === activeIdRef.current)
      return at === -1 ? [...prev, tb] : [...prev.slice(0, at + 1), tb, ...prev.slice(at + 1)]
    })
    showLabel('Opened in a new tab')
  }, [persist])

  // A page another app handed Nomad opens in a new tab in the active Space (or in a new tab nobody
  // has used yet), over whatever was open, as in Chrome. Back from its first page returns to that app.
  const openIncoming = useCallback((address: string) => {
    closeOverBrowser()
    setTvShown(false)
    setScreens([])
    setMenuOpen(false)
    recentsRef.current?.close()
    setNameSheetOpen(false)
    setSpacesOpen(false)
    setAiOpen(false)
    setLinkMenu(null)
    closeFind()
    const cur = tabsRef.current.find((tb) => tb.id === activeIdRef.current)
    let id = cur && isUnusedTab(cur) && !cur.deferred ? cur.id : ''
    if (!id) {
      const tb = blankTab()
      tabsRef.current = [...tabsRef.current, tb]
      setTabs((prev) => [...prev, tb])
      setActiveId(tb.id)
      id = tb.id
    }
    patch(id, { fromApp: true })
    // The page is the tab's first: back from it returns to the app, never to an empty new tab.
    navigate(id, address, true)
  }, [navigate, patch, closeFind, closeOverBrowser])
  useEffect(() => {
    if (!tabsRestored || !incoming.length) return
    const [next, ...rest] = incoming
    setIncoming(rest)
    openIncoming(next)
  }, [incoming, tabsRestored, openIncoming])

  // Touch and hold on a link or an image in the tab (modules/nomad-webview-windows): Chrome's link
  // menu. A drive page's links are shown as hyper:// addresses (lib/browserIntents.ts menuLink).
  // `download` and `save` are the addresses to fetch the link and the image from: a drive's are its
  // loopback ones, and `save` is "data:" for an inline image, which the native side keeps.
  const [linkMenu, setLinkMenu] = useState<{ url: string | null; title: string; image: string | null; download: string | null; save: string | null } | null>(null)
  useEffect(() => {
    if (!webViewWindows) return
    const sub = webViewWindows.addListener('onLinkMenu', (e) => {
      const drive = driveOf(tabsRef.current.find((tb) => tb.id === activeIdRef.current))
      const url = menuLink(e.url, drive)
      const image = e.image && e.image !== 'data:' ? menuLink(e.image, drive) : null
      const save = imageToSave(e.image, drive)
      if (!url && !image && !save) return
      Keyboard.dismiss()
      setLinkMenu({ url, title: (e.title || '').trim(), image, download: linkToDownload(e.url, drive), save })
    })
    return () => sub.remove()
  }, [])
  // Download link and Save image (lib/download.ts), fetched as the tab's page would: its user agent,
  // the WebView's cookies, and a web page's site as the referrer.
  const downloadFile = useCallback((src: string, image: boolean) => {
    if (!webViewWindows) return
    const tab = tabsRef.current.find((tb) => tb.id === activeIdRef.current)
    const page = tab?.kind === 'web' ? tab.url : null
    const ua = (tab?.desktop ? DESKTOP_UA : BROWSER_UA) ?? null
    toast(image ? 'Saving image…' : 'Starting download…', true)
    const work: Promise<{ name: string; folder: string; done?: boolean }> = image ? webViewWindows.saveImage(src, page, ua) : webViewWindows.downloadLink(src, page, ua)
    work.then((result) => toast(savedText(result, image), true), (err) => toast(failedText(err, image), true))
  }, [])
  const shareUrl = useCallback((url: string, title?: string) => {
    Share.share({ message: url, title: title || undefined }).catch(() => {})
  }, [])
  const copyText = useCallback((text: string, said: string) => {
    Clipboard.setStringAsync(text).then(() => showLabel(said)).catch(() => {})
  }, [])

  // A link in the AI's answer (lib/itemLinks.ts). A Note, a Job, Reader, Assets or My Library opens its
  // screen over the AI panel, so back comes to the chat again. A page opens in a new tab, and the
  // panel closes to show it. The rest (Mods, the AI's memory and skills) are only on the computer.
  const openAiLink = useCallback((link: ItemLink) => {
    // A link followed from the panel goes on from here, not back to where the panel was opened.
    aiReturnRef.current = null
    switch (link.kind) {
      case 'page':
        setAiOpen(false)
        openInNewTab(link.url)
        return
      case 'note':
        openScreen({ name: 'notes', noteId: link.id })
        return
      case 'job':
        openScreen({ name: 'jobs', jobId: link.id })
        return
      case 'reader':
        openScreen({ name: 'reader' })
        return
      case 'calendar':
        openScreen({ name: 'calendar', day: link.day })
        return
      case 'asset':
        openScreen({ name: 'assets', assetId: link.id, folder: link.folder, tag: link.tag })
        return
      case 'library':
        if (link.view === 'contacts') {
          openScreen({ name: 'contacts' })
          return
        }
        if (link.view === 'drives' || link.view === 'bookmarks') {
          openScreen({ name: 'library' })
          return
        }
    }
    Alert.alert('On your computer', `This is in ${link.place} in Nomad on your computer.`)
  }, [openInNewTab, openScreen])

  // Links a web page follows stay in Nomad (lib/webLinks.ts). Only what no web page can stand for
  // (mail, phone, an app's own link) goes to another app, and a link with a web fallback loads that
  // when no app takes it. react-native-webview used to give every such link to Linking.
  const openOutside = useCallback(async (id: string, url: string, fallback?: string) => {
    const opened = webViewWindows
      ? await webViewWindows.openExternal(url).catch(() => false)
      : await Linking.openURL(url).then(() => true, () => false)
    if (!opened && fallback) navigate(id, fallback)
  }, [navigate])

  const onWebRequest = useCallback((id: string, req: ShouldStartLoadRequest) => {
    const route = routeLink(req.url)
    if (route.to === 'page') return true
    // A frame inside the page doesn't send the user anywhere. (Android doesn't say; iOS does.)
    if (req.isTopFrame === false) return false
    if (route.to === 'tab') navigate(id, route.url)
    // A page kept loaded behind the one on screen can't open an app, a sheet or a screen over the
    // tab you're in (Chrome doesn't let a background tab do that either).
    else if (id !== activeIdRef.current) return false
    else if (route.to === 'reader') openFeed(route.url)
    else if (route.to === 'messages') openScreen({ name: 'messages', link: route.url })
    else if (route.to === 'invite') openInvite(route.url)
    else if (route.to === 'tv') openScreen({ name: 'devices', tv: route.code })
    else openOutside(id, route.url, route.fallback)
    return false
  }, [navigate, openFeed, openOutside, openScreen, openInvite])

  // A page's new windows (modules/nomad-webview-windows): a target="_blank" link opens a new tab, as
  // in Chrome, and a feed it tried to download goes to Reader. A sign-in popup shows over the tab
  // natively and needs nothing here.
  useEffect(() => {
    if (!webViewWindows) return
    const subs = [
      webViewWindows.addListener('onOpenTab', ({ url }) => openInNewTab(url, activeIdRef.current)),
      webViewWindows.addListener('onFeed', ({ url }) => openFeed(url))
    ]
    return () => subs.forEach((sub) => sub.remove())
  }, [openInNewTab, openFeed])

  // Share this phone's open tabs, per Space, with the user's other Devices (shared/open-tabs.mjs).
  // A Space this phone hasn't switched to since launch has no tabs here, so it isn't listed. The
  // backend writes only when something changed, only once linked; turning sharing off deletes them.
  const [shareTabs, setShareTabs] = useShareOpenTabs()
  useEffect(() => {
    const timer = setTimeout(() => {
      const spaces: SyncedSpace[] = []
      for (const sp of spacesApi.spaces) {
        if (!sp.rootDriveKey) continue
        const saved = sp.id === spacesApi.activeSpaceId
          ? { tabs, activeId }
          : tabsBySpace.current[sp.id]
        if (!saved) continue
        spaces.push({
          rootDriveKey: sp.rootDriveKey,
          name: sp.name,
          tabs: saved.tabs
            .filter((tb) => tb.kind !== 'home' && tb.url)
            .map((tb) => ({ url: tb.url, title: tb.title, active: tb.id === saved.activeId }))
        })
      }
      backend.apps('tabs', 'publish', { spaces, off: !shareTabs })
    }, 5000)
    return () => clearTimeout(timer)
  }, [backend, tabs, activeId, spacesApi.spaces, spacesApi.activeSpaceId, shareTabs])

  // Feed the tab grid route: what it shows, and what its buttons do.
  useEffect(() => {
    publishTabs({
      tabs: tabs.map((tb) => ({
        id: tb.id, title: tb.title, url: tb.url, kind: tb.kind, loading: tb.loading, thumb: thumbs[tb.id], icon: tb.url ? favicons.iconFor(tb.url) : undefined
      })),
      activeId,
      spaceName: spacesApi.activeSpace.name,
      spaceColor: spacesApi.activeSpace.color
    })
  }, [tabs, activeId, thumbs, favicons.iconFor, spacesApi.activeSpace.name, spacesApi.activeSpace.color])
  useEffect(() => {
    setTabActions({
      select: setActiveId,
      close: closeTab,
      // A new tab from the grid comes back ready to type into, as in Chrome.
      open: () => { openTab(); focusAddressOnReturn.current = true },
      closeAll: closeAllTabs,
      reopen: reopenClosed,
      openUrl: openInNewTab,
      deviceTabs: async () => {
        const res = await backend.apps<DeviceTabsList>('tabs', 'list', { space: spacesApi.activeSpace.rootDriveKey })
        return res.ok && res.value ? res.value : null
      }
    })
    return () => setTabActions(null)
  }, [closeTab, openTab, closeAllTabs, reopenClosed, openInNewTab, backend, spacesApi.activeSpace.rootDriveKey])

  // Touch and hold on the tab count: a new tab, ready to type an address in.
  const openTabAndType = useCallback(() => {
    openTab()
    focusAddressSoon(100)
  }, [openTab, focusAddressSoon])

  // The home screen search widget (modules/nomad-search-widget). Its search bar opens a new tab
  // ready to type in, in the Space whose chip was tapped (the active one otherwise); its Space chip
  // opens the Space switcher; its robot, the AI. The hosting notification's tap opens the Hosting
  // screen the same way. Whatever was open over the browser closes first.
  const [widgetTyping, setWidgetTyping] = useState(0)
  useEffect(() => {
    // After the tabs from last time are back, so the new tab below isn't replaced by them.
    if (!widgetLink || !spacesApi.ready || !tabsRestored) return
    const { link } = widgetLink
    setWidgetLink(null)
    closeOverBrowser()
    setScreens([])
    setMenuOpen(false)
    recentsRef.current?.close()
    setNameSheetOpen(false)
    if (link.action === 'spaces') {
      leaveAddress()
      setAiOpen(false)
      spacesApi.syncFromVault()
      setSpacesOpen(true)
      return
    }
    setSpacesOpen(false)
    if (link.action === 'ai') {
      leaveAddress()
      setAiOpen(true)
      return
    }
    setAiOpen(false)
    // A tap on the notification while this phone hosts drives: which ones, and a way to stop each.
    if (link.action === 'hosting') {
      leaveAddress()
      openScreen({ name: 'hosting' })
      return
    }
    if (link.space && spacesApi.spaces.some((sp) => sp.id === link.space)) switchSpace(link.space)
    // After the switch renders, so the tab check below sees that Space's tabs.
    setWidgetTyping((n) => n + 1)
  }, [widgetLink, spacesApi, switchSpace, leaveAddress, tabsRestored, openScreen, closeOverBrowser])
  useEffect(() => {
    if (!widgetTyping) return
    // A new tab nobody has used yet is reused, so each tap on the widget doesn't add another.
    const cur = tabsRef.current.find((tb) => tb.id === activeIdRef.current)
    if (!cur || !isUnusedTab(cur) || cur.deferred) openTab()
    // The link can arrive just before the app comes to the front; the keyboard opens only once it has.
    if (AppState.currentState === 'active') {
      focusAddressSoon(300)
      return cancelFocusAddress
    }
    const sub = AppState.addEventListener('change', (next) => {
      if (next !== 'active') return
      sub.remove()
      focusAddressSoon(300)
    })
    return () => { sub.remove(); cancelFocusAddress() }
  }, [widgetTyping, openTab, focusAddressSoon, cancelFocusAddress])
  useSearchWidget(spacesApi.spaces, spacesApi.activeSpaceId, spacesApi.ready)

  useFocusEffect(
    useCallback(() => {
      if (!focusAddressOnReturn.current) return
      focusAddressOnReturn.current = false
      // Wait for the grid's fade-out; focusing mid-transition can drop the keyboard on Android.
      focusAddressSoon(250)
      return cancelFocusAddress
    }, [focusAddressSoon, cancelFocusAddress])
  )

  // A page in the tab's WebView finished loading: a link followed in the page becomes its own
  // history entry, so back always returns to the page you were on (lib/navStack.ts pageLoaded).
  const settlePage = useCallback((id: string, url: string, fields: Partial<Tab>, index?: number) => {
    const web = { canGoBack: !!fields.webCanGoBack, canGoForward: !!fields.webCanGoForward, index }
    // The history comes first and the page's fields last: pageLoaded hands back the whole tab as it
    // was, so spread after them it put the old address back (a link in a page that changes its address
    // without loading, as most sites now do, never showed in the address bar).
    setTabs((prev) => prev.map((tb) => (tb.id === id ? { ...tb, ...pageLoaded(tb, url, web), ...fields } : tb)))
  }, [])

  const onWebNav = useCallback(
    (id: string, raw: WebViewNavigation) => {
      // The event's URL can trail the WebView (a page that finished just after it moved on); the
      // history's own entry can't, and it goes with the index.
      const histUrl = (raw as WebViewNavigation & { historyUrl?: unknown }).historyUrl
      const nav = !raw.loading && typeof histUrl === 'string' && /^https?:/i.test(histUrl) ? { ...raw, url: histUrl } : raw
      const fields: Partial<Tab> = { url: nav.url, input: nav.url, title: nav.title || nav.url, loading: nav.loading, webCanGoBack: nav.canGoBack, webCanGoForward: nav.canGoForward }
      // A new load takes the error page away (PageError shows until then), and the last page's file.
      if (nav.loading) { fields.failed = false; fields.pageFile = null }
      // A link to another site drops the last site's color; the new page reports its own.
      const prev = tabsRef.current.find((tb) => tb.id === id)
      if (prev && !sameSite(prev.url, nav.url)) fields.themeColor = null
      if (nav.loading) return patch(id, fields)
      settlePage(id, nav.url, fields, webIndex(nav))
      persist.recordVisit(nav.url, nav.title || nav.url)
    },
    [patch, settlePage, persist]
  )

  // Native in-page navigation within a drive (loopback origin): reflect the mapped hyper:// URL in
  // the address bar and track WebView history so back/forward drive the WebView, like web tabs.
  // The document title (e.g. a rendered Markdown page's h1) follows into the tab label when set.
  const onHyperNav = useCallback(
    (id: string, hyperUrl: string, canGoBack: boolean, canGoForward: boolean, title?: string, index?: number) => {
      settlePage(id, hyperUrl, { url: hyperUrl, input: hyperUrl, webCanGoBack: canGoBack, webCanGoForward: canGoForward, ...(title ? { title } : {}) }, index)
      persist.recordVisit(hyperUrl, title || hyperUrl)
    },
    [settlePage, persist]
  )

  // Go back in the active tab. Shared by the on-screen back button and Android's hardware back so
  // the two always agree.
  const goBackActive = useCallback((): boolean => step(activeIdRef.current, -1), [step])
  // Which ways the tab on screen can step (for the swipe's arrow): planStep with no side effects.
  const canStepActive = useCallback(() => {
    const tab = tabsRef.current.find((tb) => tb.id === activeIdRef.current)
    if (!tab) return { back: false, forward: false }
    return {
      back: planStep(tab, -1, !!tab.webCanGoBack).type !== 'none',
      forward: planStep(tab, 1, !!tab.webCanGoForward).type !== 'none'
    }
  }, [])

  // --- a TV (ADR-0065) -----------------------------------------------------
  // TV mode covers the browser; a game or an app opened from it is a tab, shown with no bars, and
  // back from its first page closes it and shows TV mode again.
  tvShownRef.current = tvShown
  const tvRef = useRef<TvModeHandle>(null)
  const showTv = useCallback(() => {
    if (tvShownRef.current) return
    setTvShown(true)
    const id = activeIdRef.current
    closeTab(id)
    inputTabs.current.delete(id)
  }, [closeTab])
  const openOnTv = useCallback((url: string) => {
    setTvShown(false)
    openInNewTab(url)
  }, [openInNewTab])
  const addTvGame = useCallback(async (id: string) => {
    const tpl = DRIVE_TEMPLATES.find((x) => x.id === id)
    const sp = spacesApi.activeSpace
    if (!tpl || !sp.rootDriveKey) throw new Error('No such game')
    const res = await backend.create('autobase', tpl.title, tpl.description, templateDrive(tpl, { collaborative: true }))
    if (!res.ok || !res.url || !res.key) throw new Error(res.message || 'Couldn’t make the game’s drive')
    persist.rememberDrive(res.url, tpl.title, 'autobase', res.ns)
    const added = await backend.addSpaceDrive(sp.rootDriveKey, sp.ns, res.key, 'autobase')
    if (!added.ok) throw new Error(added.message || 'Couldn’t add the game to this Space')
    setRegistryDrives(added.drives || [])
  }, [backend, persist, spacesApi.activeSpace])
  // The user's phones as its remotes: to the page on screen, as one more controller.
  const runOnScreen = useCallback((script: string) => {
    if (tvShownRef.current) tvRef.current?.run(script)
    else webviews.current[activeIdRef.current]?.injectJavaScript(script)
  }, [])
  const guestsSeen = useRef(new Set<string>())
  const onTvPage = useCallback((data: string) => {
    let msg: any
    try { msg = JSON.parse(data) } catch { return }
    const screen = tvShownRef.current ? 'tv' : 'page'
    if (msg?.type === 'tv-screen') void backend.remote('screen', { screen, title: String(msg.title || ''), field: msg.field || null })
    else if (msg?.type === 'tv-rumble') void backend.remote('rumble', { id: msg.id, ms: msg.ms, strong: msg.strong })
  }, [backend])
  onTvPageRef.current = onTvPage
  useEffect(() => {
    if (!ON_TV) return
    return backend.onRemote((e) => {
      if (e.kind === 'tv') return showTv()
      if (e.kind === 'say') { showTv(); tvRef.current?.say(e.text); return }
      // A guest's phone is a controller for a game and nothing else: TV mode never hears it.
      if (e.kind === 'guest') {
        if (tvShownRef.current) return
        if (!guestsSeen.current.has(e.id)) { guestsSeen.current.add(e.id); toast(`${e.name} joined with their phone`) }
        return runOnScreen(tvPhoneScript({ kind: 'pad', id: e.id, pad: e.pad, pressed: [] }))
      }
      // Back on a page that takes no controller steps the tab, as the TV's own remote does.
      if (e.kind === 'pad' && e.pressed.includes('back') && !tvShownRef.current && !inputTabs.current.has(activeIdRef.current)) {
        if (!goBackActive()) showTv()
        return
      }
      const script = tvPhoneScript(e as TvPhoneEvent)
      if (script) runOnScreen(script)
    })
  }, [backend, showTv, goBackActive, runOnScreen])
  // What's on screen changed: the phones hear of it, and the page there hears of them.
  const remoteRef = useRef(backend.remote) // `backend` is a new object on every render
  remoteRef.current = backend.remote
  useEffect(() => {
    if (!ON_TV) return
    runOnScreen('window.__tvPhone&&window.__tvPhone.again(true);true;')
    void remoteRef.current('again')
  }, [tvShown, activeId, runOnScreen])

  // Android hardware back navigates back instead of exiting the app (lib/navStack.ts backAction).
  // The recent-sites card, where an address is typed, is a Modal and closes on back by itself.
  // Returning false when there's
  // nowhere to go lets Android background the app as usual. A visible full-screen Modal (Library/…)
  // handles its own back via onRequestClose, so this handler won't fire while one is open — but the
  // AI panel is a plain in-tree overlay (see AiPanel), so closing it is this handler's job. Keeping
  // that here, rather than in a second BackHandler inside the panel, avoids depending on the order
  // RN happens to call two registered handlers in. Registered only while this screen has focus:
  // with the tab grid pushed on top, back must pop the grid, not step the tab's history under it.
  useFocusEffect(
    useCallback(() => {
      if (Platform.OS !== 'android') return
      const sub = BackHandler.addEventListener('hardwareBackPress', () => {
        if (tvShownRef.current) { tvRef.current?.back(); return true }
        const fullscreen = fullscreenTabs.current.has(activeIdRef.current)
        switch (backAction({ aiOpen, aiChatsOpen, finding: findOpenRef.current, fullscreen })) {
          case 'exitFullscreen':
            fullscreenTabs.current.delete(activeIdRef.current)
            webviews.current[activeIdRef.current]?.injectJavaScript(EXIT_FULLSCREEN_JS)
            return true
          case 'closeAiChats': setAiChatsOpen(false); return true
          case 'closeAi': closeAi(); return true
          case 'closeFind': closeFind(); return true
        }
        if (goBackActive()) return true
        if (ON_TV) { showTv(); return true }
        const cur = tabsRef.current.find((tb) => tb.id === activeIdRef.current)
        // A tab opened from a link in another tab, back at its first page: it closes and that tab
        // shows again, as in Chrome.
        if (cur?.openerId && tabsRef.current.some((tb) => tb.id === cur.openerId)) {
          closeTab(cur.id, cur.openerId)
          return true
        }
        // A tab another app opened, back at its first page: it closes, and Android goes back to
        // that app (false lets the system take the press), as in Chrome.
        if (cur?.fromApp) closeTab(cur.id)
        return false
      })
      return () => sub.remove()
    }, [goBackActive, aiOpen, aiChatsOpen, closeAi, closeFind, closeTab, showTv])
  )

  // --- render ------------------------------------------------------------
  // What a new tab's page shows (the Home component in TabPane).
  const homeData: HomeData = {
    pins: persist.pins,
    history: persist.history,
    iconFor: favicons.iconFor,
    suggest: persist.suggest,
    onAddPin: (url, title) => persist.setPinned(url, title, true),
    onRemovePin: (url) => persist.setPinned(url, '', false),
    onRefresh: persist.refreshSynced,
    onForget: persist.forgetVisits,
    dashboard: {
      apps: backend.apps,
      onVaultChange: backend.onVaultChange,
      space: spacesApi.activeSpace.rootDriveKey || undefined,
      onOpenJob: (jobId) => openScreen({ name: 'jobs', jobId }),
      onOpenMessages: (personaId, other) => openScreen({ name: 'messages', personaId, with: other }),
      onOpenCalendar: (day) => openScreen({ name: 'calendar', day }),
      onOpenNote: (noteId) => openScreen({ name: 'notes', noteId }),
      onOpenAsset: (assetId) => openScreen({ name: 'assets', assetId }),
      // Someone asks to join a shared Space: its invite sheet, where they're let in.
      onOpenJoin: (key) => {
        const sp = spacesApi.spaces.find((x) => x.rootDriveKey === key)
        setInviteSpace({ rootDriveKey: key, name: sp?.name || 'Space' })
      }
    }
  }
  const canBack = active.sp > 0
  const canForward = active.sp < active.stack.length - 1
  const bookmarked = persist.isBookmarked(active.url)
  const onHome = active.kind === 'home'
  // Find in page needs the page's WebView: a web page, or a drive's page or HTML file.
  const canFind = active.kind === 'web' || (active.kind === 'hyper' && (active.render?.type === 'http' || active.render?.type === 'html'))
  // The file the tab shows by itself, for the menu's Save image or Download file: what its page says
  // it is, or a drive's image the app draws.
  const drawnImage = active.render?.type === 'image' ? imageToSave(active.render.uri) : null
  const activeFile: PageFile | null = !webViewWindows || onHome ? null : drawnImage ? { src: drawnImage, image: true } : active.pageFile ?? null
  // "Desktop site" reloads the page as a computer's (user agent and width), from a fresh load of its entry.
  const toggleDesktop = useCallback(() => {
    const tab = tabsRef.current.find((tb) => tb.id === activeIdRef.current)
    if (!tab || tab.kind !== 'web') return
    patch(tab.id, { desktop: !tab.desktop })
    navTo(tab.id, tab.stack[tab.sp], false, tab.sp)
  }, [patch, navTo])
  // A swipe along the address bar: the tab beside this one, in the grid's order.
  const switchTabBy = useCallback((dir: 1 | -1): boolean => {
    const list = tabsRef.current
    const at = list.findIndex((tb) => tb.id === activeIdRef.current)
    const next = list[at + dir]
    if (at === -1 || !next) return false
    setActiveId(next.id)
    return true
  }, [])
  // The site's color for the top bar (and the status bar behind it); the app's own on a new tab.
  const barTint = active.kind === 'home' ? undefined : active.themeColor ?? undefined
  const barTheme = useMemo(() => tintTheme(t, barTint), [t, barTint])
  const insets = useSafeAreaInsets()
  // What shows under the navigation bar: the page's own color at its bottom, as Chrome colors that
  // bar, or the app's where the app draws (a new tab, the AI panel, a drive's folder list). The
  // bar's buttons follow it (dark on light), with no scrim over it.
  const bottomColor = useMemo(() => {
    if (aiOpen || active.kind === 'home') return t.bg
    // The error page is drawn in the app's colors, not the page's.
    if (active.kind === 'web' && active.failed) return t.bg
    if (active.pageBg && parseColor(active.pageBg)) return active.pageBg
    if (active.kind === 'web') return PAGE_CANVAS
    const type = active.render?.type
    return type === 'dir' ? t.surface : type === 'http' || type === 'html' ? PAGE_CANVAS : t.bg
  }, [aiOpen, active.kind, active.pageBg, active.failed, active.render?.type, t])
  const bottomLight = tintTheme(t, bottomColor).scheme === 'light'
  useFocusEffect(
    useCallback(() => {
      if (Platform.OS !== 'android') return
      webViewInsets?.setNavigationBar(bottomLight)
      // Other screens draw the app's own color there.
      return () => { webViewInsets?.setNavigationBar(t.scheme === 'light') }
    }, [bottomLight, t.scheme])
  )
  // Load the active space's drive registry (its drives, incl. ones added on other devices). A
  // shared space's /drives.json replicates a beat after the space record itself, so a single fetch
  // often comes back empty — retry a few times and keep the largest result, the same way the Vault
  // space sync catches up. Reset first so switching spaces never shows the previous one's drives.
  useEffect(() => {
    const rk = spacesApi.activeSpace.rootDriveKey
    setRegistryDrives([])
    if (!rk) return
    const ns = spacesApi.activeSpace.ns
    let cancelled = false
    let best = 0
    const fetchOnce = () => {
      backend.spaceDrives(rk, ns).then((res) => {
        if (cancelled || !res.ok) return
        const drives = res.drives || []
        // Never clobber a populated list with a later empty read (the registry only grows).
        if (drives.length >= best) { best = drives.length; setRegistryDrives(drives) }
      }).catch(() => {})
    }
    fetchOnce()
    // The backend shares one in-flight open per drive, so early retries just wait on the first
    // open. The later ones catch a /drives.json that lands after a slow cold open.
    const timers = [1500, 4000, 9000, 20000, 40000].map((d) => setTimeout(fetchOnce, d))
    return () => { cancelled = true; timers.forEach(clearTimeout) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spacesApi.activeSpace.rootDriveKey, spacesApi.activeSpace.ns, libraryOpen])

  // Library list = locally-known drives + registry drives not yet known here (type left undefined
  // so opening auto-detects it). Each shows its drive's own title, kept on this phone and read
  // again while the Library is open (lib/driveTitles.ts), so a drive added on another Device, or
  // renamed there, has its name without being opened here first.
  const driveTitles = useDriveTitles(backend.apps)
  const libraryDrives = useMemo<SavedDrive[]>(() => {
    const localKeys = new Set(persist.drives.map((d) => hyperKeyOf(d.url)))
    const extras = registryDrives
      .filter((rd) => rd.key && !localKeys.has(rd.key.toLowerCase()))
      .map((rd) => ({ url: `hyper://${rd.key}/`, name: shortKey(rd.key), type: rd.type as DriveType, ts: 0 }))
    return withTitles([...persist.drives, ...extras], driveTitles.titles)
  }, [persist.drives, registryDrives, driveTitles.titles])
  const refreshDriveTitles = driveTitles.refresh
  const libraryDriveKeys = libraryDrives.map((d) => hyperKeyOf(d.url)).join(' ')
  useEffect(() => {
    if ((libraryOpen || spacesOpen) && libraryDrives.length) refreshDriveTitles(libraryDrives).catch(() => {})
    // Asks again only when the Library or the Spaces card opens, or its drives change (not when a
    // title arrives).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [libraryOpen, spacesOpen, libraryDriveKeys, refreshDriveTitles])

  // My Library's Drives page marks a drive that has widgets (ADR-0060), and where they're on a
  // home page. The widget names come with the drive's title; the places from every Space's cards.
  const widgetPlaces = useWidgetPlaces(backend.apps, backend.onVaultChange, libraryOpen)
  const libraryWidgetBadges = useCallback((d: SavedDrive) => {
    const key = hyperKeyOf(d.url)
    const names = driveTitles.titles[key]?.widgets || []
    const badges = widgetBadges(names.map((title) => ({ title })), widgetPlaces[key] || [])
    return badges.has || badges.on ? badges : null
  }, [driveTitles.titles, widgetPlaces])

  // The Spaces card's first part: the places in the Space you're in (lib/spacePlaces.ts). All of it
  // is already on the phone, so the card draws them at once.
  const spacePlaces = useMemo<PlacesProps>(() => ({
    pins: persist.pins,
    drives: libraryDrives,
    bookmarks: persist.bookmarks,
    iconFor: favicons.iconFor,
    onOpen: openFromLibrary,
    onApp: (app) => openScreen({ name: app }),
    onLibrary: (page) => openScreen({ name: 'library', page })
  }), [persist.pins, persist.bookmarks, libraryDrives, favicons.iconFor, openFromLibrary, openScreen])

  // The Space's drives, for the calendar to look for calendar drives among (ADR-0042 amendment).
  const calendarDriveUrls = useMemo(() => libraryDrives.map((d) => d.url), [libraryDrives])

  // The drive in the active tab, if it's one you own (so it can be edited).
  const ownedActive = useMemo(
    () => (active.kind === 'hyper' && active.driveKey
      ? persist.drives.find((d) => hyperKeyOf(d.url) === active.driveKey!.toLowerCase() && d.ns) ?? null
      : null),
    [active, persist.drives]
  )

  // The Draft's sheet (ADR-0012, #300), from the pen nib in the address bar: preview, publish or
  // discard it. Discard runs here, since the Draft lives in the Vault, which this phone writes.
  // Publish writes the drive: here for a drive this phone owns, otherwise on the user's computer
  // (the AI Provider) over the Bridge, as the AI panel's Draft banner does.
  const [draftSheetOpen, setDraftSheetOpen] = useState(false)
  const [draftBusy, setDraftBusy] = useState(false)
  const runDraftAction = useCallback(async (action: 'publishDraft' | 'discardDraft') => {
    if (active.kind !== 'hyper' || !active.url || draftBusy) return
    const tabId = active.id
    const url = active.url
    setDraftBusy(true)
    try {
      if (action === 'discardDraft' || ownedActive) {
        const res = await backend.nomad({ api: 'fs', method: action, url, args: [{}] })
        if (!res.ok) throw new Error(res.error || 'Something went wrong')
      } else {
        await new Promise<void>((resolve, reject) => {
          backend.aiChat([], { driveUrl: url, publishDraft: true }, {
            onDone: () => resolve(),
            onError: (message) => reject(new Error(message))
          })
        })
      }
      await backend.nomad({ api: 'fs', method: 'setDraftPreview', url, args: [false] }).catch(() => {})
      patch(tabId, { hasDraft: false, draftChanges: 0, draftPreviewing: false })
      showLabel(action === 'publishDraft' ? 'Draft published' : 'Draft discarded')
      reload()
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      Alert.alert(action === 'publishDraft' ? 'Couldn’t publish the Draft' : 'Couldn’t discard the Draft', message)
    } finally {
      setDraftBusy(false)
    }
  }, [active, backend, draftBusy, ownedActive, patch, reload])
  const confirmDiscardDraft = useCallback(() => {
    const n = active.draftChanges ?? 0
    Alert.alert(
      'Discard the Draft?',
      `${n ? `Its ${n === 1 ? 'change' : `${n} changes`} to this drive go` : 'Its changes to this drive go'} away on all your devices. The published drive stays as it is.`,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Discard', style: 'destructive', onPress: () => { runDraftAction('discardDraft') } }
      ]
    )
  }, [active.draftChanges, runDraftAction])

  // Hosting (seeding) for the active drive — desktop's "Host This Hyperdrive" toggle.
  // Only offered for drives this device doesn't own (owned drives announce already);
  // the persisted state is fetched lazily when the menu opens.
  const canHostActive = active.kind === 'hyper' && !!active.driveKey && !ownedActive
  const [activeHosted, setActiveHosted] = useState<boolean | null>(null)
  useEffect(() => {
    if (!menuOpen || !canHostActive || !active.driveKey) { setActiveHosted(null); return }
    backend.hosting('get', { driveType: active.driveType, key: active.driveKey }).then((r) => setActiveHosted(r.ok ? !!r.hosted : null))
  }, [menuOpen, canHostActive, active.driveKey, active.driveType, backend])

  // Keep the Android foreground service (which keeps seeding alive in the background) in
  // step with the backend: no drives hosted, or hosting paused (the daily budget, Battery Saver) → stop.
  // Whether Battery Saver pauses hosting (the Hosting screen's switch), as the backend last said.
  const pauseInSaver = useRef(true)
  const syncFromHosting = useCallback((r: { ok: boolean; count?: number; paused?: boolean; pauseInBatterySaver?: boolean }) => {
    if (!r.ok) return
    if (typeof r.pauseInBatterySaver === 'boolean') pauseInSaver.current = r.pauseInBatterySaver
    syncHostingService(r.paused ? 0 : (r.count ?? 0))
  }, [])

  const toggleHosting = useCallback(async () => {
    if (!canHostActive || !active.driveKey) return
    const next = !activeHosted
    setActiveHosted(next)
    const r = await backend.hosting('set', { driveType: active.driveType, key: active.driveKey, on: next })
    if (!r.ok) setActiveHosted(!next)
    syncFromHosting(r)
  }, [canHostActive, active.driveKey, active.driveType, activeHosted, backend, syncFromHosting])

  // On launch, restore the foreground service if this device was hosting drives —
  // the backend re-announces them on boot; this keeps that alive past backgrounding.
  // Hosting pauses while Battery Saver is on: the backend hears its state now and each time it
  // changes. Turning on, the service stops at once: off screen, the backend may be asleep and
  // answer only when the app is back, and then it pauses too.
  useEffect(() => {
    backend.hosting('power', { batterySaver: batterySaverOn() }).then(syncFromHosting)
    const off = onBatterySaver((on) => {
      if (on && pauseInSaver.current) void syncHostingService(0)
      backend.hosting('power', { batterySaver: on }).then(syncFromHosting)
    })
    return off
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Keep the status and navigation bars' insets away from page WebViews, so a site that pads its own
  // bars by env(safe-area-inset-bottom) sits flush with the bottom as in Chrome (modules/nomad-webview-insets).
  useEffect(() => { webViewInsets?.install() }, [])

  // Look for a new release on launch and each time the app comes back to the front
  // (lib/updater.ts limits this to once an hour).
  useEffect(() => {
    checkForUpdate()
    const sub = AppState.addEventListener('change', (next) => { if (next === 'active') checkForUpdate() })
    return () => sub.remove()
  }, [])

  return (
    <>
    {/* The bar paints behind the status bar itself (topInset), so the site's color reaches the top
        of the screen as in Chrome; the bottom edge keeps pages clear of the navigation bar. */}
    <SafeAreaView style={[s.root, { backgroundColor: bottomColor }]} edges={['bottom']}>
      <StatusBar barStyle={barTheme.scheme === 'dark' ? 'light-content' : 'dark-content'} backgroundColor={barTheme.bg} />
      {ON_TV ? <StatusBar hidden /> : findOpen ? (
        <FindBar
          query={findQuery}
          onChangeText={setFindQuery}
          result={findResult}
          onNext={() => runFind(findQuery, 1)}
          onPrev={() => runFind(findQuery, -1)}
          onClose={closeFind}
          topInset={insets.top}
        />
      ) : (
      <AddressBar
        value={active.input}
        onPressAddress={openRecents}
        onReload={reload}
        loading={active.kind === 'hyper' && active.render?.type === 'loading'}
        isHyper={isHyperUrl(active.input)}
        driveType={active.driveType}
        hasDraft={!!active.hasDraft}
        draftPreviewing={!!active.draftPreviewing}
        onDraft={() => setDraftSheetOpen(true)}
        siteName={activeNames?.approved ? activeNames.approved.name : ''}
        canReload={active.kind !== 'home'}
        tint={barTint}
        topInset={insets.top}
        space={{ name: spacesApi.activeSpace.name, color: spacesApi.activeSpace.color, onPress: () => { spacesApi.syncFromVault(); setSpacesOpen(true) } }}
        aiOpen={aiOpen}
        onAi={() => setAiOpen(true)}
        tabCount={tabs.length}
        onTabs={openTabGrid}
        onNewTab={openTabAndType}
        onMenu={() => setMenuOpen(true)}
        onSwipeTab={switchTabBy}
      />
      )}

      {/* The tab on screen and the tabs used just before it (pagesToKeep) each keep a mounted pane,
          so switching back shows the page as it was. A pane not on screen sits beside the content
          area, which clips it, and is see-through and untouchable: Android WebViews ignore zIndex,
          so a pane stacked on top of the active one would paint over it.
          contentRef is what the tab grid's thumbnail captures; collapsable={false} keeps the
          View in the native tree on Android so there is something to capture. */}
      <View
        ref={contentRef}
        collapsable={false}
        style={s.content}
        onLayout={(e) => { contentSize.current = { width: e.nativeEvent.layout.width, height: e.nativeEvent.layout.height } }}
      >
        {mountedIds.map((id) => {
          const tb = id === active.id ? active : tabs.find((x) => x.id === id)
          if (!tb) return null
          const shown = tb.id === active.id
          return (
            <View
              key={tb.id}
              style={shown ? s.pane : s.paneHidden}
              pointerEvents={shown ? 'auto' : 'none'}
              importantForAccessibility={shown ? 'auto' : 'no-hide-descendants'}
              accessibilityElementsHidden={!shown}
            >
              <TabPane
                tab={tb}
                home={homeData}
                onNavigate={(url) => navigate(tb.id, url)}
                onWebNav={(nav) => onWebNav(tb.id, nav)}
                onWebRequest={(req) => onWebRequest(tb.id, req)}
                onHyperNav={(hyperUrl, canGoBack, canGoForward, title, index) => onHyperNav(tb.id, hyperUrl, canGoBack, canGoForward, title, index)}
                onMessage={(data) => handleWebMessage(tb.id, data)}
                onClearHistory={persist.clearHistory}
                onOpenLibrary={() => openScreen({ name: 'library' })}
                registerWebView={(ref) => registerWebView(tb.id, ref)}
                onLoadFailed={() => patch(tb.id, { failed: true, loading: false })}
                onRetry={() => webviews.current[tb.id]?.reload()}
                onReload={reload}
                // Android ended the page's renderer (memory, most often while the tab was behind):
                // the tab loads its page again, now if it's on screen, or when it's next shown.
                onRendererGone={() => patch(tb.id, { deferred: true, loading: false })}
              />
            </View>
          )
        })}
        {/* After the panes, so it draws over the page's WebView. */}
        {active.kind !== 'home' && <PullIndicator ref={pullRef} loading={active.loading} onRefresh={reload} />}
        {active.kind !== 'home' && <SwipeIndicator ref={swipeRef} canGo={canStepActive} onGo={(dir) => step(activeIdRef.current, dir === 'back' ? -1 : 1)} />}
      </View>

      {ON_TV ? null : <UpdateBanner />}
      {ON_TV ? null : <DesktopUpdateBanner apps={backend.apps} />}

      <ActionSheet
        visible={menuOpen}
        onClose={() => setMenuOpen(false)}
        title={active.kind === 'home' ? undefined : active.title}
        subtitle={active.kind === 'home' ? undefined : active.url}
        // A new tab has nothing to reload, copy, name or pin, so its menu starts at the list.
        // What the bottom bar used to hold (home, bookmark) is here now, with forward and reload, as
        // in Chrome's menu.
        // A new tab has nothing to reload, copy or name: its menu starts at the list, with Forward
        // only when Home was a step back from a page.
        quick={[
          // Android has a system back; iOS gets one here.
          { label: 'Back', icon: 'arrow-left', hidden: Platform.OS === 'android' || onHome, disabled: !canBack, onPress: goBackActive },
          { label: 'Forward', icon: 'arrow-right', hidden: onHome && !canForward, disabled: !canForward, onPress: () => { step(active.id, 1) } },
          { label: 'Reload', icon: 'redo-alt', hidden: onHome, onPress: reload },
          { label: bookmarked ? 'Bookmarked' : 'Bookmark', icon: 'star', hidden: onHome, regular: !bookmarked, active: bookmarked, disabled: !active.url, onPress: () => persist.toggleBookmark(active.url, active.title) },
          { label: 'Copy link', icon: 'link', hidden: onHome, disabled: !active.url, onPress: copyLink },
          { label: activeNames?.named.length ? 'Rename' : 'Name', icon: 'tag', hidden: onHome, disabled: !active.url, onPress: () => setNameSheetOpen(true) },
          { label: 'Home', icon: 'home', hidden: onHome, onPress: () => goHome(active.id) }
        ]}
        groups={[
          [
            { label: 'Share…', icon: 'share-alt', hidden: onHome, disabled: !active.url, onPress: () => shareUrl(active.url, active.title) },
            { label: activeFile?.image ? 'Save image' : 'Download file', icon: 'download', hidden: !activeFile, onPress: () => activeFile && downloadFile(activeFile.src, activeFile.image) },
            { label: 'Draft…', icon: 'pen-nib', hidden: !active.hasDraft, onPress: () => setDraftSheetOpen(true) },
            { label: 'Find in page', icon: 'search', hidden: !canFind, onPress: () => { leaveAddress(); setFindResult(null); setFindOpen(true) } },
            { label: 'Desktop site', icon: 'desktop', hidden: active.kind !== 'web', active: !!active.desktop, onPress: toggleDesktop }
          ],
          [
            persist.isPinned(active.url)
              ? { label: 'Remove from home shortcuts', icon: 'thumbtack', active: true, hidden: onHome, onPress: () => persist.setPinned(active.url, '', false) }
              : { label: 'Add to home shortcuts', icon: 'thumbtack', hidden: onHome, disabled: !active.url, onPress: () => persist.setPinned(active.url, active.title, true) }
          ],
          [
            { label: 'My Library', icon: 'book', onPress: () => openScreen({ name: 'library' }) },
            { label: 'Reader', icon: 'rss', onPress: () => openScreen({ name: 'reader' }) },
            { label: 'Notes', icon: 'sticky-note', onPress: () => openScreen({ name: 'notes' }) },
            { label: 'Calendar', icon: 'calendar-alt', onPress: () => openScreen({ name: 'calendar' }) },
            { label: 'Assets', icon: 'folder-open', onPress: () => openScreen({ name: 'assets' }) },
            { label: 'Messages', icon: 'comments', onPress: () => openScreen({ name: 'messages' }) },
            { label: 'Chat', icon: 'hashtag', onPress: () => openScreen({ name: 'chat' }) }
            // Personas, Contacts, AI Jobs and Devices are on My Library's More page (#295).
          ],
          [
            // Only for a drive this phone owns, and hosting only for one it doesn't.
            { label: 'Edit this page', icon: 'code', hidden: !ownedActive || !pageFileFor(active.url), onPress: () => ownedActive && openExplorer(ownedActive, pageFileFor(active.url)) },
            { label: 'Edit files', icon: 'folder-open', hidden: !ownedActive, onPress: () => ownedActive && openExplorer(ownedActive) },
            { label: activeHosted ? 'Stop hosting this drive' : 'Host this drive', icon: 'server', active: !!activeHosted, hidden: !canHostActive, onPress: toggleHosting },
            { label: 'Developer tools', icon: 'code', onPress: () => { viewSource(); openScreen({ name: 'devtools' }) } }
          ],
          [
            { label: 'Devices', icon: 'laptop', onPress: () => openScreen({ name: 'devices' }) },
            { label: 'Settings', icon: 'cog', onPress: () => openScreen({ name: 'settings' }) }
          ]
        ]}
      />

      <ActionSheet
        visible={draftSheetOpen}
        onClose={() => setDraftSheetOpen(false)}
        title='Draft'
        subtitle={draftBusy ? 'Working…' : active.draftChanges ? `${active.draftChanges} unpublished ${active.draftChanges === 1 ? 'change' : 'changes'}${ownedActive ? '' : ', published from your computer'}` : 'Unpublished changes'}
        groups={[
          [{ label: active.draftPreviewing ? 'Stop previewing' : 'Preview the Draft', icon: active.draftPreviewing ? 'eye-slash' : 'eye', regular: true, active: !!active.draftPreviewing, onPress: onToggleDraftPreview }],
          [
            { label: 'Publish', icon: 'upload', disabled: draftBusy, onPress: () => { runDraftAction('publishDraft') } },
            { label: 'Discard', icon: 'trash-alt', regular: true, destructive: true, disabled: draftBusy, onPress: confirmDiscardDraft }
          ]
        ]}
      />

      {/* Touch and hold on a link or an image in the page, as in Chrome. */}
      <ActionSheet
        visible={!!linkMenu}
        onClose={() => setLinkMenu(null)}
        title={linkMenu ? (linkMenu.url ? linkMenu.title || linkMenu.url : 'Image') : undefined}
        subtitle={linkMenu ? (linkMenu.url && linkMenu.title ? linkMenu.url : linkMenu.url ? undefined : linkMenu.image ?? undefined) : undefined}
        groups={linkMenu ? [
          [
            { label: 'Open in new tab', icon: 'external-link-alt', hidden: !linkMenu.url, onPress: () => linkMenu.url && openInBackground(linkMenu.url, linkMenu.title) },
            { label: 'Download link', icon: 'download', hidden: !linkMenu.download, onPress: () => linkMenu.download && downloadFile(linkMenu.download, false) },
            { label: 'Copy link address', icon: 'link', hidden: !linkMenu.url, onPress: () => linkMenu.url && copyText(linkMenu.url, 'Link copied') },
            { label: 'Copy link text', icon: 'copy', regular: true, hidden: !linkMenu.url || !linkMenu.title, onPress: () => copyText(linkMenu.title, 'Text copied') },
            { label: 'Share link…', icon: 'share-alt', hidden: !linkMenu.url, onPress: () => linkMenu.url && shareUrl(linkMenu.url, linkMenu.title) }
          ],
          [
            { label: 'Save image', icon: 'download', hidden: !linkMenu.save, onPress: () => linkMenu.save && downloadFile(linkMenu.save, true) },
            { label: 'Open image in new tab', icon: 'image', regular: true, hidden: !linkMenu.image, onPress: () => linkMenu.image && openInBackground(linkMenu.image) },
            { label: 'Copy image address', icon: 'link', hidden: !linkMenu.image, onPress: () => linkMenu.image && copyText(linkMenu.image, 'Image address copied') },
            { label: 'Share image link…', icon: 'share-alt', hidden: !linkMenu.image, onPress: () => linkMenu.image && shareUrl(linkMenu.image) }
          ]
        ] : []}
      />

      <RecentsSheet
        ref={recentsRef}
        names={names}
        suggest={persist.suggest}
        iconFor={favicons.iconFor}
        onOpen={openFromRecents}
        onGo={openFromRecents}
        onForget={forgetRecent}
      />

      <NameSheet
        visible={nameSheetOpen}
        onClose={() => setNameSheetOpen(false)}
        names={names}
        url={active.url}
        title={active.title}
        spaceName={spacesApi.activeSpace.rootDriveKey ? spacesApi.activeSpace.name : undefined}
        onOpenDevices={() => { setNameSheetOpen(false); openScreen({ name: 'devices' }) }}
      />

      <Settings
        visible={isOpen('settings')}
        onClose={() => closeScreenNamed('settings')}
        onOpenDevices={() => openScreen({ name: 'devices' })}
        onOpenHosting={() => openScreen({ name: 'hosting' })}
        onOpenLogs={() => openScreen({ name: 'logs' })}
        shareTabs={shareTabs}
        onShareTabs={setShareTabs}
        apps={backend.apps}
      />

      <Logs
        visible={isOpen('logs')}
        onClose={() => closeScreenNamed('logs')}
        logs={backend.logs}
      />

      <HostingSettings
        visible={isOpen('hosting')}
        onClose={() => closeScreenNamed('hosting')}
        hosting={backend.hosting}
        onStatus={syncFromHosting}
        onOpenDrive={openFromLibrary}
      />

      <DevTools
        visible={isOpen('devtools')}
        onClose={() => closeScreenNamed('devtools')}
        url={active.url}
        logs={logs}
        source={source}
        onClearLogs={() => setLogs([])}
        onViewSource={viewSource}
      />

      <Library
        visible={libraryOpen}
        onClose={() => closeScreenNamed('library')}
        drives={libraryDrives}
        initialPage={libraryScreen?.name === 'library' ? libraryScreen.page : undefined}
        bookmarks={persist.bookmarks}
        history={persist.history}
        iconFor={favicons.iconFor}
        onOpen={openFromLibrary}
        onCreateDrive={createDrive}
        onEditDrive={(d) => openExplorer(d)}
        onOpenScreen={(name) => openScreen({ name })}
        onRemoveDrive={persist.removeDrive}
        onRemoveBookmark={(url) => persist.toggleBookmark(url, '')}
        onClearHistory={persist.clearHistory}
        drivePeers={drivePeers}
        setPeerDrive={setPeerDrive}
        familyDrive={familyDrive}
        setFamilyDrive={setFamilyDrive}
        onDriveHistory={(d) => openVersions(d)}
        searchDrives={searchDrives}
        widgetBadges={libraryWidgetBadges}
      />

      <Reader
        visible={isOpen('reader')}
        onClose={() => closeScreenNamed('reader')}
        apps={backend.apps}
        onVaultChange={backend.onVaultChange}
        space={spacesApi.activeSpace.rootDriveKey}
        onOpenPost={openFromReader}
        onOpenDevices={() => openScreen({ name: 'devices' })}
        subscribeUrl={feedToAdd}
        onSubscribeOffered={() => setFeedToAdd(null)}
      />

      <Notes
        visible={!!notesScreen}
        onClose={() => closeScreenNamed('notes')}
        openNoteId={notesScreen?.name === 'notes' ? notesScreen.noteId : undefined}
        apps={backend.apps}
        onVaultChange={backend.onVaultChange}
        noteLive={backend.noteLive}
        onNoteLive={backend.onNoteLive}
        space={spacesApi.activeSpace.rootDriveKey || undefined}
        spaceName={spacesApi.activeSpace.name}
        onOpenDevices={() => openScreen({ name: 'devices' })}
        onOpenUrl={openFromNotes}
        onOpenAsset={(place) => openScreen({ name: 'assets', assetId: place.id, folder: place.folder, tag: place.tag })}
        onOpenJob={(jobId) => openScreen({ name: 'jobs', jobId })}
        onOpenAiChat={openAiChat}
      />

      <HouseholdContacts
        visible={isOpen('contacts')}
        onClose={() => closeScreenNamed('contacts')}
        apps={backend.apps}
        onVaultChange={backend.onVaultChange}
        space={spacesApi.activeSpace.rootDriveKey || undefined}
        spaceName={spacesApi.activeSpace.name}
        onOpenDevices={() => openScreen({ name: 'devices' })}
      />

      <Passwords
        visible={isOpen('passwords')}
        onClose={() => closeScreenNamed('passwords')}
        apps={backend.apps}
        onVaultChange={backend.onVaultChange}
        onOpenDevices={() => openScreen({ name: 'devices' })}
      />

      <Calendar
        visible={!!calendarScreen}
        onClose={() => closeScreenNamed('calendar')}
        openDay={calendarScreen?.name === 'calendar' ? calendarScreen.day : undefined}
        apps={backend.apps}
        onVaultChange={backend.onVaultChange}
        space={spacesApi.activeSpace.rootDriveKey || undefined}
        spaceName={spacesApi.activeSpace.name}
        onOpenDevices={() => openScreen({ name: 'devices' })}
        drives={calendarDriveUrls}
        onOpenUrl={openFromReader}
      />

      <Assets
        visible={!!assetsScreen}
        onClose={() => closeScreenNamed('assets')}
        openAssetId={assetsScreen?.name === 'assets' ? assetsScreen.assetId : undefined}
        openFolder={assetsScreen?.name === 'assets' ? assetsScreen.folder : undefined}
        openTag={assetsScreen?.name === 'assets' ? assetsScreen.tag : undefined}
        apps={backend.apps}
        onVaultChange={backend.onVaultChange}
        space={spacesApi.activeSpace.rootDriveKey || undefined}
        spaceName={spacesApi.activeSpace.name}
        onOpenDevices={() => openScreen({ name: 'devices' })}
        onOpenLibrary={() => openScreen({ name: 'library' })}
        onOpenJob={(jobId) => openScreen({ name: 'jobs', jobId })}
        onOpenAiChat={openAiChat}
      />

      <Jobs
        visible={!!jobsScreen}
        onClose={() => closeScreenNamed('jobs')}
        openJobId={jobsScreen?.name === 'jobs' ? jobsScreen.jobId : undefined}
        openRunId={jobsScreen?.name === 'jobs' ? jobsScreen.runId : undefined}
        apps={backend.apps}
        onVaultChange={backend.onVaultChange}
        onOpenDevices={() => openScreen({ name: 'devices' })}
      />

      <Messages
        visible={!!messagesScreen}
        onClose={() => closeScreenNamed('messages')}
        openPersonaId={messagesScreen?.name === 'messages' ? messagesScreen.personaId : undefined}
        openWith={messagesScreen?.name === 'messages' ? messagesScreen.with : undefined}
        openLink={messagesScreen?.name === 'messages' ? messagesScreen.link : undefined}
        apps={backend.apps}
        onVaultChange={backend.onVaultChange}
        onOpenDevices={() => openScreen({ name: 'devices' })}
        onOpenPersonas={() => openScreen({ name: 'personas' })}
        onOpenUrl={(url) => openFromScreens(url, undefined, screensRef.current.map((sc) => (sc.name === 'messages' ? { name: 'messages' } : sc)))}
      />

      <Chat
        visible={!!chatScreen}
        onClose={() => closeScreenNamed('chat')}
        openAt={chatScreen?.name === 'chat' ? chatScreen.at : undefined}
        activeSpace={spacesApi.activeSpace.rootDriveKey || null}
        apps={backend.apps}
        onVaultChange={backend.onVaultChange}
        onChatEvent={backend.onChatEvent}
        onLooking={setChatLooking}
        onOpenDevices={() => openScreen({ name: 'devices' })}
        onOpenMessages={() => openScreen({ name: 'messages' })}
        onMessagePerson={(link) => openScreen({ name: 'messages', link })}
        onOpenUrl={(url) => openFromScreens(url, undefined, screensRef.current.map((sc) => (sc.name === 'chat' ? { name: 'chat' } : sc)))}
      />

      <Personas
        visible={isOpen('personas')}
        onClose={() => closeScreenNamed('personas')}
        apps={backend.apps}
        onVaultChange={backend.onVaultChange}
        space={spacesApi.activeSpace.rootDriveKey || null}
        spaceName={spacesApi.activeSpace.name}
        onOpenDevices={() => openScreen({ name: 'devices' })}
        onOpenSite={openFromLibrary}
      />

      <NewPersona
        visible={personaStep.visible && !ON_TV}
        onClose={personaStep.finish}
        onMade={(made) => {
          personaStep.finish()
          Alert.alert('Persona made', `“${made}” is who you are when a site asks you to log in. Change it or make more in Personas.`)
        }}
        apps={backend.apps}
        onboarding={{ spaceName: spacesApi.spaces[0]?.name || 'Personal', onSkip: personaStep.finish }}
      />

      <Remote
        visible={isOpen('remote')}
        onClose={() => closeScreenNamed('remote')}
        remote={backend.remote}
        onRemote={backend.onRemote}
        onOpenDevices={() => openScreen({ name: 'devices' })}
      />

      <Devices
        visible={isOpen('devices')}
        tvCode={screens.reduce<string | undefined>((code, sc) => (sc.name === 'devices' ? sc.tv : code), undefined)}
        onClose={() => closeScreenNamed('devices')}
        pair={backend.pair}
        vaultStatus={backend.vaultStatus}
        renameDevice={backend.renameDevice}
        removeDevice={backend.removeDevice}
        apps={backend.apps}
        spaces={spacesApi.spaces}
        onUnlinked={handleUnlinked}
      />

      <SpaceSwitcher
        visible={spacesOpen}
        onClose={() => { setSpacesOpen(false); setOpenedInvite(null) }}
        spaces={spacesApi.spaces}
        activeSpaceId={spacesApi.activeSpaceId}
        vaultKeys={spacesApi.vaultKeys}
        peopleKeys={spacesApi.peopleKeys}
        onSwitch={switchSpace}
        onCreate={onCreateSpace}
        onJoin={onJoinSpace}
        onEdit={spacesApi.editSpace}
        onRemove={onRemoveSpace}
        onReadInvite={readInvite}
        initialInvite={openedInvite}
        onInvite={(sp) => { setSpacesOpen(false); setInviteSpace(sp) }}
        places={spacePlaces}
      />

      <InviteSheet space={inviteSpace} onClose={() => setInviteSpace(null)} backend={backend} />

      <FileExplorer
        visible={!!explorerDrive}
        drive={explorerDrive ?? lastExplorerDrive.current}
        openPath={explorerPath}
        backend={backend}
        onClose={closeExplorer}
        onHistory={(path) => { const d = explorerDrive ?? lastExplorerDrive.current; if (d) openVersions(d, path) }}
      />

      <VersionHistory
        visible={!!versionsOpen}
        drive={versionsOpen?.drive ?? lastVersions.current?.drive ?? null}
        path={versionsOpen ? versionsOpen.path : lastVersions.current?.path}
        apps={backend.apps}
        onClose={() => closeScreenNamed('versions')}
        onOpen={(url) => openFromScreens(url, 'autobase')}
      />
    </SafeAreaView>

    {ON_TV ? (
      <TvMode
        ref={tvRef}
        backend={backend}
        spaces={spacesApi.spaces}
        activeSpace={spacesApi.activeSpace}
        setSpace={switchSpace}
        visible={tvShown}
        onOpen={openOnTv}
        onAddGame={addTvGame}
        onExit={BackHandler.exitApp}
        onPage={onTvPage}
      />
    ) : null}

    {/* Rendered OUTSIDE the SafeAreaView on purpose. AiPanel is a full-screen absolute overlay (not
        a Modal — see its render comment), and an absolutely-positioned child is not inset by its
        parent's padding, so nesting it here made its inset behaviour depend on a detail of the
        parent it could not see. Out here it simply fills the window and owns both insets itself. */}
    <AiPanel
      visible={aiOpen}
      onClose={closeAi}
      chatRequest={aiChatRequest}
      url={active.url}
      title={active.title}
      space={spacesApi.activeSpace.rootDriveKey}
      spaceNs={spacesApi.activeSpace.ns ?? null}
      apps={backend.apps}
      chatsOpen={aiChatsOpen}
      onChatsOpenChange={setAiChatsOpen}
      aiChat={backend.aiChat}
      onPrompt={confirmAiPermission}
      onPreviewDraft={onPreviewDraft}
      onOpenLink={openAiLink}
    />
    <AiPromptSheet prompt={aiPrompt} onAnswer={answerAiPrompt} />
    <PersonaLogin prompt={personaLogin.prompt} onAnswer={personaLogin.answer} onOpenPersonas={() => openScreen({ name: 'personas' })} />
    </>
  )
}

// What the home page shows: pinned shortcuts and recent pages.
interface HomeData {
  pins: SavedSite[]
  history: SavedSite[]
  iconFor: (url: string) => string | undefined
  suggest: (query: string, limit?: number) => SavedSite[]
  onAddPin: (url: string, title: string) => void
  onRemovePin: (url: string) => void
  onRefresh: () => void
  // A Recent row swiped away: forget these visits.
  onForget: (urls: string[]) => void
  // The dashboard under the shortcuts (components/HomeDashboard.tsx).
  dashboard: Omit<HomeDashboardProps, 'onGreeting' | 'onOpenUrl'>
}

function TabPane ({
  tab,
  home,
  onNavigate,
  onWebNav,
  onWebRequest,
  onMessage,
  onClearHistory,
  onOpenLibrary,
  registerWebView,
  onHyperNav,
  onRendererGone,
  onLoadFailed,
  onRetry,
  onReload
}: {
  tab: Tab
  home: HomeData
  onNavigate: (url: string) => void
  onWebNav: (nav: WebViewNavigation) => void
  onWebRequest: (req: ShouldStartLoadRequest) => boolean
  onMessage: (data: string) => void
  onClearHistory: () => void
  onOpenLibrary: () => void
  registerWebView: (ref: WebView | null) => void
  onHyperNav: (hyperUrl: string, canGoBack: boolean, canGoForward: boolean, title?: string, index?: number) => void
  onRendererGone: () => void
  // The page didn't load: the tab shows PageError until the next load starts.
  onLoadFailed: () => void
  onRetry: () => void
  // Load the tab again (a pull down on a drive's folder listing).
  onReload: () => void
}) {
  if (tab.kind === 'home') {
    return (
      <Home
        home={home}
        onNavigate={onNavigate}
        onClearHistory={onClearHistory}
        onOpenLibrary={onOpenLibrary}
      />
    )
  }
  // A restored tab about to load (wakeTab runs right after this render).
  if (tab.deferred) return <View style={{ flex: 1, backgroundColor: PAGE_CANVAS }} />
  if (tab.kind === 'hyper') {
    const render = tab.render ?? { type: 'loading', status: 'Connecting…', peers: 0 }
    return <HyperView render={render} onNavigate={onNavigate} onMessage={onMessage} registerWebView={registerWebView} onHyperNav={onHyperNav} onReload={onReload} />
  }
  return (
    <WebView
      key={tab.reloadToken}
      ref={registerWebView}
      source={{ uri: tab.src || tab.url }}
      // The page's own canvas, not the app's surface: see PAGE_CANVAS.
      style={{ flex: 1, backgroundColor: PAGE_CANVAS }}
      onNavigationStateChange={onWebNav}
      // Every link and redirect is checked here (lib/webLinks.ts), so the whitelist lets all through.
      originWhitelist={['*']}
      onShouldStartLoadWithRequest={onWebRequest}
      userAgent={tab.desktop ? DESKTOP_UA : BROWSER_UA}
      onMessage={(e) => onMessage(e.nativeEvent.data)}
      // Desktop site lays the page out at a computer's width, zoomed out to fit (lib/desktopSite.ts).
      injectedJavaScriptBeforeContentLoaded={CONSOLE_SHIM + WEB_NOMAD_SHIM + (tab.desktop ? DESKTOP_SITE_JS : '')}
      injectedJavaScript={FEED_JS + FAVICON_JS + PAGE_TITLE_JS + THEME_COLOR_JS + PAGE_BG_JS + FULLSCREEN_JS + PULL_REFRESH_JS + SWIPE_NAV_JS + PAGE_FILE_JS}
      // A page's fullscreen (a video's button, element.requestFullscreen()) fills the screen.
      allowsFullscreenVideo
      onRenderProcessGone={onRendererGone}
      // A page that doesn't load gets our own page over the WebView (lib/pageErrors.ts), not
      // react-native-webview's raw "Error loading page / Domain / Error Code" text.
      onError={onLoadFailed}
      renderError={(_domain, code, description) => (
        <PageError url={tab.url} code={code} description={description} onRetry={onRetry} onNavigate={onNavigate} />
      )}
      webviewDebuggingEnabled
      allowsBackForwardNavigationGestures
    />
  )
}

function Home ({
  home,
  onNavigate,
  onClearHistory,
  onOpenLibrary
}: {
  home: HomeData
  onNavigate: (url: string) => void
  onClearHistory: () => void
  onOpenLibrary: () => void
}) {
  const t = useTheme()
  const s = useMemo(() => makeStyles(t), [t])
  const { pins, history, iconFor, suggest, onAddPin, onRemovePin, onRefresh, onForget, dashboard } = home
  // Pages from one site back to back show as one row, the newest (lib/recents.ts).
  const recents = useMemo(() => collapseRecents(history).slice(0, 30), [history])
  // Once the dashboard has loaded (the phone is linked), a greeting stands in for the how-to line.
  const [greeting, setGreeting] = useState<string | null>(null)
  const today = new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })
  // Pins can change on another device, so pick up the latest whenever home opens.
  useEffect(() => { onRefresh() }, [onRefresh])
  // Pull down to pick them up now, with the dashboard.
  const dashReload = useRef<(() => Promise<void>) | null>(null)
  const refreshControl = useRefreshControl(async () => { onRefresh(); await dashReload.current?.() })
  return (
    <ScrollView style={s.home} contentContainerStyle={s.homeContent} refreshControl={refreshControl}>
      <View style={s.brandRow}>
        <Image source={require('../assets/images/nomad-logo.png')} style={s.brandMark} />
        <View style={{ flex: 1 }}>
          <Text style={s.logo}>Nomad</Text>
          <Text style={s.tagline}>Peer-to-peer browser</Text>
        </View>
        <Pressable style={s.libBtn} onPress={onOpenLibrary} android_ripple={{ color: t.ripple }} accessibilityRole='button'>
          <Text style={s.libBtnText}>My Library</Text>
        </Pressable>
      </View>
      {greeting
        ? <Text style={s.greeting}>{greeting}<Text style={s.greetingDate}> · {today}</Text></Text>
        : <Text style={s.hint}>Enter a web address, a search, or a hyper:// drive key. Open My Library to manage drives, bookmarks, and history.</Text>}

      <Shortcuts
        pins={pins}
        iconFor={iconFor}
        suggest={suggest}
        onOpen={onNavigate}
        onAdd={onAddPin}
        onRemove={onRemovePin}
      />

      <HomeDashboard {...dashboard} onGreeting={setGreeting} onOpenUrl={onNavigate} reloadRef={dashReload} />

      <ListSection title='Recent' style={s.section} action={history.length ? { label: 'Clear', onPress: onClearHistory } : undefined}>
        {history.length === 0 ? (
          <ListEmpty text='Pages you visit appear here.' />
        ) : (
          // A row swiped away forgets the pages it stands for (its run from one site, lib/recents.ts).
          recents.map((h, i) => {
            const forget = () => onForget(recentRun(history, h).map((r) => r.url))
            return (
              <SwipeToDelete key={h.url + h.ts} onDelete={forget}>
                <ListRow
                  title={h.title}
                  subtitle={h.url}
                  divider={i > 0}
                  left={<SiteIcon url={h.url} title={h.title} uri={iconFor(h.url)} size={24} />}
                  onPress={() => onNavigate(h.url)}
                  accessibilityActions={[{ name: 'delete', label: 'Remove from recent' }]}
                  onAccessibilityAction={(e) => { if (e.nativeEvent.actionName === 'delete') forget() }}
                />
              </SwipeToDelete>
            )
          })
        )}
      </ListSection>
    </ScrollView>
  )
}

function makeStyles (t: Theme) {
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: t.bg },
    content: { flex: 1, position: 'relative', overflow: 'hidden', backgroundColor: t.bg },
    pane: { ...StyleSheet.absoluteFillObject },
    // A page kept loaded behind the one on screen: its full size (so the page never relays out to
    // nothing and loses its place), just past the content area's right edge, which clips it.
    paneHidden: { position: 'absolute', top: 0, bottom: 0, width: '100%', left: '100%', opacity: 0 },
    home: { flex: 1, backgroundColor: t.bg },
    homeContent: { padding: 20, paddingBottom: 40 },
    brandRow: { flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 8 },
    brandMark: { width: 46, height: 46, borderRadius: radius.pill },
    libBtn: { backgroundColor: t.trustBg, borderRadius: radius.pill, paddingHorizontal: 16, minHeight: 40, justifyContent: 'center', overflow: 'hidden' },
    libBtnText: { color: t.trustText, fontSize: 13, fontWeight: '600' },
    logo: { fontSize: 22, fontWeight: '700', color: t.text },
    tagline: { color: t.textDim, fontSize: 14, marginTop: 1 },
    hint: { color: t.textMuted, fontSize: 13, marginTop: 18, lineHeight: 19 },
    greeting: { color: t.text, fontSize: 17, fontWeight: '600', marginTop: 18 },
    greetingDate: { color: t.textMuted, fontSize: 14, fontWeight: '400' },
    section: { marginTop: 22 }
  })
}
