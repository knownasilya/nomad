import {
  app,
  dialog,
  BrowserWindow,
  Menu,
  clipboard,
  nativeImage,
  ipcMain,
  screen,
  type BrowserView,
  type WebContents,
} from 'electron';
import { EventEmitter } from 'events';
import emitStream from 'emit-stream';
import * as rpc from 'pauls-electron-rpc';
import { Pane } from './pane';
import { PaneLayout } from './pane-layout';
import { runAll, forceDestroyPane } from './force-close';
import viewsRPCManifest from '../../rpc-manifests/views';
import * as zoom from './zoom';
import * as shellMenus from '../subwindows/shell-menus';
import * as locationBar from '../subwindows/location-bar';
import * as prompts from '../subwindows/prompts';
import * as permPrompt from '../subwindows/perm-prompt';
import * as overlay from '../subwindows/overlay';
import * as modals from '../subwindows/modals';
import * as siteInfo from '../subwindows/site-info';
import * as contextMenu from '../context-menu';
import * as windowMenu from '../window-menu';
import {
  createShellWindow,
  getAddedWindowSettings,
  toggleSidebarHidden,
  setSidebarWidth,
  toggleSidebarCollapsed,
  toggleAiSidebarOpen,
  setAiSidebarOpen,
  setAiSidebarWidth,
} from '../windows';
import { examineLocationInput } from '../../../lib/urls';
import { resolveRoutedSpaceId } from '../../../lib/url-routing';
import { toggleTarget, rememberSpaceLeft } from '../../../lib/space-toggle';
import { findWebContentsParentWindow } from '../../lib/electron';
import * as sitedataDb from '../../dbs/sitedata';
import * as settingsDb from '../../dbs/settings';
import * as spacesDb from '../../dbs/spaces';
import * as filesystem from '../../filesystem/index';
import spacesRPCManifest from '../../rpc-manifests/spaces';
import { registerForPartition } from '../../protocols/index';
import hyper from '../../hyper/index';
import * as drafts from '../../hyper/drafts';
import * as driveKeep from '../../hyper/drive-keep';
import * as spaceApps from '../../hyper/space-apps';
import * as names from '../../hyper/names';
import * as mods from '../mods';
import * as pageAccess from '../page-access';
import * as personas from '../personas';
import * as spacePins from '../space-pins';
import * as sidebarWidgets from '../sidebar-widgets';
import * as sidebarShelf from '../subwindows/sidebar-shelf';
import {
  canRepin,
  isPinnable,
  normalizePinUrl,
  pinnedLinkTarget,
  reconcileTabs,
} from '../../../../shared/pins.mjs';
import { shortOrigin } from '../../../../shared/personas.mjs';
import { pinnedLinkSpaces, tabForPage } from '../../../lib/open-in-space';
import * as vault from '../../hyper/vault';
import { editSpaceRecord, removeKind, spaceEditError } from '../../../../shared/space-records.mjs';
import * as saveToReader from '../save-to-reader';
import * as terminal from '../terminal';
import { touchRecent, recentOrder, openerToShow } from './recent-order.mjs';
import { assignGroupSpaces as assignSpacesToGroups, groupsInSpace } from './group-spaces.mjs';
import { draftRefresher } from './draft-watch';
import { moveTargets, movedSnapshot, colorDot } from './space-move';
import { closedPlace, placeBack, closedTabNotice, unusedReplacement } from './closed-tabs';
import { stopForPage as stopDownloadsForPage } from '../downloads';

type SplitEdge = 'left' | 'right' | 'top' | 'bottom';

const X_POSITION = 0;
const Y_POSITION = 75;
const Y_POSITION_SIDEBAR = 41; // navbar only, no tab strip

// globals
// =

var tabIdCounter = 1;
var activeTabs = {}; // map of {[win.id]: Array<Tab>}
var backgroundTabs = []; // Array<Tab>
var preloadedNewTabs = {}; // map of {[win.id]: Tab}
var lastSelectedTabIndex = {}; // map of {[win.id]: Number}
var lastActiveTabBySpace = {}; // map of {[win.id]: {[spaceId]: Tab}}
var recentTabs = {}; // map of {[win.id]: Array<Tab>}, most recently shown first (Ctrl+Tab)
var restoringWindows = new Set(); // win.ids whose tabs are being recreated from a session snapshot
var closedItems = {}; // map of {[win.id]: Array<Object>}
var lastClosedId = 0; // numbers the closed tabs, so the sidebar's Undo reopens the one it shows
var windowEvents = {}; // mapof {[win.id]: EventEmitter}
var tabGroups = {}; // map of {[win.id]: Array<{id, name, color}>}
var windowActiveSpaceId = {}; // map of {[win.id]: spaceId} — per-window active space
var windowSpaceHistory = {}; // map of {[win.id]: Array<spaceId>} — Spaces this window showed
  // before its current one, most recent first; Ctrl/Cmd+Shift+S toggles between them
var defaultUrl = 'nomad://desktop/';

const GROUP_COLORS = ['#e04850', '#f5a623', '#f8de4c', '#3ecf8e', '#5b5ef4', '#b570f5'];

// classes
// =

/** How a new Tab starts. */
export interface TabOpts {
  isPinned?: boolean;
  /** Hidden from the user: the preloaded new tab and background tabs. */
  isHidden?: boolean;
  initialPanes?: Pane[];
  fromSnapshot?: any;
  quietLoad?: boolean;
  /** Restore the snapshot's panes without loading them until the tab is shown. */
  deferLoad?: boolean;
  spaceId?: number;
  partition?: string;
  pinUrl?: string | null;
  groupId?: string | null;
  /** A page's own new webContents, from another page's window.open() (Pane.onWindowOpen). */
  opened?: WebContents;
  /** The tab whose page opened this one. */
  openerTab?: Tab;
}

/** A tab: one or more Panes (a split view) laid out by a PaneLayout, in a window. */
export class Tab extends EventEmitter {
  declare id: number;
  declare browserWindow: BrowserWindow;
  declare panes: Pane[];
  declare layout: PaneLayout;
  /** Hidden from the user: the preloaded new tab and background tabs. */
  declare isHidden: boolean;
  /** The active tab of its window. */
  declare isActive: boolean;
  declare isPinned: boolean;
  /** The Space pin (space-pins.ts) this pinned tab belongs to; null until bound. */
  declare pinUrl: string | null;
  declare groupId: string | null;
  /** The tab whose page opened this one (Pane.onWindowOpen): closing this one goes back to it. */
  declare openerTab: Tab | null;
  declare spaceId: number;
  /** The Electron session partition of the tab's Space ('' for the default session). */
  declare partition: string;
  declare lastActivePane: Pane | undefined;
  /** Tracks a pane resize while the user drags. */
  declare activePaneResize: any;
  declare dropPreview: any;

  // Passed through to the primary pane (definePrimaryPanePassthroughGetter/Fn).
  declare readonly url: string;
  declare readonly loadingURL: string | null;
  declare readonly origin: string;
  declare readonly title: string;
  declare readonly webContents: WebContents;
  declare readonly browserView: BrowserView;
  declare loadURL: Pane['loadURL'];
  declare reload: Pane['reload'];
  declare captureScreenshot: Pane['captureScreenshot'];
  declare showInpageFind: Pane['showInpageFind'];
  declare hideInpageFind: Pane['hideInpageFind'];
  declare setInpageFindString: Pane['setInpageFindString'];
  declare moveInpageFind: Pane['moveInpageFind'];
  declare toggleLiveReloading: Pane['toggleLiveReloading'];
  declare stopLiveReloading: Pane['stopLiveReloading'];

  constructor(
    win: BrowserWindow,
    opts: TabOpts = {
      isPinned: false,
      isHidden: false,
      initialPanes: undefined,
      fromSnapshot: undefined,
      quietLoad: false,
      spaceId: undefined,
      partition: undefined,
    }
  ) {
    super();
    this.id = tabIdCounter++;
    this.browserWindow = win;
    this.panes = [];
    this.layout = new PaneLayout();
    this.layout.on('changed', this.resize.bind(this));

    definePrimaryPanePassthroughGetter(this, 'url');
    definePrimaryPanePassthroughGetter(this, 'loadingURL');
    definePrimaryPanePassthroughGetter(this, 'origin');
    definePrimaryPanePassthroughGetter(this, 'title');
    definePrimaryPanePassthroughGetter(this, 'webContents');
    definePrimaryPanePassthroughGetter(this, 'browserView');
    definePrimaryPanePassthroughFn(this, 'loadURL');
    definePrimaryPanePassthroughFn(this, 'reload');
    definePrimaryPanePassthroughFn(this, 'captureScreenshot');
    definePrimaryPanePassthroughFn(this, 'showInpageFind');
    definePrimaryPanePassthroughFn(this, 'hideInpageFind');
    definePrimaryPanePassthroughFn(this, 'setInpageFindString');
    definePrimaryPanePassthroughFn(this, 'moveInpageFind');
    definePrimaryPanePassthroughFn(this, 'toggleLiveReloading');
    definePrimaryPanePassthroughFn(this, 'stopLiveReloading');

    // browser state
    this.isHidden = opts.isHidden; // is this tab hidden from the user? used for the preloaded tab and background tabs
    this.isActive = false; // is this the active tab in the window?
    this.isPinned = Boolean(opts.isPinned); // is this tab pinned?
    // The Space pin (space-pins.ts) this pinned tab belongs to; null until bound.
    this.pinUrl = (this.isPinned && opts.pinUrl) || null;
    this.groupId = opts.groupId || null;
    this.openerTab = opts.openerTab || null;
    this.spaceId = opts.spaceId || getWindowActiveSpaceId(win);
    const activeSpace =
      spacesDb.getCachedAll().find((s) => s.id === this.spaceId) || spacesDb.getCachedActive();
    this.partition = opts.partition !== undefined ? opts.partition : activeSpace?.partition || '';

    // helper state
    this.lastActivePane = undefined;
    this.activePaneResize = undefined; // used to track pane resizing

    if (opts.fromSnapshot) {
      this.loadSnapshot(opts.fromSnapshot, { quiet: opts.quietLoad, defer: opts.deferLoad });
    } else if (opts.initialPanes) {
      for (let pane of opts.initialPanes) {
        this.attachPane(pane);
      }
    }
    if (this.panes.length === 0) {
      // always have one pane
      this.createPane({ opened: opts.opened });
    }
  }

  get state() {
    var state = this.primaryPane?.state || {};
    // Sound from any page of a split view marks the tab (tab strip, sidebar, the tab's menu).
    state.isCurrentlyAudible = this.isCurrentlyAudible;
    state.isAudioMuted = this.isAudioMuted;
    return Object.assign(state, {
      isActive: this.isActive,
      isPinned: this.isPinned,
      pinUrl: this.pinUrl,
      groupId: this.groupId,
      paneLayout: this.layout.state,
      // more than one is a split view: the tab strip and the sidebar mark it
      paneCount: this.panes.length,
    });
  }

  getSessionSnapshot() {
    const winId = this.browserWindow?.id;
    return {
      // So a restored window comes back on the tab you left (and each space on its own last tab).
      // `undefined` drops out of the JSON, so only the flagged tabs carry these.
      isActive: this.isActive || undefined,
      isSpaceActive: lastActiveTabBySpace[winId]?.[this.spaceId] === this || undefined,
      isPinned: this.isPinned,
      pinUrl: this.pinUrl || undefined,
      groupId: this.groupId,
      spaceId: this.spaceId,
      partition: this.partition,
      stacks: this.layout.stacks.map((stack) => ({
        layoutWidth: stack.layoutWidth,
        panes: stack.panes.map((pane) => ({
          url: pane.url || pane.loadingURL,
          // shown on a restored tab until it loads (it waits to be opened)
          title: pane.title || undefined,
          layoutHeight: pane.layoutHeight,
        })),
      })),
    };
  }

  // `defer`: the panes load when the tab is first shown (a restored session), not now.
  loadSnapshot(snapshot, { quiet = false, defer = false } = {}) {
    if (snapshot.spaceId) this.spaceId = snapshot.spaceId;
    if (snapshot.partition !== undefined) this.partition = snapshot.partition;
    if (snapshot.groupId) this.groupId = snapshot.groupId;
    if (this.isPinned && snapshot.pinUrl) this.pinUrl = snapshot.pinUrl;
    var stacks = Array.isArray(snapshot.stacks) ? snapshot.stacks : [];
    for (let stackSnapshot of stacks) {
      let panes = Array.isArray(stackSnapshot.panes) ? stackSnapshot.panes : [];
      let stack = undefined;
      for (let paneSnapshot of panes) {
        if (typeof paneSnapshot.url !== 'string') continue;

        var pane = new Pane(this);
        this.panes.push(pane);
        pane.setTab(this);
        filesystem.registerWebContentsSpace(pane.id, this.spaceId);

        if (stack) {
          let after = stack.panes[stack.panes.length - 1];
          this.layout.addPaneToStack(stack, pane, {
            after,
            layoutHeight: paneSnapshot.layoutHeight,
            noRebalance: true,
          });
        } else {
          let after = this.layout.stacks[this.layout.stacks.length - 1];
          this.layout.addPane(pane, {
            after,
            layoutWidth: stackSnapshot.layoutWidth,
            layoutHeight: paneSnapshot.layoutHeight,
            noRebalance: true,
          });
          stack = this.layout.stacks[this.layout.stacks.length - 1];
        }

        // The tab shows the page's saved title until the page has loaded its own.
        if (defer) pane.defer(paneSnapshot.url, paneSnapshot.title);
        else pane.loadURL(paneSnapshot.url, { quiet, title: paneSnapshot.title });
      }
    }
    if (this.panes[0]) this.setActivePane(this.panes[0]);
    this.layout.rebalanceAll();
  }

  get activePane() {
    return this.panes.find((p) => p.isActive);
  }

  get primaryPane() {
    var pane = this.activePane;
    while (pane?.attachedPane) pane = pane.attachedPane;
    return pane;
  }

  get tabBounds() {
    var s = getAddedWindowSettings(this.browserWindow);
    var { width, height } = this.browserWindow.getContentBounds();
    if (s.isShellInterfaceHidden) {
      return { x: 0, y: 0, width, height };
    }
    // The AI sidebar always docks right and is independent of the tab-list sidebar (either or
    // both may be open at once), so its width comes off the right edge before the tab-sidebar
    // math. Its width and whether it's open are both per-window.
    const aiW = s.aiSidebarOpen ? s.aiSidebarWidth || 380 : 0;
    width -= aiW;
    const isSidebar = s.tabLayout === 'sidebar';
    const y = isSidebar ? Y_POSITION_SIDEBAR : Y_POSITION;
    if (!isSidebar) {
      return { x: X_POSITION, y, width: width - X_POSITION, height: height - y };
    }
    if (s.sidebarCollapsed) {
      return { x: 0, y, width, height: height - y };
    }
    const sidebarW = s.sidebarWidth || 220;
    if (s.sidebarSide === 'right') {
      return { x: 0, y, width: width - sidebarW, height: height - y };
    }
    return { x: sidebarW, y, width: width - sidebarW, height: height - y };
  }

  getIPCSenderInfo(event) {
    for (let pane of this.panes) {
      let info = pane.getIPCSenderInfo(event);
      if (info) return info;
    }
    return { url: '', isMainFrame: false };
  }

  // management
  // =

  focus() {
    if (this.activePane) {
      this.activePane.focus();
    } else if (this.panes.length) {
      this.panes[0].focus();
    }
  }

  resize() {
    if (this.isHidden || !this.isActive) return;
    this.layout.computePanesBounds(this.tabBounds);
    const fullscreen = this.pageFullscreenPane;
    for (let pane of this.panes) {
      if (pane === fullscreen) continue;
      pane.setBounds(this.layout.getBoundsForPane(pane));
    }
    if (fullscreen && !this.dropPreview) {
      // A page in fullscreen covers the whole window: the shell, the other panes and the status bar.
      const { width, height } = this.browserWindow.getContentBounds();
      fullscreen.setBounds({ x: 0, y: 0, width, height }, { fill: true });
      this.browserWindow.setTopBrowserView(fullscreen.browserView);
      // The tab's prompts stay above it, drawn as modals over the page (perm-prompt.ts)
      prompts.show(this);
      permPrompt.show(this);
      modals.show(this);
    }
    emitUpdatePanesState(this);
  }

  /** The pane whose page is in fullscreen (element.requestFullscreen()), if any. */
  get pageFullscreenPane(): Pane | undefined {
    return this.panes.find((p) => p.isPageFullscreen);
  }

  // A pane's page entered or left fullscreen (Pane.onPageFullscreen).
  onPaneFullscreen(pane: Pane, on: boolean) {
    if (!this.isActive || this.isHidden) return;
    this.resize();
    permPrompt.reposition(this.browserWindow);
    prompts.reposition(this.browserWindow);
    if (!on) {
      // the prompts and modals go back above the panes
      prompts.show(this);
      permPrompt.show(this);
      modals.show(this);
    }
  }

  activate() {
    if (this.isHidden) return;
    this.isActive = true;
    this.dropPreview = false;

    for (let pane of this.panes) {
      pane.show({ noFocus: true });
    }
    this.activePane.focus();

    prompts.show(this);
    permPrompt.show(this);
    modals.show(this);

    this.resize();
    const winId = this.browserWindow?.id;
    if (winId !== undefined) recentTabs[winId] = touchRecent(recentTabs[winId] || [], this);
    this.emit('activated');
  }

  deactivate() {
    if (this.isHidden) return;
    if (!this.browserWindow) return;

    for (let pane of this.panes) {
      pane.hide();
    }

    if (this.isActive) {
      shellMenus.hide(this.browserWindow); // this will close the location menu if it's open
    }

    prompts.hide(this);
    permPrompt.hide(this);
    modals.hide(this);
    overlay.hide(this.browserWindow);
    if (this.browserWindow) siteInfo.hide(this.browserWindow);

    var wasActive = this.isActive;
    this.isActive = false;
    if (wasActive) {
      this.emit('deactivated');
    }
  }

  destroy() {
    this.deactivate();
    for (let pane of this.panes) {
      pane.destroy();
    }
    permPrompt.close(this);
    modals.close(this);
    this.emit('destroyed');
  }

  // Force Close Tab (force-close.ts): the same steps, each run even if one before it threw, and
  // each page ended now.
  forceDestroy() {
    runAll([
      ['deactivate', () => this.deactivate()],
      ...this.panes.map((pane): [string, () => unknown] => ['pane', () => forceDestroyPane(pane)]),
      ['permPrompt.close', () => permPrompt.close(this)],
      ['modals.close', () => modals.close(this)],
      ['destroyed', () => this.emit('destroyed')],
    ]);
  }

  awaitActive() {
    return Promise.all(this.panes.map((p) => p.awaitActive()));
  }

  transferWindow(targetWindow) {
    this.deactivate();
    prompts.close(this);
    permPrompt.close(this);
    modals.close(this);
    this.browserWindow = targetWindow;
  }

  get isCurrentlyAudible() {
    return this.panes.some((p) => p.isCurrentlyAudible);
  }

  // Muted when every page in it is muted: Mute Tab and the speaker on the tab mute them all.
  get isAudioMuted() {
    return this.panes.length > 0 && this.panes.every((p) => p.isAudioMuted);
  }

  toggleMuted() {
    const muted = !this.isAudioMuted;
    for (const pane of this.panes) pane.setAudioMuted(muted);
    this.emitTabUpdateState(this.activePane);
  }

  // panes
  // =

  setActivePane(pane) {
    if (this.activePane === pane) return;
    if (this.activePane) {
      this.lastActivePane = this.activePane;
      this.activePane.isActive = false;
    }
    pane.isActive = true;
    if (this.isActive) {
      windowMenu.onSetCurrentLocation(this.browserWindow);
    }
    emitUpdateState(this);
  }

  createPane(
    {
      url,
      setActive,
      after,
      splitDir,
      opened,
    }: {
      url?: string;
      setActive?: boolean;
      after?: Pane;
      splitDir?: string;
      opened?: WebContents;
    } = {
      url: undefined,
      setActive: false,
      after: undefined,
      splitDir: 'vert',
    }
  ) {
    var pane = new Pane(this, { opened });
    this.attachPane(pane, { after, splitDir });
    if (url) pane.loadURL(url);
    if (setActive) {
      this.setActivePane(pane);
      pane.focus();
    }
    return pane;
  }

  createOrFocusPaneByOrigin({ url }) {
    var origin = toOrigin(url);
    var existingPane = this.panes.find((p) => p.origin === origin);
    if (existingPane) {
      this.setActivePane(existingPane);
      existingPane.focus();
    } else {
      return this.createPane({ url, setActive: true });
    }
  }

  togglePaneByOrigin({ url }) {
    var origin = toOrigin(url);
    var existingPane = this.panes.find((p) => p.origin === origin);
    if (existingPane && this.panes.length > 1) {
      return this.removePane(existingPane);
    } else {
      return this.createPane({ url, setActive: true });
    }
  }

  splitPane(origPane, splitDir = 'vert') {
    var pane = this.createPane({ after: origPane, splitDir });
    pane.loadURL(origPane.url);
  }

  attachPane(
    pane: Pane,
    { after, splitDir }: { after?: Pane; splitDir?: string } = {
      after: undefined,
      splitDir: 'vert',
    }
  ) {
    this.panes.push(pane);
    pane.setTab(this);
    if (!this.activePane) this.setActivePane(pane);
    if (this.isActive) pane.show();

    // default to vertical stacking once there are two columns
    if (!after && this.layout.stacks.length > 1) {
      let stack = this.layout.stacks[0];
      after = stack.panes[stack.panes.length - 1];
      splitDir = 'horz';
    }

    if (after) {
      if (splitDir === 'vert') {
        let stack = this.layout.findStack(after);
        this.layout.addPane(pane, { after: stack });
      } else {
        var stack = this.layout.findStack(after);
        this.layout.addPaneToStack(stack, pane, { after: after });
      }
    } else {
      this.layout.addPane(pane);
    }

    filesystem.registerWebContentsSpace(pane.id, this.spaceId);
  }

  detachPane(pane) {
    filesystem.unregisterWebContentsSpace(pane.id);
    if (this.panes.length === 1) {
      // this is going to close the tab
      // save, in case the user wants to restore it
      addTabToClosedItems(this);
    }

    let url = pane.url;
    pane.hide();
    pane.setTab(undefined);

    let i = this.panes.indexOf(pane);
    if (i === -1) {
      console.warn('Tried to remove pane that is not on tab', pane, this);
      return;
    }
    this.panes.splice(i, 1);
    this.layout.removePane(pane);
    for (let pane2 of this.panes) {
      if (pane2.attachedPane === pane) {
        pane2.setAttachedPane(undefined);
      }
    }
    if (this.lastActivePane === pane) {
      this.lastActivePane = undefined;
    }

    if (this.panes.length === 0) {
      // always have one pane
      remove(this.browserWindow, this);
    } else if (!this.activePane) {
      // choose a new active pane
      addPaneToClosedItems(this, url);
      this.setActivePane(this.panes[0]);
    }
  }

  // Take a pane from another tab and put it beside `anchor` (PaneLayout.insertPane). Its page keeps
  // running: this is how a tab dropped onto this one joins its split (moveTabIntoSplit).
  insertPane(pane: Pane, { anchor, edge = 'right' }: { anchor?: Pane; edge?: SplitEdge } = {}) {
    this.panes.push(pane);
    pane.setTab(this);
    this.layout.insertPane(pane, anchor, edge);
    filesystem.registerWebContentsSpace(pane.id, this.spaceId);
    if (this.isActive && !this.dropPreview) pane.show({ noFocus: true });
  }

  // Let go of a pane without closing its page, for another tab to take with insertPane. Unlike
  // detachPane, the tab isn't closed when its last pane goes; moveTabIntoSplit removes it.
  releasePane(pane) {
    filesystem.unregisterWebContentsSpace(pane.id);
    pane.hide();
    let i = this.panes.indexOf(pane);
    if (i === -1) return;
    this.panes.splice(i, 1);
    this.layout.removePane(pane);
    pane.setAttachedPane(undefined);
    for (let pane2 of this.panes) {
      if (pane2.attachedPane === pane) pane2.setAttachedPane(undefined);
    }
    if (this.lastActivePane === pane) this.lastActivePane = undefined;
  }

  // While a tab is dragged over the window, the active tab's pages step aside so the drag reaches
  // the shell's drop zones instead of the page; the shell draws a picture of them meanwhile
  // (fg/shell-window/panes.js, capturePanesForDrop).
  setDropPreview(on) {
    on = Boolean(on);
    if (on === Boolean(this.dropPreview)) return;
    this.dropPreview = on;
    if (!this.isActive) return;
    for (let pane of this.panes) {
      if (on) pane.hide();
      else pane.show({ noFocus: true });
    }
    if (!on) this.resize();
  }

  async capturePanesForDrop() {
    return Promise.all(
      this.panes.map(async (pane) => {
        try {
          const img = await pane.webContents.capturePage();
          if (img.isEmpty()) return { id: pane.id, image: null };
          return {
            id: pane.id,
            image: `data:image/jpeg;base64,${img.toJPEG(80).toString('base64')}`,
          };
        } catch (e) {
          return { id: pane.id, image: null };
        }
      })
    );
  }

  async removePane(pane) {
    if (!(await runBeforeUnload(pane.webContents))) {
      return;
    }

    this.detachPane(pane);
    pane.destroy();
  }

  getPaneById(id) {
    return this.panes.find((p) => p.id == id);
  }

  getLastActivePane() {
    return this.lastActivePane;
  }

  findPane(webContents) {
    return this.panes.find((p) => p.webContents === webContents);
  }

  findPaneByOrigin(url) {
    let origin = toOrigin(url);
    return this.panes.find((p) => p.origin === origin);
  }

  activateAdjacentPane(dir) {
    var pane = this.layout.getAdjacentPane(this.activePane, dir);
    if (pane) this.setActivePane(pane);
  }

  movePane(pane, dir) {
    this.layout.movePane(pane, dir);
  }

  setPaneResizeModeEnabled(enabled: boolean, paneId?: number, edge?: string) {
    // NOTE
    // this works by tracking the mouse move by increments of 1% of the bounds
    // every time the mouse moves by the # of pixels in 1% of the bound,
    // the pane is resized by that %
    // -prf
    if (enabled) {
      if (this.activePaneResize) return;
      let pane = this.getPaneById(paneId);
      if (!pane) return;

      // always adjust using the bottom or right edge of panes
      if (edge === 'top') pane = this.layout.getAdjacentPane(pane, 'up');
      if (edge === 'left') pane = this.layout.getAdjacentPane(pane, 'left');
      if (!pane) return;

      // track if the mouse goes outside the window
      let winBounds = this.browserWindow.getBounds();
      let isOutsideBounds = (pt) =>
        pt.x < winBounds.x ||
        pt.y < winBounds.y ||
        pt.x > winBounds.x + winBounds.width ||
        pt.y > winBounds.y + winBounds.height;

      // track the mouse movement
      let tabBounds = this.tabBounds;
      let pxInPct;
      if (edge === 'top' || edge === 'bottom') {
        pxInPct = Math.round(tabBounds.height / 100);
      } else {
        pxInPct = Math.round(tabBounds.width / 100);
      }
      let startPt = screen.getCursorScreenPoint();
      let lastDiff = 0;

      // hide all panes during drag
      // this is MAINLY so that we can register the mouseup, which
      // the browserviews interrupt our shell-window from receiving
      // but it also improves perf
      for (let pane of this.panes) {
        pane.hide();
      }
      this.browserWindow.webContents.focus();

      // poll the mouse cursor every 15ms
      this.activePaneResize = {
        interval: setInterval(() => {
          var pt = screen.getCursorScreenPoint();
          if (isOutsideBounds(pt)) {
            // mouse went outside window
            return this.setPaneResizeModeEnabled(false);
          }

          if (edge === 'top' || edge === 'bottom') {
            let diff = Math.round((pt.y - startPt.y) / pxInPct);
            if (diff !== lastDiff) {
              this.layout.changePaneHeight(pane, diff - lastDiff);
              lastDiff = diff;
              this.resize();
            }
          } else {
            let diff = Math.round((pt.x - startPt.x) / pxInPct);
            if (diff !== 0) {
              this.layout.changePaneWidth(pane, diff - lastDiff);
              lastDiff = diff;
              this.resize();
            }
          }
        }, 15),
      };
    } else {
      if (!this.activePaneResize) return;
      clearInterval(this.activePaneResize.interval);
      this.activePaneResize = undefined;

      // reshow our panes
      for (let pane of this.panes) {
        pane.show({ noFocus: true });
        pane.setBounds(this.layout.getBoundsForPane(pane));
      }
      triggerSessionSnapshot(this.browserWindow);
    }
  }

  openPaneMenu(paneId) {
    let pane = this.getPaneById(paneId);
    if (!pane) return;
    var webContents = pane.webContents;
    var tab = this;

    var menuItems = [];
    menuItems.push({ label: 'Split With', submenu: this.splitWithMenuItems(pane) });
    menuItems.push({ type: 'separator' });
    menuItems.push(contextMenu.createMenuItem('split-pane-vert', { webContents, tab }));
    menuItems.push(contextMenu.createMenuItem('split-pane-horz', { webContents, tab }));
    if (contextMenu.shouldShowMenuItem('move-pane', { tab })) {
      menuItems.push(contextMenu.createMenuItem('move-pane', { webContents, tab }));
    }
    menuItems.push({ type: 'separator' });
    menuItems.push(contextMenu.createMenuItem('close-pane', { webContents, tab }));
    var menu = Menu.buildFromTemplate(menuItems);
    let bounds = this.layout.getBoundsForPane(pane);
    menu.popup({
      x: bounds.x,
      y: bounds.y + bounds.height - 20,
    });
  }

  // The pane menu's "Split With" submenu: the Space's other open tabs, each moving into a split
  // right of `pane` (moveTabIntoSplit), then a new tab there. Dragging a tab onto the page or onto
  // another tab does the same (fg/shell-window/split-drop.js).
  splitWithMenuItems(pane) {
    var win = this.browserWindow;
    var items = getVisibleTabs(win)
      .filter((other) => canSplitTabs(win, other, this))
      .map((other) => ({
        label: menuLabel(other.title || other.url),
        click: () => moveTabIntoSplit(win, other, this, { paneId: pane.id, edge: 'right' }),
      }));
    if (!items.length) items.push({ label: 'No other open tabs', enabled: false });
    items.push({ type: 'separator' });
    items.push({
      label: 'New Tab',
      click: async () => {
        var url = (await settingsDb.getForSpace(this.spaceId, 'new_tab')) || defaultUrl;
        this.createPane({ url, after: pane, splitDir: 'vert', setActive: true });
        triggerSessionSnapshot(win);
      },
    });
    return items;
  }

  openAttachMenu(paneId) {
    let pane = this.getPaneById(paneId);
    if (!pane) return;

    var menuItems = [];
    if (pane.attachedPane) {
      menuItems.push({
        label: `Detach from ${pane.attachedPane.title}`,
        click: () => {
          pane.setAttachedPane(undefined);
        },
      });
    }
    if (menuItems.length === 0) {
      this.panes.forEach((pane2) => {
        if (pane2 !== pane) {
          menuItems.push({
            label: `Attach to ${pane2.title}`,
            click: () => {
              pane.setAttachedPane(pane2);
            },
          });
        }
      });
    }
    var menu = Menu.buildFromTemplate(menuItems);
    menu.popup();
  }

  // state fetching
  // =

  // helper called by UIs to pull latest state if a change event has occurred
  // eg called by the bookmark systems after the bookmark state has changed
  async refreshState() {
    await Promise.all(this.panes.map((p) => p.refreshState()));
  }

  // events
  // =

  emitTabUpdateState(pane) {
    if (this.isHidden || !this.browserWindow || this.browserWindow.isDestroyed()) return;
    // if (!pane.isActive) return
    emitUpdateState(this);
  }

  emitPaneUpdateState() {
    if (this.isHidden || !this.browserWindow || this.browserWindow.isDestroyed()) return;
    emitUpdatePanesState(this);
  }

  createTab(url: string, opts: CreateTabOpts) {
    create(this.browserWindow, url, opts);
  }
}

// exported api
// =

export async function setup() {
  // A Space another Device added to the Vault (hyper/vault.ts) appears in every window's Space list,
  // and one it deleted (or left) goes, tabs and all.
  vault.events.on('spaces-synced', async (res) => {
    for (const { id, into } of res?.deleted || []) {
      if (into) await foldSpace(id, into).catch(() => {});
      else await dropSpace(id).catch(() => {});
    }
    emitReplaceStateAllWindows();
  });
  // A Space's pinned pages changed, here or on another Device (space-pins.ts).
  spacePins.events.on('changed', ({ spaceId }) => reconcileSpacePins(spaceId));
  // A Space's sidebar widgets changed (sidebar-widgets.ts): each window showing that Space resizes
  // its shelf, and puts the shelf in or takes it out.
  sidebarWidgets.events.on('changed', ({ spaceId }) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.getParentWindow() || getWindowActiveSpaceId(win) !== spaceId) continue;
      emitSidebarShelf(win);
    }
  });
  // defaultUrl stays as the hardcoded 'nomad://desktop/'.
  // Per-space new tab URLs are resolved at the RPC call site (createTab).

  // listen for webContents messages
  ipcMain.on('NOMAD_SCRIPTCLOSE_SELF', (e) => {
    var tab = findTab(e.sender);
    if (tab) {
      var pane = tab.findPane(e.sender);
      if (pane) tab.removePane(pane);
    }
    e.returnValue = false;
  });
  // ~ on a page of a drive the user can edit (webview-preload/terminal-key.ts): open or close the
  // drive terminal under that page (../terminal.ts).
  ipcMain.on('nomad-terminal:toggle', (e) => {
    var tab = findTab(e.sender);
    var pane = tab && tab.findPane(e.sender);
    if (pane) terminal.toggleFromKey(tab, pane);
  });
  // A two-finger swipe on a touchpad (webview-preload/swipe-nav.ts): which way the page's tab can
  // go, and going there. Only the pane's own webContents is moved.
  ipcMain.handle('nomad-swipe-nav:can', (e) => {
    var tab = findTab(e.sender);
    var pane = tab && tab.findPane(e.sender);
    if (!pane) return { back: false, forward: false };
    const nav = e.sender.navigationHistory;
    return { back: nav.canGoBack(), forward: nav.canGoForward() };
  });
  ipcMain.on('nomad-swipe-nav:go', (e, dir) => {
    var tab = findTab(e.sender);
    var pane = tab && tab.findPane(e.sender);
    if (!pane) return;
    const nav = e.sender.navigationHistory;
    if (dir === 'back' && nav.canGoBack()) nav.goBack();
    else if (dir === 'forward' && nav.canGoForward()) nav.goForward();
  });
  ipcMain.on('NOMAD_WC_FOCUSED', (e) => {
    // when a pane is focused, we want to set it as the
    // active pane of its tab
    for (let winId in activeTabs) {
      for (let tab of activeTabs[winId]) {
        var pane = tab.findPane(e.sender);
        if (pane) {
          if (tab.activePane !== pane) {
            tab.setActivePane(pane);
          }
          return;
        }
      }
    }
  });

  // track daemon connectivity
  hyper.daemon.on('daemon-restored', () => emitReplaceStateAllWindows());
  hyper.daemon.on('daemon-stopped', () => emitReplaceStateAllWindows());

  // track peer-counts
  function iterateTabs(cb) {
    for (let winId in activeTabs) {
      for (let tab of activeTabs[winId]) {
        cb(tab);
      }
    }
  }
  // The location bar's Draft icon follows the shown Drive's Draft as it changes (the AI staging a
  // file, a Publish from the editor), so it shows without a reload (draft-watch.ts).
  drafts.events.on(
    'changed',
    draftRefresher((baseKey) => {
      const refresh = (tab) => {
        for (const pane of tab.panes) {
          if (pane.driveInfo?.key === baseKey) pane.refreshDraftState().catch(() => {});
        }
      };
      iterateTabs(refresh);
      backgroundTabs.forEach(refresh);
    })
  );
  // The location bar's Mods button follows Mods changed here or on another Device.
  mods.events.on('changed', () => {
    iterateTabs((tab) => {
      for (const pane of tab.panes) pane.emitUpdateState();
    });
  });
  // The site button's robot follows the AI chats, Jobs and programs using the page (page-access.ts).
  pageAccess.events.on('changed', (wcId) => {
    iterateTabs((tab) => {
      for (const pane of tab.panes) if (pane.webContents?.id === wcId) pane.emitUpdateState();
    });
  });
  // The location bar's Persona icon and the Spaces button's Persona follow Personas and Sessions
  // changed here or on another Device (ADR-0031).
  personas.events.on('changed', () => {
    iterateTabs((tab) => {
      for (const pane of tab.panes) pane.emitUpdateState();
    });
    emitReplaceStateAllWindows();
  });
  // The location bar's name follows names kept, renamed or removed here or on another Device.
  names.events.on('changed', () => {
    iterateTabs((tab) => {
      for (const pane of tab.panes) pane.emitUpdateState();
    });
  });

  hyper.drives.on('updated', ({ details }) => {
    iterateTabs((tab) => {
      if (tab.driveInfo && tab.driveInfo.url === details.url) {
        tab.refreshState();
      }
    });
  });
}

export function getAll(win) {
  win = getTopWindow(win);
  return activeTabs[win.id] || [];
}

/** The Spaces the windows show (the last one used, before any window opened). */
export function shownSpaceIds(): number[] {
  const ids = Object.keys(activeTabs)
    .map((id) => BrowserWindow.fromId(Number(id)))
    .filter((w) => w && !w.isDestroyed())
    .map((w) => getWindowActiveSpaceId(w));
  return ids.length ? [...new Set<number>(ids)] : [spacesDb.getCachedActiveId()];
}

export function getWindowActiveSpaceId(win) {
  win = getTopWindow(win);
  if (windowActiveSpaceId[win.id] === undefined) {
    windowActiveSpaceId[win.id] = spacesDb.getCachedActiveId();
  }
  return windowActiveSpaceId[win.id];
}

export function getWindowActiveSpace(win) {
  const id = getWindowActiveSpaceId(win);
  return spacesDb.getCachedAll().find((s) => s.id === id) || spacesDb.getCachedActive();
}

// Returns only the tabs visible in the active space (used for frontend index mapping)
export function getVisibleTabs(win) {
  win = getTopWindow(win);
  const activeSpaceId = getWindowActiveSpaceId(win);
  return (activeTabs[win.id] || []).filter((tab) => tab.spaceId === activeSpaceId);
}

// The window's tabs in the Space it shows, most recently used first: what Ctrl+Tab lists.
export function getRecentTabs(win) {
  win = getTopWindow(win);
  recentTabs[win.id] = recentOrder(recentTabs[win.id] || [], getAll(win)); // drops closed tabs
  return recentOrder(recentTabs[win.id], getVisibleTabs(win));
}

export function getAllAcrossWindows() {
  return activeTabs;
}

export function getByIndex(win, index) {
  win = getTopWindow(win);
  if (index === 'active') return getActive(win);
  return getVisibleTabs(win)[index];
}

export function getIndexOfTab(win, tab) {
  win = getTopWindow(win);
  return getVisibleTabs(win).indexOf(tab);
}

export function getAllPinned(win) {
  win = getTopWindow(win);
  return getAll(win).filter((p) => p.isPinned);
}

export function getActive(win) {
  win = getTopWindow(win);
  return getAll(win).find((tab) => tab.isActive);
}

export function findTab(webContents) {
  for (let winId in activeTabs) {
    for (let tab of activeTabs[winId]) {
      if (tab.findPane(webContents)) {
        return tab;
      }
    }
  }
  for (let tab of backgroundTabs) {
    if (tab.findPane(webContents)) {
      return tab;
    }
  }
}

export function findContainingWindow(webContents) {
  for (let winId in activeTabs) {
    for (let v of activeTabs[winId]) {
      if (v.findPane(webContents)) {
        return v.browserWindow;
      }
    }
  }
  for (let winId in preloadedNewTabs) {
    if (preloadedNewTabs[winId].findPane(webContents)) {
      return preloadedNewTabs[winId].browserWindow;
    }
  }
}

export interface CreateTabOpts {
  setActive?: boolean;
  setActiveBySettings?: boolean;
  isPinned?: boolean;
  pinUrl?: string | null;
  focusLocationBar?: boolean;
  adjacentActive?: boolean;
  tabIndex?: number;
  initialPanes?: any;
  fromSnapshot?: any;
  quietLoad?: boolean;
  deferLoad?: boolean;
  addedPaneUrls?: any;
  spaceId?: number;
  groupId?: string | null;
  /** Show this webContents a page opened (Pane.onWindowOpen) instead of loading `url`. */
  opened?: WebContents;
  /** The tab whose page opened this one: closing this one goes back to it (remove). */
  openerTab?: Tab;
}

export function create(
  win: BrowserWindow | undefined,
  url?: string,
  opts: CreateTabOpts = {
    setActive: false,
    setActiveBySettings: false,
    isPinned: false,
    focusLocationBar: false,
    adjacentActive: false,
    tabIndex: undefined,
    initialPanes: undefined,
    fromSnapshot: undefined,
    quietLoad: false,
    addedPaneUrls: undefined,
    spaceId: undefined,
  }
): Tab | undefined {
  url = url || defaultUrl;
  if (url.startsWith('devtools://')) {
    return; // dont create tabs for this
  }
  win = getTopWindow(win);

  // Eagerly capture the active space for this window on first tab creation
  if (windowActiveSpaceId[win.id] === undefined) {
    windowActiveSpaceId[win.id] = spacesDb.getCachedActiveId();
  }

  // Air Traffic Control: a URL-routing rule can send this tab to a specific Space, overriding
  // the window's active one — but never for an explicit spaceId, a restored snapshot, or a blank
  // new tab (there's no URL yet to route on).
  const explicitSpaceId = opts.spaceId || opts.fromSnapshot?.spaceId;
  let routedSpaceId;
  // (A page's own window.open() stays in the opener's Space: its webContents is in that session.)
  if (!explicitSpaceId && !opts.opened && url !== defaultUrl) {
    const candidate = resolveRoutedSpaceId(url, settingsDb.getCached('url_routing_rules'));
    if (candidate !== undefined && spacesDb.getCachedAll().some((s) => s.id === candidate)) {
      routedSpaceId = candidate;
    }
  }

  // If another window is already showing the routed Space, open the tab there and bring that
  // window forward, leaving this window's Space alone.
  if (routedSpaceId !== undefined && routedSpaceId !== windowActiveSpaceId[win.id]) {
    const other = findWindowShowingSpace(routedSpaceId, win);
    if (other) {
      win = other;
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
      opts = { ...opts, tabIndex: undefined }; // an index into the other window's tabs
    }
  }

  var tabs = (activeTabs[win.id] = activeTabs[win.id] || []);
  tabGroups[win.id] = tabGroups[win.id] || [];

  // resolve space for this tab
  const spaceId = explicitSpaceId || routedSpaceId || getWindowActiveSpaceId(win);
  const space = spacesDb.getCachedAll().find((s) => s.id === spaceId);
  const partition =
    opts.fromSnapshot?.partition !== undefined
      ? opts.fromSnapshot.partition
      : (space?.partition ?? '');

  // A matched rule switches this window into the routed Space (so the tab strip/sidebar and the
  // new tab agree on what's showing) and persists it like a normal space switch, best-effort.
  if (routedSpaceId !== undefined && routedSpaceId !== windowActiveSpaceId[win.id]) {
    enterSpace(win, routedSpaceId);
  }

  var tab;
  var preloadedNewTab = preloadedNewTabs[win.id];
  var loadWhenReady = false;
  if (
    !opts.initialPanes &&
    !opts.fromSnapshot &&
    !opts.opened &&
    url === defaultUrl &&
    !opts.isPinned &&
    preloadedNewTab &&
    preloadedNewTab.spaceId === spaceId
  ) {
    // use the preloaded tab (only if it belongs to the same space)
    tab = preloadedNewTab;
    tab.isHidden = false; // no longer hidden
    preloadedNewTab = preloadedNewTabs[win.id] = null;
  } else {
    // create a new tab
    tab = new Tab(win, {
      isPinned: opts.isPinned,
      pinUrl: opts.pinUrl,
      initialPanes: opts.initialPanes,
      fromSnapshot: opts.fromSnapshot,
      quietLoad: opts.quietLoad,
      deferLoad: opts.deferLoad,
      spaceId,
      partition,
      opened: opts.opened,
      openerTab: opts.openerTab,
    });
    loadWhenReady = !opts.opened; // Chromium is already loading the page in it
  }

  // add to active tabs
  if (opts.isPinned) {
    tabs.splice(indexOfLastPinnedTabInSpace(win, tab.spaceId), 0, tab);
  } else {
    let tabIndex =
      typeof opts.tabIndex !== 'undefined' && opts.tabIndex !== -1 ? opts.tabIndex : undefined;
    if (opts.adjacentActive) {
      let active = getActive(win);
      let lastPinIndex = indexOfLastPinnedTabInSpace(win, spaceId);
      tabIndex = active ? tabs.indexOf(active) : undefined;
      if (tabIndex === -1) tabIndex = undefined;
      else if (tabIndex < lastPinIndex) tabIndex = lastPinIndex;
      else tabIndex++;
    } else if (typeof tabIndex === 'undefined' && newTabsOnTop(win)) {
      tabIndex = indexOfLastPinnedTabInSpace(win, spaceId);
    }
    if (typeof tabIndex !== 'undefined') {
      tabs.splice(tabIndex, 0, tab);
    } else {
      tabs.push(tab);
    }
  }
  if (loadWhenReady && !opts.initialPanes && !opts.fromSnapshot) {
    // NOTE
    // `loadURL()` triggers some events (eg app.on('web-contents-created'))
    // which need to be handled *after* the tab is added to the listing
    // thus this `loadWhenReady` logic
    // -prf
    tab.loadURL(url);
  }

  // make active if requested, or if none others are
  let shouldSetActive = opts.setActive;
  if (opts.setActiveBySettings) {
    shouldSetActive = Boolean(Number(settingsDb.getCached('new_tabs_in_foreground')));
  }
  // a routed tab always surfaces — that's the point of sending it to another Space
  if (routedSpaceId !== undefined) shouldSetActive = true;
  // A session being restored picks its active tab at the end (initializeWindowFromSnapshot), so
  // the first restored tab doesn't load just for being first.
  if (shouldSetActive || (!getActive(win) && !opts.deferLoad)) {
    setActive(win, tab);
  }
  emitReplaceState(win);

  if (opts.focusLocationBar) {
    win.webContents.send('command', 'focus-location');
  }

  if (opts.addedPaneUrls) {
    for (let addedUrl of opts.addedPaneUrls) {
      tab.createPane({ url: addedUrl });
    }
  }

  // create a new preloaded tab if needed
  if (!preloadedNewTab) {
    createPreloadedNewTab(win);
  }

  return tab;
}

// Split view: can `source`'s pages move into `target`'s split? Both in this window, in one Space
// and session (a page can't change session), and neither pinned (a pin is one page).
export function canSplitTabs(win, source, target) {
  win = getTopWindow(win);
  var tabs = getAll(win);
  return Boolean(
    source &&
    target &&
    source !== target &&
    tabs.includes(source) &&
    tabs.includes(target) &&
    !source.isPinned &&
    !target.isPinned &&
    source.spaceId === target.spaceId &&
    source.partition === target.partition
  );
}

const SPLIT_EDGES = ['left', 'right', 'top', 'bottom'];

// Move every page of `source` into `target`'s split, beside the pane `paneId` on `edge` (beside
// the last column when no pane is named), then drop the emptied tab without closing its pages.
// The tab strip, the sidebar and the page call it when a tab is dropped (fg/shell-window/split-
// drop.js), and so does the pane menu's "Split With" submenu (splitWithMenuItems).
export function moveTabIntoSplit(
  win,
  source,
  target,
  { paneId, edge }: { paneId?: number; edge?: SplitEdge } = {}
) {
  win = getTopWindow(win);
  if (!canSplitTabs(win, source, target)) return false;
  var anchor = paneId !== undefined && paneId !== null ? target.getPaneById(paneId) : undefined;
  if (!anchor || !SPLIT_EDGES.includes(edge)) {
    var lastStack = target.layout.stacks[target.layout.stacks.length - 1];
    anchor = anchor || lastStack?.panes[0];
    edge = SPLIT_EDGES.includes(edge) ? edge : 'right';
  }
  var moving = source.layout.stacks.flatMap((stack) => stack.panes);
  if (!moving.length) return false;

  // the pages show again in the target, so end the drop preview first
  for (let tab of getAll(win)) tab.setDropPreview(false);

  // take the source tab out of the window, keeping its pages
  var tabs = getAll(win);
  tabs.splice(tabs.indexOf(source), 1);
  source.deactivate();
  prompts.close(source);
  permPrompt.close(source);
  modals.close(source);
  for (let pane of moving) source.releasePane(pane);
  var bySpace = lastActiveTabBySpace[win.id];
  if (bySpace && bySpace[source.spaceId] === source) delete bySpace[source.spaceId];

  // put them in the target, in order: each next one after the one before it
  var next = edge === 'top' || edge === 'bottom' ? 'bottom' : 'right';
  moving.forEach((pane, i) => {
    target.insertPane(pane, i === 0 ? { anchor, edge } : { anchor: moving[i - 1], edge: next });
  });
  target.setActivePane(moving[0]);

  if (target.isActive) target.resize();
  else setActive(win, target);
  moving[0].focus();
  emitReplaceState(win);
  triggerSessionSnapshot(win);
  return true;
}

// A tab title for a native menu: one line, not too long, and no '&' read as an accelerator.
function menuLabel(text) {
  text = String(text || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length > 60) text = text.slice(0, 59) + '…';
  return text.replace(/&/g, '&&');
}

// A shell window, other than `exclude`, whose active Space is `spaceId`.
function findWindowShowingSpace(spaceId, exclude) {
  for (const id in windowActiveSpaceId) {
    if (windowActiveSpaceId[id] !== spaceId) continue;
    const w = BrowserWindow.fromId(Number(id));
    if (!w || w.isDestroyed() || w === exclude || !activeTabs[w.id]) continue;
    return w;
  }
}

export function createBg(url, opts = { fromSnapshot: undefined }) {
  var tab = new Tab(undefined, {
    isHidden: true,
    fromSnapshot: opts.fromSnapshot,
  });
  if (url && !opts.fromSnapshot) tab.loadURL(url);
  backgroundTabs.push(tab);
  app.emit('custom-background-tabs-update', backgroundTabs);
  for (let win of BrowserWindow.getAllWindows()) {
    emitReplaceState(win);
  }
}

export async function minimizeToBg(win, tab) {
  win = getTopWindow(win);
  var tabs = getAll(win);
  var i = tabs.indexOf(tab);
  if (i == -1) {
    return console.warn('tabs/manager minimize() called for missing tab', tab);
  }

  // do minimize animation
  win.webContents.send('command', 'minimize-to-bg-anim');

  // set new active if that was
  if (tab.isActive && tabs.length > 1) {
    setActive(win, tabs[i + 1] || tabs[i - 1]);
  }

  // move to background
  tabs.splice(i, 1);
  tab.deactivate();
  backgroundTabs.push(tab);
  app.emit('custom-background-tabs-update', backgroundTabs);

  tab.isPinned = false;
  tab.pinUrl = null;
  tab.isHidden = true;
  tab.browserWindow = undefined;

  // create a new empty tab if that was the last one
  if (tabs.length === 0) return create(win, undefined, { setActive: true });
  emitReplaceState(win);
}

export async function restoreBgTabByIndex(win, index) {
  win = getTopWindow(win);
  var tabs = getAll(win);

  var tab = backgroundTabs[index];
  if (!tab) return;
  backgroundTabs.splice(index, 1);
  app.emit('custom-background-tabs-update', backgroundTabs);

  if (tab.isPinned || newTabsOnTop(win)) {
    tabs.splice(indexOfLastPinnedTabInSpace(win, tab.spaceId), 0, tab);
  } else {
    tabs.push(tab);
  }
  tab.isHidden = false;
  tab.browserWindow = win;
  setActive(win, tab);
  emitReplaceState(win);
}

// `moved`: the tab went to another Space (moveTabToSpace), which already asked the pages'
// beforeunload, so it isn't asked again or kept as a closed tab.
// `force`: Force Close Tab (forceRemove). The pages aren't asked, and the tab leaves the list
// even if closing one of its pages throws. A plain close that throws falls back to the same.
// `keep: false`: not kept as a closed tab (the unused new tab page Undo closes again).
export async function remove(win, tab, { moved = false, force = false, keep = true } = {}) {
  win = getTopWindow(win);
  var wasActive = tab.isActive;

  var tabs = getAll(win);
  var i = tabs.indexOf(tab);
  if (i == -1) {
    return console.warn('tabs/manager remove() called for missing tab', tab);
  }

  // record position in the visible (same-space) list before removal
  var visibleBeforeRemoval = getVisibleTabs(win);
  var visibleIndex = visibleBeforeRemoval.indexOf(tab);

  if (!moved && !force) {
    for (let pane of tab.panes) {
      if (!(await runBeforeUnload(pane.webContents))) {
        return;
      }
    }
    // A Force Close (or another close) may have taken it while its pages answered.
    i = tabs.indexOf(tab);
    if (i === -1) return;
  }

  // save, in case the user wants to restore it
  var closed;
  if (tab.panes.length && !moved && keep) {
    try {
      closed = addTabToClosedItems(tab, closedPlace(tabs, tab));
    } catch (e) {
      console.warn('tabs/manager remove(): could not keep the closed tab', e);
    }
  }

  tabs.splice(i, 1);
  if (force) {
    tab.forceDestroy();
  } else {
    try {
      tab.destroy();
    } catch (e) {
      // Out of the list already: don't leave its pages on screen or the tab in the tab strip.
      console.warn('tabs/manager remove(): closing the tab failed, forcing it', e);
      tab.forceDestroy();
    }
  }

  // close the window if that was the last tab across all spaces
  if (tabs.length === 0) return win.close();

  // set new active if this was the active tab — always stay within the same space
  if (wasActive) {
    var visibleAfterRemoval = getVisibleTabs(win);
    if (visibleAfterRemoval.length > 0) {
      // back to the tab that opened this one, if it was used last (a sign-in tab closing itself);
      // else the tab at the same position, or the last one
      var next =
        openerToShow(tab.openerTab, recentOrder(recentTabs[win.id] || [], visibleAfterRemoval)) ||
        visibleAfterRemoval[visibleIndex] ||
        visibleAfterRemoval[visibleAfterRemoval.length - 1];
      setActive(win, next);
    } else {
      // no tabs left in this space — open a new one
      var replacement = create(win, defaultUrl, { setActive: true, spaceId: tab.spaceId });
      if (closed) closed.replacement = replacement;
    }
  }

  emitReplaceState(win);
  // The sidebar offers to undo it for a few seconds (reopenClosedTab).
  if (closed) emit(win, 'tab-closed', closedTabNotice(closed.closedId, closed));
}

// Force Close Tab: close it without asking its pages (beforeunload) and without letting an error
// keep it open.
export function forceRemove(win, tab) {
  return remove(win, tab, { force: true });
}

export async function destroyAll(win) {
  for (let t of activeTabs[win.id] || []) {
    t.destroy();
  }
  delete activeTabs[win.id];
  delete windowActiveSpaceId[win.id];
  delete windowSpaceHistory[win.id];
}

export async function removeAllExcept(win, tab) {
  win = getTopWindow(win);
  var tabs = getAll(win).slice(); // .slice() to duplicate the list
  for (let t of tabs) {
    if (t !== tab) {
      await remove(win, t);
    }
  }
}

export async function removeAllToRightOf(win, tab) {
  win = getTopWindow(win);
  var toRemove = [];
  var tabs = getAll(win);
  let index = tabs.indexOf(tab);
  for (let i = 0; i < tabs.length; i++) {
    if (i > index) toRemove.push(tabs[i]);
  }
  for (let t of toRemove) {
    await remove(win, t);
  }
}

export function setActive(win, tab) {
  win = getTopWindow(win);
  if (typeof tab === 'number') {
    tab = getByIndex(win, tab);
  }
  if (!tab) return;

  // deactivate the old tab
  var active = getActive(win);
  if (active && active === tab) {
    return;
  }

  tab.activate();
  if (active) {
    active.deactivate();
  }
  lastSelectedTabIndex[win.id] = getAll(win).indexOf(active);

  // track last active tab per space
  if (tab.spaceId) {
    if (!lastActiveTabBySpace[win.id]) lastActiveTabBySpace[win.id] = {};
    lastActiveTabBySpace[win.id][tab.spaceId] = tab;
  }

  windowMenu.onSetCurrentLocation(win);
  emitReplaceState(win);
  // Record the switch, so a restart reopens on this tab. Skipped mid-restore: the snapshot would
  // hold only the tabs recreated so far.
  if (!restoringWindows.has(win.id)) triggerSessionSnapshot(win);
}

export function resize(win) {
  var active = getActive(win);
  if (active) active.resize();
}

export function initializeWindowFromSnapshot(win, snapshot) {
  win = getTopWindow(win);
  // Capture the current active space for this window before any other window's
  // setActiveSpace call can mutate spacesDb.activeSpaceId.
  if (windowActiveSpaceId[win.id] === undefined) {
    windowActiveSpaceId[win.id] = spacesDb.getCachedActiveId();
  }
  // snapshot may be the old array format or new {pages, groups} object
  const pages = Array.isArray(snapshot) ? snapshot : snapshot.pages || [];
  const groups = Array.isArray(snapshot) ? [] : snapshot.groups || [];
  tabGroups[win.id] = groups;
  restoringWindows.add(win.id);
  let restoredActive;
  try {
    for (let page of pages) {
      if (typeof page === 'string') {
        // legacy compat- pages were previously just url strings
        create(win, page);
        continue;
      }
      // Restored tabs load when they are first opened (Pane.defer); a tab that's shown loads at
      // once, without a spinner each (Pane.loadURL `quiet`).
      const tab = create(win, null, {
        isPinned: page.isPinned,
        fromSnapshot: page,
        quietLoad: true,
        deferLoad: true,
      });
      if (!tab) continue;
      if (page.isSpaceActive && tab.spaceId) {
        lastActiveTabBySpace[win.id] = lastActiveTabBySpace[win.id] || {};
        lastActiveTabBySpace[win.id][tab.spaceId] = tab;
      }
      if (page.isActive) restoredActive = tab;
    }
    // Show the tab that was active when the window closed, or else this space's last active tab, as
    // long as it is in the space the window opens on; else the space's first tab. Only it loads now.
    const spaceId = getWindowActiveSpaceId(win);
    const target =
      restoredActive && restoredActive.spaceId === spaceId
        ? restoredActive
        : lastActiveTabBySpace[win.id]?.[spaceId];
    const shown = target || getVisibleTabs(win)[0];
    if (shown) setActive(win, shown);
    else if (getAll(win).length) create(win, defaultUrl, { setActive: true, spaceId });
  } finally {
    restoringWindows.delete(win.id);
  }
  assignGroupSpaces(win);
  triggerSessionSnapshot(win);
}

export function initializeBackgroundFromSnapshot(snapshot) {
  for (let tab of snapshot.backgroundTabs) {
    if (typeof tab === 'string') {
      // legacy compat- pages were previously just url strings
      createBg(tab);
    } else {
      createBg(null, {
        fromSnapshot: tab,
      });
    }
  }
}

export function takeSnapshot(win) {
  win = getTopWindow(win);
  return {
    pages: getAll(win).map((tab) => tab.getSessionSnapshot()),
    groups: tabGroups[win.id] || [],
  };
}

export function triggerSessionSnapshot(win) {
  win.emit('custom-pages-updated', takeSnapshot(win));
}

// Move `tab` to the Space `spaceId` in its window (the tab menu's Move to Space). A page can't
// change session, so its pages open again in the new Space's session, waiting to load until the
// tab is shown, with their split view and titles; the window stays on the Space it shows. A
// pinned tab takes its pin along where both Spaces' pins can be changed, else it arrives as an
// ordinary tab. Resolves false when nothing moved (no such Space, or a page said stay).
// `carryPin: false` moves a pinned tab as a plain one and leaves its pin where it is (foldSpace).
export async function moveTabToSpace(win, tab, spaceId, { carryPin = true } = {}) {
  win = getTopWindow(win);
  var space = spacesDb.getCachedAll().find((s) => s.id === spaceId);
  if (!tab || !space || space.id === tab.spaceId || !getAll(win).includes(tab)) return false;

  // the pages are about to unload: let one with unsaved work ask first
  for (let pane of tab.panes) {
    if (!(await runBeforeUnload(pane.webContents))) return false;
  }
  if (!getAll(win).includes(tab)) return false; // closed while it asked

  var fromSpaceId = tab.spaceId;
  var pinHref =
    carryPin && tab.isPinned && tab.pinUrl && spacePins.canWrite(fromSpaceId) && spacePins.canWrite(space.id)
      ? tab.pinUrl
      : null;
  var snapshot = movedSnapshot(tab.getSessionSnapshot(), space, pinHref);
  var title = tab.title;

  var moved = create(win, null, {
    fromSnapshot: snapshot,
    spaceId: space.id,
    isPinned: Boolean(pinHref),
    pinUrl: pinHref,
    deferLoad: true,
    setActive: false,
  });
  await remove(win, tab, { moved: true });
  // a pinned tab carries its pin: out of this Space's pins, into the other's
  if (pinHref) {
    spacePins.unpin(fromSpaceId, pinHref).catch((err) => showPinError(win, err));
    spacePins.pin(space.id, pinHref, title).catch((err) => {
      showPinError(win, err);
      if (moved.isPinned && moved.pinUrl === pinHref) setTabPinned(win, moved, false);
    });
  }
  triggerSessionSnapshot(win);
  return true;
}

// The tab menu's Move to Space submenu: every other Space, with a dot in its color.
function moveToSpaceMenuItems(win, tab) {
  var targets = moveTargets(spacesDb.getCachedAll(), tab.spaceId);
  if (!targets.length) return [];
  return [
    {
      label: 'Move to Space',
      submenu: targets.map((s) => ({
        label: menuLabel(s.name || 'Space'),
        icon: spaceDotIcon(s.color),
        click: () => moveTabToSpace(win, tab, s.id).catch((err) => console.warn('[spaces]', err)),
      })),
    },
  ];
}

function spaceDotIcon(color) {
  var small = colorDot(color, 16);
  var large = colorDot(color, 32);
  if (!small || !large) return undefined;
  var img = nativeImage.createFromBitmap(small, { width: 16, height: 16, scaleFactor: 1 });
  img.addRepresentation({ buffer: large, width: 32, height: 32, scaleFactor: 2 });
  return img;
}

export async function popOutTab(tab) {
  var newWin = createShellWindow();
  await new Promise((r) => newWin.once('custom-pages-ready', r));
  transferTabToWindow(tab, newWin);
  removeAllExcept(newWin, tab);
}

export function transferTabToWindow(tab, targetWindow) {
  var sourceWindow = tab.browserWindow;

  // find
  var sourceTabs = getAll(sourceWindow);
  var i = sourceTabs.indexOf(tab);
  if (i == -1) {
    return console.warn('tabs/manager transferTabToWindow() called for missing tab', tab);
  }

  // remove
  var shouldCloseSource = false;
  sourceTabs.splice(i, 1);
  if (sourceTabs.length === 0) {
    shouldCloseSource = true;
  } else {
    if (tab.isActive) {
      // the Space's last tab, or a new tab when that was the Space's only one
      if (getVisibleTabs(sourceWindow).length) changeActiveToLast(sourceWindow);
      else create(sourceWindow, defaultUrl, { setActive: true, spaceId: tab.spaceId });
    }
    emitReplaceState(sourceWindow);
  }

  // transfer to the new window
  tab.transferWindow(targetWindow);
  var targetTabs = getAll(targetWindow);
  if (tab.isPinned) {
    targetTabs.splice(indexOfLastPinnedTabInSpace(targetWindow, tab.spaceId), 0, tab);
  } else {
    targetTabs.push(tab);
  }
  emitReplaceState(targetWindow);

  if (shouldCloseSource) {
    sourceWindow.close();
  }
}

// Pin or unpin a tab. A pin belongs to the tab's Space and syncs to the user's other Devices
// (space-pins.ts): the tab is bound to it, and the pin stays when the tab is closed.
export function togglePinned(win, tab: Tab, at?: number) {
  win = getTopWindow(win);
  if (tab.isPinned) {
    const href = tab.pinUrl;
    setTabPinned(win, tab, false);
    if (href) {
      spacePins.unpin(tab.spaceId, href).catch((err) => showPinError(win, err));
    }
  } else {
    const href = normalizePinUrl(tab.url);
    setTabPinned(win, tab, true, href);
    spacePins.pin(tab.spaceId, href, tab.title, at).catch((err) => {
      showPinError(win, err);
      // Not pinned in the Space, so don't keep it pinned here either.
      if (tab.isPinned && tab.pinUrl === href) setTabPinned(win, tab, false);
    });
  }
}

// Pin a pinned tab again at the page it is on now, in the same place among the Space's pins (a
// pin saved at a sign-in or redirect page). Its old pin goes; on error the tab keeps it.
export function repinTab(win, tab: Tab) {
  win = getTopWindow(win);
  if (!canRepin(tab)) return;
  const from = tab.pinUrl;
  const to = normalizePinUrl(tab.url);
  // Bound first, so the Space's new pins find this tab bound to the new one, not unpin it.
  tab.pinUrl = to;
  emitReplaceState(win);
  spacePins.repin(tab.spaceId, from, to, tab.title).catch((err) => {
    showPinError(win, err);
    if (tab.isPinned && tab.pinUrl === to) {
      tab.pinUrl = from;
      emitReplaceState(win);
    }
  });
}

// Move a tab in or out of its Space's pinned tabs (the start of the Space's tab list).
function setTabPinned(win, tab, pinned, pinUrl = null) {
  var tabs = getAll(win);
  var oldIndex = tabs.indexOf(tab);
  if (oldIndex !== -1 && tab.isPinned !== pinned) {
    // move tab to the "end" of the pinned tabs within its space
    var newIndex = indexOfLastPinnedTabInSpace(win, tab.spaceId);
    if (oldIndex < newIndex) newIndex--;
    tabs.splice(oldIndex, 1);
    tabs.splice(newIndex, 0, tab);
  }
  tab.isPinned = pinned;
  tab.pinUrl = pinned ? pinUrl : null;
  emitReplaceState(win);
}

function showPinError(win, err) {
  console.warn('[space-pins]', err);
  if (win && !win.isDestroyed()) {
    dialog
      .showMessageBox(win, {
        type: 'warning',
        message: 'Could not change this Space’s pinned pages',
        detail: err?.message || String(err),
      })
      .catch(() => {});
  }
}

// A Space's pins changed (here, or on another Device): bind, unpin and migrate its pinned tabs in
// every window, then redraw.
function reconcileSpacePins(spaceId) {
  if (!spacePins.isLoaded(spaceId)) return;
  const hrefs = spacePins.forSpace(spaceId).map((p) => p.href);
  const adopt = [];
  for (const win of BrowserWindow.getAllWindows()) {
    if (!activeTabs[win.id]) continue;
    const spaceTabs = getAll(win).filter((t) => t.spaceId === spaceId);
    const plan = reconcileTabs(spaceTabs, hrefs);
    // A Space this Device can only view: leave its own pinned tabs as they are (they show as tiles
    // of their own), since it can't add them to the Space's pins.
    if (!spacePins.canWrite(spaceId)) {
      plan.unpin = plan.unpin.filter((i) => spaceTabs[i].pinUrl);
      plan.bind = [];
      plan.add = [];
    }
    for (const { index, href } of plan.bind) spaceTabs[index].pinUrl = href;
    for (const href of plan.add) {
      const t = spaceTabs.find((t) => t.pinUrl === href);
      adopt.push({ url: href, title: t?.title });
    }
    for (const index of plan.unpin) setTabPinned(win, spaceTabs[index], false);
    emitReplaceState(win);
  }
  // Tabs pinned before the pins were read (or before pins synced at all) become the Space's pins.
  if (adopt.length && spacePins.canWrite(spaceId)) {
    spacePins.pinAll(spaceId, adopt).catch((err) => console.warn('[space-pins] adopt failed', err));
  }
}

// Open a Space pin: its tab if one is open in this window, else a new pinned tab for it.
export function openPin(win, href, { setActive: activate = true } = {}) {
  win = getTopWindow(win);
  href = normalizePinUrl(href);
  const spaceId = getWindowActiveSpaceId(win);
  const existing = getVisibleTabs(win).find((t) => t.isPinned && t.pinUrl === href);
  if (existing) {
    if (activate) setActive(win, existing);
    return existing;
  }
  return create(win, href, { isPinned: true, pinUrl: href, spaceId, setActive: activate });
}

// A link from another app to a pinned page shows its pinned tab, the way Arc does, instead of a
// second tab with the same page (which looks like nothing happened when the pinned tab is the one
// in front): the tab is shown, and goes back to the pinned page if it has moved on; a pin with no
// open tab opens its pinned tab. The Space the window shows is looked in first, then the other
// Spaces, and a pin in another Space switches the window there; a URL-routing rule that matches the
// link names the one Space to look in (pinnedLinkSpaces in app/lib/open-in-space.ts). Returns
// undefined when the link is no pinned page there.
export function openPinnedLink(win, url: string): Tab | undefined {
  win = getTopWindow(win);
  const activeId = getWindowActiveSpaceId(win);
  const routed = resolveRoutedSpaceId(url, settingsDb.getCached('url_routing_rules'));
  const allIds = (spacesDb.getCachedAll() || []).map((s) => s.id);
  for (const spaceId of pinnedLinkSpaces(activeId, routed, allIds)) {
    // Another window already showing that Space opens it there, as a routed link does (create).
    const w = (spaceId !== activeId && findWindowShowingSpace(spaceId, win)) || win;
    const tabs = getAll(w).filter((t) => t.spaceId === spaceId);
    const pins = spacePins.forSpace(spaceId).map((p) => p.href);
    const target = pinnedLinkTarget(url, pins, tabs);
    if (!target) continue;
    if (target.index === undefined) {
      enterSpace(w, spaceId);
      return openPin(w, target.href);
    }
    const tab = tabs[target.index];
    // A restored pinned tab that hasn't loaded yet loads the link as it is shown.
    if (tab.primaryPane && normalizePinUrl(tab.url) !== target.href) tab.primaryPane.loadURL(url);
    showTab(w, tab);
    return tab;
  }
  return undefined;
}

export async function loadPins(win) {
  // NOTE
  // this is the legacy code
  // it's here to load the old pins then remove the entry
  // pins are now stored in session state
  win = getTopWindow(win);
  var json = await settingsDb.get('pinned_tabs');
  try {
    JSON.parse(json).forEach((url) => create(win, url, { isPinned: true }));
  } catch (e) {}
  await settingsDb.set('pinned_tabs', undefined);
}

export function reopenLastRemoved(win) {
  win = getTopWindow(win);
  var items = closedItems[win.id] || [];
  var last = items[items.length - 1];
  // A tab of the Space showing goes back where it was, as the sidebar's Undo does.
  if (last?.isTab && reopenClosedTab(win, last.closedId)) return;
  var snap = items.pop();
  if (snap) {
    if (snap.isTab) {
      setActive(win, create(win, null, { fromSnapshot: snap }));
    } else if (snap.isPane) {
      snap.tab.createPane({ url: snap.url });
      setActive(snap.tab.browserWindow, snap.tab);
    }
  }
}

// The sidebar's Undo: open the closed tab numbered `closedId` again where it was, and show it.
// It must still be kept (Reopen Closed Tab may have taken it already) and be in the Space the
// window shows. A pinned tab whose pin was opened again since is just shown. The new tab page
// that closing the Space's last tab opened goes away again if nobody used it. Returns whether
// the tab came back.
export function reopenClosedTab(win, closedId: number): boolean {
  win = getTopWindow(win);
  const items = closedItems[win.id] || [];
  const i = items.findIndex((s) => s.isTab && s.closedId === closedId);
  if (i === -1) return false;
  const snap = items[i];
  const spaceId = getWindowActiveSpaceId(win);
  if (snap.spaceId !== undefined && snap.spaceId !== spaceId) return false;
  items.splice(i, 1);
  const { place, replacement, closedId: _id, isTab: _t, ...snapshot } = snap;
  let tab;
  if (snapshot.isPinned && snapshot.pinUrl) {
    tab = getVisibleTabs(win).find((t) => t.isPinned && t.pinUrl === snapshot.pinUrl);
    if (!tab) {
      tab = create(win, null, {
        fromSnapshot: snapshot,
        isPinned: true,
        pinUrl: snapshot.pinUrl,
        spaceId,
      });
    }
  } else {
    const tabs = getAll(win);
    tab = create(win, null, {
      fromSnapshot: { ...snapshot, isPinned: false },
      tabIndex: placeBack(tabs, place, indexOfLastPinnedTabInSpace(win, spaceId)),
      spaceId,
    });
  }
  if (!tab) return false;
  emit(win, 'tab-reopened', { id: closedId });
  setActive(win, tab);
  if (replacement !== tab && getAll(win).includes(replacement)) {
    if (unusedReplacement(replacement, defaultUrl)) remove(win, replacement, { force: true, keep: false });
  }
  emitReplaceState(win);
  return true;
}

export function reorder(win, oldIndex, newIndex) {
  win = getTopWindow(win);
  if (oldIndex === newIndex) {
    return;
  }
  var tabs = getAll(win);
  var tab = getByIndex(win, oldIndex);
  tabs.splice(oldIndex, 1);
  tabs.splice(newIndex, 0, tab);

  // auto-assign group based on neighbors after the move
  var visible = getVisibleTabs(win);
  var pos = visible.indexOf(tab);
  var before = visible[pos - 1];
  var after = visible[pos + 1];
  if (before?.groupId && before.groupId === after?.groupId) {
    tab.groupId = before.groupId;
  } else if (before?.groupId && !after?.groupId) {
    tab.groupId = before.groupId;
  } else {
    tab.groupId = null;
  }

  emitReplaceState(win);
}

// Put a tab in a group, or take it out of its group (groupId null). The tab moves next to the
// group's other tabs, since the top tab bar draws a group from its run of tabs. `before` is the tab
// to put it in front of; without it, the tab goes after the last tab of the group it joins (or of
// the group it leaves).
export function moveTabToGroup(win, tab, groupId, before = null) {
  win = getTopWindow(win);
  var tabs = getAll(win);
  var from = tabs.indexOf(tab);
  if (from === -1 || tab.isPinned) return;
  var leaving = tab.groupId;
  tabs.splice(from, 1);
  tab.groupId = groupId || null;
  var at = before && before !== tab && !before.isPinned ? tabs.indexOf(before) : -1;
  if (at === -1) {
    var anchor = groupId || leaving;
    var last = -1;
    tabs.forEach((t, i) => {
      if (anchor && t.groupId === anchor) last = i;
    });
    at = last === -1 ? Math.min(from, tabs.length) : last + 1;
  }
  tabs.splice(at, 0, tab);
  emitReplaceState(win);
}

// Open a new tab in a group, and show the group if it was hidden. It goes at the end of the group,
// or at its top in the sidebar layout, where new tabs go on top.
export function createInGroup(win, groupId, url, opts: CreateTabOpts = {}) {
  var group = getTabGroups(win).find((g) => g.id === groupId);
  if (!group) return null;
  group.hidden = false;
  var first = newTabsOnTop(getTopWindow(win))
    ? getAll(win).find((t) => t.groupId === groupId && !t.isPinned)
    : null;
  var tab = create(win, url, opts);
  if (tab) moveTabToGroup(win, tab, groupId, first);
  return tab;
}

// A window's group by id or by name (any case), or a new group with that name.
export function findOrCreateTabGroup(win, nameOrId) {
  var key = String(nameOrId).trim();
  var groups = getTabGroups(win);
  return (
    groups.find((g) => g.id === key) ||
    groups.find((g) => g.name.toLowerCase() === key.toLowerCase()) ||
    createTabGroup(win, key)
  );
}

// Next / Previous Tab, Tab 1–8 and Last Tab move among the tabs of the Space the window shows,
// never into another Space's tabs (which the tab list doesn't show).
export function changeActiveBy(win, offset) {
  win = getTopWindow(win);
  var tabs = getVisibleTabs(win);
  var active = getActive(win);
  if (tabs.length > 1) {
    var i = tabs.indexOf(active);
    if (i === -1) i = offset > 0 ? -1 : 0; // the active tab is in another Space: start at an end

    i += offset;
    if (i < 0) i = tabs.length - 1;
    if (i >= tabs.length) i = 0;

    setActive(win, tabs[i]);
  }
}

export function changeActiveTo(win, index) {
  win = getTopWindow(win);
  var tabs = getVisibleTabs(win);
  if (index >= 0 && index < tabs.length) {
    setActive(win, tabs[index]);
  }
}

export function changeActiveToLast(win) {
  win = getTopWindow(win);
  var tabs = getVisibleTabs(win);
  if (tabs.length) setActive(win, tabs[tabs.length - 1]);
}

export function getPreviousTabIndex(win) {
  var index = lastSelectedTabIndex[win.id];
  if (typeof index !== 'number') return 0;
  if (index < 0 || index >= getAll(win).length) return 0;
  return index;
}

export function openOrFocusDownloadsPage(win) {
  win = getTopWindow(win);
  var tabs = getAll(win);
  var downloadsTab = tabs.find((v) => v.url.startsWith('nomad://library/downloads'));
  if (!downloadsTab) {
    downloadsTab = create(win, 'nomad://library/downloads');
  }
  setActive(win, downloadsTab);
}

// The AI page (nomad://ai/chats) opens a chat in the AI Sidebar of its window: the sidebar opens
// and switches to `sessionId`, or to a new chat when it's null (fg/shell-window/ai-sidebar.js).
// `draft` is text for the new chat's input, left for the user to send.
export function openAiSidebarChat(win, sessionId = null, draft = '') {
  win = getTopWindow(win);
  if (!win) return;
  setAiSidebarOpen(win, true);
  emit(win, 'ai-open-chat', { sessionId: sessionId || null, draft: sessionId ? '' : draft || '' });
}

// A chat was renamed or deleted on the AI page: every window's sidebar refreshes its list, and one
// showing a deleted chat starts a new one.
export function emitAiChatsChanged(change = {}) {
  for (let win of BrowserWindow.getAllWindows()) {
    if (win.getParentWindow()) continue;
    emit(win, 'ai-chats-changed', change);
  }
}

// The window's shelf of sidebar widgets changed size or count: { count, height }.
export function emitSidebarShelf(win) {
  win = getTopWindow(win);
  if (!win || win.isDestroyed()) return;
  emit(win, 'sidebar-shelf', sidebarShelf.stateFor(win));
  sidebarShelf.sync(win);
}

export function emitReplaceStateAllWindows() {
  for (let win of BrowserWindow.getAllWindows()) {
    emitReplaceState(win);
  }
}

export function emitReplaceState(win) {
  win = getTopWindow(win);
  var s = getAddedWindowSettings(win);
  var state = {
    tabs: getWindowTabState(win),
    isFullscreen: win.isFullScreen(),
    isShellInterfaceHidden: s.isShellInterfaceHidden,
    isSidebarHidden: s.isSidebarHidden,
    tabLayout: s.tabLayout || 'top-bar',
    sidebarSide: s.sidebarSide || 'left',
    sidebarWidth: s.sidebarWidth || 220,
    sidebarCollapsed: s.sidebarCollapsed || false,
    aiSidebarWidth: s.aiSidebarWidth || 380,
    aiSidebarOpen: s.aiSidebarOpen || false,
    isDaemonActive: hyper.daemon.isActive(),
    hasBgTabs: backgroundTabs.length > 0,
    spaces: spacesDb.getCachedAll(),
    activeSpace: getWindowActiveSpace(win),
    // The active Space's Persona (ADR-0031 §11), drawn on the Spaces button: { label, title, thumbUrl }.
    activePersona: personas.shellPersona(getWindowActiveSpaceId(win)),
    groups: getTabGroups(win),
    // The active Space's pinned pages, [{ href, title }], drawn as tiles (space-pins.ts).
    pins: spacePins.forSpace(getWindowActiveSpaceId(win)),
    pinsWritable: spacePins.canWrite(getWindowActiveSpaceId(win)),
    // The active Space's widgets pinned to the sidebar: { count, height } for the gap the sidebar
    // keeps under its pins (subwindows/sidebar-shelf.ts draws them over it).
    sidebarShelf: sidebarShelf.stateFor(win),
  };
  emit(win, 'replace-state', state);
  sidebarShelf.sync(win);
  triggerSessionSnapshot(win);
}

// Make a Space. Its Root Drive is made in the background, or before this returns with
// `waitForDrive` (Set up a home shares it next, which needs the drive).
export async function createSpace(opts, { waitForDrive = false } = {}) {
  let space = await spacesDb.create(opts);
  // register protocols on the new session partition before any tab loads
  if (space.partition) registerForPartition(space.partition);
  const setup = filesystem.getOrSetupSpaceDrive(space);
  if (waitForDrive) {
    await setup;
    space = await spacesDb.get(space.id);
  } else setup.catch(() => {});
  for (let win of BrowserWindow.getAllWindows()) emitReplaceState(win);
  return space;
}

// The Spaces, each with `shared` (shared with other people, ADR-0029: it is left, not deleted) and
// `role`, for the Spaces menu's Edit form.
// Rename or recolor a Space ({ name?, color? }): the Spaces menu and My Library's Space page.
export async function updateSpace(id, opts: { name?: string; color?: string } = {}) {
  const edit: { name?: string; color?: string } = {};
  if (opts.name !== undefined) edit.name = opts.name;
  if (opts.color !== undefined) edit.color = opts.color;
  const err = spaceEditError(edit);
  if (err) throw new Error(err);
  const prev = await spacesDb.get(Number(id));
  if (!prev) throw new Error('That Space isn’t on this device');
  const { name, color } = editSpaceRecord({ name: prev.name, color: prev.color }, edit);
  const space = await spacesDb.update(Number(id), { name, color });
  // Keep the Vault's copy (name, icon, color) in step for the user's other Devices.
  vault.publishSpace(space).catch(() => {});
  emitReplaceStateAllWindows();
  return space;
}

export async function listSpacesWithShare() {
  const list = await spacesDb.list();
  const recs = await vault.listSpaces().catch(() => []);
  const byKey = new Map(recs.filter((r) => r && !r.movedTo).map((r) => [r.rootDriveKey, r]));
  return list.map((s) => {
    let rec = null;
    try {
      rec = s.root_drive_url ? byKey.get(hyper.drives.fromURLToKey(s.root_drive_url)) : null;
    } catch {}
    const shared = s.id !== 1 && removeKind(rec) === 'leave';
    return { ...s, shared, role: shared ? rec.role || 'viewer' : null };
  });
}

// Take a Space off this Device: move every window that shows it to Personal, close its tabs, forget
// the Sessions sites held in it (ADR-0031 §4) and remove it. The Vault's side is the caller's
// (filesystem.deleteSpace or leaveSpace), or was done on another Device (vault.syncSpacesFromVault).
// `keepSessions`: the Space's Root Drive key stays in use (a move to a new computer makes the copy
// pairing made of the old Personal Space this computer's own Personal, ADR-0061), so its Sessions
// and Persona stay too.
// Space `id` is a second copy of Space `into` (app/lib/personal-merge.ts): its tabs move there,
// unloaded and with their pins left in place, then it goes like dropSpace, keeping its Sessions (they
// moved with the Space's records). A tab whose page won't let go stays and closes with the Space.
export async function foldSpace(id, into) {
  id = Number(id);
  into = Number(into);
  if (id === 1 || id === into) return;
  const wins = new Set(
    BrowserWindow.getAllWindows()
      .map(getTopWindow)
      .filter((w) => w && activeTabs[w.id])
  );
  for (const win of wins) {
    if (getWindowActiveSpaceId(win) === id) await setActiveSpace(win, into).catch(() => {});
    for (const tab of getAll(win).filter((t) => t.spaceId === id)) {
      await moveTabToSpace(win, tab, into, { carryPin: false }).catch(() => false);
    }
  }
  await dropSpace(id, { keepSessions: true });
}

export async function dropSpace(id, { keepSessions = false }: { keepSessions?: boolean } = {}) {
  id = Number(id);
  if (id === 1) throw new Error('Your Personal Space can’t be removed');
  const key = personas.spaceKeyOf(id);
  const wins = new Set(
    BrowserWindow.getAllWindows()
      .map(getTopWindow)
      .filter((w) => w && activeTabs[w.id])
  );
  for (const win of wins) {
    if (getWindowActiveSpaceId(win) === id) await setActiveSpace(win, 1).catch(() => {});
    for (const tab of getAll(win).filter((t) => t.spaceId === id)) await remove(win, tab);
    tabGroups[win.id] = (tabGroups[win.id] || []).filter((g) => g.spaceId !== id);
  }
  await spacesDb.remove(id).catch(() => {}); // already gone when two calls race
  if (key && !keepSessions) await personas.forgetSpace(key).catch(() => {});
  emitReplaceStateAllWindows();
}

// Remember the Space a window leaves (rules in app/lib/space-toggle.ts), so the hotkey
// (Ctrl/Cmd+Shift+S, registered in app/bg/ui/windows.ts) can toggle back to it.
function noteSpaceSwitch(win, fromId, toId) {
  if (fromId === undefined || fromId === toId) return;
  windowSpaceHistory[win.id] = rememberSpaceLeft(windowSpaceHistory[win.id] || [], fromId, toId);
}

// Switch the window to the Space `id` at once, without showing a tab yet (the caller shows one):
// a URL-routing rule's new tab (create), or a tab already open in that Space (showTab). Kept like a
// normal switch, best-effort; the Space's Root Drive loads in the background.
function enterSpace(win, id) {
  win = getTopWindow(win);
  const from = getWindowActiveSpaceId(win);
  if (from === id) return;
  noteSpaceSwitch(win, from, id);
  windowActiveSpaceId[win.id] = id;
  driveKeep.spaceOpened();
  spacesDb.setActive(id).catch((err) => console.error('[spaces] setActive failed', err));
  settingsDb
    .getForSpace(id, 'new_tabs_in_foreground')
    .then((v) => {
      if (v !== undefined) settingsDb.setCachedValue('new_tabs_in_foreground', v);
    })
    .catch((err) => console.error('[spaces] getForSpace failed', err));
  const space = spacesDb.getCachedAll().find((s) => s.id === id);
  if (space) {
    filesystem
      .getOrSetupSpaceDrive(space)
      .catch((err) => console.error('[spaces] getOrSetupSpaceDrive failed', err));
  }
}

// The open tab that has `url`'s page (or, for a nomad:// app page, the app), in any shell window:
// `first`'s tabs before the others', and in each window its Space before its other Spaces
// (tabForPage in app/lib/open-in-space.ts). Background tabs are left out.
export function findPageTab(url: string, first?): { win: BrowserWindow; tab: Tab } | undefined {
  const wins = Object.keys(activeTabs)
    .map((id) => BrowserWindow.fromId(Number(id)))
    .filter((w) => w && !w.isDestroyed());
  if (first) wins.sort((a, b) => Number(b === first) - Number(a === first));
  for (const w of wins) {
    const tabs = (activeTabs[w.id] || []).filter((t) => !t.isHidden);
    const i = tabForPage(url, tabs, getWindowActiveSpaceId(w));
    if (i !== -1) return { win: w, tab: tabs[i] };
  }
  return undefined;
}

// Show `tab` in its window, switching the window to the tab's Space first when it shows another
// one (setActive alone would show a tab the sidebar and the Spaces button don't list). False when
// the tab isn't in that window.
export function showTab(win, tab: Tab): boolean {
  win = getTopWindow(win);
  if (!tab || !getAll(win).includes(tab)) return false;
  if (tab.spaceId && tab.spaceId !== getWindowActiveSpaceId(win)) enterSpace(win, tab.spaceId);
  setActive(win, tab);
  emitReplaceState(win);
  return true;
}

export async function setActiveSpace(win, id) {
  win = getTopWindow(win);
  const space = await spacesDb.setActive(id);

  // Remember the Space this window leaves, for the toggle hotkey
  noteSpaceSwitch(win, getWindowActiveSpaceId(win), id);

  // Track the active space per-window (not globally)
  windowActiveSpaceId[win.id] = id;
  driveKeep.spaceOpened();

  // refresh the new_tabs_in_foreground cache to reflect the new space's preference
  const newTabsFg = await settingsDb.getForSpace(id, 'new_tabs_in_foreground');
  if (newTabsFg !== undefined) settingsDb.setCachedValue('new_tabs_in_foreground', newTabsFg);

  // Ensure the space's root drive is loaded so per-request hyper://private/ resolution works
  await filesystem.getOrSetupSpaceDrive(space);

  // Switch to the last active tab for this space, or open a new one
  var target = lastActiveTabBySpace[win.id]?.[id];
  // verify the tab is still alive in this window
  if (target && !getAll(win).includes(target)) target = undefined;
  if (!target) {
    // find any tab for this space
    target = getAll(win).find((t) => t.spaceId === id);
  }
  if (!target) {
    // create a new tab for this space
    target = create(win, defaultUrl, { spaceId: id, setActive: false });
  }

  // deactivate current active tab then activate the space's tab
  var active = getActive(win);
  if (active && active !== target) active.deactivate();
  target.activate();
  if (!lastActiveTabBySpace[win.id]) lastActiveTabBySpace[win.id] = {};
  lastActiveTabBySpace[win.id][id] = target;

  emitReplaceState(win);
}

// Ctrl/Cmd+Shift+S: switch this window to the Space it showed most recently — pressing it again
// toggles back. No-op when there's only one Space or nothing to toggle to.
export function toggleLastSpace(win) {
  win = getTopWindow(win);
  const target = toggleTarget(
    getWindowActiveSpaceId(win),
    windowSpaceHistory[win.id] || [],
    (spacesDb.getCachedAll() || []).map((s) => s.id)
  );
  if (target === undefined) return;
  return setActiveSpace(win, target);
}

// rpc api
// =

rpc.exportAPI('background-process-views', viewsRPCManifest, {
  createEventStream() {
    var win = getWindow(this.sender);
    var stream = emitStream(getEvents(win));
    // Emit the full current state to any new subscriber (e.g. shell window reload)
    // so groups and other state are available immediately without waiting for a change.
    setImmediate(() => emitReplaceState(win));
    return stream;
  },

  async refreshState(tab) {
    var win = getWindow(this.sender);
    tab = getByIndex(win, tab);
    if (tab) {
      tab.refreshState();
    }
  },

  async getState() {
    var win = getWindow(this.sender);
    return getWindowTabState(win);
  },

  async getTabState(tab, opts) {
    var win = getWindow(this.sender);
    tab = getByIndex(win, tab);
    if (tab) {
      var state = Object.assign({}, tab.state);
      if (opts) {
        if (opts.driveInfo) state.driveInfo = tab.primaryPane.driveInfo;
        if (opts.sitePerms) state.sitePerms = await sitedataDb.getPermissions(tab.url);
      }
      return state;
    }
  },

  async getNetworkState(tab, opts) {
    var win = getWindow(this.sender);
    tab = getByIndex(win, tab);
    if (tab && tab.primaryPane && tab.primaryPane.driveInfo) {
      let drive = hyper.drives.getDrive(tab.primaryPane.driveInfo.key);
      if (drive) {
        return {
          peers: hyper.daemon.listPeerAddresses(drive.key) || [],
        };
      }
    }
  },

  async getBackgroundTabs() {
    return backgroundTabs.map((tab) => ({
      url: tab.url,
      title: tab.title,
    }));
  },

  async createTab(
    url,
    opts: { focusLocationBar?: boolean; setActive?: boolean; spaceId?: number } = {
      focusLocationBar: false,
      setActive: false,
    }
  ) {
    var win = getWindow(this.sender);
    if (!url) {
      const spaceId = opts.spaceId || getWindowActiveSpaceId(win);
      const newTabSetting = await settingsDb.getForSpace(spaceId, 'new_tab');
      url = newTabSetting || defaultUrl;
    }
    var tab = create(win, url, opts);
    return getVisibleTabs(win).indexOf(tab);
  },

  async createPane(index, url) {
    var tab = getByIndex(getWindow(this.sender), index);
    return tab.createPane({ url, setActive: true });
  },

  async togglePaneByOrigin(index, url) {
    var tab = getByIndex(getWindow(this.sender), index);
    return tab.togglePaneByOrigin({ url });
  },

  async loadURL(index, url) {
    if (url === '$new_tab') {
      url = defaultUrl;
    }
    getByIndex(getWindow(this.sender), index)?.primaryPane?.loadURL(url);
  },

  async minimizeTab(index) {
    var win = getWindow(this.sender);
    minimizeToBg(win, getByIndex(win, index));
  },

  // Resolves once the tab is gone (its tab list sent first) or its page kept it open
  // (beforeunload), so the sidebar knows when to stop showing it as closing.
  async closeTab(index) {
    var win = getWindow(this.sender);
    var tab = getByIndex(win, index);
    if (tab) await remove(win, tab);
  },

  // The sidebar's Undo after a tab closed (the 'tab-closed' event's id).
  async reopenClosedTab(closedId) {
    return reopenClosedTab(getWindow(this.sender), Number(closedId));
  },

  // The speaker on a tab playing sound (tab strip, sidebar): mute or unmute it.
  async toggleTabMuted(index) {
    getByIndex(getWindow(this.sender), index)?.toggleMuted();
  },

  async setActiveTab(index) {
    var win = getWindow(this.sender);
    setActive(win, getByIndex(win, index));
  },

  async reorderTab(oldIndex, newIndex) {
    var win = getWindow(this.sender);
    reorder(win, oldIndex, newIndex);
  },

  restoreBgTab(index) {
    if (!backgroundTabs[index]) return;
    var win = getWindow(this.sender);
    restoreBgTabByIndex(win, index);
  },

  closeBgTab(index) {
    if (!backgroundTabs[index]) return;
    backgroundTabs[index].destroy();
    backgroundTabs.splice(index, 1);
  },

  // Space pins (space-pins.ts), drawn as tiles at the top of the sidebar.
  async openPin(href) {
    openPin(getWindow(this.sender), href);
  },

  async pinTab(index, at) {
    var win = getWindow(this.sender);
    var tab = getByIndex(win, index);
    if (tab && !tab.isPinned) togglePinned(win, tab, at);
  },

  async movePin(href, to) {
    var win = getWindow(this.sender);
    spacePins.move(getWindowActiveSpaceId(win), href, to).catch((err) => showPinError(win, err));
  },

  // The menu for a pin whose tab isn't open (an open one uses the tab's menu).
  async showPinContextMenu(href) {
    var win = getWindow(this.sender);
    var spaceId = getWindowActiveSpaceId(win);
    href = normalizePinUrl(href);
    var menu = Menu.buildFromTemplate([
      { label: 'Open', click: () => openPin(win, href) },
      { label: 'Open in New Tab', click: () => create(win, href, { setActive: true }) },
      { label: 'Copy Link', click: () => clipboard.writeText(href) },
      { type: 'separator' },
      {
        label: 'Unpin',
        enabled: spacePins.canWrite(spaceId),
        click: () => spacePins.unpin(spaceId, href).catch((err) => showPinError(win, err)),
      },
    ]);
    menu.popup({ window: win });
  },

  async showTabContextMenu(index) {
    var win = getWindow(this.sender);
    var tab = getByIndex(win, index);
    var groups = getTabGroups(win);

    var groupMenuItems = [];
    groupMenuItems.push({
      label: 'Add to New Group',
      click: () => {
        var group = createTabGroup(win);
        tab.groupId = group.id;
        emitReplaceState(win);
      },
    });
    if (groups.length > 0) {
      groupMenuItems.push({
        label: 'Add to Group',
        submenu: groups.map((g) => ({
          label: g.name,
          click: () => {
            tab.groupId = g.id;
            emitReplaceState(win);
          },
        })),
      });
    }
    if (tab.groupId) {
      groupMenuItems.push({
        label: 'Remove from Group',
        click: () => {
          tab.groupId = null;
          emitReplaceState(win);
        },
      });
    }

    // Mods (ADR-0023) for the tab's site: make one, or turn its Mods on and off.
    var modMenuItems = mods.tabMenuItems(tab.primaryPane?.webContents);

    var menu = Menu.buildFromTemplate([
      {
        label: tab.isPinned ? 'Unpin Tab' : 'Pin Tab',
        // A pin is the Space's, so a Space this Device can only view can't take one.
        enabled: tab.isPinned || (spacePins.canWrite(tab.spaceId) && isPinnable(tab.url)),
        click: () => togglePinned(win, tab),
      },
      // A pinned tab that has moved on (a pin saved at a sign-in page): keep this page instead.
      ...(canRepin(tab)
        ? [
            {
              label: 'Pin This Page Instead',
              enabled: spacePins.canWrite(tab.spaceId),
              click: () => repinTab(win, tab),
            },
          ]
        : []),
      { label: 'Pop Out Tab', click: () => popOutTab(tab) },
      {
        label: 'Duplicate Tab',
        click: () => create(win, tab.url, { adjacentActive: true }),
      },
      {
        label: tab.isAudioMuted ? 'Unmute Tab' : 'Mute Tab',
        click: () => tab.toggleMuted(),
      },
      { label: 'Minimize to Background', click: () => minimizeToBg(win, tab) },
      ...moveToSpaceMenuItems(win, tab),
      { type: 'separator' },
      ...groupMenuItems,
      ...(modMenuItems.length ? [{ type: 'separator' }, ...modMenuItems] : []),
      { type: 'separator' },
      { label: 'Close Tab', click: () => remove(win, tab) },
      // Closes it without asking the page ("Leave this site?"), for a page that won't let go.
      { label: 'Force Close Tab', click: () => forceRemove(win, tab) },
      { label: 'Close Other Tabs', click: () => removeAllExcept(win, tab) },
      {
        label: 'Close Tabs to the Right',
        click: () => removeAllToRightOf(win, tab),
      },
      { type: 'separator' },
      { label: 'New Tab', click: () => create(win, null, { setActive: true }) },
      { label: 'Reopen Closed Tab', click: () => reopenLastRemoved(win) },
    ]);
    menu.popup();
  },

  async createTabGroup(index) {
    var win = getWindow(this.sender);
    var tab = getByIndex(win, index);
    if (!tab) return;
    var group = createTabGroup(win);
    tab.groupId = group.id;
    emitReplaceState(win);
  },

  async addTabToGroup(index, groupId) {
    var win = getWindow(this.sender);
    var tab = getByIndex(win, index);
    if (!tab) return;
    tab.groupId = groupId;
    emitReplaceState(win);
  },

  // Drag and drop in the sidebar: put the tab at `index` in a group (null to take it out), in front
  // of the tab at `beforeIndex` when given.
  async moveTabToGroup(index, groupId, beforeIndex = null) {
    var win = getWindow(this.sender);
    var tab = getByIndex(win, index);
    if (!tab) return;
    if (groupId && !getTabGroups(win).some((g) => g.id === groupId)) return;
    var before = beforeIndex == null ? null : getByIndex(win, beforeIndex);
    moveTabToGroup(win, tab, groupId, before);
  },

  async removeTabFromGroup(index) {
    var win = getWindow(this.sender);
    var tab = getByIndex(win, index);
    if (!tab) return;
    tab.groupId = null;
    emitReplaceState(win);
  },

  async renameTabGroup(groupId, name) {
    var win = getWindow(this.sender);
    var group = getTabGroups(win).find((g) => g.id === groupId);
    if (!group) return;
    group.name = name;
    emitReplaceState(win);
  },

  async setTabGroupColor(groupId, color) {
    var win = getWindow(this.sender);
    var group = getTabGroups(win).find((g) => g.id === groupId);
    if (!group) return;
    group.color = color;
    emitReplaceState(win);
  },

  // Resolves with what the caller draws itself: 'rename' (edit the name in place), 'new-tab' (show
  // the group's tabs), or null.
  async showGroupContextMenu(groupId) {
    var win = getWindow(this.sender);
    var group = getTabGroups(win).find((g) => g.id === groupId);
    if (!group) return null;
    var resolve;
    var picked = new Promise((r) => (resolve = r));
    var menu = Menu.buildFromTemplate([
      {
        label: 'New Tab in Group',
        click: async () => {
          const spaceId = getWindowActiveSpaceId(win);
          const url = (await settingsDb.getForSpace(spaceId, 'new_tab')) || defaultUrl;
          createInGroup(win, groupId, url, { setActive: true, focusLocationBar: true });
          resolve('new-tab');
        },
      },
      { label: 'Rename Group', click: () => resolve('rename') },
      { type: 'separator' },
      {
        label: group.hidden ? 'Show Tabs' : 'Hide Tabs',
        click: () => {
          group.hidden = !group.hidden;
          emitReplaceState(win);
        },
      },
      { type: 'separator' },
      {
        label: 'Close All',
        click: async () => {
          var groupTabs = getAll(win)
            .filter((t) => t.groupId === groupId)
            .slice();
          for (var tab of groupTabs) {
            await remove(win, tab);
          }
          removeTabGroup(win, groupId);
          emitReplaceState(win);
        },
      },
      {
        label: 'Delete Group',
        click: () => {
          // The tabs stay open, out of the group.
          removeTabGroup(win, groupId);
          emitReplaceState(win);
        },
      },
    ]);
    // A click runs after the menu closes, so wait a moment before saying nothing was picked.
    menu.popup({ window: getTopWindow(win), callback: () => setTimeout(() => resolve(null), 200) });
    return picked;
  },

  async reorderTabGroup(groupId, beforeGroupId) {
    var win = getWindow(this.sender);
    var tabs = getAll(win);
    // Pull out all tabs belonging to groupId (iterating backwards to splice safely)
    var groupTabs = [];
    for (var i = tabs.length - 1; i >= 0; i--) {
      if (tabs[i].groupId === groupId) {
        groupTabs.unshift(tabs.splice(i, 1)[0]);
      }
    }
    if (groupTabs.length === 0) return;
    // Find insertion point: before first tab of beforeGroupId, or at end if null
    var insertIndex =
      beforeGroupId !== null ? tabs.findIndex((t) => t.groupId === beforeGroupId) : -1;
    if (insertIndex === -1) insertIndex = tabs.length;
    tabs.splice(insertIndex, 0, ...groupTabs);
    emitReplaceState(win);
  },

  async deleteTabGroup(groupId) {
    var win = getWindow(this.sender);
    removeTabGroup(win, groupId);
    emitReplaceState(win);
  },

  async showLocationBarContextMenu(index) {
    var win = getWindow(this.sender);
    var tab = getByIndex(win, index);
    var clipboardContent = await clipboard.readText(); // a Promise since Electron 44
    var clipInfo = examineLocationInput(clipboardContent);
    var menu = Menu.buildFromTemplate([
      { label: 'Cut', role: 'cut' },
      { label: 'Copy', role: 'copy' },
      { label: 'Paste', role: 'paste' },
      {
        label: `Paste and ${clipInfo.isProbablyUrl ? 'Go' : 'Search'}`,
        click: onPasteAndGo,
      },
    ]);
    menu.popup({ window: win });

    function onPasteAndGo() {
      // close the menu
      shellMenus.hide(win);
      win.webContents.send('command', 'unfocus-location');

      // load the URL
      var url = clipInfo.isProbablyUrl ? clipInfo.vWithProtocol : clipInfo.vSearch;
      tab.loadURL(url);
    }
  },

  async goBack(index) {
    getByIndex(getWindow(this.sender), index)?.primaryPane?.webContents.navigationHistory.goBack();
  },

  async goForward(index) {
    getByIndex(
      getWindow(this.sender),
      index
    )?.primaryPane?.webContents.navigationHistory.goForward();
  },

  // Stop loading the page, and end the downloads its Stop button stands for (lib/download-stop.ts)
  async stop(index) {
    const pane = getByIndex(getWindow(this.sender), index)?.primaryPane;
    if (!pane) return;
    pane.webContents.stop();
    stopDownloadsForPage(pane.webContents, pane.url);
  },

  async reload(index) {
    getByIndex(getWindow(this.sender), index)?.primaryPane?.webContents.reload();
  },

  // Draft Mode (ADR-0012): toggle rendering the merged Draft for the Drive shown in this tab, then
  // reload so the serve path (bg/protocols/hyper.ts) picks it up. Local-only — never replicates.
  async toggleDraftPreview(index) {
    const pane = getByIndex(getWindow(this.sender), index)?.primaryPane;
    const driveKey = pane?.driveInfo?.key;
    if (!driveKey) return;
    drafts.setPreview(driveKey, !drafts.isPreview(driveKey));
    pane.emitUpdateState();
    pane.webContents.reload();
  },

  // Save the page this tab shows to Reader (ADR-0033), as a read article.
  async saveToReader(index) {
    const pane = getByIndex(getWindow(this.sender), index)?.primaryPane;
    if (pane?.webContents) await saveToReader.saveWebContents(pane.webContents);
  },

  // { hasDraft, previewing, changes:[{path,op,conflict}] } for the Drive shown in this tab.
  async getDraftStatus(index) {
    const pane = getByIndex(getWindow(this.sender), index)?.primaryPane;
    const driveKey = pane?.driveInfo?.key;
    if (!driveKey) return { hasDraft: false, previewing: false, changes: [] };
    const [mode, changes] = await Promise.all([
      drafts.getMode(driveKey),
      drafts.listDraft(driveKey),
    ]);
    return {
      hasDraft: mode || changes.length > 0,
      previewing: drafts.isPreview(driveKey),
      changes,
      // Publish sends the Draft for approval (#302).
      approval: await spaceApps.needsApproval(driveKey).catch(() => false),
    };
  },

  // Fold the Drive's Draft (all, or opts.paths) onto it; refresh + reload the tab. { published, conflicts }.
  async publishDraft(index, opts = {}) {
    const pane = getByIndex(getWindow(this.sender), index)?.primaryPane;
    const driveKey = pane?.driveInfo?.key;
    if (!driveKey) return { published: [], conflicts: [] };
    if (await spaceApps.needsApproval(driveKey).catch(() => false)) {
      const proposal = await spaceApps.propose(driveKey, {});
      await pane.refreshState();
      pane.webContents.reload();
      return { published: [], conflicts: [], proposal };
    }
    const res = await drafts.publish(driveKey, opts);
    await pane.refreshState();
    pane.webContents.reload();
    return res;
  },

  // Drop the Drive's Draft (all, or opts.paths); refresh + reload the tab. { discarded }.
  async discardDraft(index, opts = {}) {
    const pane = getByIndex(getWindow(this.sender), index)?.primaryPane;
    const driveKey = pane?.driveInfo?.key;
    if (!driveKey) return { discarded: [] };
    const res = await drafts.discard(driveKey, opts);
    await pane.refreshState();
    pane.webContents.reload();
    return res;
  },

  // Personas (ADR-0031 §11), for the location bar's Persona menu (fg/shell-menus/persona.js): the
  // Session the tab's page holds in the tab's Space, and Log out. Only that site's Session, never a
  // list of the user's Personas.
  async getSiteSession(index) {
    const tab = getByIndex(getWindow(this.sender), index);
    const url = tab?.primaryPane?.url;
    if (!url) return null;
    const s = personas.siteSession(url, tab.spaceId);
    return s ? { ...s, site: shortOrigin(s.origin) } : null;
  },

  // The Persona the tab's Space uses, for the same menu opened from the Spaces button's picture,
  // and that Space's name. Null when the user has no Persona yet.
  async getSpacePersona(index) {
    const tab = getByIndex(getWindow(this.sender), index);
    if (!tab) return null;
    const p = personas.shellPersona(tab.spaceId);
    if (!p) return null;
    const space = spacesDb.getCachedAll().find((s) => s.id === tab.spaceId);
    return { ...p, spaceName: space?.name || '' };
  },

  async endSiteSession(index) {
    const tab = getByIndex(getWindow(this.sender), index);
    const url = tab?.primaryPane?.url;
    if (url) await personas.endSessionFor(url, tab.spaceId);
  },

  // What used the page in the tab (page-access.ts), for the site menu's "Using this page" list.
  async getPageAccess(index) {
    const wc = getByIndex(getWindow(this.sender), index)?.primaryPane?.webContents;
    return wc ? pageAccess.rowsForTab(wc, this.sender) : [];
  },

  // A row's click: its chat opens in the window's AI Sidebar, a Job in My Library.
  async openPageAccess(index, key) {
    const win = getWindow(this.sender);
    const wc = getByIndex(win, index)?.primaryPane?.webContents;
    const who = wc ? pageAccess.openTarget(wc, key) : null;
    if (who?.kind === 'sidebar' && who.chat) openAiSidebarChat(win, who.chat);
    else if (who?.kind === 'job' && who.job) {
      create(win, `nomad://library/jobs?id=${encodeURIComponent(who.job)}`, { setActive: true });
    }
  },

  // A row's Stop: ends that chat's turn or that Job's run.
  async stopPageAccess(index, key) {
    const wc = getByIndex(getWindow(this.sender), index)?.primaryPane?.webContents;
    return wc ? pageAccess.stop(wc, key) : false;
  },

  // Mods (ADR-0023), for the location bar's Mods menu (fg/shell-menus/mods.js). Each acts
  // on the page in the tab's primary pane.
  async getMods(index) {
    return mods.menuState(getByIndex(getWindow(this.sender), index)?.primaryPane?.webContents);
  },

  async setModEnabled(index, id, enabled) {
    const wc = getByIndex(getWindow(this.sender), index)?.primaryPane?.webContents;
    if (wc) await mods.setEnabled(wc, id, enabled);
  },

  async toggleModPreset(index, presetId) {
    const wc = getByIndex(getWindow(this.sender), index)?.primaryPane?.webContents;
    if (wc) await mods.togglePreset(wc, presetId);
  },

  async pickModElements(index, id) {
    const wc = getByIndex(getWindow(this.sender), index)?.primaryPane?.webContents;
    if (wc) await mods.startPicking(wc, id || null);
  },

  async editMods(index, opts) {
    const wc = getByIndex(getWindow(this.sender), index)?.primaryPane?.webContents;
    if (wc) mods.openEditor(wc, opts || {});
  },

  async resetZoom(index) {
    zoom.zoomReset(getByIndex(getWindow(this.sender), index));
  },

  async toggleLiveReloading(index, enabled) {
    getByIndex(getWindow(this.sender), index).toggleLiveReloading(enabled);
  },

  async toggleDevTools(index) {
    getByIndex(getWindow(this.sender), index).webContents.toggleDevTools();
  },

  async print(index) {
    getByIndex(getWindow(this.sender), index).webContents.print();
  },

  async showInpageFind(index) {
    getByIndex(getWindow(this.sender), index).showInpageFind();
  },

  async hideInpageFind(index) {
    getByIndex(getWindow(this.sender), index).hideInpageFind();
  },

  async setInpageFindString(index, str, dir) {
    getByIndex(getWindow(this.sender), index).setInpageFindString(str, dir);
  },

  async moveInpageFind(index, dir) {
    getByIndex(getWindow(this.sender), index).moveInpageFind(dir);
  },

  async showLocationBar(opts) {
    await locationBar.show(getWindow(this.sender), opts);
  },

  async hideLocationBar() {
    await locationBar.hide(getWindow(this.sender));
  },

  async runLocationBarCmd(cmd, opts) {
    return locationBar.runCmd(getWindow(this.sender), cmd, opts);
  },

  async toggleSidebarHidden() {
    toggleSidebarHidden(getWindow(this.sender));
  },

  // Where the sidebar keeps the gap for its widgets (a rectangle in the window), or null.
  async setSidebarShelfBounds(rect) {
    const win = getWindow(this.sender);
    if (win) sidebarShelf.setBounds(win, rect);
  },

  async setSidebarWidth(width) {
    var win = getWindow(this.sender);
    setSidebarWidth(win, Number(width));
  },

  async toggleSidebarCollapsed() {
    toggleSidebarCollapsed(getWindow(this.sender));
  },

  // AI sidebar (right-docked, toggled from the URL bar) — open/closed is per-window, like the
  // tab-list sidebar above: its assistant isn't tied to a tab (ADR-0021), so it stays open across
  // tabs. The tab index callers pass is no longer used.
  async toggleAiSidebarOpen(_index) {
    toggleAiSidebarOpen(getWindow(this.sender));
  },

  // The navbar's download button and the download card's "N more" (fg/shell-window).
  async openDownloadsPage() {
    openOrFocusDownloadsPage(getWindow(this.sender));
  },

  async setAiSidebarWidth(width) {
    setAiSidebarWidth(getWindow(this.sender), Number(width));
  },

  async setSidebarCollapsedGroups(groupIds) {
    var win = getWindow(this.sender);
    await settingsDb.set('sidebar_collapsed_groups', groupIds);
    emitReplaceState(win);
  },

  async showMenu(id, opts) {
    await shellMenus.show(getWindow(this.sender), id, opts);
  },

  async toggleMenu(id, opts) {
    await shellMenus.toggle(getWindow(this.sender), id, opts);
  },

  async updateMenu(opts) {
    await shellMenus.update(getWindow(this.sender), opts);
  },

  async showToast(message, opts) {
    await prompts.create(this.sender, 'toast', { message, duration: opts?.duration });
  },

  async toggleSiteInfo(opts) {
    await siteInfo.toggle(getWindow(this.sender), opts);
  },

  async focusShellWindow() {
    getWindow(this.sender).webContents.focus();
  },

  async focusPage() {
    getActive(this.sender).focus();
  },

  async setPaneResizeModeEnabled(enabled, paneId, edge) {
    getActive(getWindow(this.sender)).setPaneResizeModeEnabled(enabled, paneId, edge);
  },

  async openPaneMenu(paneId) {
    getActive(getWindow(this.sender)).openPaneMenu(paneId);
  },

  async openAttachMenu(paneId) {
    getActive(getWindow(this.sender)).openAttachMenu(paneId);
  },

  // Split view (fg/shell-window/split-drop.js): open tab `fromIndex` in a split with `toIndex`
  // ('active' for the shown tab), beside its pane `paneId` on `edge`.
  async moveTabIntoSplit(fromIndex, toIndex, opts: { paneId?: number; edge?: SplitEdge } = {}) {
    var win = getWindow(this.sender);
    var source = getByIndex(win, fromIndex);
    var target = getByIndex(win, toIndex);
    return moveTabIntoSplit(win, source, target, {
      paneId: opts.paneId,
      edge: opts.edge,
    });
  },

  async capturePanesForDrop() {
    var tab = getActive(getWindow(this.sender));
    return tab ? tab.capturePanesForDrop() : [];
  },

  async setDropPreview(on) {
    var win = getWindow(this.sender);
    if (on) getActive(win)?.setDropPreview(true);
    else for (let tab of getAll(win)) tab.setDropPreview(false);
  },
});

rpc.exportAPI('background-process-spaces', spacesRPCManifest, {
  createEventStream() {
    return emitStream(getEvents(getWindow(this.sender)));
  },

  async list() {
    return listSpacesWithShare();
  },

  async getActive() {
    return spacesDb.getActive();
  },

  async create(opts) {
    return createSpace(opts, { waitForDrive: false });
  },

  // Rename or recolor a Space ({ name?, color? }). The other fields are setup's, not the user's.
  async update(id, opts: { name?: string; color?: string } = {}) {
    return updateSpace(id, opts);
  },

  // Delete a Space from all the user's Devices. A shared one is left instead (leave below).
  async remove(id) {
    id = Number(id);
    if (id === 1) throw new Error('Your Personal Space can’t be deleted');
    const space = (await listSpacesWithShare()).find((s) => s.id === id);
    if (!space) return;
    if (space.shared) throw new Error('This Space is shared. Leave it instead');
    await filesystem.deleteSpace(id);
    await dropSpace(id);
  },

  // Leave a shared Space: the others keep it; it goes from all the user's Devices.
  async leave(id) {
    id = Number(id);
    if (id === 1) throw new Error('You can’t leave your Personal Space');
    await filesystem.leaveSpace(id);
    await dropSpace(id);
  },

  async setActive(id) {
    const win = getWindow(this.sender);
    await setActiveSpace(win, Number(id));
  },

  // "Persona for this Space" in the Spaces menu (ADR-0031 §11): the Personas, which one the Space
  // names (null: it uses the default) and the default.
  async getPersonas(spaceId) {
    const st = personas.state();
    const space = st.spaces.find((s) => s.id === Number(spaceId));
    return {
      personas: st.personas.map((p) => ({
        id: p.id,
        label: p.label,
        title: p.title,
        thumbUrl: p.thumbUrl,
        state: p.state,
      })),
      defaultId: st.defaultId,
      personaId: space?.personaId || null,
      resolvedId: space?.resolvedId || null,
    };
  },

  async setPersona(spaceId, personaId) {
    await personas.setSpacePersona(Number(spaceId), personaId || null);
  },
});

// internal methods
// =

function emitUpdateState(tab) {
  if (!tab.browserWindow) return;
  var win = getTopWindow(tab.browserWindow);
  var index = typeof tab === 'number' ? tab : getVisibleTabs(win).indexOf(tab);
  if (index === -1) return; // tab is in a different space — skip
  emit(win, 'update-state', { index, state: tab.state });
  win.emit('custom-pages-updated', takeSnapshot(win));
}

function emitUpdatePanesState(tab) {
  var win = getTopWindow(tab.browserWindow);
  var index = typeof tab === 'number' ? tab : getVisibleTabs(win).indexOf(tab);
  if (index === -1) return;
  emit(win, 'update-panes-state', { index, paneLayout: tab.layout.state });
}

function getWindow(sender) {
  return findWebContentsParentWindow(sender);
}

// helper ensures that if a subwindow is called, we use the parent
function getTopWindow(win) {
  if (!(win instanceof BrowserWindow)) {
    return findWebContentsParentWindow(win);
  }
  while (win.getParentWindow()) {
    win = win.getParentWindow();
  }
  return win;
}

function getEvents(win) {
  if (!(win.id in windowEvents)) {
    windowEvents[win.id] = new EventEmitter();
  }
  return windowEvents[win.id];
}

function emit(win, ...args) {
  getEvents(win).emit(...args);
}

function getWindowTabState(win) {
  return getVisibleTabs(win).map((tab) => tab.state);
}

// `place`: the Space's tabs next to it, so Undo puts it back there (closed-tabs.ts placeBack).
function addTabToClosedItems(tab, place = null) {
  closedItems[tab.browserWindow.id] = closedItems[tab.browserWindow.id] || [];
  const snap = Object.assign(
    { isTab: true, closedId: ++lastClosedId, place },
    tab.getSessionSnapshot()
  );
  closedItems[tab.browserWindow.id].push(snap);
  return snap;
}

function addPaneToClosedItems(tab, url) {
  closedItems[tab.browserWindow.id] = closedItems[tab.browserWindow.id] || [];
  closedItems[tab.browserWindow.id].push({ isPane: true, tab, url });
}

// The sidebar lists tabs top-down, newest first: a new tab goes above the Space's other tabs (below
// its pinned ones). The top bar keeps adding them at the end. A session being restored keeps its order.
function newTabsOnTop(win) {
  return getAddedWindowSettings(win).tabLayout === 'sidebar' && !restoringWindows.has(win.id);
}

function indexOfLastPinnedTabInSpace(win, spaceId) {
  var tabs = getAll(win);
  for (var i = 0; i < tabs.length; i++) {
    if (tabs[i].spaceId === spaceId && !tabs[i].isPinned) return i;
  }
  for (var i = tabs.length - 1; i >= 0; i--) {
    if (tabs[i].spaceId === spaceId) return i + 1;
  }
  return tabs.length;
}

// A window's tab groups in one Space (the one it shows, by default).
function getTabGroups(win, spaceId = getWindowActiveSpaceId(win)) {
  win = getTopWindow(win);
  return groupsInSpace(tabGroups[win.id] || [], spaceId);
}

function assignGroupSpaces(win) {
  win = getTopWindow(win);
  assignSpacesToGroups(tabGroups[win.id] || [], getAll(win), getWindowActiveSpaceId(win));
}

function createTabGroup(win, name?: string, color?: string) {
  win = getTopWindow(win);
  tabGroups[win.id] = tabGroups[win.id] || [];
  const existing = getTabGroups(win);
  const usedColors = existing.map((g) => g.color);
  const autoColor = GROUP_COLORS.find((c) => !usedColors.includes(c)) || GROUP_COLORS[0];
  const autoName = name || `Group ${existing.length + 1}`;
  const group = {
    id: `grp-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    spaceId: getWindowActiveSpaceId(win),
    name: autoName,
    color: color || autoColor,
  };
  tabGroups[win.id].push(group);
  return group;
}

function removeTabGroup(win, groupId) {
  win = getTopWindow(win);
  tabGroups[win.id] = (tabGroups[win.id] || []).filter((g) => g.id !== groupId);
  for (let tab of getAll(win)) {
    if (tab.groupId === groupId) tab.groupId = null;
  }
}

function definePrimaryPanePassthroughGetter(obj, name) {
  Object.defineProperty(obj, name, {
    enumerable: true,
    get() {
      var pane = obj.primaryPane;
      return pane ? pane[name] : undefined;
    },
  });
}

function definePrimaryPanePassthroughFn(obj, name) {
  obj[name] = function (...args) {
    if (!this.primaryPane) {
      throw new Error('No active pane');
    }
    return this.primaryPane[name](...args);
  }.bind(obj);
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
          window.dispatchEvent(unloadEvent)
          return unloadEvent.defaultPrevented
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

async function runBeforeUnload(wc) {
  var onBeforeUnloadReturnValue = await fireBeforeUnloadEvent(wc);
  if (onBeforeUnloadReturnValue) {
    var choice = dialog.showMessageBoxSync({
      type: 'question',
      buttons: ['Leave', 'Stay'],
      title: 'Do you want to leave this site?',
      message: 'Changes you made may not be saved.',
      defaultId: 0,
      cancelId: 1,
    });
    var leave = choice === 0;
    if (!leave) return false;
  }
  return true;
}

/**
 * NOTE
 * preloading a tab generates a slight performance cost which was interrupting the UI
 * (it manifested as a noticeable delay in the location bar)
 * by delaying before creating the preloaded tab, we avoid overloading any threads
 * and disguise the performance overhead
 * -prf
 */
var _createPreloadedNewTabTOs = {}; // map of {[win.id] => timeout}
function createPreloadedNewTab(win) {
  var id = win.id;
  if (_createPreloadedNewTabTOs[id]) {
    clearTimeout(_createPreloadedNewTabTOs[id]);
  }
  _createPreloadedNewTabTOs[id] = setTimeout(() => {
    _createPreloadedNewTabTOs[id] = null;
    const spaceId = getWindowActiveSpaceId(win);
    const partition = getWindowActiveSpace(win)?.partition ?? '';
    preloadedNewTabs[id] = new Tab(win, { isHidden: true, spaceId, partition });
    preloadedNewTabs[id].loadURL(defaultUrl);
  }, 1e3);
}

function toOrigin(str) {
  try {
    var u = new URL(str);
    return u.protocol + '//' + u.hostname + (u.port ? `:${u.port}` : '') + '/';
  } catch (e) {
    return '';
  }
}
