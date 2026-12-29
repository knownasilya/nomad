import { LitElement, html, css } from 'lit';
import { classMap } from 'lit/directives/class-map.js';
import * as bg from './bg-process-rpc';
import buttonResetCSS from './navbar/button-reset.css';
import './navbar/location';
import './navbar/inpage-find';
import { navButton, seenOnOpen } from '../../lib/download-card';

class ShellWindowNavbar extends LitElement {
  static get properties() {
    return {
      activeTabIndex: { type: Number },
      activeTab: { type: Object },
      isSidebarHidden: { type: Boolean, attribute: 'is-sidebar-hidden' },
      isUpdateAvailable: { type: Boolean, attribute: 'is-update-available' },
      numWatchlistNotifications: {
        type: Number,
        attribute: 'num-watchlist-notifications',
      },
      isDaemonActive: { type: Boolean, attribute: 'is-daemon-active' },
      isBrowserMenuOpen: { type: Boolean },
      tabLayout: { type: String, attribute: 'tab-layout' },
      sidebarCollapsed: { type: Boolean, attribute: 'sidebar-collapsed' },
      aiOpen: { type: Boolean, attribute: 'ai-open' },
      downloads: { type: Array },
    };
  }

  constructor() {
    super();
    this.activeTabIndex = -1;
    this.activeTab = null;
    this.isSidebarHidden = false;
    this.isUpdateAvailable = false;
    this.numWatchlistNotifications = 0;
    this.isDaemonActive = false;
    this.isBrowserMenuOpen = false;
    this.tabLayout = 'top-bar';
    this.sidebarCollapsed = false;
    this.aiOpen = false;
    this.downloads = [];
  }

  get canGoBack() {
    return this.activeTab?.canGoBack;
  }

  get canGoForward() {
    return this.activeTab?.canGoForward;
  }

  get canGoUp() {
    var url = this.activeTab?.url ?? '';
    try {
      var urlp = new URL(url);
      if (urlp.pathname !== '/') return true;
      if (urlp.search) return true;
      if (urlp.hash) return true;
      return false;
    } catch (e) {
      return false;
    }
  }

  get isLoading() {
    return this.activeTab?.isLoading;
  }

  // A download from this page (or, on the Downloads page, any) still running: Stop ends it
  // (app/lib/download-stop.ts).
  get downloadStop() {
    return this.activeTab?.downloadStop || null;
  }

  focusLocation() {
    this.shadowRoot.querySelector('shell-window-navbar-location').focusLocation();
  }

  // rendering
  // =

  render() {
    return html`
      <link rel="stylesheet" href="nomad://assets/font-awesome.css" />
      <div class="buttons" style="padding: 0 6px">
        ${this.tabLayout === 'sidebar' && this.sidebarCollapsed ? this.sidebarToggleBtn : ''}
        ${this.backBtn} ${this.forwardBtn} ${this.reloadBtn} ${this.updogBtn} ${this.homeBtn}
      </div>
      <shell-window-navbar-location
        class=${classMap({
          [this.activeTab?.siteTrust ?? 'notrust']: true,
        })}
        .activeTabIndex="${this.activeTabIndex}"
        url="${this.activeTab?.url ?? ''}"
        title="${this.activeTab?.title ?? ''}"
        siteTitle="${this.activeTab?.siteTitle ?? ''}"
        siteSubtitle="${this.activeTab?.siteSubtitle ?? ''}"
        siteName="${this.activeTab?.siteName ?? ''}"
        siteIcon="${this.activeTab?.siteIcon ?? ''}"
        siteTrust="${this.activeTab?.siteTrust ?? ''}"
        driveDomain="${this.activeTab?.driveDomain ?? ''}"
        driveIdent=${this.activeTab?.driveIdent ?? ''}
        ?writable=${this.activeTab?.writable ?? false}
        folder-sync-path="${this.activeTab?.folderSyncPath || ''}"
        peers="${this.activeTab?.peers ?? 0}"
        zoom="${this.activeTab?.zoom ?? ''}"
        .loadError=${this.activeTab?.loadError ?? null}
        donate-link-href="${this.activeTab?.donateLinkHref || ''}"
        ?is-live-reloading=${this.activeTab?.isLiveReloading}
        ?is-bookmarked=${this.activeTab?.isBookmarked ?? false}
        ?has-draft=${this.activeTab?.hasDraft ?? false}
        ?drive-invite=${this.activeTab?.driveInvite ?? false}
        ?draft-previewing=${this.activeTab?.draftPreviewing ?? false}
        .mods=${this.activeTab?.mods ?? null}
        .pageAccess=${this.activeTab?.pageAccess ?? null}
        .session=${this.activeTab?.session ?? null}
      ></shell-window-navbar-location>
      <shell-window-navbar-inpage-find
        .activeTabIndex="${this.activeTabIndex}"
        ?is-active=${this.activeTab?.isInpageFindActive ?? false}
        query="${this.activeTab?.currentInpageFindString ?? ''}"
        active-match="${this.activeTab?.currentInpageFindResults?.activeMatchOrdinal ?? '0'}"
        num-matches="${this.activeTab?.currentInpageFindResults?.matches ?? '0'}"
      ></shell-window-navbar-inpage-find>
      <div class="buttons">
        ${this.watchlistBtn} ${this.daemonInactiveBtn} ${this.downloadsBtn}
        ${this.aiBtn} ${this.browserMenuBtn}
      </div>
    `;
  }

  get sidebarToggleBtn() {
    return html`
      <button
        class="sidebar-toggle-btn"
        title=${this.sidebarCollapsed ? 'Show sidebar' : 'Hide sidebar'}
        aria-label=${this.sidebarCollapsed ? 'Show sidebar' : 'Hide sidebar'}
        @click=${this.onClickSidebarToggle}
        style="margin: 0 4px 0 0"
      >
        <span class="fas fa-columns"></span>
      </button>
    `;
  }

  get backBtn() {
    return html`
      <button
        class="nav-arrow-btn"
        ?disabled=${!this.canGoBack}
        @click=${this.onClickGoBack}
        style="margin: 0px 2px"
        title="Back"
      >
        <svg
          class="icon nav-arrow"
          width="9"
          height="16"
          viewBox="0 0 9 16"
          xmlns:xlink="http://www.w3.org/1999/xlink"
          style="position: relative; left: -2px;"
        >
          <g fill="none" stroke-linejoin="round">
            <polyline
              stroke-width="2"
              transform="translate(4.500000, 8.000000) scale(1, 1) translate(-4.500000, -8.000000) "
              points="8 1 1 8 8 15"
            />
          </g>
        </svg>
      </button>
    `;
  }

  get forwardBtn() {
    return html`
      <button
        class="nav-arrow-btn"
        ?disabled=${!this.canGoForward}
        @click=${this.onClickGoForward}
        style="margin: 0px 2px"
        title="Forward"
      >
        <svg
          class="icon nav-arrow"
          width="9"
          height="16"
          viewBox="0 0 9 16"
          xmlns:xlink="http://www.w3.org/1999/xlink"
        >
          <g fill="none" stroke-linejoin="round">
            <polyline
              stroke-width="2"
              transform="translate(4.500000, 8.000000) scale(-1, 1) translate(-4.500000, -8.000000) "
              points="8 1 1 8 8 15"
            />
          </g>
        </svg>
      </button>
    `;
  }

  get reloadBtn() {
    if (this.isLoading || this.downloadStop) {
      const title = this.isLoading ? 'Stop loading' : this.downloadStop.title;
      return html`
        <button
          @click=${this.onClickStop}
          style="margin: 0px 2px"
          title=${title}
          aria-label=${title}
        >
          <svg
            class="icon close"
            width="12"
            height="12"
            viewBox="0 0 58 58"
            xmlns:xlink="http://www.w3.org/1999/xlink"
          >
            <g
              id="svg-close"
              stroke-width="1"
              fill="none"
              fill-rule="evenodd"
              stroke-linecap="round"
            >
              <g transform="translate(4, 5)" stroke-width="10">
                <path d="M1.5,0.5 L48.5,47.5" />
                <path d="M48.5,0 L1,48" />
              </g>
            </g>
          </svg>
        </button>
      `;
    }
    return html`
      <button @click=${this.onClickReload} style="margin: 0px 2px" title="Reload" aria-label="Reload">
        <svg
          class="icon refresh"
          width="16"
          height="15"
          viewBox="0 0 16 15"
          xmlns:xlink="http://www.w3.org/1999/xlink"
        >
          <g transform="translate(1.000000, 1.000000)" fill="none">
            <path
              d="M10.9451459,1.75753722 C9.78269142,0.66752209 8.21929978,0 6.5,0 C2.91014913,0 0,2.91014913 0,6.5 C0,10.0898509 2.91014913,13 6.5,13 C9.00186057,13 11.173586,11.5865234 12.2601674,9.51457898"
              stroke-linecap="round"
            />
            <polygon
              fill="#666666"
              points="14.2374369 4.98743687 9.64124279 4.63388348 13.8838835 0.391242789"
            />
          </g>
        </svg>
      </button>
    `;
  }

  get updogBtn() {
    return html`
      <button
        @click=${this.onClickUpdog}
        ?disabled=${!this.canGoUp}
        style="margin: 0 0 0 4px"
        title="Up"
      >
        <span class="fas fa-level-up-alt"></span>
      </button>
    `;
  }

  get homeBtn() {
    return html`
      <button @click=${this.onClickHome} style="margin: 0 6px" title="Home">
        <span class="fas fa-home"></span>
      </button>
    `;
  }

  get watchlistBtn() {
    if (!this.numWatchlistNotifications) {
      return html``;
    }
    return html`
      <button
        class="watchlist-btn"
        title="Watchlist updates"
        @click=${this.onClickWatchlistBtn}
        style="margin: 0px 2px"
      >
        <span class="fas fa-eye"></span>
        <span class="badge">${this.numWatchlistNotifications}</span>
      </button>
    `;
  }

  get daemonInactiveBtn() {
    if (this.isDaemonActive) return '';
    return html`
      <button
        class="daemon-inactive-btn"
        title="Hyperdrive networking isn't running. Open Settings to restart it"
        @click=${this.onClickDaemonInactiveBtn}
        style="margin: 0px 2px"
      >
        <span class="fas fa-exclamation-triangle"></span>
      </button>
    `;
  }

  // How the downloads go, when the tab sidebar (and its download card) isn't showing: a ring that
  // fills while files download, blue once one finished that the user hasn't seen. A click opens
  // the Downloads page and counts the finished ones as seen (app/lib/download-card.ts).
  get downloadsBtn() {
    if (this.tabLayout === 'sidebar' && !this.sidebarCollapsed) return '';
    const state = navButton(this.downloads);
    if (!state.show) return '';
    const R = 10.5;
    const C = 2 * Math.PI * R;
    const cls = classMap({
      'downloads-btn': true,
      running: state.running > 0,
      done: !state.running && !state.failed,
      failed: state.failed,
      indeterminate: state.running > 0 && state.fraction === null,
    });
    const dash =
      state.running > 0
        ? state.fraction === null
          ? `${C * 0.28} ${C}`
          : `${C * Math.max(0.02, state.fraction)} ${C}`
        : `${C} ${C}`;
    return html`
      <button
        class=${cls}
        @click=${this.onClickDownloads}
        style="margin: 0px 2px"
        title=${state.title}
        aria-label=${state.title}
      >
        <svg class="ring" width="24" height="24" viewBox="0 0 24 24" aria-hidden="true">
          <circle class="track" cx="12" cy="12" r=${R} />
          <circle class="fill" cx="12" cy="12" r=${R} stroke-dasharray=${dash} />
        </svg>
        <span class="fas fa-arrow-down"></span>
      </button>
    `;
  }

  // Toggles the shell-level AI sidebar (app/fg/shell-window/ai-sidebar.js), on every page.
  get aiBtn() {
    const cls = classMap({ 'ai-btn': true, pressed: this.aiOpen });
    return html`
      <button
        class=${cls}
        @click=${this.onClickAiSidebar}
        style="margin: 0px 2px"
        title=${this.aiOpen ? 'Hide AI sidebar' : 'Show AI sidebar'}
      >
        <span class="fas fa-robot" style=${this.aiOpen ? 'color: #2864dc' : ''}></span>
      </button>
    `;
  }

  get browserMenuBtn() {
    const cls = classMap({
      'browser-menu-btn': true,
      pressed: this.isBrowserMenuOpen,
    });
    return html`
      <button
        class=${cls}
        title=${this.isUpdateAvailable ? 'Menu (an update is ready)' : 'Menu'}
        @click=${this.onClickBrowserMenu}
        style="margin: 0px 2px"
      >
        ${this.isUpdateAvailable
          ? html`<span class="fas fa-arrow-alt-circle-up"></span>`
          : html`<span class="fa fa-bars"></span>`}
      </button>
    `;
  }

  // events
  // =

  onClickSidebarToggle() {
    bg.views.toggleSidebarCollapsed();
  }

  onClickGoBack(e) {
    bg.views.goBack(this.activeTabIndex);
  }

  onClickGoForward(e) {
    bg.views.goForward(this.activeTabIndex);
  }

  onClickStop(e) {
    bg.views.stop(this.activeTabIndex);
  }

  onClickReload(e) {
    bg.views.reload(this.activeTabIndex);
  }

  onClickHome(e) {
    bg.views.loadURL('active', '$new_tab');
  }

  onClickUpdog(e) {
    var url = this.activeTab?.url ?? '';
    if (!url) return;
    try {
      let urlp = new URL(url);
      let pathname = `/${urlp.pathname.split('/').filter(Boolean).slice(0, -1).join('/')}`;
      url = urlp.origin + pathname;
      bg.views.loadURL('active', url);
    } catch (e) {
      // ignore
    }
  }

  onClickDownloads() {
    const seen = seenOnOpen(this.downloads);
    if (seen.length) bg.downloads.dismiss(seen).catch(() => {});
    bg.views.openDownloadsPage();
  }

  onClickAiSidebar() {
    bg.views.toggleAiSidebarOpen(this.activeTabIndex);
  }

  onClickWatchlistBtn(e) {
    this.numWatchlistNotifications = 0;
    bg.views.createTab('nomad://watchlist', { setActive: true });
  }

  onClickDaemonInactiveBtn(e) {
    bg.views.createTab('nomad://settings', { setActive: true });
  }

  async onClickBrowserMenu(e) {
    if (Date.now() - (this.lastMenuClick || 0) < 100) return;
    this.isBrowserMenuOpen = true;
    // Anchor off the button's actual rect (bottom Y so the menu sits under it regardless of tab
    // layout; rightOffset so it tracks the button horizontally too) — same pattern every other
    // navbar popup (peers/site/bookmark/donate/draft) already uses, so this keeps anchoring
    // correctly no matter what future chrome (sidebars, window controls, …) shifts the button.
    var rect = e.currentTarget.getClientRects()[0];
    await bg.views.toggleMenu('browser', {
      bounds: { rightOffset: (window.innerWidth - rect.right) | 0, top: (rect.bottom | 0) + 2 },
    });
    this.isBrowserMenuOpen = false;
    this.lastMenuClick = Date.now();
  }
}
ShellWindowNavbar.styles = css`
  :host {
    display: flex;
    background: var(--bg-color--foreground);
    height: 28px;
    padding: 6px 0;
    border-bottom: 1px solid var(--border-color--navbar);
  }

  /* In the sidebar layout there is no tab strip, so the navbar is the window's top bar: drag the
     window by its empty parts. With the sidebar open its header is draggable too (sidebar.js), but
     collapsed the navbar is the only thing up there. Its controls stay clickable. */
  :host([tab-layout='sidebar']) {
    -webkit-app-region: drag;
  }
  :host([tab-layout='sidebar']) button,
  :host([tab-layout='sidebar']) shell-window-navbar-location,
  :host([tab-layout='sidebar']) shell-window-navbar-inpage-find {
    -webkit-app-region: no-drag;
  }

  ${buttonResetCSS}

  button {
    width: 28px;
    position: relative;
  }

  button .fa,
  button .far,
  button .fas {
    font-size: 16px;
    color: var(--text-color--navbar-btn);
  }

  svg.icon * {
    stroke: var(--stroke-color--navbar-btn);
  }

  svg.icon.refresh {
    stroke-width: 1.75;
  }

  .buttons {
    display: flex;
    padding: 0 8px;
  }

  .fas.fa-level-up-alt {
    font-size: 15px;
    position: relative;
    top: -1px;
    color: var(--text-color--navbar-btn--lighter);
  }

  .fas.fa-exclamation-triangle {
    color: var(--text-color--navbar-btn--warning);
  }

  .fas.fa-wifi {
    color: var(--text-color--navbar-btn--lighter);
  }

  .fas.fa-arrow-alt-circle-up {
    font-size: 20px;
    color: var(--text-color--navbar-btn--success);
  }

  .badge {
    position: absolute;
    left: 0px;
    top: 2px;
    font-size: 10px;
    border-radius: 8px;
    height: 15px;
    min-width: 10px;
    line-height: 14px;
    background: #0090ff;
    color: #fff;
    font-weight: bold;
    padding: 0 3px;
  }

  .sidebar-toggle-btn .fas {
    color: var(--text-color--navbar-btn--lighter);
  }

  .sidebar-toggle-btn:not([disabled]):hover .fas {
    color: var(--text-color--navbar-btn);
  }

  .browser-menu-btn {
    position: relative;
  }

  .downloads-btn {
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .downloads-btn .ring {
    position: absolute;
    left: 2px;
    top: 2px;
    transform: rotate(-90deg);
  }

  .downloads-btn .ring circle {
    fill: none;
    stroke-width: 2;
  }

  .downloads-btn .ring .track {
    stroke: var(--border-color--navbar, rgba(127, 127, 127, 0.3));
  }

  .downloads-btn .ring .fill {
    stroke: #2864dc;
    stroke-linecap: round;
    transition: stroke-dasharray 0.3s;
  }

  .downloads-btn.indeterminate .ring {
    animation: downloads-spin 1s linear infinite;
  }

  @keyframes downloads-spin {
    from {
      transform: rotate(-90deg);
    }
    to {
      transform: rotate(270deg);
    }
  }

  .downloads-btn .fas.fa-arrow-down {
    font-size: 11px;
    position: relative;
  }

  .downloads-btn.running .fas,
  .downloads-btn.done .fas {
    color: #2864dc;
  }

  .downloads-btn.failed .ring .fill {
    stroke: #d64545;
  }

  .downloads-btn.failed .fas {
    color: #d64545;
  }

  @media (prefers-color-scheme: dark) {
    .downloads-btn .ring .fill {
      stroke: #6b9bff;
    }
    .downloads-btn.running .fas,
    .downloads-btn.done .fas {
      color: #6b9bff;
    }
    .downloads-btn.failed .ring .fill {
      stroke: #f87171;
    }
    .downloads-btn.failed .fas {
      color: #f87171;
    }
  }

  .browser-menu-btn .fa-circle {
    position: absolute;
    font-size: 8px;
    right: 2px;
    bottom: 4px;
    color: var(--text-color--navbar-btn--warning);
    -webkit-text-stroke: 2px var(--bg-color--foreground);
  }
`;
customElements.define('shell-window-navbar', ShellWindowNavbar);
