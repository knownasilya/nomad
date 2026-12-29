import { app, BrowserView, nativeTheme, type WebContents, type WebPreferences } from 'electron';
import type { Tab } from './manager';
import errorPage from '../../lib/error-page';
import path from 'path';
import { promises as fs } from 'fs';
import { EventEmitter } from 'events';
import { parseDriveUrl, stripUrlHash, isHyperOrPearUrl } from '../../../lib/urls';
import { toNiceUrl } from '../../../lib/strings';
import { throttle, pick } from '../../../lib/async';
import * as zoom from './zoom';
import * as names from '../../hyper/names';
import * as autoNames from '../../hyper/auto-names';
import * as modals from '../subwindows/modals';
import * as overlay from '../subwindows/overlay';
import * as windowMenu from '../window-menu';
import {
  getResourceContentType,
  addCertOnceException,
  removeCertOnceException,
  isCertPersistentException,
  addCertPersistentException,
} from '../../browser';
import * as settingsDb from '../../dbs/settings';
import { DRIVE_KEY_REGEX } from '../../../lib/strings';
import * as sitedataDb from '../../dbs/sitedata';
import * as historyDb from '../../dbs/history';
import * as folderSyncDb from '../../dbs/folder-sync';
import * as filesystem from '../../filesystem/index';
import { registerForPartition } from '../../protocols/index';
import { watchSession as watchDownloads, stopFor as downloadStopFor } from '../downloads';
import * as bookmarks from '../../filesystem/bookmarks';
import hyper from '../../hyper/index';
import * as drafts from '../../hyper/drafts';
import * as mods from '../mods';
import * as pageAccess from '../page-access';
import * as personas from '../personas';
import { acceptUrlFor } from '../../hyper/invites';
import { parseInviteUrl } from '../../../../shared/drive-invites.mjs';
import fsAPI from '../../web-apis/bg/fs';
import { savedTitle, isPageOwnTitle } from './saved-title';
import { isCrash, mayReload } from '../../../lib/window-recovery';

const ERR_ABORTED = -3;
const ERR_CONNECTION_REFUSED = -102;
const ERR_INSECURE_RESPONSE = -501;
const TLS_ERROR_CODES = Object.values({
  ERR_NO_SSL_VERSIONS_ENABLED: -112,
  ERR_SSL_VERSION_OR_CIPHER_MISMATCH: -113,
  ERR_SSL_RENEGOTIATION_REQUESTED: -114,
  ERR_PROXY_AUTH_UNSUPPORTED: -115,
  ERR_CERT_ERROR_IN_SSL_RENEGOTIATION: -116,
  ERR_BAD_SSL_CLIENT_AUTH_CERT: -117,
  ERR_SSL_NO_RENEGOTIATION: -123,
  ERR_SSL_WEAK_SERVER_EPHEMERAL_DH_KEY: -129,
  ERR_PROXY_CERTIFICATE_INVALID: -136,
  ERR_SSL_HANDSHAKE_NOT_COMPLETED: -148,
  ERR_SSL_BAD_PEER_PUBLIC_KEY: -149,
  ERR_SSL_PINNED_KEY_NOT_IN_CERT_CHAIN: -150,
  ERR_CLIENT_AUTH_CERT_TYPE_UNSUPPORTED: -151,
  ERR_SSL_DECRYPT_ERROR_ALERT: -153,
  ERR_SSL_SERVER_CERT_CHANGED: -156,
  ERR_SSL_UNRECOGNIZED_NAME_ALERT: -159,
  ERR_SSL_SERVER_CERT_BAD_FORMAT: -167,
  ERR_CT_STH_PARSING_FAILED: -168,
  ERR_CT_STH_INCOMPLETE: -169,
  ERR_CT_CONSISTENCY_PROOF_PARSING_FAILED: -171,
  ERR_SSL_OBSOLETE_CIPHER: -172,
  ERR_SSL_VERSION_INTERFERENCE: -175,
  ERR_EARLY_DATA_REJECTED: -178,
  ERR_WRONG_VERSION_ON_EARLY_DATA: -179,
  ERR_TLS13_DOWNGRADE_DETECTED: -180,
});
const IS_CODE_INSECURE_RESPONSE = (x) =>
  x === ERR_CONNECTION_REFUSED ||
  x === ERR_INSECURE_RESPONSE ||
  (x <= -200 && x > -300) ||
  TLS_ERROR_CODES.includes(x);

const TRIGGER_LIVE_RELOAD_DEBOUNCE = 500; // throttle live-reload triggers by this amount
const STATUS_BAR_HEIGHT = 22;

// the variables which are automatically sent to the shell-window for rendering
const STATE_VARS = [
  'id',
  'url',
  'title',
  'siteTitle',
  'siteSubtitle',
  // Names (ADR-0018): the user's own name for the shown drive or app, shown with a tag in the location bar
  'siteName',
  'siteIcon',
  'siteTrust',
  'driveDomain',
  'driveIdent',
  'writable',
  'folderSyncPath',
  'peers',
  'favicons',
  'zoom',
  'loadError',
  // 'isActive', tab sends this
  // 'isPinned', tab sends this
  'isBookmarked',
  'isLoading',
  // a restored tab that hasn't loaded yet (it loads when first shown): the tab strip shows the
  // site's saved favicon for it
  'isDeferred',
  // a restored tab's first load at startup: the tab strip shows no spinner for it
  'isQuietLoading',
  'isReceivingAssets',
  'canGoBack',
  'canGoForward',
  'isAudioMuted',
  'isCurrentlyAudible',
  'isInpageFindActive',
  'currentInpageFindString',
  'currentInpageFindResults',
  'donateLinkHref',
  'isLiveReloading',
  // Draft Mode (ADR-0012): whether the shown Drive has a Draft, and whether this tab is previewing it
  'hasDraft',
  'draftPreviewing',
  // An invite link to edit the shown Drive (shared/drive-invites.mjs) this Device can't write yet
  'driveInvite',
  // Mods (ADR-0023): { count, on } for the page's site, or null where Mods can't apply
  'mods',
  // What used this page (ui/page-access.ts): { now, recent } callers, or null when none did
  'pageAccess',
  // Personas (ADR-0031): { label, title, thumbUrl } when the page's site holds a Session, else null
  'session',
];

// globals
// =

var _hasSeenCommentsTip = undefined;

// classes
// =

/** One page in a tab: its BrowserView and what the shell shows about it. */
export class Pane extends EventEmitter {
  declare tab: Tab;
  declare browserView: BrowserView;

  // webview state
  /** URL being loaded, if any. */
  declare loadingURL: string | null;
  /** { url } a restored pane loads when first shown, if it hasn't yet. */
  declare deferred: { url: string } | null;
  /** The page's process died (crashed, out of memory, killed); it reloads when next shown. */
  declare crashed: boolean;
  /** When the page was last reloaded after a crash (window-recovery.ts mayReload). */
  declare crashReloads: number[];
  /**
   * The title the page had last time (saved session or history), shown until the page gives its
   * own or finishes loading (saved-title.ts).
   */
  declare pendingTitle: string;
  /** The history lookup for pendingTitle in flight, if any (lookUpTitle). */
  declare titleLookup: { url: string } | null;
  declare isLoading: boolean;
  /** What the page's Stop button stood for when it last said so (downloads.ts refreshStopButtons). */
  declare downloadStopKey: string;
  /** A load the user didn't start (session restore). */
  declare isQuietLoading: boolean;
  /** The webview has started receiving assets in the current load cycle. */
  declare isReceivingAssets: boolean;
  declare favicons: string[] | null;
  declare zoom: number;
  /** The page's error state, if any. */
  declare loadError: any;
  /** The frameRoutingId of the main frame. */
  declare mainFrameId: number | undefined;
  /** frameRoutingId -> url */
  declare frameUrls: Record<number, string>;

  // browser state
  /** The active pane in its tab. */
  declare isActive: boolean;
  /** The status-bar value. */
  declare currentStatus: string | false;
  declare liveReloadEvents: any;
  declare isInpageFindActive: boolean;
  declare currentInpageFindString: string | undefined;
  declare currentInpageFindResults: any;
  /** Injected CSS id that fades out the page content. */
  declare fadeoutCssId: string | undefined;
  /** The pane this one is attached to. */
  declare attachedPane: Pane | undefined;
  /** The app asked for attached panes. */
  declare wantsAttachedPane: boolean;
  declare attachedPaneEvents: EventEmitter;
  declare onAttachedPaneNavigated: (e: unknown, url: string) => void;

  // helper state
  declare folderSyncPath: string | undefined;
  /** How many peers the site has. */
  declare peers: number;
  declare isBookmarked: boolean;
  /** The shown Drive has a Draft on this Device (ADR-0012). */
  declare hasDraft: boolean;
  /** The URL is an invite link to edit a Drive this Device can't write. */
  declare driveInvite: any;
  /** Metadata about the site when it is a hyper:// drive. */
  declare driveInfo: any;
  /** The donate site's URL, from index.json. */
  declare donateLinkHref: string | null;
  /** The last navigation timed out on a hyper:// drive. */
  declare wasDriveTimeout: boolean;
  /** What this pane's page was made with, for a page it opens with window.open() (onWindowOpen). */
  declare webPrefs: WebPreferences;
  /** Kept by pane-layout. */
  declare layoutHeight: number | undefined;
  /** The page has an element in fullscreen (element.requestFullscreen()): the pane fills the window. */
  declare isPageFullscreen: boolean;
  /** Waits for the page to leave fullscreen, while exitPageFullscreen asks it to. */
  declare leavingFullscreen: Promise<void> | null;

  /**
   * `opened` is a page's own new webContents when another page's window.open() becomes this tab
   * (onWindowOpen): the pane shows it as it is, so its window.opener and the page Chromium is
   * loading in it stay, instead of loading the URL again in a fresh one.
   */
  constructor(tab: Tab, { opened }: { opened?: WebContents } = {}) {
    super();
    this.tab = tab;
    const webPrefs: WebPreferences = {
      preload: path.join(__dirname, 'fg', 'webview-preload', 'index.build.js'),
      nodeIntegrationInSubFrames: true,
      contextIsolation: true,
      webviewTag: false,
      sandbox: true,
      defaultEncoding: 'utf-8',
      nodeIntegration: false,
      scrollBounce: true,
      navigateOnDragDrop: true,
      safeDialogs: true,
    };
    // Only set partition for non-default sessions — leaving it unset keeps the
    // default session (with its protocol handlers and adblocker) intact.
    if (tab.partition) {
      // Register nomad://, asset://, hyper:// on this partition's session
      // BEFORE the view is created and starts loading. Otherwise the tab's
      // assets (e.g. nomad://assets/font-awesome.css) can race the startup
      // partition registration and fail with ERR_UNKNOWN_URL_SCHEME, dropping
      // the page to chrome-error. registerForPartition is idempotent.
      registerForPartition(tab.partition);
      webPrefs.partition = tab.partition;
    }
    this.webPrefs = webPrefs;
    // BrowserView is Electron's wrapper over WebContentsView, which takes `webContents` to adopt.
    this.browserView = new BrowserView({
      webPreferences: webPrefs,
      ...(opened ? { webContents: opened } : {}),
    } as Electron.BrowserViewConstructorOptions);
    // Each Space is its own session; its downloads go through Nomad's too (Downloads page, Save As).
    watchDownloads(this.browserView.webContents.session);
    this.browserView.setBackgroundColor('#fff');

    // webview state
    this.loadingURL = null; // URL being loaded, if any
    this.deferred = null; // { url } a restored pane loads when first shown, if it hasn't yet
    this.crashed = false; // the page's process died; it reloads when next shown
    this.crashReloads = [];
    this.pendingTitle = ''; // the page's last known title, until it loads (saved-title.ts)
    this.titleLookup = null;
    this.isLoading = false; // is the pane loading?
    this.isQuietLoading = false; // is this load one the user didn't start (session restore)?
    this.isReceivingAssets = false; // has the webview started receiving assets in the current load-cycle?
    this.favicons = null; // array of favicon URLs
    this.zoom = 0; // what's the current zoom level?
    this.loadError = null; // page error state, if any
    this.mainFrameId = undefined; // the frameRoutingId of the main frame
    this.frameUrls = {}; // map of frameRoutingId -> string (url)

    // browser state
    this.isActive = false; // is this the active pane in the tab?
    this.currentStatus = false; // the status-bar value
    this.liveReloadEvents = null; // live-reload event stream
    this.isInpageFindActive = false; // is the inpage-finder UI active?
    this.currentInpageFindString = undefined; // what's the current inpage-finder query string?
    this.currentInpageFindResults = undefined; // what's the current inpage-finder query results?
    this.fadeoutCssId = undefined; // injected CSS id to fade out the page content
    this.attachedPane = undefined; // pane which this pane is currently attached to
    this.wantsAttachedPane = false; // has the app asked for attached panes?
    this.attachedPaneEvents = new EventEmitter(); // emitter for events specifically realted to the attached pane
    this.onAttachedPaneNavigated = (e, url) =>
      this.attachedPaneEvents.emit('pane-navigated', { detail: { url } });

    // helper state
    this.folderSyncPath = undefined; // current folder sync path
    this.peers = 0; // how many peers does the site have?
    this.isBookmarked = false; // is the active page bookmarked?
    this.hasDraft = false; // does the shown Drive have a Draft on this Device? (ADR-0012)
    this.driveInvite = false; // is the URL an invite link to edit a Drive this Device can't write?
    this.driveInfo = null; // metadata about the site if viewing a hyperdrive
    this.donateLinkHref = null; // the URL of the donate site, if set by the index.json
    this.wasDriveTimeout = false; // did the last navigation result in a timed-out hyperdrive?
    this.layoutHeight = undefined; // used by pane-layout to track height
    this.isPageFullscreen = false;
    this.leavingFullscreen = null;

    // wire up events
    this.webContents.on('will-navigate', this.onWillNavigate.bind(this));
    this.webContents.on('console-message', this.onConsoleMessage.bind(this));
    this.webContents.on('did-start-loading', this.onDidStartLoading.bind(this));
    this.webContents.on('did-start-navigation', this.onDidStartNavigation.bind(this));
    this.webContents.on('did-navigate', this.onDidNavigate.bind(this));
    this.webContents.on('did-navigate-in-page', this.onDidNavigateInPage.bind(this));
    this.webContents.on('did-stop-loading', this.onDidStopLoading.bind(this));
    this.webContents.on('dom-ready', this.onDomReady.bind(this));
    this.webContents.on('did-fail-load', this.onDidFailLoad.bind(this));
    this.webContents.on('render-process-gone', this.onRenderProcessGone.bind(this));
    this.webContents.on('update-target-url', this.onUpdateTargetUrl.bind(this));
    this.webContents.on('page-title-updated', this.onPageTitleUpdated.bind(this)); // NOTE page-title-updated isn't documented on webContents but it is supported
    this.webContents.on('page-favicon-updated', this.onPageFaviconUpdated.bind(this));
    this.webContents.setWindowOpenHandler(this.onWindowOpen.bind(this));
    // sound starting or stopping: the tab shows a speaker while it plays (tabs.js, sidebar.js)
    this.webContents.on('audio-state-changed', this.onAudioStateChanged.bind(this));
    this.webContents.on('found-in-page', this.onFoundInPage.bind(this));
    this.webContents.on('zoom-changed', this.onZoomChanged.bind(this));
    // A page's element.requestFullscreen(): Electron makes the window fullscreen, and the tab
    // gives this pane the whole window (Tab.resize). Esc leaves through Electron's own handling.
    this.webContents.on('enter-html-full-screen', () => this.onPageFullscreen(true));
    this.webContents.on('leave-html-full-screen', () => this.onPageFullscreen(false));
  }

  get id() {
    return this.webContents.id;
  }

  get webContents() {
    return this.browserView.webContents;
  }

  // Is the Drive shown in this tab currently being previewed as a Draft (ADR-0012)? Keyed by Drive
  // key — the same flag the hyper:// serve path checks.
  get draftPreviewing() {
    try {
      return drafts.isPreview(this.driveInfo?.key);
    } catch {
      return false;
    }
  }

  // The site's Mods (ADR-0023), for the location bar's Mods button.
  get mods() {
    try {
      return mods.stateFor(this.url);
    } catch {
      return null;
    }
  }

  // The AI chats, Jobs and programs that used this page (ui/page-access.ts), for the site button.
  get pageAccess() {
    try {
      return pageAccess.stateFor(this.webContents);
    } catch {
      return null;
    }
  }

  // The site's Session in this tab's Space (ADR-0031), for the location bar's Persona icon.
  get session() {
    try {
      const s = personas.siteSession(this.url, this.tab?.spaceId);
      if (!s || !s.persona) return null;
      return { label: s.persona.label, title: s.persona.title, thumbUrl: s.persona.thumbUrl };
    } catch {
      return null;
    }
  }

  get browserWindow() {
    return this.tab && this.tab.browserWindow;
  }

  // A tab restored at startup (or otherwise made in the background) waits to load until it is first
  // shown (`defer`, `show`), the way Arc and Chrome restore a session: until then its address and
  // title are the saved ones.
  get url() {
    return this.webContents.getURL() || this.deferred?.url || '';
  }

  get isDeferred() {
    return Boolean(this.deferred);
  }

  get origin() {
    return toOrigin(this.url);
  }

  get title() {
    if (this.deferred || this.pendingTitle) return this.pendingTitle;
    var title = this.webContents.getTitle();
    if ((!title || toOrigin(title) === this.origin) && this.driveInfo?.title) {
      // fallback to the index.json title field if the page doesnt provide a title
      title = this.driveInfo.title;
    }
    return title;
  }

  get siteTitle() {
    try {
      var urlp = new URL(this.loadingURL || this.url);
      var hostname = urlp.hostname;
      if (DRIVE_KEY_REGEX.test(hostname)) {
        hostname = hostname.replace(DRIVE_KEY_REGEX, (v) => `${v.slice(0, 6)}..${v.slice(-2)}`);
      }
      if (hostname.includes('+')) {
        hostname = hostname.replace(/\+[\d]+/, '');
      }
      if (this.driveInfo) {
        if (this.driveInfo.ident?.system) {
          return 'My Private Drive';
        }
      }
      if (urlp.protocol === 'nomad:') {
        if (urlp.hostname === 'diff') return 'Nomad Diff/Merge Tool';
        if (urlp.hostname === 'explorer') return 'Nomad Files Explorer';
        if (urlp.hostname === 'history') return 'Nomad History';
        if (urlp.hostname === 'library') return 'Nomad Library';
        if (urlp.hostname === 'settings') return 'Nomad Settings';
        if (urlp.hostname === 'webterm') return 'Nomad Webterm';
        return 'Nomad';
      }
      return hostname + (urlp.port ? `:${urlp.port}` : '');
    } catch (e) {
      return '';
    }
  }

  get siteSubtitle() {
    if (this.driveInfo) {
      var origin = this.origin;
      var version = /\+([\d]+)/.exec(origin) ? `v${/\+([\d]+)/.exec(origin)[1]}` : '';
      var forkLabel =
        filesystem.listDrives().find((d) => d.key === this.driveInfo.key)?.forkOf?.label ?? '';
      return [forkLabel, version].filter(Boolean).join(' ');
    }
    return '';
  }

  // This tab's Space, by its Root Drive key: its names work here too (ADR-0029).
  get spaceKey() {
    return names.spaceKeyForId(this.tab?.spaceId || 1);
  }

  // The name the user gave this hyper:// drive or app folder (hyper/names.ts), or '' when there is
  // none or the AI gave it and the user hasn't kept it.
  get siteName() {
    try {
      return names.approvedFor(this.loadingURL || this.url, this.spaceKey)?.name || '';
    } catch {
      return '';
    }
  }

  get siteIcon() {
    if (this.driveInfo) {
      if (this.driveInfo.ident?.profile) {
        return 'fas fa-user-circle';
      }
      if (this.driveInfo.ident?.system) {
        return 'fas fa-lock';
      }
    }
    var url = this.loadingURL || this.url;
    if (url.startsWith('https:') && !(this.loadError && this.loadError.isInsecureResponse)) {
      return 'fas fa-check-circle';
    }
    if (url.startsWith('nomad:')) {
      return 'nomad-logo';
    }
    return undefined; // no icon
  }

  get siteTrust() {
    try {
      var urlp = new URL(this.loadingURL || this.url);
      if (this.loadError && this.loadError.isInsecureResponse) {
        return 'untrusted';
      }
      if (['https:', 'nomad:'].includes(urlp.protocol)) {
        return 'trusted';
      }
      if (urlp.protocol === 'http:') {
        return 'untrusted';
      }
      if (urlp.protocol === 'hyper:' && this.driveInfo) {
        if (this.driveInfo.ident?.internal) {
          return 'trusted';
        }
      }
    } catch (e) {}
    return 'notrust';
  }

  get driveDomain() {
    return this.driveInfo?.domain ?? '';
  }

  get driveIdent() {
    if (this.driveInfo?.ident?.system) return 'system';
    if (this.driveInfo?.ident?.profile) return 'profile';
    return '';
  }

  get writable() {
    return this.driveInfo?.writable ?? false;
  }

  get canGoBack() {
    return this.webContents.navigationHistory.canGoBack();
  }

  get canGoForward() {
    return this.webContents.navigationHistory.canGoForward();
  }

  get isAudioMuted() {
    return this.webContents.isAudioMuted();
  }

  get isCurrentlyAudible() {
    return this.webContents.isCurrentlyAudible();
  }

  get isLiveReloading() {
    return !!this.liveReloadEvents;
  }

  get state() {
    var state = pick(this, STATE_VARS);
    if (this.loadingURL) state.url = this.loadingURL;
    // { ids, title } while a download this page's Stop button ends is running (lib/download-stop.ts)
    state.downloadStop = this.webContents ? downloadStopFor(this.webContents, this.url) : null;
    return state;
  }

  getIPCSenderInfo(event) {
    if (event.sender === this.webContents) {
      return {
        url: this.frameUrls[event.frameId],
        isMainFrame: event.frameId === this.mainFrameId,
      };
    }
  }

  setTab(tab) {
    this.tab = tab;
    if (this.tab !== tab) {
      this.setAttachedPane(undefined);
    }
  }

  // management
  // =

  loadURL(url, opts = undefined) {
    // `quiet` is for loads the user didn't start, like restoring the last session: the tab strip
    // leaves out the spinner until the load ends. Any later loadURL or reload shows it again.
    // `title` is the page's title from last time (a reopened tab), shown until the page has its own.
    const { quiet, title, ...loadOpts } = opts || {};
    if (this.deferred) {
      // waking a restored pane: it keeps the title it was restored with (or is looking up)
      this.deferred = null;
    } else {
      // A new tab on a page the user has been to looks like that page while it loads.
      const isFresh = !this.webContents.getURL();
      this.pendingTitle = savedTitle(title, url);
      this.titleLookup = null;
      if (!this.pendingTitle && isFresh) this.lookUpTitle(url);
    }
    this.isQuietLoading = Boolean(quiet);
    // hyper://<name>/ is a shortcut to what the user named (hyper/names.ts): the tab goes to the
    // real address, so the drive keeps one origin and no page can resolve a name for itself.
    // An invite link (ADR-0040 §4) opens the page that reads it, not the page about it on nomad.pages.dev.
    const invite = acceptUrlFor(url);
    this.webContents.loadURL(
      invite || names.resolveUrl(url, this.spaceKey) || url,
      opts ? loadOpts : undefined
    );
  }

  // The title `url` had the last time it was open, from history, for a pane still waiting for it.
  lookUpTitle(url) {
    if (!url || /^(nomad|about|data|blob|javascript):/.test(url)) return;
    const lookup = (this.titleLookup = { url });
    historyDb
      .getTitle(0, url)
      .then((title) => {
        // Only if the pane is still waiting for this page and nothing gave it a title meanwhile.
        if (this.titleLookup !== lookup || this.pendingTitle) return;
        this.titleLookup = null;
        const t = savedTitle(title, url);
        if (!t || !this.webContents || this.webContents.isDestroyed()) return;
        this.pendingTitle = t;
        this.emitUpdateState();
      })
      .catch(() => {});
  }

  reload() {
    if (this.deferred) return this.wake();
    this.crashed = false;
    this.isQuietLoading = false;
    this.webContents.reload();
  }

  // Keep `url` to load when the pane is first shown, with the title it had when it was saved (or,
  // if the session didn't keep one, the title history has for it). The tab shows that title until
  // the page, once loaded, gives its own.
  defer(url, title = '') {
    this.deferred = { url };
    this.pendingTitle = savedTitle(title, url);
    if (!this.pendingTitle) this.lookUpTitle(url);
  }

  // Load a deferred pane now. It's being shown, so its load gets the usual spinner.
  wake() {
    if (!this.deferred) return;
    const { url } = this.deferred;
    this.loadURL(url);
  }

  // `fill`: the bounds are the whole window (page fullscreen), with no status bar under the page.
  setBounds(bounds, { fill = false } = {}) {
    this.browserView.setBounds({
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: fill ? bounds.height : bounds.height - STATUS_BAR_HEIGHT,
    });
  }

  onPageFullscreen(on: boolean) {
    if (this.isPageFullscreen === on) return;
    this.isPageFullscreen = on;
    this.tab?.onPaneFullscreen(this, on);
  }

  // Take the page out of fullscreen, the way Esc does. It must happen while the view is still in
  // its window: Electron only restores the window from a view it owns, and a page asked to leave
  // fullscreen once its view is gone never hears back. Resolves when it has left (or after 1 s),
  // on a later turn: Electron still uses the view's window after it emits leave-html-full-screen,
  // and taking the view out of the window inside that event crashes it.
  exitPageFullscreen(): Promise<void> {
    if (!this.isPageFullscreen || this.webContents.isDestroyed()) return Promise.resolve();
    if (this.leavingFullscreen) return this.leavingFullscreen;
    this.leavingFullscreen = new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.webContents.removeListener('leave-html-full-screen', left);
        this.leavingFullscreen = null;
        resolve();
      };
      const left = () => setTimeout(done, 0);
      const timer = setTimeout(done, 1000);
      this.webContents.once('leave-html-full-screen', left);
      // the preload keeps the real exit function, so the page can't swap it for a no-op
      this.webContents.send('exit-full-screen-hackfix');
    });
    return this.leavingFullscreen;
  }

  show({ noFocus } = { noFocus: false }) {
    if (this.tab.isHidden) return;
    this.browserWindow.addBrowserView(this.browserView);
    this.wake();
    if (this.crashed) this.reviveCrashed();
    if (!noFocus) this.webContents.focus();
    this.emit('showed');
  }

  focus() {
    if (this.tab.isHidden) return;
    this.webContents.focus();
  }

  hide() {
    if (!this.browserWindow) return;
    if (this.isPageFullscreen) {
      // Switching away from a fullscreen page ends its fullscreen, as in other browsers. The view
      // leaves the window once the page has left fullscreen (see exitPageFullscreen).
      const win = this.browserWindow;
      this.exitPageFullscreen().then(() => {
        if (!this.isShown()) win.removeBrowserView(this.browserView);
      });
      return;
    }
    this.browserWindow.removeBrowserView(this.browserView);
  }

  // Is the pane's view meant to be in its window now (its tab showing)?
  isShown() {
    const tab = this.tab;
    return Boolean(tab && tab.isActive && !tab.isHidden && !tab.dropPreview && tab.panes.includes(this));
  }

  // The page's process died. Its address, title and history stay, so the tab and the saved
  // session keep it; the page loads again when it is shown (now, if it is showing), unless it keeps
  // crashing, and then it waits for the user's reload.
  onRenderProcessGone(e, details: Electron.RenderProcessGoneDetails) {
    if (this.webContents.isDestroyed() || !isCrash(details.reason)) return;
    console.warn(`[tabs] page crashed (${details.reason}): ${this.url}`);
    this.crashed = true;
    this.isLoading = false;
    // A moment later: a reload asked for inside this event, while other processes are going down
    // with it (the GPU process, the window's own), can be lost.
    setTimeout(() => {
      if (this.isShown()) this.reviveCrashed();
    }, 250);
    try {
      this.emitUpdateState();
    } catch {
      // the window's own page may have died too; it gets the whole state when it reloads
    }
  }

  reviveCrashed() {
    if (!this.crashed || this.webContents.isDestroyed()) return;
    if (!this.webContents.isCrashed()) {
      this.crashed = false; // it came back some other way (the user reloaded it)
      return;
    }
    const { allow, recent } = mayReload(this.crashReloads, Date.now());
    this.crashReloads = recent;
    if (!allow) return;
    this.crashed = false;
    this.isQuietLoading = false;
    // the page's back/forward history is still there, and a reload starts a new process
    this.webContents.reload();
  }

  destroy() {
    if (this.url && !this.url.startsWith('nomad://')) {
      // a tab that never loaded (restored, waiting to be shown) may have no title
      historyDb.addTabClose(0, { url: this.url, title: this.title || this.url }).catch((err) => {
        console.warn('[tabs] could not record the closed tab', err?.message || err);
      });
    }
    this.stopLiveReloading();
    // A page closed while fullscreen takes the window out of fullscreen first (exitPageFullscreen).
    const leaving = this.isPageFullscreen ? this.exitPageFullscreen() : null;
    const finish = () => {
      if (this.browserWindow && !this.browserWindow.isDestroyed()) {
        this.browserWindow.removeBrowserView(this.browserView);
      }
      // destroy() is Electron's own but not in its typings (close() runs the page's unload).
      if (!this.browserView.webContents.isDestroyed()) this.browserView.webContents.destroy();
    };
    if (leaving) leaving.then(finish);
    else finish();
    this.emit('destroyed');
  }

  awaitActive() {
    return new Promise<void>((resolve, reject) => {
      const showed = () => {
        this.removeListener('showed', showed);
        this.removeListener('destroyed', destroyed);
        resolve();
      };
      const destroyed = () => {
        this.removeListener('showed', showed);
        this.removeListener('destroyed', destroyed);
        reject();
      };
      this.on('showed', showed);
      this.on('destroyed', destroyed);
    });
  }

  async fadeout() {
    if (this.fadeoutCssId) return;
    this.fadeoutCssId = await this.webContents.insertCSS(`body { opacity: 0.5 }`);
  }

  async fadein() {
    if (!this.fadeoutCssId) return;
    await this.webContents.removeInsertedCSS(this.fadeoutCssId);
    this.fadeoutCssId = undefined;
  }

  async updateHistory() {
    var url = this.url;
    var title = this.title;
    if (url && !url.startsWith('nomad://')) {
      const driveTitle = this.driveInfo?.title || '';
      const webContents = this.webContents;
      historyDb
        .addVisit(0, { url, title, spaceId: this.tab.spaceId || 1 })
        // A site visited often gets a name from the AI (hyper/auto-names.js).
        .then(() => autoNames.onVisit({ url, title, driveTitle, webContents }))
        .catch(() => {});
    }
  }

  toggleMuted() {
    this.setAudioMuted(!this.isAudioMuted);
  }

  setAudioMuted(muted) {
    this.webContents.setAudioMuted(Boolean(muted));
  }

  async captureScreenshot() {
    try {
      // wait a sec to allow loading to finish
      var url = this.url;
      await new Promise((r) => setTimeout(r, 2e3));

      // capture the page
      var image = await this.browserView.webContents.capturePage();
      var bounds = image.getSize();
      if (bounds.width === 0 || bounds.height === 0) return;
      if (bounds.width <= bounds.height) return; // only save if it's a useful image
      await sitedataDb.set(url, 'screenshot', image.toDataURL(), {
        dontExtractOrigin: true,
        normalizeUrl: true,
      });
    } catch (e) {
      // ignore, can happen if the pane was closed during wait
      console.log('Failed to capture page screenshot', e);
    }
  }

  // inpage finder
  // =

  showInpageFind() {
    if (this.tab.isHidden) return;
    if (this.isInpageFindActive) {
      // go to next result on repeat "show" commands
      this.moveInpageFind(1);
    } else {
      this.isInpageFindActive = true;
      this.currentInpageFindResults = { activeMatchOrdinal: 0, matches: 0 };
      this.emitUpdateState();
    }
    this.browserWindow.webContents.focus();
  }

  hideInpageFind() {
    this.webContents.stopFindInPage('clearSelection');
    this.isInpageFindActive = false;
    this.currentInpageFindString = undefined;
    this.currentInpageFindResults = undefined;
    this.emitUpdateState();
  }

  setInpageFindString(str, dir) {
    this.currentInpageFindString = str;
    this.webContents.findInPage(this.currentInpageFindString, {
      findNext: true,
      forward: dir !== -1,
    });
  }

  moveInpageFind(dir) {
    if (!this.currentInpageFindString) return;
    this.webContents.findInPage(this.currentInpageFindString, {
      findNext: false,
      forward: dir !== -1,
    });
  }

  // live reloading
  // =

  async toggleLiveReloading(enable) {
    if (typeof enable === 'undefined') {
      enable = !this.liveReloadEvents;
    }
    if (this.liveReloadEvents) {
      this.liveReloadEvents.destroy();
      this.liveReloadEvents = false;
    } else if (this.driveInfo) {
      let drive = hyper.drives.getDrive(this.driveInfo.key);
      if (!drive) return;

      let { version } = parseDriveUrl(this.url);
      let { checkoutFS } = await hyper.drives.getDriveCheckout(drive, version);
      const reload = throttle(() => {
        this.browserView.webContents.reload();
      }, TRIGGER_LIVE_RELOAD_DEBOUNCE);
      // Drive watch in v11 returns an AsyncIterator
      const watcher = checkoutFS.drive.watch('/');
      this.liveReloadEvents = watcher;
      (async () => {
        for await (const diff of watcher) {
          reload();
        }
      })().catch(() => {});
      // ^ note this throttle is run on the front edge.
      // That means snappier reloads (no delay) but possible double reloads if multiple files change
    }
    this.emitUpdateState();
  }

  stopLiveReloading() {
    if (this.liveReloadEvents) {
      this.liveReloadEvents.destroy();
      this.liveReloadEvents = false;
      this.emitUpdateState();
    }
  }

  // custom renderers
  // =

  async injectCustomRenderers() {
    // determine content type
    let contentType = getResourceContentType(this.url) || '';
    let isPlainText = contentType.startsWith('text/plain');
    let isJSON =
      contentType.startsWith('application/json') || (isPlainText && this.url.endsWith('.json'));
    let isJS = contentType.includes('/javascript') || (isPlainText && this.url.endsWith('.js'));
    let isCSS = contentType.startsWith('text/css') || (isPlainText && this.url.endsWith('.css'));

    // json rendering
    // inject the json render script
    if (isJSON) {
      this.webContents.insertCSS(`
        .hidden { display: none !important; }
        .json-formatter-row {
          font-family: Consolas, 'Lucida Console', Monaco, monospace !important;
          line-height: 1.6 !important;
          font-size: 13px;
        }
        .json-formatter-row > a > .json-formatter-preview-text {
          transition: none !important;
        }
        nav { margin-bottom: 5px; user-select: none; }
        nav > span {
          cursor: pointer;
          display: inline-block;
          font-family: Consolas, "Lucida Console", Monaco, monospace;
          cursor: pointer;
          font-size: 13px;
          background: rgb(250, 250, 250);
          padding: 3px 5px;
          margin-right: 5px;
        }
        nav > span.pressed {
          box-shadow: inset 2px 2px 2px rgba(0,0,0,.05);
          background: #ddd;
        }
      `);
      let jsonpath = path.join(app.getAppPath(), 'fg', 'json-renderer', 'index.build.js');
      jsonpath = jsonpath.replace('app.asar', 'app.asar.unpacked'); // fetch from unpacked dir
      try {
        await this.webContents.executeJavaScript(await fs.readFile(jsonpath, 'utf8'));
      } catch (e) {
        // ignore
      }
    }
    // js/css syntax highlighting
    if (isJS || isCSS) {
      this.webContents.insertCSS(`
      .hljs {
        display: block;
        overflow-x: auto;
        padding: 0.5em;
        background: white;
        color: black;
      }
      .hljs-comment, .hljs-quote, .hljs-variable { color: #008000; }
      .hljs-keyword, .hljs-selector-tag, .hljs-built_in, .hljs-name, .hljs-tag { color: #00f; }
      .hljs-string, .hljs-title, .hljs-section, .hljs-attribute, .hljs-literal, .hljs-template-tag, .hljs-template-variable, .hljs-type, .hljs-addition { color: #a31515; }
      .hljs-deletion, .hljs-selector-attr, .hljs-selector-pseudo, .hljs-meta { color: #2b91af; }
      .hljs-doctag { color: #808080; }
      .hljs-attr { color: #f00; }
      .hljs-symbol, .hljs-bullet, .hljs-link { color: #00b0e8; }
      .hljs-emphasis { font-style: italic; }
      .hljs-strong { font-weight: bold; }
      `);
      let scriptpath = path.join(app.getAppPath(), 'fg', 'syntax-highlighter', 'index.js');
      scriptpath = scriptpath.replace('app.asar', 'app.asar.unpacked'); // fetch from unpacked dir
      try {
        await this.webContents.executeJavaScript(await fs.readFile(scriptpath, 'utf8'));
      } catch (e) {
        // ignore
      }
    }
  }

  // state fetching
  // =

  // helper called by UIs to pull latest state if a change event has occurred
  // eg called by the bookmark systems after the bookmark state has changed
  async refreshState() {
    await Promise.all([this.fetchIsBookmarked(true), this.fetchDriveInfo(true)]);
    this.emitUpdateState();
  }

  async fetchIsBookmarked(noEmit = false) {
    var wasBookmarked = this.isBookmarked;
    // The bookmarks of this tab's Space (filesystem/bookmarks.ts).
    this.isBookmarked = !!(await bookmarks
      .getIn(this.tab?.spaceId || 1, this.url)
      .catch(() => null));
    if (this.isBookmarked && !wasBookmarked) {
      this.captureScreenshot();
    }
    if (!noEmit) {
      this.emitUpdateState();
    }
  }

  async fetchDriveInfo(noEmit = false) {
    // clear existing state
    this.folderSyncPath = undefined;
    this.peers = 0;
    this.donateLinkHref = null;
    this.hasDraft = false;
    this.driveInvite = false;

    if (!isHyperOrPearUrl(this.url)) {
      this.driveInfo = null;
      return;
    }

    // fetch new state
    var key;
    try {
      key = await hyper.dns.resolveName(this.url);
      this.driveInfo = await hyper.drives.getDriveInfo(key);
      this.driveInfo.ident = await filesystem.getDriveIdentFull(this.driveInfo.url);
      this.folderSyncPath = await folderSyncDb.getPath(this.driveInfo.key);
      this.peers = this.driveInfo.peers;
      this.donateLinkHref = this.driveInfo?.links?.payment?.[0]?.href;
    } catch (e) {
      this.driveInfo = null;
    }
    // Someone sent an invite link to edit this Drive: the location bar offers to accept it.
    this.driveInvite = !!(this.driveInfo && !this.driveInfo.writable && parseInviteUrl(this.url));
    this.hasDraft = await this.readHasDraft();
    if (!noEmit) this.emitUpdateState();
  }

  // Draft indicator: only writable Drives can have a Draft you'd publish (ADR-0012). Uses the
  // pane's own webContents as ctx so `hyper://private/` resolves to this space's root, exactly as
  // staging/serving do.
  async readHasDraft(): Promise<boolean> {
    if (!this.driveInfo?.writable || this.webContents.isDestroyed()) return false;
    try {
      const ds = await fsAPI.draftStatus.call({ sender: this.webContents }, this.url);
      // Only when there are actual staged changes — Draft Mode being toggled on with nothing
      // staged is not "a draft", so the location-bar icon stays hidden.
      return !!(ds && ds.changes && ds.changes.length);
    } catch {
      return false;
    }
  }

  // The Draft of the shown Drive changed (the AI staged a file, the editor published, …): show or
  // hide the location bar's Draft icon without a reload (tabs/draft-watch.ts).
  async refreshDraftState() {
    const url = this.url;
    const hasDraft = await this.readHasDraft();
    if (this.url !== url || hasDraft === this.hasDraft) return; // navigated away, or no change
    this.hasDraft = hasDraft;
    this.emitUpdateState();
  }

  // attached pane
  // =

  setAttachedPane(pane) {
    if (this.attachedPane) {
      if (!this.attachedPane.webContents.isDestroyed()) {
        this.attachedPane.webContents.removeListener('did-navigate', this.onAttachedPaneNavigated);
      }
      this.attachedPaneEvents.emit('pane-detached');
    }
    this.attachedPane = pane;
    if (pane) {
      this.attachedPaneEvents.emit('pane-attached', {
        detail: { id: pane.id },
      });
      this.attachedPane.webContents.on('did-navigate', this.onAttachedPaneNavigated);
    }
    this.tab.emitPaneUpdateState();
  }

  // events
  // =

  emitUpdateState() {
    this.tab.emitTabUpdateState(this);
  }

  onDidStartLoading(e) {
    // update state
    this.loadingURL = null;
    this.isReceivingAssets = false;
    this.wasDriveTimeout = false;

    // emit
    this.emitUpdateState();
  }

  async onWillNavigate(e, url) {
    // A link to hyper://<name>/ in a page: go to the real address instead (see loadURL).
    const named = names.resolveUrl(url, this.spaceKey) || acceptUrlFor(url);
    if (named) {
      e.preventDefault();
      this.loadURL(named);
      return;
    }
    if (!url.startsWith('nomad://cert-bypass-')) return;
    e.preventDefault();
    await this._handleCertBypass(
      url.startsWith('nomad://cert-bypass-always') ? 'always' : 'once',
      url.replace(/^nomad:\/\/cert-bypass-(?:once|always)\?url=/, '')
    );
  }

  async onConsoleMessage(e, level, message) {
    if (!message.startsWith('__nomad_cert__:')) return;
    const rest = message.slice('__nomad_cert__:'.length);
    const colon = rest.indexOf(':');
    if (colon === -1) return;
    const action = rest.slice(0, colon);
    const encodedUrl = rest.slice(colon + 1);
    await this._handleCertBypass(action, encodedUrl);
  }

  async _handleCertBypass(action, encodedUrl) {
    try {
      const targetUrl = decodeURIComponent(encodedUrl);
      const hostname = new URL(targetUrl).hostname;
      if (action === 'always') {
        // Update in-memory set synchronously BEFORE loadURL so the cert verify proc sees it
        await addCertPersistentException(hostname);
      } else {
        addCertOnceException(hostname);
        const cleanup = () => removeCertOnceException(hostname);
        this.webContents.once('did-finish-load', cleanup);
        this.webContents.once('did-fail-load', cleanup);
      }
      this.loadURL(targetUrl);
    } catch (err) {
      // ignore parse errors
    }
  }

  onDidStartNavigation(e, url, isInPlace, isMainFrame, frameProcessId, frameRoutingId) {
    this.frameUrls[frameRoutingId] = url;
    if (!isMainFrame) return;
    this.mainFrameId = frameRoutingId;
    var origin = toOrigin(url);

    // handle origin changes
    if (origin !== toOrigin(this.url)) {
      this.stopLiveReloading();
      this.setAttachedPane(undefined);
      this.wantsAttachedPane = false;
    }

    // update state
    this.loadingURL = url;
    this.isLoading = true;
    this.emitUpdateState();
    // if (this.tab.isHidden) app.emit('custom-background-tabs-update', backgroundTabs) TODO
  }

  async onDidNavigate(e, url, httpResponseCode) {
    // remove any active subwindows (a modal that asked to stay, such as the save password prompt, stays)
    modals.closeOnNavigate(this.tab);

    // read zoom
    zoom.setZoomFromSitedata(this);

    // update state
    this.loadError = null;
    this.loadingURL = null;
    this.isReceivingAssets = true;
    this.favicons = null;
    this.frameUrls = { [this.mainFrameId]: url }; // drop all non-main-frame URLs
    await Promise.all([this.fetchIsBookmarked(), this.fetchDriveInfo()]);
    if (!this.webContents || this.webContents.isDestroyed()) return;
    if (httpResponseCode === 504 && isHyperOrPearUrl(url)) {
      this.wasDriveTimeout = true;
    }

    // emit
    this.emitUpdateState();
  }

  onDidNavigateInPage(e) {
    this.fetchIsBookmarked();
    this.updateHistory();
  }

  onDidStopLoading() {
    // The page has loaded, so its own title (or its address, if it has none) is the one to show.
    this.pendingTitle = '';
    this.titleLookup = null;
    this.updateHistory();

    // update state
    this.isLoading = false;
    this.isQuietLoading = false;
    this.loadingURL = null;
    this.isReceivingAssets = false;

    if (!this.url) {
      // aborted load on a new tab
      this.loadURL('about:blank');
    }

    // run custom renderer apps
    this.injectCustomRenderers();

    // emit
    if (this.tab && !this.tab.isHidden) {
      windowMenu.onSetCurrentLocation(this.browserWindow);
    }
    this.emitUpdateState();
  }

  onDomReady(e) {
    // HACK
    // sometimes 'did-stop-loading' doesnt get fired
    // not sure why, but 'dom-ready' indicates that loading is done
    // if still isLoading or isReceivingAssets, run the did-stop-loading handler
    // -prf
    // Not while the page is still loading, though: dom-ready comes as soon as the HTML is read,
    // and a big image or file on the page can take minutes more, with the top bar's Stop button
    // turned back into Reload all that time. 'did-stop-loading' comes when it ends.
    if (this.webContents && !this.webContents.isDestroyed() && this.webContents.isLoading()) return;
    if (this.isLoading || this.isReceivingAssets) {
      this.onDidStopLoading();
    }
  }

  async onDidFailLoad(e, errorCode, errorDescription, validatedURL, isMainFrame) {
    // ignore if this is a subresource
    if (!isMainFrame) return;

    // ignore aborts. why:
    // - sometimes, aborts are caused by redirects. no biggy
    // - if the user cancels, then we dont want to give an error screen
    if (errorDescription == 'ERR_ABORTED' || errorCode == ERR_ABORTED) return;

    // also ignore non-errors
    if (errorCode == 0) return;

    // update state
    var isInsecureResponse = IS_CODE_INSECURE_RESPONSE(errorCode);
    this.loadError = {
      isInsecureResponse,
      errorCode,
      errorDescription,
      validatedURL,
    };
    this.emitUpdateState();

    // render failure page
    var errorPageHTML = errorPage(this.loadError);
    try {
      await this.webContents.executeJavaScript(
        `document.documentElement.innerHTML = ${JSON.stringify(errorPageHTML)}; undefined`
      );
    } catch (e) {
      // ignore
    }
  }

  onUpdateTargetUrl(e, url) {
    if (this.tab.isHidden) return;
    if (this.browserWindow.isDestroyed()) return;
    this.currentStatus = url ? toNiceUrl(url) : url;
    this.tab.emitPaneUpdateState();
  }

  onPageTitleUpdated(e, title, explicitSet) {
    if (this.browserWindow && this.browserWindow.isDestroyed()) return;
    if (isPageOwnTitle(title, explicitSet, this.url)) {
      this.pendingTitle = '';
      this.titleLookup = null;
    }
    this.emitUpdateState();
  }

  onPageFaviconUpdated(e, favicons) {
    this.favicons = favicons && favicons[0] ? favicons : null;

    if (this.favicons) {
      let url = this.url;
      this.webContents
        .executeJavaScriptInIsolatedWorld(999, [
          {
            code: `
        new Promise(async (resolve) => {
          var img = await new Promise(resolve => {
            var img = new Image()
            img.crossOrigin = 'Anonymous'
            img.onload = e => resolve(img)
            img.onerror = () => resolve(false)
            img.src = "${this.favicons[0]}"
          })
          if (!img) return resolve(undefined)
            
          let {width, height} = img
          var ratio = width / height
          if (width / height > ratio) { height = width / ratio } else { width = height * ratio }
        
          var canvas = document.createElement('canvas')
          canvas.width = width
          canvas.height = height
          var ctx = canvas.getContext('2d')
          ctx.drawImage(img, 0, 0, width, height)
          resolve(canvas.toDataURL('image/png'))
        })
      `,
          },
        ])
        .then((dataUrl) => {
          if (dataUrl) sitedataDb.set(url, 'favicon', dataUrl);
        })
        .catch((err) => console.log(err));
    }

    this.emitUpdateState();
  }

  onWindowOpen({ url, disposition }) {
    // popups (e.g. OAuth flows) need window.opener — let Electron create a real window
    if (disposition === 'new-window' || disposition === 'new-popup') {
      return { action: 'allow' };
    }
    if (!this.isActive || !this.tab) return { action: 'deny' };
    var setActive = disposition === 'foreground-tab';
    const tabOpts = { setActive, setActiveBySettings: !setActive, adjacentActive: true };
    // A new tab (window.open() with no size, a target=_blank link, a middle-click): the tab shows
    // the webContents Chromium made for it, so a page that opened it keeps window.opener (a
    // sign-in tab posts the result back and closes itself) and a POST form's data still goes.
    // A link Chromium opens with noopener (most of them) gets no opener, as in Chrome.
    return {
      action: 'allow',
      outlivesOpener: true, // a tab stays when the tab that opened it closes
      overrideBrowserWindowOptions: { webPreferences: this.webPrefs },
      // Electron requires the page's own webContents back.
      createWindow: (options) => {
        const opened = options.webContents;
        const openerTab = this.tab;
        this.tab.createTab(url, { ...tabOpts, spaceId: openerTab.spaceId, opened, openerTab });
        return opened;
      },
    };
  }

  // Chromium says when the page starts or stops making sound (any source: video, audio, Web Audio),
  // which the old media-started-playing guess missed for sound that wasn't a media element and for
  // a video that just ended.
  onAudioStateChanged() {
    this.emitUpdateState();
  }

  onFoundInPage(e, res) {
    this.currentInpageFindResults = {
      activeMatchOrdinal: res.activeMatchOrdinal,
      matches: res.matches,
    };
    this.emitUpdateState();
  }

  onZoomChanged(e, zoomDirection) {
    if (zoomDirection === 'in') zoom.zoomIn(this);
    if (zoomDirection === 'out') zoom.zoomOut(this);
  }
}

// internal methods
// =

function toOrigin(str) {
  try {
    var u = new URL(str);
    return u.protocol + '//' + u.hostname + (u.port ? `:${u.port}` : '') + '/';
  } catch (e) {
    return '';
  }
}

async function fireBeforeUnloadEvent(wc) {
  try {
    if (wc.isLoading() || wc.isWaitingForResponse()) {
      return; // dont bother
    }
    return await Promise.race([
      wc.executeJavaScript(`
        (function () {
          let unloadEvent = new Event('beforeunload', {bubbles: false, cancelable: true})
          unloadEvent.returnValue = false
          return window.dispatchEvent(unloadEvent)
        })()
      `),
      new Promise((r) => {
        setTimeout(r, 500); // thread may be locked, so abort after 500ms
      }),
    ]);
  } catch (e) {
    // ignore
  }
}
