import { LitElement, html, css } from 'lit';
import { classMap } from 'lit/directives/class-map.js';
import { repeat } from 'lit/directives/repeat.js';
import { styleMap } from 'lit/directives/style-map.js';
import spinnerCSS from './spinner.css';
import * as bg from './bg-process-rpc';
import { fromEventStream } from '../../bg/web-apis/fg/event-target';
import { pinTiles, pinTooltipUrl } from '../../../shared/pins.mjs';
import { folderView, folderName, parentFolder } from '../../../shared/bookmark-folders.mjs';
import { devicesInSpace } from '../../../shared/open-tabs.mjs';
import { shelfMaxHeight } from '../../../shared/sidebar-widgets.mjs';
import { personaAvatar, personaAvatarCSS } from './spaces-dropdown';
import './download-card';
import {
  startTabDrag,
  endTabDrag,
  canSplitWith,
  tabDropZone,
  isSplit,
  tabTooltip,
} from './split-drop';
import {
  queryWords,
  tabItems,
  pinMatches,
  bookmarkMatches,
  deviceMatches,
  visitMatches,
  historySearchText,
  downloadMatches,
  driveMatches,
  SEARCH_PLACEHOLDERS,
  noMatchNote,
} from '../../lib/sidebar-search';

const MIN_WIDTH = 160;
const MAX_WIDTH = 480;
// How long the pointer rests on a pin tile before its tooltip shows (ms)
const PIN_TIP_DELAY = 400;
// How many of the Space's visits the History view shows
const HISTORY_LIMIT = 100;
// How long typing rests before the History view asks the history database (ms)
const HISTORY_SEARCH_DELAY = 200;
// How long "Closed <tab> · Undo" shows after a tab closes, and again after the pointer leaves it (ms)
const UNDO_CLOSE_MS = 8000;
const UNDO_CLOSE_AFTER_HOVER_MS = 3000;
// How far the Undo bar is dragged or swiped sideways before it goes away (px)
const UNDO_SWIPE_DISMISS = 60;

// The sidebar's view modes, top to bottom in the switcher. One entry each: an id (persisted as
// the `sidebar_view` setting), its icon and label, and — for every mode but Tabs — the class
// methods that load its data and draw it. A new mode is one entry here plus those two methods.
const SIDEBAR_VIEWS = [
  { id: 'tabs', icon: 'fa-window-restore', label: 'Tabs' },
  {
    id: 'bookmarks',
    icon: 'fa-bookmark',
    label: 'Bookmarks',
    load: '_loadBookmarks',
    render: '_renderBookmarks',
  },
  {
    id: 'devices',
    icon: 'fa-laptop',
    label: 'Open tabs on other Devices',
    load: '_loadDeviceTabs',
    render: '_renderDeviceTabs',
    // the other Devices' tabs arrive over time: refresh while the view is showing
    poll: 10_000,
  },
  {
    id: 'history',
    icon: 'fa-history',
    label: 'History',
    load: '_loadHistory',
    render: '_renderHistory',
  },
  {
    id: 'downloads',
    icon: 'fa-download',
    label: 'Downloads',
    load: '_loadDownloads',
    render: '_renderDownloads',
  },
  {
    id: 'drives',
    icon: 'fa-hdd',
    label: 'Drives',
    load: '_loadDrives',
    render: '_renderDrives',
  },
];

// A URL's host, for a row that has no title.
function hostOf(url) {
  try {
    return new URL(url).host;
  } catch (e) {
    return url;
  }
}

// "5 minutes ago", "yesterday", or a date (the passkey modal's rule, copied for the fg side).
function ago(iso) {
  const ms = Date.now() - new Date(iso).getTime();
  const min = Math.round(ms / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} minute${min === 1 ? '' : 's'} ago`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h} hour${h === 1 ? '' : 's'} ago`;
  const d = Math.round(h / 24);
  return d === 1 ? 'yesterday' : d < 7 ? `${d} days ago` : new Date(iso).toLocaleDateString();
}

class ShellWindowSidebar extends LitElement {
  static get properties() {
    return {
      tabs: { type: Array },
      // The active Space's pinned pages, [{ href, title }] (bg/ui/space-pins.ts)
      pins: { type: Array },
      pinsWritable: { type: Boolean },
      // The active Space's widgets pinned to the sidebar, { count, height } (bg/ui/sidebar-widgets.ts).
      // The sidebar keeps a gap that tall under the pins; bg's shelf view is drawn over it.
      shelf: { type: Object },
      // The tallest the gap may be now (shelfMaxHeight), measured after each layout
      _shelfMax: { state: true },
      spaces: { type: Array },
      activeSpace: { type: Object },
      activePersona: { type: Object }, // the Space's Persona (ADR-0031), on the Spaces button
      downloads: { type: Array }, // every download, for the card above the Spaces button (download-card.js)
      groups: { type: Array },
      // The sidebar's view mode: a SIDEBAR_VIEWS id, persisted as the `sidebar_view` setting.
      view: { type: String },
      // A non-Tabs view's data, loaded when the view starts (_startView) and cleared when it
      // stops. null means "not loaded yet" — the view renders a loading note until then.
      _bookmarks: { state: true }, // this Space's bookmarks, flat (bookmarks view)
      _bookmarkFolder: { state: true }, // the folder being browsed ('' = the Space's root)
      _deviceTabs: { state: true }, // listDeviceTabs record (devices view)
      _historyVisits: { state: true }, // this Space's recent visits (history view)
      _downloadsList: { state: true }, // downloads, in flight and done (downloads view)
      _drivesList: { state: true }, // this Space's drives (drives view)
      // The search field under the switcher: it narrows whatever the current view shows
      // (app/lib/sidebar-search.ts). Kept across views, so a search can move from tabs to history.
      _query: { state: true },
      // What the history database found for the query (history view), beyond the recent visits
      _historyFound: { state: true },
      sidebarSide: { type: String, attribute: 'sidebar-side' },
      sidebarWidth: { type: Number, attribute: 'sidebar-width' },
      collapsedGroups: { type: Object },
      editingGroupId: { type: String },
      spacesMenuOpen: { type: Boolean },
      // The hovered pin tile's tooltip, { href, title, url }, while it shows
      _pinTip: { state: true },
      // The tab list is scrolled down: a line marks where it slides under the pinned tiles
      _tabsScrolled: { state: true },
    };
  }

  constructor() {
    super();
    this.tabs = [];
    this.pins = [];
    this.pinsWritable = true;
    this.shelf = { count: 0, height: 0 };
    this._shelfMax = 0;
    this._shelfSent = undefined; // the rectangle last sent to bg (null: none)
    this._shelfFrame = 0;
    this._onShelfLayout = () => this._placeShelfSoon();
    // The pin tile being dragged (its href), while one is.
    this.draggedPinHref = null;
    this._pinTip = null;
    this._pinTipTimer = null;
    this._tabsScrolled = false;
    // Tabs (by index) a close was asked for, dimmed until the tab list comes back without them.
    this._closing = new Set();
    // The tab that closed last, while its Undo shows ({ id, title, url, spaceId }, bg closed-tabs.ts)
    this._closedTab = null;
    this._closedTabTimer = null;
    // A sideways drag of the Undo bar under way ({ pointerId, startX, dx }), or a touchpad swipe's
    // running total (_undoWheelDx), so it can be swiped away.
    this._undoDrag = null;
    this._undoWheelDx = 0;
    this._undoWheelTimer = null;
    this.spaces = [];
    this.activeSpace = null;
    this.groups = [];
    this.view = 'tabs';
    this._bookmarks = null;
    this._bookmarkFolder = '';
    this._deviceTabs = null;
    this._historyVisits = null;
    this._downloadsList = null;
    this._drivesList = null;
    this._query = '';
    this._historyFound = null;
    this._historySearchTimer = null;
    this._historySearchFor = null;
    this._viewTimer = null;
    this._downloadsEvents = null;
    this._onDownloadUpdate = this._onDownloadUpdate.bind(this);
    this._onDownloadsRemoved = this._onDownloadsRemoved.bind(this);
    this.sidebarSide = 'left';
    this.sidebarWidth = 220;
    this.collapsedGroups = new Set();
    this.editingGroupId = null;
    // The index of the tab being dragged, while one is.
    this.draggedTabIndex = null;
    this.faviconCache = {};
    this._resizing = false;
    this.spacesMenuOpen = false;
    this._loadCollapsedGroups();
    this._loadViewSetting();
  }

  async _loadCollapsedGroups() {
    try {
      const ids = await bg.beakerBrowser.getSetting('sidebar_collapsed_groups');
      this.collapsedGroups = new Set(Array.isArray(ids) ? ids : []);
      this.requestUpdate();
    } catch (e) {
      // ignore — defaults to empty set
    }
  }

  async _persistCollapsedGroups() {
    await bg.views.setSidebarCollapsedGroups([...this.collapsedGroups]);
  }

  getFavicon(index) {
    const tab = this.tabs[index];
    if (!tab) return;
    let cache;
    try {
      cache = this.faviconCache[new URL(tab.url).origin];
    } catch (e) {
      // invalid URL
    }
    if (tab.favicons && tab.favicons[0]) {
      if (cache && cache.lastTried === tab.favicons[0]) return null;
      return tab.favicons[0];
    }
    if (cache) return cache.url;
  }

  toggleGroup(groupId) {
    if (this.collapsedGroups.has(groupId)) {
      this.collapsedGroups.delete(groupId);
    } else {
      this.collapsedGroups.add(groupId);
    }
    this.collapsedGroups = new Set(this.collapsedGroups);
    this._persistCollapsedGroups();
  }

  // rendering
  // =

  render() {
    const isLeft = this.sidebarSide !== 'right';
    const isDarwin = document.body.classList.contains('darwin');
    const sidebarStyle = styleMap({
      width: `${this.sidebarWidth}px`,
      [isLeft ? 'left' : 'right']: '0',
    });
    const cls = classMap({
      sidebar: true,
      'side-right': !isLeft,
      darwin: isDarwin,
      // in-app window controls overlay this corner (Linux left / Windows right) —
      // the header reserves room for them below, like darwin's traffic lights
      linux: document.body.classList.contains('linux'),
      win32: document.body.classList.contains('win32'),
    });
    const tiles = pinTiles(this.pins, this.tabs);
    const words = queryWords(this._query);
    const items = this.view === 'tabs' ? tabItems(this.tabs, this.groups, words) : [];
    return html`
      <link rel="stylesheet" href="nomad://assets/font-awesome.css" />
      <div class="${cls}" style=${sidebarStyle}>
        <div class="sidebar-header">
          ${isDarwin && isLeft ? html`<div class="traffic-light-spacer"></div>` : ''}
          <button class="close-btn" title="Hide sidebar" @click=${this._onClickCollapse}>
            <span class="fas fa-chevron-${isLeft ? 'left' : 'right'}"></span>
          </button>
        </div>
        <div class="sidebar-top">
          ${this._renderViewSwitcher()} ${this._renderSearch()}
          ${this.view === 'tabs'
            ? html`
                ${this._renderPins(tiles, words)} ${this._renderShelf(words)}
                <button
                  class="new-tab-inline"
                  title="New tab"
                  @click=${this._onClickNew}
                  @dragover=${(e) => this._onDragoverUngroup(e)}
                  @dragleave=${this._onDragleave}
                  @drop=${(e) => this._onDropUngroup(e)}
                >
                  <span class="new-tab-icon fas fa-plus"></span>
                  <span class="new-tab-label">New tab</span>
                </button>
              `
            : ''}
        </div>
        ${this.view === 'tabs'
          ? html`
              <div
                class="sidebar-tabs ${this._tabsScrolled ? 'scrolled' : ''}"
                @scroll=${this._onScrollTabs}
              >
                ${repeat(
                  items,
                  (item) => (item.group ? `grp:${item.group.id}` : `tab:${item.index}`),
                  (item) =>
                    item.group
                      ? this._renderGroup(item.group, item.tabs, words.length > 0)
                      : this._renderTab(item.tab, item.index)
                )}
                ${words.length && !items.length
                  ? html`<div class="view-note">${noMatchNote('tabs', this._query)}</div>`
                  : ''}
              </div>
            `
          : html`<div class="sidebar-view">${this._renderViewBody()}</div>`}
        ${this._renderUndoClose()}
        <shell-window-download-card .downloads=${this.downloads || []}></shell-window-download-card>
        ${this._renderSpacesDropdown()
          ? html` <div class="sidebar-footer">${this._renderSpacesDropdown()}</div> `
          : ''}
        ${this._renderResizeHandle(isLeft)} ${this._renderPinTip()}
      </div>
    `;
  }

  // The Space's pinned pages as icon tiles, like the phone's home shortcuts and Arc's favorites.
  // A tile opens its pinned tab (opening it again if it was closed); drag tiles to reorder them, or
  // drag a tab onto them to pin it.
  // While searching, only the tiles that match show, each keeping its place among all of them.
  _renderPins(allTiles, words = []) {
    const draggingTab =
      this.draggedTabIndex !== null &&
      !this.tabs[this.draggedTabIndex]?.isPinned &&
      this.pinsWritable;
    const shown = pinMatches(allTiles, words, (t) =>
      t.index >= 0 ? this.tabs[t.index]?.url : undefined
    );
    if (words.length && !shown.length) return '';
    const tiles = shown.map((s) => s.tile);
    if (!tiles.length && !draggingTab) return '';
    return html`
      <div
        class="pins ${tiles.length ? '' : 'empty'}"
        @scroll=${this._hidePinTip}
        @dragover=${(e) => this._onDragoverPins(e)}
        @dragleave=${this._onDragleave}
        @drop=${(e) => this._onDropPins(e, allTiles.length)}
      >
        ${tiles.length
          ? repeat(
              shown,
              (s) => `pin:${s.tile.href}`,
              (s) => this._renderPin(s.tile, s.position)
            )
          : html`<div class="pins-hint">Drop a tab here to pin it</div>`}
      </div>
      <div class="tab-separator"></div>
    `;
  }

  _renderPin(tile, position) {
    const tab = tile.index >= 0 ? this.tabs[tile.index] : null;
    const showSpinner = tab && tab.isLoading && !tab.isQuietLoading;
    const faviconUrl = tab ? this.getFavicon(tile.index) : null;
    const cls = classMap({
      pin: true,
      open: Boolean(tab),
      current: Boolean(tab?.isActive),
      'draft-previewing': Boolean(tab?.draftPreviewing),
    });
    return html`
      <div
        class="${cls}"
        role="button"
        aria-label=${tile.title}
        draggable=${this.pinsWritable ? 'true' : 'false'}
        @mouseenter=${(e) => this._onMouseenterPin(e, tile)}
        @mouseleave=${this._hidePinTip}
        @click=${() => this._onClickPin(tile)}
        @mousedown=${(e) => this._onMousedownPin(e, tile)}
        @contextmenu=${(e) => this._onContextmenuPin(e, tile)}
        @dragstart=${(e) => this._onDragstartPin(e, tile)}
        @dragend=${this._onDragendTab}
        @dragover=${(e) => this._onDragoverPin(e, tile)}
        @dragleave=${this._onDragleave}
        @drop=${(e) => this._onDropPin(e, tile, position)}
      >
        ${showSpinner
          ? html`<div class="spinner ${tab.isReceivingAssets ? '' : 'reverse'}"></div>`
          : faviconUrl
            ? html`<img
                src="${faviconUrl}"
                @load=${(e) => this._onFaviconLoad(e, tile.index)}
                @error=${(e) => this._onFaviconError(e, tile.index)}
              />`
            : html`<img src="asset:favicon:${tab ? tab.url : tile.href}" />`}
        ${tab && (tab.isCurrentlyAudible || tab.isAudioMuted)
          ? this._renderAudioBtn(tab, tile.index, 'pin-audio')
          : ''}
      </div>
    `;
  }

  // The gap for the widgets pinned to the sidebar (ADR-0060 amendment 2). Nothing is drawn in it
  // here: bg puts the shelf's own view over it (subwindows/sidebar-shelf.ts), since a drive's page
  // must never run inside the shell window. Not while searching, and only in the Tabs view.
  _renderShelf(words = []) {
    if (!this._shelfShown(words)) return '';
    const max = this._shelfMax || 160;
    const height = Math.max(0, Math.min(Number(this.shelf.height) || 0, max));
    return html`
      <div class="widget-shelf" style=${styleMap({ height: `${height}px` })}></div>
      <div class="tab-separator"></div>
    `;
  }

  _shelfShown(words = queryWords(this._query)) {
    return this.view === 'tabs' && !words.length && (this.shelf?.count || 0) > 0;
  }

  // Send the gap's place to bg once a frame, and only when it moved or changed size.
  _placeShelfSoon() {
    if (this._shelfFrame) return;
    this._shelfFrame = requestAnimationFrame(() => {
      this._shelfFrame = 0;
      this._placeShelf();
    });
  }

  _placeShelf() {
    const gap = this.isConnected ? this.shadowRoot?.querySelector('.widget-shelf') : null;
    let rect = null;
    if (gap) {
      const r = gap.getBoundingClientRect();
      const bar = this.shadowRoot.querySelector('.sidebar')?.getBoundingClientRect();
      const tabs = this.shadowRoot.querySelector('.sidebar-tabs')?.getBoundingClientRect();
      if (bar && tabs) {
        const below = tabs.top - r.bottom + (bar.bottom - tabs.bottom);
        const max = shelfMaxHeight(bar.height, r.top - bar.top, below);
        if (max !== this._shelfMax) this._shelfMax = max;
      }
      if (r.width > 0 && r.height > 0) {
        rect = { x: r.left, y: r.top, width: r.width, height: r.height };
      }
    }
    const key = rect ? `${Math.round(rect.x)},${Math.round(rect.y)},${Math.round(rect.width)},${Math.round(rect.height)}` : null;
    if (key === this._shelfSent) return;
    this._shelfSent = key;
    bg.views.setSidebarShelfBounds(rect).catch(() => {});
  }

  // The hovered pin's name and address. A title attribute's native tooltip doesn't show here: the
  // page's view has focus, not the shell window. The tip stays inside the sidebar, since the page's
  // view covers the window beside it.
  _renderPinTip() {
    const tip = this._pinTip;
    if (!tip) return '';
    return html`
      <div
        class="pin-tip"
        role="tooltip"
        style=${styleMap({ maxWidth: `${this.sidebarWidth - 12}px` })}
      >
        <div class="pin-tip-title">${tip.title}</div>
        ${tip.url ? html`<div class="pin-tip-url">${tip.url}</div>` : ''}
      </div>
    `;
  }

  // A group and the tabs of it that show (all of them, or the ones a search found). A search
  // opens a collapsed group, so what it found is never hidden.
  _renderGroup(group, groupTabs, searching = false) {
    const isCollapsed = !searching && this.collapsedGroups.has(group.id);
    const isEditing = this.editingGroupId === group.id;
    return html`
      <div class="group">
        <div
          class="group-header"
          style=${styleMap({ '--group-color': group.color })}
          @click=${() => this.toggleGroup(group.id)}
          @contextmenu=${(e) => this._onContextmenuGroup(e, group.id)}
          @dragover=${(e) => this._onDragoverGroup(e)}
          @dragleave=${this._onDragleave}
          @drop=${(e) => this._onDropGroup(e, group.id)}
        >
          <span class="group-dot"></span>
          ${isEditing
            ? html`<input
                class="group-name-input"
                .value=${group.name}
                @blur=${(e) => this._onGroupNameBlur(e, group.id)}
                @keydown=${(e) => this._onGroupNameKeydown(e, group.id)}
                @click=${(e) => e.stopPropagation()}
              />`
            : html`<span
                class="group-name"
                @dblclick=${(e) => this._onDblclickGroupName(e, group.id)}
                >${group.name}</span
              >`}
          <span class="group-chevron fas fa-chevron-${isCollapsed ? 'right' : 'down'}"></span>
        </div>
        ${isCollapsed
          ? ''
          : repeat(
              groupTabs,
              ({ index }) => `tab:${index}`,
              ({ tab, index }) => this._renderTab(tab, index, true)
            )}
      </div>
    `;
  }

  _renderTab(tab, index, inGroup = false) {
    const faviconUrl = this.getFavicon(index);
    // no spinner for a restored tab loading in the background at startup
    const showSpinner = tab.isLoading && !tab.isQuietLoading;
    const showFavicon = Boolean(
      showSpinner || tab.isPinned || faviconUrl || tab.url.startsWith('nomad:')
    );
    const cls = classMap({
      'sidebar-tab': true,
      current: tab.isActive,
      pinned: tab.isPinned,
      'in-group': inGroup,
      // Draft Mode (ADR-0012): this tab is previewing a Drive's unpublished Draft
      'draft-previewing': tab.draftPreviewing,
      closing: this._closing.has(index),
    });
    return html`
      <div
        class="${cls}"
        title=${tabTooltip(tab)}
        @click=${() => bg.views.setActiveTab(index)}
        @contextmenu=${(e) => this._onContextmenuTab(e, index)}
        @mousedown=${(e) => this._onMousedownTab(e, index)}
        draggable=${tab.isPinned ? 'false' : 'true'}
        @dragstart=${(e) => this._onDragstartTab(e, index)}
        @dragend=${this._onDragendTab}
        @dragover=${(e) => this._onDragoverTab(e, tab, index)}
        @dragleave=${this._onDragleave}
        @drop=${(e) => this._onDropTab(e, tab, index)}
      >
        <div class="tab-favicon">
          ${showSpinner
            ? tab.isReceivingAssets
              ? html`<div class="spinner"></div>`
              : html`<div class="spinner reverse"></div>`
            : faviconUrl
              ? html`<img
                  src="${faviconUrl}"
                  @load=${(e) => this._onFaviconLoad(e, index)}
                  @error=${(e) => this._onFaviconError(e, index)}
                />`
              : html`<img src="asset:favicon:${tab.url}?cache=${Date.now()}" />`}
        </div>
        <div class="tab-title">${tab.title || tab.url}</div>
        ${isSplit(tab)
          ? html`<span class="fas fa-columns tab-split" title="Split view"></span>`
          : ''}
        ${tab.isAudioMuted
          ? this._renderAudioBtn(tab, index, 'tab-audio')
          : tab.isCurrentlyAudible
            ? this._renderAudioBtn(tab, index, 'tab-audio')
            : ''}
        <button
          class="tab-close"
          title="Close tab"
          aria-label="Close tab"
          tabindex="-1"
          draggable="false"
          @mousedown=${this._onMousedownClose}
          @click=${(e) => this._onClickClose(e, index)}
        >
          <svg viewBox="0 0 10 10" width="10" height="10" aria-hidden="true">
            <path d="M1.5 1.5l7 7M8.5 1.5l-7 7" />
          </svg>
        </button>
      </div>
    `;
  }

  _renderResizeHandle(isLeft) {
    const side = isLeft ? 'right' : 'left';
    return html`
      <div
        class="resize-handle"
        style=${styleMap({ [side]: '0' })}
        @mousedown=${this._onResizeMousedown}
      ></div>
    `;
  }

  _renderSpacesDropdown() {
    if (!this.spaces || this.spaces.length <= 1) return '';
    const space = this.activeSpace;
    return html`
      <button
        class="spaces-btn ${this.spacesMenuOpen ? 'pressed' : ''}"
        title="Switch space"
        @click=${this._onClickSpaces}
      >
        <span class="space-dot" style="background:${space?.color || '#6c6cff'}"></span>
        <span class="space-name">${space?.name || 'Spaces'}</span>
        ${personaAvatar(this.activePersona, (e) => this._onClickPersona(e))}
      </button>
    `;
  }

  willUpdate(changedProperties) {
    // a new tab list: the closed tabs are gone and the indexes moved
    if (changedProperties.has('tabs') && this._closing.size) this._closing = new Set();
    // A different Space: a view's data belongs to the Space it was loaded for (bookmarks, the
    // Devices list, history and drives are all per-Space), so load it again for the new one.
    if (changedProperties.has('activeSpace')) {
      const before = changedProperties.get('activeSpace');
      // Undo reopens a tab in the Space it closed in, so it goes when another Space shows.
      const closedIn = this._closedTab?.spaceId;
      if (closedIn !== undefined && this.activeSpace && closedIn !== this.activeSpace.id) {
        this._hideClosedTab();
      }
      if ((before?.id ?? null) !== (this.activeSpace?.id ?? null) && this.view !== 'tabs') {
        this._startView(this.view);
      }
    }
  }

  updated(changedProperties) {
    this._placeShelfSoon();
    if (this.editingGroupId) {
      const input = this.shadowRoot.querySelector('.group-name-input');
      if (input) {
        input.focus();
        input.select();
      }
    }
  }

  // sidebar views
  // =

  // The persisted view mode, read once at start; an unknown id (or none) keeps Tabs.
  async _loadViewSetting() {
    try {
      const saved = await bg.beakerBrowser.getSetting('sidebar_view');
      const known = SIDEBAR_VIEWS.find((v) => v.id === saved);
      if (known && known.id !== 'tabs') {
        this.view = saved;
        this._startView(saved);
      }
    } catch (e) {
      // ignore — defaults to Tabs
    }
  }

  _setView(id) {
    if (id === this.view) return;
    this.view = id;
    bg.beakerBrowser.setSetting('sidebar_view', id);
    this._startView(id);
    if (id === 'history') this._searchHistorySoon(0);
  }

  // Starts a view: stops whatever the previous one had running (a poll, the downloads' events),
  // then loads its data. Called when switching views, when the Space changes, and when the
  // sidebar comes back after being collapsed.
  async _startView(id) {
    this._stopView();
    const view = SIDEBAR_VIEWS.find((v) => v.id === id);
    if (!view?.load || !this.isConnected) return;
    await this[view.load]();
    if (view.poll) this._viewTimer = setInterval(() => this[view.load](), view.poll);
  }

  _stopView() {
    clearInterval(this._viewTimer);
    this._viewTimer = null;
    clearTimeout(this._historySearchTimer);
    this._historySearchTimer = null;
    if (this._downloadsEvents) {
      this._downloadsEvents.removeEventListener('updated', this._onDownloadUpdate);
      this._downloadsEvents.removeEventListener('done', this._onDownloadUpdate);
      this._downloadsEvents.removeEventListener('removed', this._onDownloadsRemoved);
      this._downloadsEvents = null;
    }
  }

  connectedCallback() {
    super.connectedCallback();
    // the element goes away while the sidebar is collapsed: pick the view back up on expand
    if (this.view !== 'tabs') this._startView(this.view);
    // The shelf's gap moves with the window and the sidebar's width.
    window.addEventListener('resize', this._onShelfLayout);
    this._shelfObserver = new ResizeObserver(this._onShelfLayout);
    this._shelfObserver.observe(this);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    window.removeEventListener('resize', this._onShelfLayout);
    this._shelfObserver?.disconnect();
    this._shelfObserver = null;
    cancelAnimationFrame(this._shelfFrame);
    this._shelfFrame = 0;
    // A collapsed or hidden sidebar has no gap, so the shelf leaves the window.
    if (this._shelfSent !== null) {
      this._shelfSent = null;
      bg.views.setSidebarShelfBounds(null).catch(() => {});
    }
    this._stopView();
    this._hideClosedTab();
  }

  // Undo a closed tab
  // =

  // A tab of this window closed (bg tabs/manager.ts remove, the 'tab-closed' event): offer to
  // undo it for a while. A newer close takes the place of the one showing.
  onTabClosed(notice) {
    if (!notice || typeof notice.id !== 'number') return;
    this._closedTab = notice;
    this._undoDrag = null;
    this._undoWheelDx = 0;
    this._moveUndoBar(0); // a bar half swiped away comes back for the new tab
    this._hideClosedTabIn(UNDO_CLOSE_MS);
    this.requestUpdate();
  }

  // The tab came back another way (Reopen Closed Tab, Cmd+Shift+T): no Undo for it any more.
  onTabReopened({ id } = {}) {
    if (this._closedTab?.id === id) this._hideClosedTab();
  }

  _hideClosedTabIn(ms) {
    clearTimeout(this._closedTabTimer);
    this._closedTabTimer = setTimeout(() => this._hideClosedTab(), ms);
  }

  _hideClosedTab() {
    clearTimeout(this._closedTabTimer);
    this._closedTabTimer = null;
    this._undoDrag = null;
    this._undoWheelDx = 0;
    clearTimeout(this._undoWheelTimer);
    if (!this._closedTab) return;
    this._closedTab = null;
    this.requestUpdate();
  }

  async _onClickUndoClose() {
    const closed = this._closedTab;
    if (!closed) return;
    this._hideClosedTab();
    try {
      await bg.views.reopenClosedTab(closed.id);
    } catch (e) {
      console.warn('reopenClosedTab failed', e);
    }
  }

  // It stays while the pointer is on it, so it never goes just as it's clicked.
  _onMouseenterUndoClose() {
    clearTimeout(this._closedTabTimer);
    this._closedTabTimer = null;
  }

  _onMouseleaveUndoClose() {
    if (this._closedTab && !this._undoDrag) this._hideClosedTabIn(UNDO_CLOSE_AFTER_HOVER_MS);
  }

  // Swiping it away: drag it sideways with the mouse, or swipe sideways on a touchpad. Past
  // UNDO_SWIPE_DISMISS it slides out and goes; short of that it slides back.
  _undoBarEl() {
    return this.shadowRoot?.querySelector('.undo-close');
  }

  _moveUndoBar(dx, animate = false) {
    const el = this._undoBarEl();
    if (!el) return;
    el.style.transition = animate ? 'transform 0.15s ease-out, opacity 0.15s ease-out' : 'none';
    el.style.transform = dx ? `translateX(${dx}px)` : '';
    el.style.opacity = dx ? String(Math.max(0.2, 1 - Math.abs(dx) / (el.offsetWidth || 200))) : '';
  }

  // Slide it out the way it went, then hide it.
  _swipeAwayUndoBar(dx) {
    const el = this._undoBarEl();
    const id = this._closedTab?.id;
    if (!el) return this._hideClosedTab();
    const width = el.offsetWidth || 200;
    el.style.transition = 'transform 0.15s ease-in, opacity 0.15s ease-in';
    el.style.transform = `translateX(${dx < 0 ? -width : width}px)`;
    el.style.opacity = '0';
    setTimeout(() => {
      if (this._closedTab?.id === id) this._hideClosedTab();
    }, 150);
  }

  _onPointerdownUndoBar(e) {
    if (e.button !== 0 || e.target.closest?.('button')) return;
    e.preventDefault(); // no text selection or window drag
    this._undoDrag = { pointerId: e.pointerId, startX: e.clientX, dx: 0 };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  }

  _onPointermoveUndoBar(e) {
    const drag = this._undoDrag;
    if (!drag || drag.pointerId !== e.pointerId) return;
    drag.dx = e.clientX - drag.startX;
    this._moveUndoBar(drag.dx);
  }

  _onPointerupUndoBar(e) {
    const drag = this._undoDrag;
    if (!drag || drag.pointerId !== e.pointerId) return;
    this._undoDrag = null;
    if (Math.abs(drag.dx) >= UNDO_SWIPE_DISMISS) this._swipeAwayUndoBar(drag.dx);
    else {
      this._moveUndoBar(0, true);
      // the pointer may have left it while dragging
      if (!e.currentTarget.matches?.(':hover')) this._onMouseleaveUndoClose();
    }
  }

  _onWheelUndoBar(e) {
    if (Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return;
    e.preventDefault();
    this._undoWheelDx -= e.deltaX;
    clearTimeout(this._undoWheelTimer);
    if (Math.abs(this._undoWheelDx) >= UNDO_SWIPE_DISMISS) {
      const dx = this._undoWheelDx;
      this._undoWheelDx = 0;
      this._swipeAwayUndoBar(dx);
      return;
    }
    this._moveUndoBar(this._undoWheelDx);
    // the fingers lifted short of the line: slide back
    this._undoWheelTimer = setTimeout(() => {
      this._undoWheelDx = 0;
      this._moveUndoBar(0, true);
    }, 160);
  }

  _renderUndoClose() {
    const closed = this._closedTab;
    if (!closed) return '';
    return html`
      <div
        class="undo-close"
        role="status"
        @mouseenter=${this._onMouseenterUndoClose}
        @mouseleave=${this._onMouseleaveUndoClose}
        @pointerdown=${this._onPointerdownUndoBar}
        @pointermove=${this._onPointermoveUndoBar}
        @pointerup=${this._onPointerupUndoBar}
        @pointercancel=${this._onPointerupUndoBar}
        @wheel=${this._onWheelUndoBar}
      >
        <img class="undo-close-favicon" src="asset:favicon:${closed.url}" alt="" />
        <span class="undo-close-text" title=${closed.title}>
          <span class="undo-close-label">Closed</span> ${closed.title}
        </span>
        <button
          class="undo-close-btn"
          title="Reopen this tab (${document.body.classList.contains('darwin')
            ? '⌘⇧T'
            : 'Ctrl+Shift+T'})"
          @mousedown=${(e) => e.preventDefault()}
          @click=${this._onClickUndoClose}
        >
          Undo
        </button>
        <button
          class="undo-close-dismiss"
          title="Dismiss"
          aria-label="Dismiss"
          @mousedown=${(e) => e.preventDefault()}
          @click=${this._hideClosedTab}
        >
          <svg viewBox="0 0 10 10" width="8" height="8" aria-hidden="true">
            <path d="M1.5 1.5l7 7M8.5 1.5l-7 7" />
          </svg>
        </button>
      </div>
    `;
  }

  // Opens a link from a view: an open tab that already shows it comes to the front, and
  // otherwise a new tab opens in this window's active Space.
  _openUrl(href) {
    const index = this.tabs.findIndex((t) => t.url === href);
    if (index !== -1) bg.views.setActiveTab(index);
    else bg.views.createTab(href, { setActive: true });
  }

  // A link inside a note (Settings → Devices and the like): opened in a tab, never navigating
  // the shell window itself.
  _openLink(e, href) {
    e.preventDefault();
    this._openUrl(href);
  }

  // The switcher: one icon button per SIDEBAR_VIEWS entry, the current mode lifted.
  _renderViewSwitcher() {
    return html`
      <div class="view-switcher" role="group" aria-label="Sidebar view">
        ${SIDEBAR_VIEWS.map(
          (v) => html`
            <button
              class="view-btn ${this.view === v.id ? 'active' : ''}"
              title=${v.label}
              aria-label=${v.label}
              @click=${() => this._setView(v.id)}
            >
              <span class="fas ${v.icon}" aria-hidden="true"></span>
            </button>
          `
        )}
      </div>
    `;
  }

  _renderViewBody() {
    const view = SIDEBAR_VIEWS.find((v) => v.id === this.view);
    return view?.render ? this[view.render]() : '';
  }

  // The search field: under the switcher, for whichever view is showing. Escape empties it (and
  // leaves it when it's empty already); Enter opens the first row it found.
  _renderSearch() {
    const label = SEARCH_PLACEHOLDERS[this.view] || 'Search';
    return html`
      <div class="sidebar-search ${this._query ? 'has-query' : ''}" role="search">
        <span class="search-icon fas fa-search" aria-hidden="true"></span>
        <input
          class="search-input"
          type="text"
          spellcheck="false"
          autocomplete="off"
          placeholder=${label}
          aria-label=${label}
          .value=${this._query}
          @input=${this._onSearchInput}
          @keydown=${this._onSearchKeydown}
        />
        ${this._query
          ? html`
              <button
                class="search-clear"
                title="Clear search"
                aria-label="Clear search"
                @mousedown=${(e) => e.preventDefault()}
                @click=${this._onClickClearSearch}
              >
                <span class="fas fa-times" aria-hidden="true"></span>
              </button>
            `
          : ''}
      </div>
    `;
  }

  _onSearchInput(e) {
    this._setQuery(e.target.value);
  }

  _setQuery(q) {
    this._query = q;
    if (this.view === 'history') this._searchHistorySoon();
  }

  _onSearchKeydown(e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      if (this._query) this._setQuery('');
      else e.target.blur();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (!this._query.trim()) return;
      const first = this.shadowRoot.querySelector(
        '.sidebar-tabs .sidebar-tab, .pins .pin, .sidebar-view .view-row'
      );
      first?.click();
    }
  }

  _onClickClearSearch() {
    this._setQuery('');
    this.shadowRoot.querySelector('.search-input')?.focus();
  }

  // The History view loads only the newest visits; a search also asks the history database,
  // whose full-text index reaches every visit in the Space. Debounced, and an answer for a query
  // that's no longer the field's is dropped.
  _searchHistorySoon(delay = HISTORY_SEARCH_DELAY) {
    clearTimeout(this._historySearchTimer);
    const text = historySearchText(this._query);
    if (!text) {
      this._historyFound = null;
      this._historySearchFor = null;
      return;
    }
    this._historySearchTimer = setTimeout(async () => {
      this._historySearchFor = text;
      let found = [];
      try {
        found = await bg.history.getVisitHistory({ search: text, limit: HISTORY_LIMIT });
      } catch (e) {
        // the index can refuse some text: the recent visits still get searched
      }
      if (this._historySearchFor === text) this._historyFound = found;
    }, delay);
  }

  // bookmarks: the Space's bookmarks in folders (shared/bookmark-folders.mjs), browsed one
  // folder at a time.
  async _loadBookmarks() {
    try {
      this._bookmarks = await bg.bookmarks.list();
    } catch (e) {
      console.warn('bookmarks.list failed', e);
      this._bookmarks = [];
    }
    this.requestUpdate();
  }

  _renderBookmarks() {
    const all = this._bookmarks;
    if (!all) return html`<div class="view-note">Loading…</div>`;
    // a search looks in every folder, and names each bookmark's folder
    const words = queryWords(this._query);
    if (words.length) {
      const found = bookmarkMatches(all, words);
      if (!found.length) return html`<div class="view-note">${noMatchNote('bookmarks', this._query)}</div>`;
      return html`${repeat(found, (b) => b.bookmarkUrl, (b) => this._renderBookmarkRow(b, true))}`;
    }
    const view = folderView(all, this._bookmarkFolder);
    return html`
      ${this._bookmarkFolder
        ? html`
            <div class="view-row" title="Up one folder" @click=${() => (this._bookmarkFolder = view.parent)}>
              <span class="row-icon fas fa-level-up-alt" aria-hidden="true"></span>
              <span class="row-title"
                >Up to ${folderName(view.parent) || 'All bookmarks'}</span
              >
            </div>
          `
        : ''}
      ${repeat(view.folders, (f) => `folder:${f.path}`, (f) => this._renderBookmarkFolder(f))}
      ${repeat(view.bookmarks, (b) => b.bookmarkUrl, (b) => this._renderBookmarkRow(b))}
      ${!view.folders.length && !view.bookmarks.length
        ? html`<div class="view-note">No bookmarks here yet.</div>`
        : ''}
    `;
  }

  _renderBookmarkFolder(folder) {
    return html`
      <div class="view-row" title=${folder.name} @click=${() => (this._bookmarkFolder = folder.path)}>
        <span class="row-icon fas fa-folder" aria-hidden="true"></span>
        <span class="row-title">${folder.name}</span>
        <span class="row-when">${folder.count === 1 ? '1' : folder.count}</span>
      </div>
    `;
  }

  _renderBookmarkRow(bookmark, showFolder = false) {
    return html`
      <div class="view-row" title=${bookmark.title || bookmark.href} @click=${() => this._openUrl(bookmark.href)}>
        <img src="asset:favicon:${bookmark.href}" alt="" />
        <span class="row-title">${bookmark.title || hostOf(bookmark.href)}</span>
        ${showFolder && bookmark.folder
          ? html`<span class="row-when" title=${bookmark.folder}>${folderName(bookmark.folder)}</span>`
          : ''}
        ${bookmark.pinned
          ? html`<span class="row-icon fas fa-thumbtack" aria-hidden="true" title="Pinned"></span>`
          : ''}
      </div>
    `;
  }

  // devices: the open tabs on the user's other Devices in the Space this window shows, the same
  // record and wording as nomad://history's Devices view (which lists every Space), Device → tab.
  async _loadDeviceTabs() {
    try {
      this._deviceTabs = await bg.vault.listDeviceTabs();
    } catch (e) {
      console.warn('listDeviceTabs failed', e);
      this._deviceTabs = { devices: [], linked: false, sharing: false };
    }
    this.requestUpdate();
  }

  _renderDeviceTabs() {
    const dt = this._deviceTabs;
    if (!dt) return html`<div class="view-note">Loading…</div>`;
    const settingsUrl = 'nomad://settings/?view=devices';
    const settingsLink = html`
      <a
        class="view-link"
        href=${settingsUrl}
        @click=${(e) => this._openLink(e, settingsUrl)}
        >Settings → Devices</a
      >
    `;
    if (!dt.linked) {
      return html`
        <div class="view-note">
          Link another Device in ${settingsLink} to see the tabs it has open here.
        </div>
      `;
    }
    const notSharing = dt.sharing
      ? ''
      : html`<div class="view-note">This Device isn't sharing its tabs. Turn it on in ${settingsLink}.</div>`;
    if (!dt.devices.length) {
      return html`${notSharing}
        <div class="view-note">
          Your other Devices don't have any tabs open. Tabs show up here a few seconds after a
          Device opens them, once it has synced.
        </div>
      `;
    }
    // Only this Space's tabs. Without a Space (it couldn't be told), every Space's, under their names.
    const inSpace = !!dt.currentSpace;
    const scoped = inSpace ? devicesInSpace(dt.devices, dt.currentSpace) : dt.devices;
    if (!scoped.length) {
      const historyUrl = 'nomad://history/#devices';
      return html`${notSharing}
        <div class="view-note">
          Your other Devices don't have any tabs open in this Space. See every Space's in
          <a class="view-link" href=${historyUrl} @click=${(e) => this._openLink(e, historyUrl)}
            >History</a
          >.
        </div>
      `;
    }
    const devices = deviceMatches(scoped, queryWords(this._query));
    if (!devices.length) {
      return html`${notSharing}<div class="view-note">${noMatchNote('devices', this._query)}</div>`;
    }
    return html`${notSharing}${devices.map((d) => this._renderDevice(d, inSpace))}`;
  }

  _renderDevice(device, inSpace) {
    return html`
      <div class="device-head">
        <span
          class="row-icon fas ${device.platform === 'mobile' ? 'fa-mobile-alt' : device.platform === 'tv' ? 'fa-tv' : 'fa-laptop'}"
          aria-hidden="true"
        ></span>
        <span class="device-name">${device.name}</span>
        <span class="device-when">
          ${device.connected
            ? 'Connected'
            : device.updatedAt
              ? `Updated ${ago(device.updatedAt)}`
              : ''}
        </span>
      </div>
      ${device.spaces.map(
        (sp) => html`
          ${inSpace
            ? ''
            : html`<div class="space-head"><span class="space-head-name">${sp.name}</span></div>`}
          ${sp.tabs.map((tab) => this._renderDeviceTab(tab))}
        `
      )}
    `;
  }

  _renderDeviceTab(tab) {
    return html`
      <div class="view-row" title=${tab.title || tab.url} @click=${() => this._openUrl(tab.url)}>
        <img src="asset:favicon:${tab.url}" alt="" />
        <span class="row-title">${tab.title || hostOf(tab.url)}</span>
        ${tab.pinned
          ? html`<span class="row-icon fas fa-thumbtack" aria-hidden="true" title="Pinned on that Device"></span>`
          : ''}
      </div>
    `;
  }

  // history: this Space's recent visits, newest first.
  async _loadHistory() {
    try {
      this._historyVisits = await bg.history.getVisitHistory({ limit: HISTORY_LIMIT });
    } catch (e) {
      console.warn('getVisitHistory failed', e);
      this._historyVisits = [];
    }
    this.requestUpdate();
  }

  _renderHistory() {
    const visits = this._historyVisits;
    if (!visits) return html`<div class="view-note">Loading…</div>`;
    if (!visits.length) return html`<div class="view-note">No history… yet!</div>`;
    const words = queryWords(this._query);
    const shown = visitMatches(visits, words.length ? this._historyFound : null, words);
    if (!shown.length) return html`<div class="view-note">${noMatchNote('history', this._query)}</div>`;
    return html`${repeat(shown, (v) => `${v.url}:${v.ts}`, (v) => this._renderHistoryRow(v))}`;
  }

  _renderHistoryRow(visit) {
    return html`
      <div class="view-row" title=${visit.title || visit.url} @click=${() => this._openUrl(visit.url)}>
        <img src="asset:favicon:${visit.url}" alt="" />
        <span class="row-title">${visit.title || hostOf(visit.url)}</span>
        ${visit.ts ? html`<span class="row-when">${ago(visit.ts)}</span>` : ''}
      </div>
    `;
  }

  // downloads: what's downloading now and what finished, updated as it goes.
  async _loadDownloads() {
    try {
      this._downloadsList = await bg.downloads.getDownloads();
    } catch (e) {
      console.warn('getDownloads failed', e);
      this._downloadsList = [];
    }
    if (!this._downloadsEvents) {
      this._downloadsEvents = fromEventStream(bg.downloads.createEventsStream());
      this._downloadsEvents.addEventListener('updated', this._onDownloadUpdate);
      this._downloadsEvents.addEventListener('done', this._onDownloadUpdate);
      this._downloadsEvents.addEventListener('removed', this._onDownloadsRemoved);
    }
    this.requestUpdate();
  }

  // A download moved on (bytes arrived, or it finished): replace its entry in place.
  _onDownloadUpdate(download) {
    if (!this._downloadsList || !download?.id) return;
    const i = this._downloadsList.findIndex((d) => d.id === download.id);
    if (i === -1) this._downloadsList = [download, ...this._downloadsList];
    else {
      const list = this._downloadsList.slice();
      list[i] = { ...list[i], ...download };
      this._downloadsList = list;
    }
    this.requestUpdate();
  }

  // Downloads left the list (removed, or the Downloads page's Clear all).
  _onDownloadsRemoved({ ids } = {}) {
    if (!this._downloadsList) return;
    const gone = new Set(ids || []);
    this._downloadsList = this._downloadsList.filter((d) => !gone.has(d.id));
  }

  _renderDownloads() {
    const downloads = this._downloadsList;
    if (!downloads) return html`<div class="view-note">Loading…</div>`;
    if (!downloads.length) return html`<div class="view-note">No recent downloads.</div>`;
    const shown = downloadMatches(downloads, queryWords(this._query));
    if (!shown.length) return html`<div class="view-note">${noMatchNote('downloads', this._query)}</div>`;
    return html`${repeat(shown, (d) => d.id, (d) => this._renderDownloadRow(d))}`;
  }

  _renderDownloadRow(download) {
    let when = '';
    if (download.state === 'completed') when = 'Done';
    else if (download.isPaused) when = 'Paused';
    else if (download.state === 'progressing') {
      when = download.totalBytes
        ? `${Math.floor((download.receivedBytes / download.totalBytes) * 100)}%`
        : '';
    } else if (download.state === 'interrupted') when = 'Interrupted';
    else if (download.state === 'cancelled') when = 'Cancelled';
    return html`
      <div class="view-row" title=${download.name} @click=${() => this._onClickDownload(download)}>
        <img src="asset:favicon:${download.url}" alt="" />
        <span class="row-title">${download.name}</span>
        ${when ? html`<span class="row-when">${when}</span>` : ''}
      </div>
    `;
  }

  // A finished download opens its file; one still going opens the page it came from.
  async _onClickDownload(download) {
    if (download.state === 'completed') {
      try {
        await bg.downloads.open(download.id);
      } catch (e) {
        // the file is gone: nothing to open
      }
    } else {
      this._openUrl(download.url);
    }
  }

  // drives: this Space's drives, opening each in the file explorer.
  async _loadDrives() {
    try {
      this._drivesList = await bg.drives.list({ includeSystem: false });
    } catch (e) {
      console.warn('drives.list failed', e);
      this._drivesList = [];
    }
    this.requestUpdate();
  }

  _renderDrives() {
    const drives = this._drivesList;
    if (!drives) return html`<div class="view-note">Loading…</div>`;
    if (!drives.length) {
      return html`<div class="view-note">You have not created any Hyperdrives.</div>`;
    }
    const shown = driveMatches(drives, queryWords(this._query));
    if (!shown.length) return html`<div class="view-note">${noMatchNote('drives', this._query)}</div>`;
    return html`${repeat(shown, (d) => d.key, (d) => this._renderDriveRow(d))}`;
  }

  _renderDriveRow(drive) {
    const url = `nomad://explorer/${drive.url.slice('hyper://'.length)}`;
    return html`
      <div class="view-row" title=${drive.info?.title || drive.url} @click=${() => this._openUrl(url)}>
        <img src="asset:favicon:${drive.url}" alt="" />
        <span class="row-title">${drive.info?.title || 'Untitled'}</span>
        <span class="row-when">${drive.key.slice(0, 8)}</span>
      </div>
    `;
  }

  // events
  // =

  _onClickCollapse() {
    bg.views.toggleSidebarCollapsed();
  }

  // The Spaces menu (fg/shell-menus/spaces.js) above the button: the same menu as the top bar's,
  // so it closes the same way and has the Persona row. The menu view has a 10px margin, so the
  // bounds step back by it.
  async _onClickSpaces(e) {
    e.stopPropagation();
    const rect = e.currentTarget.getClientRects()[0];
    this.spacesMenuOpen = true;
    await bg.views.toggleMenu('spaces', {
      bounds: { left: (rect.left | 0) - 10, bottom: (rect.top | 0) + 6 },
    });
    this.spacesMenuOpen = false;
  }

  // The Persona picture opens the Persona menu (fg/shell-menus/persona.js) above the button, not
  // the Spaces popup. The menu view has a 10px margin, so the bounds step back by it.
  async _onClickPersona(e) {
    e.stopPropagation();
    // A click that just closed the menu (by blurring it) shouldn't open it again.
    if (Date.now() - (this.lastPersonaMenuClose || 0) < 100) return;
    const rect = e.currentTarget.closest('.spaces-btn').getClientRects()[0];
    await bg.views.toggleMenu('persona', {
      bounds: { left: (rect.left | 0) - 10, bottom: (rect.top | 0) + 6 },
    });
    this.lastPersonaMenuClose = Date.now();
  }

  _onClickNew() {
    bg.views.createTab(undefined, { focusLocationBar: true, setActive: true });
  }

  // The speaker on a tab playing sound, or crossed out on a muted one; a click mutes or unmutes it.
  _renderAudioBtn(tab, index, cls) {
    const muted = tab.isAudioMuted;
    return html`
      <span
        class="${cls} fas ${muted ? 'fa-volume-mute' : 'fa-volume-up'}"
        role="button"
        title=${muted ? 'Unmute tab' : 'Mute tab'}
        aria-label=${muted ? 'Unmute tab' : 'Mute tab'}
        @click=${(e) => this._onClickAudio(e, index)}
        @mousedown=${(e) => e.stopPropagation()}
      ></span>
    `;
  }

  _onClickAudio(e, index) {
    e.preventDefault();
    e.stopPropagation();
    bg.views.toggleTabMuted(index);
  }

  // A press on the close button must not start dragging the tab (it's draggable): a hand that
  // moves a few pixels during the click would start a drag, and the click never comes. No focus
  // either. A middle press goes on to the tab, which closes it.
  _onMousedownClose(e) {
    if (e.button === 0) e.preventDefault();
  }

  _onClickClose(e, index) {
    e.preventDefault();
    e.stopPropagation();
    this._closeTab(index);
  }

  // Dim the tab at once and ignore more clicks on it, so a second click while the page answers
  // beforeunload can't close the tab that slides up next. closeTab resolves once the tab is gone
  // (its new list arrives first) or the user chose to stay.
  async _closeTab(index) {
    if (this._closing.has(index)) return;
    this._closing.add(index);
    this.requestUpdate();
    try {
      await bg.views.closeTab(index);
    } catch (e) {
      console.warn('closeTab failed', e);
    } finally {
      if (this._closing.delete(index)) this.requestUpdate();
    }
  }

  _onContextmenuTab(e, index) {
    e.preventDefault();
    bg.views.showTabContextMenu(index);
  }

  _onMousedownTab(e, index) {
    if (e.button !== 1) return;
    e.preventDefault(); // no autoscroll (Windows) or paste (Linux)
    this._closeTab(index);
  }

  async _onContextmenuGroup(e, groupId) {
    e.preventDefault();
    e.stopPropagation();
    const picked = await bg.views.showGroupContextMenu(groupId);
    if (picked === 'rename') {
      this.editingGroupId = groupId;
    } else if (picked === 'new-tab' && this.collapsedGroups.has(groupId)) {
      this.toggleGroup(groupId);
    }
  }

  // Drag a tab onto a group's header to put it in that group, onto the top of another tab to move
  // it there (joining that tab's group, or leaving its own), onto the rest of another tab or onto
  // the page to open the two in a split (split-drop.js), or onto "New tab" to take it out of its
  // group. Pinned tabs stay where they are.

  _onDragstartTab(e, index) {
    this.draggedTabIndex = index;
    if (!(this.pins || []).length) this.requestUpdate();
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', this.tabs[index]?.url || '');
    startTabDrag(index, this.tabs[index]);
  }

  _onDragendTab() {
    const wasDraggingTab = this.draggedTabIndex !== null;
    this.draggedTabIndex = null;
    this.draggedPinHref = null;
    // the empty pin drop zone shows only while a tab is dragged
    if (wasDraggingTab) this.requestUpdate();
    for (const el of this.shadowRoot.querySelectorAll('.drop-before, .drop-into, .drop-split')) {
      el.classList.remove('drop-before', 'drop-into', 'drop-split');
    }
    endTabDrag();
  }

  _acceptDrop(e, className) {
    if (this.draggedTabIndex === null) return false;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    e.currentTarget.classList.add(className);
    return true;
  }

  _onDragleave(e) {
    e.currentTarget.classList.remove('drop-before', 'drop-into', 'drop-split');
  }

  // The top of a row moves the dragged tab in front of it; the rest opens the two in a split.
  _tabDropZone(e, tab) {
    const from = this.tabs[this.draggedTabIndex];
    if (!canSplitWith(from, tab)) return 'before';
    const rect = e.currentTarget.getBoundingClientRect();
    return tabDropZone(rect, e.clientX, e.clientY, { vertical: true });
  }

  _onDragoverTab(e, tab, index) {
    if (tab.isPinned || index === this.draggedTabIndex) return;
    const zone = this._tabDropZone(e, tab);
    e.currentTarget.classList.remove(zone === 'split' ? 'drop-before' : 'drop-split');
    this._acceptDrop(e, zone === 'split' ? 'drop-split' : 'drop-before');
  }

  _onDropTab(e, tab, index) {
    const from = this.draggedTabIndex;
    if (from === null || tab.isPinned || index === from) return;
    e.preventDefault();
    const zone = this._tabDropZone(e, tab);
    this._onDragendTab();
    if (zone === 'split') bg.views.moveTabIntoSplit(from, index);
    else bg.views.moveTabToGroup(from, tab.groupId || null, index);
  }

  _onDragoverGroup(e) {
    this._acceptDrop(e, 'drop-into');
  }

  _onDropGroup(e, groupId) {
    const from = this.draggedTabIndex;
    if (from === null) return;
    e.preventDefault();
    this._onDragendTab();
    if (this.tabs[from]?.groupId === groupId) return;
    bg.views.moveTabToGroup(from, groupId);
    if (this.collapsedGroups.has(groupId)) this.toggleGroup(groupId);
  }

  _onDragoverUngroup(e) {
    if (this.draggedTabIndex === null || !this.tabs[this.draggedTabIndex]?.groupId) return;
    this._acceptDrop(e, 'drop-into');
  }

  _onDropUngroup(e) {
    const from = this.draggedTabIndex;
    if (from === null) return;
    e.preventDefault();
    this._onDragendTab();
    // "New tab" is at the top of the list, so the tab goes there, above the Space's other tabs
    if (!this.tabs[from]?.groupId) return;
    const top = this.tabs.findIndex((t, i) => !t.isPinned && i !== from);
    bg.views.moveTabToGroup(from, null, top === -1 ? null : top);
  }

  // pins

  _onMouseenterPin(e, tile) {
    this._hidePinTip();
    const el = e.currentTarget;
    this._pinTipTimer = setTimeout(() => this._showPinTip(el, tile), PIN_TIP_DELAY);
  }

  async _showPinTip(el, tile) {
    this._pinTipTimer = null;
    if (!el.isConnected || this.draggedPinHref || this.draggedTabIndex !== null) return;
    const tab = tile.index >= 0 ? this.tabs[tile.index] : null;
    const title = tile.title || tab?.title || '';
    let url = pinTooltipUrl(tab?.url || tile.href);
    if (url === title) url = '';
    this._pinTip = {
      href: tile.href,
      title: title || url,
      url: title ? url : '',
    };
    await this.updateComplete;
    this._placePinTip(el);
  }

  // Below the tile (above it near the bottom of the window), centered on it but kept 6px inside the
  // sidebar's edges.
  _placePinTip(el) {
    const tipEl = this.shadowRoot.querySelector('.pin-tip');
    const sidebarEl = this.shadowRoot.querySelector('.sidebar');
    if (!tipEl || !sidebarEl || !el.isConnected) return;
    const tile = el.getBoundingClientRect();
    const bar = sidebarEl.getBoundingClientRect();
    const tip = tipEl.getBoundingClientRect();
    const left = Math.max(
      bar.left + 6,
      Math.min(tile.left + tile.width / 2 - tip.width / 2, bar.right - 6 - tip.width)
    );
    let top = tile.bottom + 6;
    if (top + tip.height > window.innerHeight - 6) top = tile.top - 6 - tip.height;
    // The shelf of widgets is a view over the sidebar, so a tip under the tiles would be hidden
    // behind it: put the tip over the tile instead.
    const shelf = this.shadowRoot.querySelector('.widget-shelf')?.getBoundingClientRect();
    if (shelf && shelf.height > 0 && top < shelf.bottom && top + tip.height > shelf.top) {
      top = Math.max(6, tile.top - 6 - tip.height);
    }
    tipEl.style.left = `${left}px`;
    tipEl.style.top = `${top}px`;
    tipEl.classList.add('shown');
  }

  _onScrollTabs(e) {
    this._hidePinTip();
    const scrolled = e.currentTarget.scrollTop > 0;
    if (scrolled !== this._tabsScrolled) this._tabsScrolled = scrolled;
  }

  _hidePinTip() {
    clearTimeout(this._pinTipTimer);
    this._pinTipTimer = null;
    if (this._pinTip) this._pinTip = null;
  }

  _onClickPin(tile) {
    if (tile.index >= 0) bg.views.setActiveTab(tile.index);
    else bg.views.openPin(tile.href);
  }

  // Middle-click closes a pin's tab; the tile stays.
  _onMousedownPin(e, tile) {
    this._hidePinTip();
    if (e.which === 2 && tile.index >= 0) bg.views.closeTab(tile.index);
  }

  _onContextmenuPin(e, tile) {
    e.preventDefault();
    if (tile.index >= 0) bg.views.showTabContextMenu(tile.index);
    else bg.views.showPinContextMenu(tile.href);
  }

  _onDragstartPin(e, tile) {
    this._hidePinTip();
    this.draggedPinHref = tile.href;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', tile.href);
  }

  _canDropOnPins() {
    if (!this.pinsWritable) return false;
    if (this.draggedPinHref) return true;
    return this.draggedTabIndex !== null && !this.tabs[this.draggedTabIndex]?.isPinned;
  }

  _onDragoverPin(e, tile) {
    if (!this._canDropOnPins() || tile.href === this.draggedPinHref) return;
    e.stopPropagation();
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    e.currentTarget.classList.add('drop-before');
  }

  // `position` is the tile's place in the grid; a pin moves to where that tile is now.
  _onDropPin(e, tile, position) {
    if (!this._canDropOnPins()) return;
    e.stopPropagation();
    e.preventDefault();
    this._dropOnPins(position, tile);
  }

  _onDragoverPins(e) {
    if (!this._canDropOnPins()) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    e.currentTarget.classList.add('drop-into');
  }

  _onDropPins(e, count) {
    if (!this._canDropOnPins()) return;
    e.preventDefault();
    this._dropOnPins(count, null);
  }

  _dropOnPins(position, tile) {
    const href = this.draggedPinHref;
    const from = this.draggedTabIndex;
    this._onDragendTab();
    const order = (this.pins || []).map((p) => p.href);
    if (href) {
      if (tile && tile.href === href) return;
      // the target's index once the dragged pin is out of the list
      const rest = order.filter((h) => h !== href);
      const to = tile ? rest.indexOf(tile.href) : rest.length;
      bg.views.movePin(href, to === -1 ? rest.length : to);
    } else if (from !== null) {
      const to = tile ? order.indexOf(tile.href) : order.length;
      bg.views.pinTab(from, to === -1 ? order.length : to);
    }
  }

  _onDblclickGroupName(e, groupId) {
    e.stopPropagation();
    this.editingGroupId = groupId;
  }

  _onGroupNameBlur(e, groupId) {
    const name = e.target.value.trim();
    if (name) bg.views.renameTabGroup(groupId, name);
    this.editingGroupId = null;
  }

  _onGroupNameKeydown(e, groupId) {
    if (e.key === 'Enter') {
      const name = e.target.value.trim();
      if (name) bg.views.renameTabGroup(groupId, name);
      this.editingGroupId = null;
    } else if (e.key === 'Escape') {
      this.editingGroupId = null;
    }
  }

  _onFaviconLoad(e, index) {
    const tab = this.tabs[index];
    const url = tab.favicons && tab.favicons[0] ? tab.favicons[0] : null;
    try {
      const origin = new URL(tab.url).origin;
      this.faviconCache[origin] = { url };
    } catch (e) {}
  }

  _onFaviconError(e, index) {
    const tab = this.tabs[index];
    try {
      const origin = new URL(tab.url).origin;
      this.faviconCache[origin] = {
        lastTried: tab.favicons ? tab.favicons[0] : null,
        url: null,
      };
    } catch (e) {}
    this.tabs[index].favicons = null;
    this.requestUpdate();
  }

  _onResizeMousedown(e) {
    e.preventDefault();
    const startX = e.clientX;
    const startW = this.sidebarWidth;
    const isLeft = this.sidebarSide !== 'right';

    const onMove = (moveE) => {
      const delta = isLeft ? moveE.clientX - startX : startX - moveE.clientX;
      const newW = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, startW + delta));
      this.sidebarWidth = newW;
      bg.views.setSidebarWidth(newW);
    };

    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      bg.beakerBrowser.setSetting('sidebar_width', this.sidebarWidth);
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }
}

ShellWindowSidebar.styles = css`
  ${spinnerCSS}: host {
    display: block;
  }

  .sidebar {
    position: fixed;
    top: 0;
    height: 100vh;
    background: var(--bg-color--background);
    border-right: 1px solid var(--border-color--tab);
    display: flex;
    flex-direction: column;
    z-index: 10;
    box-sizing: border-box;
    font-family:
      system-ui,
      -apple-system,
      sans-serif;
    font-size: 13px;
  }

  .sidebar.side-right {
    border-right: none;
    border-left: 1px solid var(--border-color--tab);
  }

  /* header */

  .sidebar-header {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    padding: 6px 6px 4px;
    height: 34px;
    flex-shrink: 0;
    -webkit-app-region: drag;
  }

  /* On macOS left sidebar, reserve 80px for traffic lights */
  .sidebar.darwin:not(.side-right) .sidebar-header {
    padding-left: 80px;
  }

  /* In-app window controls (138px, see window-controls.js) overlay the sidebar header
     when it sits on their side: Linux = left, Windows = right */
  .sidebar.linux:not(.side-right) .sidebar-header {
    padding-left: 138px;
  }
  .sidebar.win32.side-right .sidebar-header {
    padding-right: 138px;
  }

  .traffic-light-spacer {
    flex: 1;
    -webkit-app-region: drag;
  }

  .close-btn {
    -webkit-app-region: no-drag;
    background: transparent;
    border: 0;
    color: var(--text-color--tab--title);
    cursor: default;
    width: 26px;
    height: 26px;
    border-radius: 5px;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 11px;
    opacity: 0.4;
    transition:
      opacity 0.15s,
      background 0.15s;
  }

  .close-btn:hover {
    opacity: 1;
    background: var(--bg-color--tab--hover);
  }

  /* The pinned tiles and New tab stay put at the top; only the tab list below them scrolls. */

  .sidebar-top {
    flex-shrink: 0;
    padding: 4px 6px 0;
  }

  /* tab list */

  .sidebar-tabs {
    flex: 1;
    overflow-y: auto;
    overflow-x: hidden;
    padding: 0 6px 4px;
    min-height: 0;
    border-top: 1px solid transparent;
    transition: border-color 0.15s;
  }

  .sidebar-tabs.scrolled {
    border-top-color: var(--border-color--tab);
  }

  /* Thin scrollbars in the chrome's colors (design-tokens.css), so they follow light and dark. */
  .sidebar-tabs,
  .pins {
    scrollbar-width: thin;
    scrollbar-color: var(--scrollbar-thumb) var(--scrollbar-track);
  }

  /* pinned pages: icon tiles, like the phone's home shortcuts (mobile/components/Shortcuts.tsx) */

  .pins {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(42px, 1fr));
    gap: 6px;
    padding: 2px 0 4px;
    border-radius: 10px;
    /* a long list of pins scrolls on its own, so the tabs below always have room */
    max-height: 40vh;
    overflow-y: auto;
    overflow-x: hidden;
  }

  .pins.drop-into {
    background: var(--bg-color--tab--hover);
  }

  .pins.empty {
    display: block;
    border: 1.5px dashed var(--border-color--tab);
    padding: 10px 8px;
  }

  .pins-hint {
    font-size: 12px;
    text-align: center;
    color: var(--text-color--tab--title);
    opacity: 0.7;
  }

  .pin {
    position: relative;
    height: 42px;
    border-radius: 10px;
    display: flex;
    align-items: center;
    justify-content: center;
    background: var(
      --bg-color--pin,
      color-mix(in srgb, var(--text-color--tab--title) 6%, transparent)
    );
    border: 1px solid var(--border-color--tab);
    box-sizing: border-box;
    cursor: default;
    transition:
      background 0.1s,
      border-color 0.1s;
    -webkit-user-select: none;
    user-select: none;
  }

  .pin:hover {
    background: var(--bg-color--tab--hover);
  }

  .pin img {
    width: 20px;
    height: 20px;
    border-radius: 4px;
  }

  /* a pin whose tab isn't open: the tile stays, a little quieter */
  .pin:not(.open) img {
    opacity: 0.6;
    filter: saturate(0.6);
  }

  .pin:not(.open):hover img {
    opacity: 1;
    filter: none;
  }

  /* the open tab's tile: lifted, like the current tab row below */
  .pin.current {
    background: var(--bg-color--tab--current);
    border-color: color-mix(in srgb, var(--highlight-color--tab--current, #5b5ef4) 70%, transparent);
    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.12);
  }

  .pin.draft-previewing {
    outline: 1.5px solid #2864dc;
    outline-offset: -1.5px;
  }

  .pin.drop-before {
    box-shadow: inset 2px 0 0 var(--highlight-color--tab--current, #5b5ef4);
  }

  .pin .spinner {
    width: 14px;
    height: 14px;
  }

  /* the hovered pin's tooltip (_renderPinTip): lifted like the current tab */
  .pin-tip {
    position: fixed;
    top: 0;
    left: 0;
    z-index: 200;
    box-sizing: border-box;
    padding: 6px 9px;
    background: var(--bg-color--tab--current);
    border: 1px solid var(--border-color--tab);
    border-radius: 6px;
    box-shadow: 0 4px 16px rgba(0, 0, 0, 0.15);
    pointer-events: none;
    visibility: hidden;
  }

  .pin-tip.shown {
    visibility: visible;
  }

  .pin-tip-title,
  .pin-tip-url {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .pin-tip-title {
    font-size: 12px;
    font-weight: 500;
    color: var(--text-color--default, var(--text-color--tab--title));
  }

  .pin-tip-url {
    margin-top: 2px;
    font-size: 11px;
    color: var(--text-color--tab--title);
    opacity: 0.7;
  }

  /* a pin playing sound: a small speaker badge at its corner, a button that mutes it */
  .pin-audio {
    position: absolute;
    right: 2px;
    bottom: 2px;
    width: 14px;
    height: 14px;
    line-height: 14px;
    text-align: center;
    border-radius: 50%;
    font-size: 8px;
    color: var(--text-color--tab--title);
    background: var(--bg-color--background);
    box-shadow: 0 0 0 1px var(--border-color--tab, rgba(0, 0, 0, 0.1));
  }

  .pin-audio:hover {
    background: var(--bg-color--tab-close--hover);
  }

  /* the gap the widgets pinned to the sidebar are drawn over (_renderShelf) */
  .widget-shelf {
    flex: none;
    margin: 0 -2px;
  }

  .tab-separator {
    height: 1px;
    background: var(--border-color--tab);
    margin: 4px 2px 4px;
  }

  .sidebar-tab {
    display: flex;
    align-items: center;
    gap: 9px;
    height: 34px;
    padding: 0 8px;
    border-radius: 6px;
    cursor: default;
    position: relative;
    transition: background 0.1s;
    -webkit-user-select: none;
    user-select: none;
  }

  .sidebar-tab:hover {
    background: var(--bg-color--tab--hover);
  }

  /* The current tab: a lifted card with a short, straight marker at its left edge (it stays in
     the straight part of the edge, so it never bends round the corners). */
  .sidebar-tab.current {
    background: var(--bg-color--tab--current);
    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.1);
  }

  .sidebar-tab.current::before {
    content: '';
    position: absolute;
    left: 0;
    top: 10px;
    bottom: 10px;
    width: 3px;
    border-radius: 0 2px 2px 0;
    background: var(--highlight-color--tab--current, #5b5ef4);
  }

  /* Draft Mode (ADR-0012): highlight a tab previewing a Drive's unpublished Draft. After .current so
     the tint wins even on the active tab; outline (offset inward) rings it all around. */
  .sidebar-tab.draft-previewing {
    background: rgba(40, 100, 220, 0.13);
    outline: 1.5px solid #2864dc;
    outline-offset: -1.5px;
  }

  .sidebar-tab.in-group {
    padding-left: 22px;
  }

  /* drag and drop: a line above the tab it will land in front of, a tint on the group it joins */
  .sidebar-tab.drop-before {
    box-shadow: inset 0 2px 0 var(--highlight-color--tab--current, #5b5ef4);
  }

  /* the rest of a tab: the dragged tab opens beside it in a split */
  .sidebar-tab.drop-split {
    background: var(--bg-color--split-drop);
    box-shadow: inset 0 0 0 2px var(--border-color--split-drop);
  }

  .sidebar-tab .tab-split {
    flex-shrink: 0;
    font-size: 10px;
    opacity: 0.55;
  }

  .group-header.drop-into {
    background: color-mix(in srgb, var(--group-color, #5b5ef4) 22%, transparent);
  }

  .new-tab-inline.drop-into {
    background: var(--bg-color--tab--hover);
  }

  .tab-favicon {
    flex-shrink: 0;
    width: 16px;
    height: 16px;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .tab-favicon img {
    width: 16px;
    height: 16px;
  }

  .tab-favicon .spinner {
    width: 11px;
    height: 11px;
  }

  .tab-title {
    flex: 1;
    font-size: 13px;
    color: var(--text-color--default, var(--text-color--tab--title));
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* the speaker on a tab playing sound: a button that mutes it */
  .tab-audio {
    font-size: 10px;
    width: 18px;
    height: 18px;
    line-height: 18px;
    text-align: center;
    border-radius: 3px;
    color: var(--text-color--tab--title);
    opacity: 0.75;
    flex-shrink: 0;
  }

  .tab-audio.fa-volume-mute {
    opacity: 0.55;
  }

  .tab-audio:hover {
    opacity: 1;
    background: var(--bg-color--tab-close--hover);
  }

  /* The close button: 22px to see, and it takes clicks across the row's whole height and out to
     its right edge (::after), so a click a little off the x still closes. It shows on the tab
     under the pointer and always on the current tab. */
  .tab-close {
    appearance: none;
    border: 0;
    padding: 0;
    margin: 0 -3px 0 0;
    background: transparent;
    font: inherit;
    position: relative;
    opacity: 0;
    flex-shrink: 0;
    width: 22px;
    height: 22px;
    border-radius: 5px;
    display: flex;
    align-items: center;
    justify-content: center;
    line-height: 0;
    color: var(--text-color--tab--close);
    cursor: default;
    transition:
      opacity 0.1s,
      background 0.1s;
  }

  /* a thin x drawn on the button's center (a font glyph sits off center) */
  .tab-close svg {
    display: block;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.2;
    stroke-linecap: round;
  }

  .tab-close::after {
    content: '';
    position: absolute;
    inset: -6px -8px -6px -5px;
  }

  .sidebar-tab:hover .tab-close,
  .sidebar-tab.current .tab-close {
    opacity: 0.6;
  }

  .tab-close:hover {
    opacity: 1 !important;
    background: color-mix(in srgb, currentColor 13%, transparent);
  }

  .tab-close:active {
    background: color-mix(in srgb, currentColor 22%, transparent);
  }

  /* closing: dimmed, and no more clicks, until the tab list comes back without it */
  .sidebar-tab.closing {
    opacity: 0.4;
    pointer-events: none;
  }

  /* groups */

  .group-header {
    display: flex;
    align-items: center;
    gap: 8px;
    height: 32px;
    padding: 0 8px;
    border-radius: 6px;
    cursor: default;
    -webkit-user-select: none;
    user-select: none;
    transition: background 0.1s;
    margin-top: 6px;
  }

  .group-header:hover {
    background: var(--bg-color--tab--hover);
  }

  .group-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--group-color, #5b5ef4);
    flex-shrink: 0;
  }

  .group-name {
    flex: 1;
    font-size: 12px;
    font-weight: 600;
    color: var(--text-color--default, var(--text-color--tab--title));
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .group-name-input {
    flex: 1;
    font-size: 12px;
    font-weight: 600;
    background: transparent;
    border: 1px solid color-mix(in srgb, var(--group-color, #5b5ef4) 45%, transparent);
    border-radius: 3px;
    color: var(--text-color--default, var(--text-color--tab--title));
    outline: none;
    padding: 1px 4px;
    cursor: text;
  }

  .group-chevron {
    font-size: 9px;
    opacity: 0.4;
    flex-shrink: 0;
  }

  /* new tab inline */

  .new-tab-inline {
    display: flex;
    align-items: center;
    gap: 9px;
    height: 34px;
    padding: 0 8px;
    border-radius: 6px;
    background: transparent;
    border: 0;
    cursor: default;
    width: 100%;
    font-size: 13px;
    color: var(--text-color--tab--add, var(--text-color--tab--title));
    opacity: 0.5;
    -webkit-user-select: none;
    user-select: none;
    transition:
      background 0.1s,
      opacity 0.1s;
    margin-bottom: 2px;
  }

  .new-tab-inline:hover {
    background: var(--bg-color--tab--hover);
    opacity: 1;
  }

  .new-tab-icon {
    font-size: 11px;
    width: 16px;
    text-align: center;
    flex-shrink: 0;
  }

  .new-tab-label {
    text-align: left;
  }

  /* sidebar view modes (SIDEBAR_VIEWS): the switcher sits in .sidebar-top under the header and
     the chosen view's rows take the place of the tab list. Colors are the tab list's tokens, so
     light and dark follow like they do everywhere else. */

  .view-switcher {
    display: flex;
    gap: 2px;
    padding: 2px 0 4px;
  }

  .view-btn {
    appearance: none;
    border: 0;
    background: transparent;
    font: inherit;
    cursor: default;
    flex: 1;
    max-width: 36px;
    height: 26px;
    border-radius: 6px;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 12px;
    color: var(--text-color--tab--title);
    opacity: 0.55;
    transition:
      background 0.1s,
      opacity 0.1s;
    -webkit-user-select: none;
    user-select: none;
  }

  .view-btn:hover {
    background: var(--bg-color--tab--hover);
    opacity: 1;
  }

  /* the current view's button, lifted like the current tab */
  .view-btn.active {
    background: var(--bg-color--tab--current);
    opacity: 1;
    color: var(--text-color--default, var(--text-color--tab--title));
  }

  /* the search field under the switcher (app/lib/sidebar-search.ts), in the tab list's colors */
  .sidebar-search {
    position: relative;
    display: flex;
    align-items: center;
    margin: 0 0 6px;
  }

  .search-icon {
    position: absolute;
    left: 9px;
    font-size: 10px;
    color: var(--text-color--tab--title);
    opacity: 0.5;
    pointer-events: none;
  }

  .search-input {
    flex: 1;
    min-width: 0;
    height: 28px;
    box-sizing: border-box;
    padding: 0 26px 0 26px;
    border-radius: 6px;
    border: 1px solid var(--border-color--tab);
    background: color-mix(in srgb, var(--text-color--tab--title) 5%, transparent);
    color: var(--text-color--default, var(--text-color--tab--title));
    font: inherit;
    font-size: 12px;
    outline: none;
    cursor: text;
    transition:
      border-color 0.1s,
      background 0.1s;
  }

  .search-input::placeholder {
    color: var(--text-color--tab--title);
    opacity: 0.6;
  }

  .search-input:hover {
    background: var(--bg-color--tab--hover);
  }

  .search-input:focus {
    background: var(--bg-color--tab--current);
    border-color: var(--highlight-color--tab--current, #5b5ef4);
  }

  .search-clear {
    position: absolute;
    right: 3px;
    width: 22px;
    height: 22px;
    border: 0;
    border-radius: 4px;
    background: transparent;
    color: var(--text-color--tab--title);
    font-size: 10px;
    opacity: 0.6;
    cursor: default;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .search-clear:hover {
    opacity: 1;
    background: var(--bg-color--tab--hover);
  }

  /* the view's own scrolling list, in place of .sidebar-tabs */
  .sidebar-view {
    flex: 1;
    overflow-y: auto;
    overflow-x: hidden;
    min-height: 0;
    padding: 0 6px 4px;
    scrollbar-width: thin;
    scrollbar-color: var(--scrollbar-thumb) var(--scrollbar-track);
  }

  /* a row: an icon or favicon, a title, and a little note at the right */
  .view-row {
    display: flex;
    align-items: center;
    gap: 9px;
    height: 32px;
    padding: 0 8px;
    border-radius: 6px;
    cursor: default;
    transition: background 0.1s;
    -webkit-user-select: none;
    user-select: none;
  }

  .view-row:hover {
    background: var(--bg-color--tab--hover);
  }

  .view-row img {
    flex-shrink: 0;
    width: 14px;
    height: 14px;
  }

  .view-row .row-icon {
    flex-shrink: 0;
    width: 14px;
    text-align: center;
    font-size: 11px;
    color: var(--text-color--tab--title);
    opacity: 0.7;
  }

  .view-row .row-title {
    flex: 1;
    font-size: 13px;
    color: var(--text-color--default, var(--text-color--tab--title));
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .view-row .row-when {
    flex-shrink: 0;
    font-size: 11px;
    color: var(--text-color--tab--title);
    opacity: 0.6;
    max-width: 80px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* the empty and loading notes (the .notice rule of the nomad:// apps, in sidebar colors) */
  .view-note {
    font-size: 12px;
    color: var(--text-color--tab--title);
    opacity: 0.7;
    padding: 10px 8px;
    line-height: 1.5;
  }

  .view-link {
    color: var(--text-color--default, var(--text-color--tab--title));
    text-decoration: underline;
    cursor: default;
  }

  /* devices view: a Device's heading, then its Spaces, then their tabs */
  .device-head {
    display: flex;
    align-items: center;
    gap: 9px;
    height: 30px;
    padding: 0 8px;
    font-size: 12px;
    font-weight: 500;
    color: var(--text-color--default, var(--text-color--tab--title));
  }

  .device-head .row-icon {
    color: var(--text-color--tab--title);
  }

  .device-name {
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .device-when {
    font-size: 11px;
    font-weight: 400;
    color: var(--text-color--tab--title);
    opacity: 0.6;
    white-space: nowrap;
  }

  .space-head {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 2px 8px;
    font-size: 11px;
    color: var(--text-color--tab--title);
  }

  .space-head-name {
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .badge {
    flex-shrink: 0;
    font-size: 10px;
    padding: 1px 6px;
    border-radius: 8px;
    border: 1px solid var(--border-color--tab);
    background: color-mix(in srgb, var(--text-color--tab--title) 6%, transparent);
    color: var(--text-color--tab--title);
  }

  /* "Closed <tab> · Undo", for a few seconds after a tab closes */

  .undo-close {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 4px 6px;
    padding: 4px 4px 4px 9px;
    min-height: 34px;
    box-sizing: border-box;
    border-radius: 8px;
    border: 1px solid var(--border-color--tab);
    background: var(--bg-color--tab--current);
    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.12);
    color: var(--text-color--tab--title);
    font-size: 12px;
    -webkit-user-select: none;
    user-select: none;
    touch-action: pan-y;
    animation: undo-close-in 0.15s ease-out;
  }

  @keyframes undo-close-in {
    from {
      opacity: 0;
      transform: translateY(6px);
    }
  }

  .undo-close-favicon {
    flex-shrink: 0;
    width: 14px;
    height: 14px;
    object-fit: contain;
  }

  .undo-close-text {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .undo-close-label {
    opacity: 0.65;
  }

  .undo-close-btn {
    appearance: none;
    flex-shrink: 0;
    border: 0;
    margin: 0;
    padding: 0 10px;
    height: 24px;
    border-radius: 5px;
    background: color-mix(in srgb, var(--highlight-color--tab--current, #5b5ef4) 14%, transparent);
    color: var(--highlight-color--tab--current, #5b5ef4);
    font: inherit;
    font-weight: 600;
    cursor: default;
    transition: background 0.1s;
  }

  .undo-close-btn:hover {
    background: color-mix(in srgb, var(--highlight-color--tab--current, #5b5ef4) 24%, transparent);
  }

  @media (prefers-color-scheme: dark) {
    .undo-close-btn {
      color: color-mix(in srgb, var(--highlight-color--tab--current, #5b5ef4) 55%, white);
      background: color-mix(in srgb, var(--highlight-color--tab--current, #5b5ef4) 28%, transparent);
    }

    .undo-close-btn:hover {
      background: color-mix(in srgb, var(--highlight-color--tab--current, #5b5ef4) 40%, transparent);
    }
  }

  .undo-close-dismiss {
    appearance: none;
    flex-shrink: 0;
    border: 0;
    margin: 0 0 0 -4px;
    padding: 0;
    width: 22px;
    height: 22px;
    border-radius: 5px;
    display: flex;
    align-items: center;
    justify-content: center;
    line-height: 0;
    background: transparent;
    color: var(--text-color--tab--close);
    opacity: 0.6;
    cursor: default;
  }

  .undo-close-dismiss:hover {
    opacity: 1;
    background: var(--bg-color--tab--hover);
  }

  .undo-close-dismiss svg {
    display: block;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.4;
    stroke-linecap: round;
  }

  /* footer (spaces only) */

  .sidebar-footer {
    flex-shrink: 0;
    padding: 4px 6px;
    border-top: 1px solid var(--border-color--tab);
    position: relative;
  }

  .spaces-btn {
    display: flex;
    align-items: center;
    gap: 9px;
    height: 34px;
    padding: 0 8px;
    border-radius: 6px;
    background: transparent;
    border: 0;
    cursor: default;
    color: var(--text-color--tab--title);
    font-size: 13px;
    width: 100%;
    -webkit-user-select: none;
    user-select: none;
    transition: background 0.1s;
  }

  .spaces-btn:hover,
  .spaces-btn.pressed {
    background: var(--bg-color--tab--hover);
  }

  .space-dot {
    flex-shrink: 0;
    display: inline-block;
    width: 9px;
    height: 9px;
    border-radius: 50%;
  }

  .space-name {
    flex: 1;
    text-align: left;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* resize handle */

  .resize-handle {
    position: absolute;
    top: 0;
    width: 4px;
    height: 100%;
    cursor: ew-resize;
    z-index: 1;
  }

  .resize-handle:hover,
  .resize-handle:active {
    background: var(--highlight-color--tab--current, #5b5ef4);
    opacity: 0.3;
  }
`;

ShellWindowSidebar.styles = [ShellWindowSidebar.styles, personaAvatarCSS];

customElements.define('shell-window-sidebar', ShellWindowSidebar);
