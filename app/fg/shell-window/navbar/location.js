import { ipcRenderer } from 'electron';
import { LitElement, html, css } from 'lit';
import { classMap } from 'lit/directives/class-map.js';
import { queryAutocomplete } from '../../lib/location';
import prettyHash from 'pretty-hash';
import * as bg from '../bg-process-rpc';
import buttonResetCSS from './button-reset.css';
import tooltipCSS from './tooltip.css';
import './site-info';
import { isHyperUrl, isHyperOrPearUrl } from '../../../lib/urls';
import { writeToClipboard } from '../../lib/event-handlers';

const isHyperHashRegex = /^[a-z0-9]{64}/i;
const NETWORK_STATS_POLL_INTERVAL = 5000; // ms

class NavbarLocation extends LitElement {
  static get properties() {
    return {
      activeTabIndex: { type: Number },
      url: { type: String },
      title: { type: String },
      siteTitle: { type: String },
      siteSubtitle: { type: String },
      siteName: { type: String },
      siteIcon: { type: String },
      siteTrust: { type: String },
      driveDomain: { type: String },
      driveIdent: { type: String },
      writable: { type: Boolean },
      folderSyncPath: { type: String, attribute: 'folder-sync-path' },
      peers: { type: Number },
      zoom: { type: Number },
      loadError: { type: Object },
      donateLinkHref: { type: String, attribute: 'donate-link-href' },
      isLiveReloading: { type: Boolean, attribute: 'is-live-reloading' },
      isShareMenuOpen: { type: Boolean },
      isPeersMenuOpen: { type: Boolean },
      isSiteMenuOpen: { type: Boolean },
      isPersonaMenuOpen: { type: Boolean },
      isDonateMenuOpen: { type: Boolean },
      isBookmarked: { type: Boolean, attribute: 'is-bookmarked' },
      hasDraft: { type: Boolean, attribute: 'has-draft' },
      driveInvite: { type: Boolean, attribute: 'drive-invite' },
      draftPreviewing: { type: Boolean, attribute: 'draft-previewing' },
      mods: { type: Object },
      pageAccess: { type: Object },
      session: { type: Object }, // the site's Session (ADR-0031): { label, title, thumbUrl } or null
      isLocationFocused: { type: Boolean },
      hasExpanded: { type: Boolean },
    };
  }

  constructor() {
    super();
    this.activeTabIndex = -1;
    this.url = '';
    this.title = '';
    this.siteTitle = '';
    this.siteSubtitle = '';
    this.siteName = '';
    this.siteIcon = '';
    this.siteTrust = '';
    this.driveDomain = '';
    this.driveIdent = '';
    this.writable = false;
    this.folderSyncPath = undefined;
    this.peers = 0;
    this.zoom = 0;
    this.loadError = null;
    this.donateLinkHref = false;
    this.isShareMenuOpen = false;
    this.isPeersMenuOpen = false;
    this.isSiteMenuOpen = false;
    this.isPersonaMenuOpen = false;
    this.isDonateMenuOpen = false;
    this.isBookmarked = false;
    this.hasDraft = false;
    this.driveInvite = false;
    this.draftPreviewing = false;
    this.mods = null;
    this.pageAccess = null;
    this.session = null;
    this.isLocationFocused = false;
    this.hasExpanded = false;
    this.shouldSelectAllOnFocus = false;
    this.autocompleteState = {
      queryIdCounter: 0,
      inputValue: '',
      lastInputValue: '',
      results: [],
      urlGuess: undefined,
      bookmarksFetch: bg.bookmarks.list().then((bs) =>
        bs.map((b) => {
          b.isBookmark = true;
          b.url = b.href;
          return b;
        })
      ),
      searchEnginesPromise: bg.beakerBrowser.getSetting('search_engines'),
      namesFetch: this.fetchNames(),
    };
    this._isAutocompleteOpen = false;
    this.dontShowAutocompleteOnNextFocus = false; // helper to avoid showing autocomplete on new tab

    setInterval(async () => {
      if (!isHyperUrl(this.url)) return;
      var state = await bg.views.getNetworkState('active');
      this.peers = state?.peers?.length || 0;
      this.requestUpdate();
    }, NETWORK_STATS_POLL_INTERVAL);

    // listen for commands from the main process
    ipcRenderer.on('command', this.onCommand.bind(this));
  }

  // The user's names and this window's Space's, for suggestions. Fetched again on each focus, since
  // they change on any Device. A Space's name that one of the user's own hides doesn't work, so skip it.
  fetchNames() {
    return bg.vault
      .listNames()
      .then((list) => list.filter((r) => !r.hidden))
      .catch(() => []);
  }

  get isAutocompleteOpen() {
    return this._isAutocompleteOpen || false;
  }

  set isAutocompleteOpen(v) {
    this._isAutocompleteOpen = v;
    if (v) {
      this.setAttribute('autocomplete-open', 'autocomplete-open');
    } else {
      this.removeAttribute('autocomplete-open');
    }
  }

  get isNomad() {
    return this.url.startsWith('nomad://');
  }

  get isHyperdrive() {
    return isHyperUrl(this.url);
  }

  get modifiedUrl() {
    var url = this.url;
    if (url.startsWith('nomad://desktop')) {
      url = '';
    } else if (url.includes('://')) {
      try {
        let urlp = new URL(url);
        url = urlp.pathname + urlp.search + urlp.hash;
      } catch (e) {
        // ignore, malformed URL
      }
    }
    return url;
  }

  focusLocation() {
    this.shouldSelectAllOnFocus = true;
    var input = this.shadowRoot.querySelector('.input-container input');
    input.focus();
    bg.views.focusShellWindow();
  }

  unfocusLocation() {
    var input = this.shadowRoot.querySelector('.input-container input');
    input.blur();
  }

  // rendering
  // =

  render() {
    return html`
      <link rel="stylesheet" href="nomad://assets/font-awesome.css" />
      <shell-window-navbar-site-info
        url=${this.url}
        siteTitle=${this.siteTitle}
        siteSubtitle="${this.siteSubtitle}"
        siteName=${this.siteName}
        siteIcon=${this.siteIcon}
        siteTrust=${this.siteTrust}
        driveDomain=${this.driveDomain}
        driveIdent=${this.driveIdent}
        ?writable=${this.writable}
        .loadError=${this.loadError}
        ?hide-origin=${this.hasExpanded}
        ?rounded=${false /*this.url.startsWith('nomad://desktop')*/}
        ?autocomplete-open=${this.isAutocompleteOpen}
      >
      </shell-window-navbar-site-info>
      ${this.renderLocation()} ${this.renderZoom()} ${this.renderLiveReloadingBtn()}
      ${this.renderFolderSyncBtn()} ${this.renderDraftBtn()} ${this.renderInviteBtn()} ${this.renderSessionBtn()}
      ${this.renderCopyUrlBtn()} ${this.renderPeers()} ${this.renderDonateBtn()}
      ${'' /* DISABLED this.renderShareBtn()*/} ${this.renderBookmarkBtn()} ${this.renderSiteBtn()}
    `;
  }

  renderLocation() {
    return html`
      <div class="input-container" @contextmenu=${this.onContextMenuLocation}>
        <input
          type="text"
          value="${this.modifiedUrl}"
          placeholder="Search or enter your address here"
          @focus=${this.onFocusLocation}
          @blur=${this.onBlurLocation}
          @input=${this.onInputLocation}
          @keydown=${this.onKeydownLocation}
          @contextmenu=${this.onContextmenuLocation}
        />
        ${this.isLocationFocused ? '' : this.renderInputPretty()}
      </div>
    `;
  }

  renderInputPretty() {
    if (this.url.startsWith('nomad://desktop')) {
      return html`
        <div class="input-pretty" @mouseup=${this.onClickLocation}>
          <span class="syntax">Search or enter your address here</span>
        </div>
      `;
    }
    if (/^(hyper|http|https|nomad|dat):\/\//.test(this.url)) {
      try {
        var { protocol, host, pathname, search, hash } = new URL(this.url);
        // TODO just show path?
        // return html`
        //   <div class="input-pretty">
        //     <span class="path">${pathname}${search}${hash}</span>
        //   </div>
        // `
        var hostVersion;
        if (protocol === 'hyper:') {
          let match = /(.*)\+(.*)/.exec(host);
          if (match) {
            host = match[1];
            hostVersion = '+' + match[2];
          }
          if (isHyperHashRegex.test(host)) {
            host = prettyHash(host);
          }
        }
        var cls = 'protocol';
        // if (['nomad:'].includes(protocol)) cls += ' protocol-trusted'
        // if (['https:'].includes(protocol) && !this.loadError) cls += ' protocol-trusted'
        if (['https:'].includes(protocol) && this.loadError && this.loadError.isInsecureResponse)
          cls += ' protocol-untrusted';
        // if (['dat:'].includes(protocol)) cls += ' protocol-trusted'
        // if (['nomad:'].includes(protocol)) cls += ' protocol-trusted'
        return html`
          <div class="input-pretty" @mouseup=${this.onClickLocation}>
            ${
              '' /*<span class=${cls}>${protocol.slice(0, -1)}</span><span class="syntax">://</span><span class="host">${host}</span>*/
            }
            <span class="path">${pathname}${search}${hash}</span>
          </div>
        `;
      } catch (e) {
        // invalid URL, fallback to default
      }
    }
    return html` <div class="input-pretty" @mouseup=${this.onClickLocation}>${this.url}</div> `;
  }

  renderZoom() {
    if (this.zoom === 0) return '';
    var zoomPct = {
      '-0.5': 90,
      '-1': 75,
      '-1.5': 67,
      '-2': 50,
      '-2.5': 33,
      '-3': 25,
      0: 100,
      0.5: 110,
      1: 125,
      1.5: 150,
      2: 175,
      2.5: 200,
      3: 250,
      3.5: 300,
      4: 400,
      4.5: 500,
    }[this.zoom];
    return html`
      <button @click=${this.onClickZoom} title="Zoom: ${zoomPct}%" class="zoom">${zoomPct}%</button>
    `;
  }

  renderLiveReloadingBtn() {
    if (!this.isLiveReloading) {
      return '';
    }
    return html`
      <button
        class="live-reload"
        @click=${this.onClickLiveReloadingBtn}
        title="Live reloading enabled"
      >
        <i class="fa fa-bolt"></i>
      </button>
    `;
  }

  renderFolderSyncBtn() {
    if (!this.folderSyncPath) {
      return '';
    }
    var cls = classMap({ 'folder-sync': true });
    return html`
      <button class=${cls} @click=${this.onClickFolderSyncBtn} title="Folder Sync">
        <i class="fas fa-sync"></i>
        <i class="far fa-folder-open"></i>
      </button>
    `;
  }

  renderDonateBtn() {
    if (!this.donateLinkHref) {
      return '';
    }
    var cls = classMap({ donate: true, pressed: this.isDonateMenuOpen });
    return html`
      <button class="${cls}" title="Donate to this site" @click=${this.onClickDonateMenu}>
        <i class="fa fa-donate"></i>
      </button>
    `;
  }

  renderPeers() {
    if (!this.isHyperdrive) {
      return '';
    }
    var cls = classMap({ peers: true, pressed: this.isPeersMenuOpen });
    return html`
      <button class="${cls}" title="Peers sharing this drive" @click=${this.onClickPeersMenu}>
        <span class="fas fa-share-alt"></span> ${this.peers}
      </button>
    `;
  }

  renderCopyUrlBtn() {
    return html`
      <button class="copy-url" @click=${this.onClickCopyUrl} title="Copy URL">
        <i class="fas fa-link"></i>
      </button>
    `;
  }

  renderBookmarkBtn() {
    return html`
      <button class="bookmark" @click=${this.onClickBookmark} title="Bookmark this page">
        <span class="${this.isBookmarked ? 'fas' : 'far'} fa-star"></span>
      </button>
    `;
  }

  // Draft Mode (ADR-0012): shown only when the current Drive has a Draft on this Device. Toggles
  // rendering the merged (unpublished) view in this tab — local-only, never sent to peers.
  renderDraftBtn() {
    if (!this.hasDraft) return '';
    var cls = classMap({ draft: true, pressed: this.draftPreviewing });
    return html`
      <button
        class=${cls}
        @click=${this.onClickDraftPreview}
        title=${this.draftPreviewing
          ? 'Previewing Draft — showing your unpublished changes. Click to view the published version.'
          : 'This Drive has a Draft (unpublished changes). Click to preview it — visible only to you.'}
        aria-label=${this.draftPreviewing ? 'View the published version' : 'Preview the Draft'}
      >
        <span class="fas fa-pen-nib" style=${this.draftPreviewing ? 'color: #2864dc' : ''}></span>
      </button>
    `;
  }

  // An invite link to edit this Drive (shared/drive-invites.mjs): opens site-info's Editors tab,
  // where the user accepts it. Nothing is accepted without that click.
  renderInviteBtn() {
    if (!this.driveInvite) return '';
    return html`
      <button
        class="text invite"
        @click=${this.onClickInvite}
        title="You were invited to edit this drive. Click to see the invite."
      >
        <span class="fas fa-user-plus"></span> Invited to edit
      </button>
    `;
  }

  async onClickInvite(e) {
    var rect = e.currentTarget.getClientRects()[0];
    await bg.views.toggleSiteInfo({
      bounds: { top: rect.bottom | 0, left: Math.max(0, (rect.right | 0) - 420) },
      params: { view: 'editors' },
    });
  }

  // Personas (ADR-0031 §11): shown only while the site holds a Session. Opens the Persona menu
  // (fg/shell-menus/persona.js): who you are here, what the site can do, Log out. Site info keeps
  // its own Session tab, but this button no longer opens site info.
  renderSessionBtn() {
    const s = this.session;
    if (!s) return '';
    const name = s.title || s.label;
    var cls = classMap({ session: true, pressed: this.isPersonaMenuOpen });
    return html`
      <button
        class=${cls}
        @click=${this.onClickSession}
        title=${`Logged in as ${name} (your Persona “${s.label}”)`}
      >
        ${s.thumbUrl
          ? html`<img class="session-avatar" src=${s.thumbUrl} alt="" />`
          : html`<span class="session-avatar initial">${name.slice(0, 1).toUpperCase()}</span>`}
      </button>
    `;
  }

  async onClickSession() {
    if (Date.now() - (this.lastPersonaMenuClick || 0) < 100) {
      return;
    }
    this.isPersonaMenuOpen = true;
    var rect = this.shadowRoot.querySelector('button.session').getClientRects()[0];
    await bg.views.toggleMenu('persona', {
      bounds: { rightOffset: (window.innerWidth - rect.right) | 0, top: (rect.bottom | 0) + 2 },
      params: { url: this.url },
    });
    this.isPersonaMenuOpen = false;
    this.lastPersonaMenuClick = Date.now();
  }

  renderShareBtn() {
    var cls = classMap({ share: true, pressed: this.isShareMenuOpen });
    return html`
      <button class="${cls}" title="Share" @click=${this.onClickShareMenu}>
        <i class="fas fa-share-square"></i>
      </button>
    `;
  }

  // The site menu (fg/shell-menus/site.js) holds what used the page, the Mods item and, on a
  // Drive, the Drive items. Hidden when it would be empty. Blue while one of the site's Mods is on
  // (ADR-0023); a robot shows beside it while an AI chat, a Job or another program is at work on the
  // page (bg/ui/page-access.ts).
  get hasSiteMenuItems() {
    return !!this.mods || !!this.pageAccess?.recent || isHyperOrPearUrl(this.url);
  }

  renderSiteBtn() {
    if (!this.hasSiteMenuItems) return '';
    const modsOn = this.mods?.on || 0;
    const using = this.pageAccess?.now || 0;
    var cls = classMap({ site: true, pressed: this.isSiteMenuOpen, active: modsOn > 0, using: using > 0 });
    const notes = [];
    if (using) notes.push('the AI is using this page');
    else if (this.pageAccess?.recent) notes.push('the AI used this page');
    if (modsOn) notes.push(`Mods: ${modsOn} of ${this.mods.count} on`);
    const title = notes.length ? `Site menu (${notes.join('; ')})` : 'Site menu';
    return html`
      <button class="${cls}" @click=${this.onClickSiteMenu} title=${title} aria-label=${title}>
        ${using ? html`<i class="fas fa-robot"></i>` : ''}
        <i class="fas fa-angle-down"></i>
      </button>
    `;
  }

  // events
  // =

  onCommand(e, cmd, ...args) {
    if (cmd === 'create-bookmark') {
      this.onClickBookmark();
    }
    if (cmd === 'focus-location') {
      this.dontShowAutocompleteOnNextFocus = true;
      this.focusLocation();
    }
    if (cmd === 'unfocus-location') {
      this.unfocusLocation();
    }
  }

  onContextMenuLocation(e) {
    e.preventDefault();
    e.stopPropagation();
    if (!this.isLocationFocused) {
      this.focusLocation();
    }
    bg.views.showLocationBarContextMenu('active');
  }

  onClickLocation(e) {
    e.preventDefault();
    this.focusLocation();
  }

  async onFocusLocation(e) {
    var input = e.currentTarget;
    this.autocompleteState.namesFetch = this.fetchNames();
    // The engines are the window's Space's (a per-Space setting), and either can change while the
    // bar is closed: the user switches Space, or adds or removes an engine in Settings.
    this.autocompleteState.searchEnginesPromise = bg.beakerBrowser.getSetting('search_engines');
    if (!this.url.startsWith('nomad://desktop')) {
      input.value = this.url;
    } else {
      input.value = '';
    }
    this.hasExpanded = true;
    this.isLocationFocused = true;

    if (!this.dontShowAutocompleteOnNextFocus) {
      var rect = this.getClientRects()[0];
      bg.views.runLocationBarCmd('show', {
        bounds: { x: rect.left | 0, y: rect.bottom | 0, width: rect.width | 0 },
        results: (await this.autocompleteState.bookmarksFetch).slice(0, 10),
      });
      this.isAutocompleteOpen = true;
    }
    this.dontShowAutocompleteOnNextFocus = false;

    await this.requestUpdate();

    if (this.shouldSelectAllOnFocus) {
      input.setSelectionRange(0, input.value.length);
      this.shouldSelectAllOnFocus = false;
    }
  }

  onBlurLocation(e) {
    this.isAutocompleteOpen = false;
    bg.views.runLocationBarCmd('hide');

    // clear the selection range so that the next focusing doesnt carry it over
    window.getSelection().empty();
    this.shadowRoot.querySelector('.input-container input').value = this.url; // reset value
    this.isLocationFocused = false;
    this.hasExpanded = false;

    // HACK
    // Sometimes the input is blurred by the user clicking on a separate webContents (eg the current page).
    // For some reason, this correctly triggers the blur event (this function) but it does not put the
    // input into a fully blurred state. I assume it's similar to when you click out of a browser window
    // when an input is focused, it maintains some amount of "focused" state for when you focus the browser
    // window again. We explicitly blur it here to fully enter blurred state.
    // -prf
    this.shadowRoot.querySelector('.input-container input').blur();
  }

  onInputLocation(e) {
    this.autocompleteState.inputValue = e.currentTarget.value.trim();
    queryAutocomplete(bg, this.autocompleteState, this.onAutocompleteResults.bind(this));
  }

  async onKeydownLocation(e) {
    if (e.key === 'Enter') {
      e.preventDefault();
      this.autocompleteState.queryIdCounter = -1; // cancel any active queries
      bg.views.runLocationBarCmd('choose-selection');
      e.currentTarget.blur();
      return;
    }

    if (e.key === 'Escape') {
      e.preventDefault();
      e.currentTarget.blur();
      return;
    }

    var up = (e.key === 'Tab' && e.shiftKey) || e.key === 'ArrowUp' || (e.ctrlKey && e.key === 'p');
    var down =
      (e.key === 'Tab' && !e.shiftKey) || e.key === 'ArrowDown' || (e.ctrlKey && e.key === 'n');
    if (up || down) {
      e.preventDefault();
      this.shadowRoot.querySelector('input').value = await bg.views.runLocationBarCmd(
        'move-selection',
        { up, down }
      );
    }
  }

  onContextmenuLocation(e) {
    e.preventDefault();
    e.stopPropagation();
    bg.views.showLocationBarContextMenu('active');
  }

  onAutocompleteResults(isPartialResults = false) {
    if (!this.isAutocompleteOpen) {
      let rect = this.getClientRects()[0];
      bg.views.runLocationBarCmd('show', {
        bounds: {
          x: rect.left | 0,
          y: rect.bottom | 0,
          width: (rect.width | 0) + 1,
        },
        query: this.autocompleteState.inputValue,
        results: this.autocompleteState.results,
      });
      this.isAutocompleteOpen = true;
      this.requestUpdate(); // to handle the isAutocompleteOpen change
    } else {
      bg.views.runLocationBarCmd('set-results', {
        query: this.autocompleteState.inputValue,
        results: this.autocompleteState.results,
      });
    }
    if (!isPartialResults && this.autocompleteState.urlGuess) {
      // we have a "URL guess"
      let rangeStart = this.autocompleteState.inputValue.length;
      let input = this.shadowRoot.querySelector('input');
      input.value = this.autocompleteState.urlGuess.input;
      input.setSelectionRange(rangeStart, this.autocompleteState.urlGuess.input.length);
    }
  }

  onClickZoom(e) {
    bg.views.resetZoom(this.activeTabIndex);
  }

  onClickLiveReloadingBtn(e) {
    bg.views.toggleLiveReloading('active');
    this.isLiveReloading = false;
  }

  async onClickFolderSyncBtn() {
    bg.folderSync.syncDialog(this.url);
  }

  async onClickShareMenu(e) {
    this.isShareMenuOpen = true;
    var rect = this.shadowRoot.querySelector('.share').getClientRects()[0];
    await bg.views.toggleMenu('share', {
      bounds: { rightOffset: (window.innerWidth - rect.right) | 0, top: (rect.bottom | 0) + 2 },
      params: { url: this.url },
    });
    this.isShareMenuOpen = false;
  }

  async onClickDonateMenu(e) {
    this.isDonateMenuOpen = true;
    var rect = e.currentTarget.getClientRects()[0];
    await bg.views.toggleMenu('donate', {
      bounds: { rightOffset: (window.innerWidth - rect.right) | 0, top: (rect.bottom | 0) + 2 },
      params: { url: this.url },
    });
    this.isDonateMenuOpen = false;
  }

  onClickCopyUrl() {
    writeToClipboard(this.url);
    bg.views.showToast('Copied URL');
  }

  async onClickBookmark() {
    var rect = this.shadowRoot.querySelector('.bookmark').getClientRects()[0];
    // show menu
    bg.views.toggleMenu('bookmark', {
      bounds: { rightOffset: (window.innerWidth - rect.right) | 0, top: (rect.bottom | 0) + 2 },
      params: {
        url: this.url,
        metadata: { title: this.title },
      },
    });
  }

  async onClickDraftPreview() {
    var rect = this.shadowRoot.querySelector('.draft').getClientRects()[0];
    await bg.views.toggleMenu('draft', {
      // pass the button's actual bottom Y so the menu sits under it regardless of tab layout
      // (in sidebar mode the navbar is higher, so the fixed y:72 other menus use is too low)
      bounds: { rightOffset: (window.innerWidth - rect.right) | 0, top: (rect.bottom | 0) + 2 },
      params: { url: this.url },
    });
  }

  async onClickPeersMenu() {
    if (Date.now() - (this.lastPeersMenuClick || 0) < 100) {
      return;
    }
    this.isPeersMenuOpen = true;
    var rect = this.shadowRoot.querySelector('.peers').getClientRects()[0];
    // show menu
    await bg.views.toggleMenu('peers', {
      bounds: { rightOffset: (window.innerWidth - rect.right) | 0, top: (rect.bottom | 0) + 2 },
      params: {
        url: this.url,
      },
    });
    this.isPeersMenuOpen = false;
    this.lastPeersMenuClick = Date.now();
  }

  async onClickSiteMenu() {
    if (Date.now() - (this.lastSiteMenuClick || 0) < 100) {
      return;
    }
    this.isSiteMenuOpen = true;
    var rect = this.shadowRoot.querySelector('.site').getClientRects()[0];
    // show menu
    await bg.views.toggleMenu('site', {
      bounds: { rightOffset: (window.innerWidth - rect.right) | 0, top: (rect.bottom | 0) + 2 },
      params: {
        url: this.url,
        mods: this.mods,
        pageAccess: this.pageAccess,
      },
    });
    this.isSiteMenuOpen = false;
    this.lastSiteMenuClick = Date.now();
  }
}
NavbarLocation.styles = [
  buttonResetCSS,
  tooltipCSS,
  css`
    :host {
      display: flex;
      flex: 1;
      background: var(--bg-color--location-input);
      border: 1px solid var(--border-color--location-input);
      border-radius: 16px;
      padding-right: 8px;
      user-select: none;
    }

    :host(.trusted) {
      border: 1px solid var(--border-color--location-input--trusted);
    }

    :host(.untrusted) {
      border: 1px solid var(--border-color--location-input--untrusted);
    }

    :host([autocomplete-open]) {
      border-top-left-radius: 12px;
      border-top-right-radius: 12px;
      border-bottom-left-radius: 0;
      border-bottom-right-radius: 0;
      border: 1px solid var(--border-color--input--focused);
      border-bottom: 0;
    }

    /* Draft Mode (ADR-0012): tint the location bar while previewing a Drive's unpublished Draft, so
       it's obvious the rendered page is not the published version. Placed after the trust rules so it
       wins the (equal-specificity) border override. */
    :host([draft-previewing]) {
      border: 1px solid #2864dc;
      box-shadow: 0 0 0 1px #2864dc;
    }

    button {
      width: 27px;
      border-radius: 0;
      color: var(--text-color--location-btn);
      transition:
        background-color 0.12s ease,
        transform 0.08s ease;
    }

    /* Stronger hover/press feedback than the shared button-reset gives, since these buttons sit in a
       dense row and need to read as clickable at a glance. */
    button:not(:disabled):hover {
      background: rgba(0, 0, 0, 0.08);
    }
    @media (prefers-color-scheme: dark) {
      button:not(:disabled):hover {
        background: rgba(255, 255, 255, 0.12);
      }
    }

    button:not(:disabled):active {
      background: rgba(0, 0, 0, 0.16);
      transform: scale(0.88);
    }
    @media (prefers-color-scheme: dark) {
      button:not(:disabled):active {
        background: rgba(255, 255, 255, 0.2);
      }
    }

    button.text {
      width: auto;
      padding: 0 4px;
      font-size: 11px;
    }

    button .fa,
    button .far,
    button .fas {
      font-size: 15px;
    }

    button.text .fas,
    button.text .far {
      font-size: 13px;
    }

    button.text .fa-info-circle {
      font-size: 14px;
    }

    button.bookmark .fa-star {
      font-size: 14px;
    }

    button.bookmark .fas.fa-star {
      color: var(--text-color--location-bookmark--pressed);
    }

    button.site.active .fa-angle-down {
      color: #2864dc;
    }

    button.site.using {
      width: auto;
      padding: 0 6px;
      border-radius: 10px;
      color: #2864dc;
      background: rgba(40, 100, 220, 0.12);
    }

    button.site.using .fa-robot {
      font-size: 11px;
      margin-right: 4px;
    }

    @media (prefers-color-scheme: dark) {
      button.site.using {
        color: #8fb3ff;
        background: rgba(120, 160, 255, 0.18);
      }
    }

    button.copy-url .fa-link {
      font-size: 14px;
    }

    button.invite {
      margin: 3px 2px;
      padding: 0 8px;
      border-radius: 10px;
      color: #2864dc;
      background: rgba(40, 100, 220, 0.1);
      font-weight: 500;
    }
    @media (prefers-color-scheme: dark) {
      button.invite {
        color: #8fb0ff;
        background: rgba(120, 160, 255, 0.16);
      }
    }

    button.invite .fas {
      font-size: 11px;
      margin-right: 2px;
    }

    button.session {
      display: inline-flex;
      align-items: center;
      justify-content: center;
    }

    .session-avatar {
      width: 16px;
      height: 16px;
      border-radius: 50%;
      object-fit: cover;
      box-shadow: 0 0 0 1.5px #2864dc;
    }

    .session-avatar.initial {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      background: #2864dc;
      color: #fff;
      font-size: 9px;
      font-weight: 600;
    }

    button.zoom {
      width: auto;
      font-size: 11px;
      line-height: 10px;
      background: var(--bg-color--location-zoom);
      border-radius: 10px;
      margin: 4px;
      padding: 0 9px;
      border: 1px solid var(--border-color--location-zoom);
      font-weight: 500;
    }

    button.zoom:hover {
      background: var(--bg-color--location-zoom--hover);
    }

    button.live-reload {
      width: 24px;
    }

    button.live-reload .fa {
      font-size: 14px;
      color: var(--text-color--location-live-reload-btn);
      -webkit-text-stroke: 1px var(--text-stroke-color--location-live-reload-btn);
      text-shadow: 0 0 8px var(--text-shadow-color--location-live-reload-btn);
      animation: bolt-glow 2s infinite linear;
    }

    @keyframes bolt-glow {
      0% {
        text-shadow: 0 0 8px var(--text-shadow-color--location-live-reload-btn);
      }
      50% {
        text-shadow: 0 0 0px var(--text-shadow-color--location-live-reload-btn);
      }
      100% {
        text-shadow: 0 0 8px var(--text-shadow-color--location-live-reload-btn);
      }
    }

    button.folder-sync {
      width: 40px;
    }

    button.folder-sync .fa-sync {
      font-size: 8px;
      position: relative;
      top: -3px;
    }

    button.folder-sync .fa-folder-open {
      transform: translateY(0.5px);
    }

    button.site .fa-angle-down {
      position: relative;
      top: 1px;
    }

    .input-container {
      position: relative;
      flex: 1;
      margin: 0 6px;
    }

    .input-pretty,
    input {
      position: absolute;
      left: 0;
      top: 0;

      box-sizing: border-box;
      border: 0;
      padding: 0;

      width: 100%;
      height: 26px;
      overflow: hidden;

      color: var(--text-color--location-input);
      background: var(--bg-color--location-input);
      font-size: 12.5px;
      line-height: 27px;
      font-family:
        -apple-system, BlinkMacSystemFont, system-ui, 'Segoe UI', Ubuntu, Cantarell, 'Oxygen Sans',
        'Helvetica Neue', sans-serif;
      font-weight: 400;
      letter-spacing: 0.5px;
    }

    input:focus {
      outline: 0;
    }

    input::-webkit-input-placeholder {
      font-weight: 400;
    }

    .input-pretty {
      z-index: 1;
      text-overflow: ellipsis;
      cursor: text;
    }

    .input-pretty .protocol {
      color: var(--text-color--location-input--light);
    }

    .input-pretty .protocol-trusted {
      color: var(--text-color--cert--trusted);
    }

    .input-pretty .protocol-untrusted {
      color: var(--text-color--cert--untrusted);
    }

    .input-pretty .host-version,
    .input-pretty .syntax,
    .input-pretty .path {
      color: var(--text-color--location-input--light);
      white-space: nowrap;
      font-weight: 400;
    }

    .peers {
      letter-spacing: 0.5px;
      height: 27px;
      line-height: 27px;
      width: auto;
      min-width: 32px;
      padding: 0 5px;
      font-size: 13px;
    }

    .peers .fas {
      font-size: 11px;
      position: relative;
      top: -1px;
    }
  `,
];
customElements.define('shell-window-navbar-location', NavbarLocation);
