import {
  LitElement,
  html,
} from 'nomad://app-stdlib/vendor/lit-element/lit-element.js';
import * as toast from 'nomad://app-stdlib/js/com/toast.js';
import { findParent } from 'nomad://app-stdlib/js/dom.js';
import { EditBookmarkPopup } from 'nomad://app-stdlib/js/com/popups/edit-bookmark.js';
import { AddContactPopup } from './com/add-contact-popup.js';
import mainCSS from '../css/main.css.js';
import { SECTIONS, DEFAULT_PAGE, pageTitle, ITEM_TITLE_EVENT } from './lib/page-title.js';
import './views/space.js';
import './views/drives.js';
import './views/listings.js';
import './views/names.js';
import './views/mods.js';
import './views/personas.js';
import './views/jobs.js';
import './views/secrets.js';
import './views/passkeys.js';
import './views/passwords.js';
import './views/sharing.js';
import './views/bookmarks.js';
import './views/contacts.js';
import './views/history.js';
import './views/downloads.js';
import './views/import.js';

export class LibraryApp extends LitElement {
  static get properties() {
    return {
      view: { type: String },
      filter: { type: String },
      viewMode: { type: String },
      itemTitle: { type: String }, // the item the page has open, for the tab title
    };
  }

  static get styles() {
    return mainCSS;
  }

  constructor() {
    super();
    nomad.panes.setAttachable();
    nomad.panes.attachToLastActivePane();

    this.view = '';
    this.itemTitle = '';
    this.viewMode = localStorage.getItem('lib-view-mode') || 'list';
    const getView = () => {
      var view = location.pathname.slice(1);
      return view === '' ? DEFAULT_PAGE : view;
    };
    this.setView(getView());
    window.addEventListener('popstate', (event) => {
      this.setView(getView());
    });
    this.addEventListener(ITEM_TITLE_EVENT, (e) => {
      this.itemTitle = e.detail || '';
    });

    this.addEventListener('click', (e) => {
      // route navigations to the attached pane if present
      var attachedPane = nomad.panes.getAttachedPane();
      if (!attachedPane) return;
      let anchor = findParent(e.path[0], (el) => el.tagName === 'A');
      if (anchor) {
        if (!e.metaKey && anchor.getAttribute('target') !== '_blank') {
          e.stopPropagation();
          e.preventDefault();
          nomad.panes.navigate(attachedPane.id, anchor.getAttribute('href'));
        }
      }
    });
  }

  setViewMode(mode) {
    this.viewMode = mode;
    localStorage.setItem('lib-view-mode', mode);
  }

  async setView(view) {
    if (this.view === view) return;
    this.view = view;
    this.itemTitle = '';

    var pathname = `/${view}`;
    if (location.pathname !== pathname) {
      window.history.pushState({}, '', pathname);
    }

    await this.requestUpdate();
    this.shadowRoot.querySelector('[loadable]')?.load();
  }

  updated() {
    document.title = pageTitle(this.view, this.itemTitle);
  }

  // rendering
  // =

  render() {
    const pageNav = (view, label) => html`
      <a
        class="${this.view === view ? 'current' : ''}"
        @click=${(e) => this.setView(view)}
      >
        ${label}
      </a>
    `;
    return html`
      <link rel="stylesheet" href="nomad://app-stdlib/css/fontawesome.css" />
      <header>
        <div class="brand">
          <img src="asset:favicon:nomad://library/" />
          My Library
        </div>
        <div class="search-ctrl" style=${this.view === 'space' ? 'visibility:hidden' : ''}>
          <span class="fas fa-search"></span>
          <input
            placeholder="Search ${this.view.replace('-', ' ')}"
            @keyup=${(e) => {
              this.filter = e.currentTarget.value.toLowerCase();
            }}
          />
        </div>
        <div class="header-actions">
          ${this.renderViewToggle()}
          ${this.renderSettingsBtn()}
          ${this.renderNewBtn()}
        </div>
      </header>
      <div class="layout">
        <nav>
          <div class="page-nav">
            ${SECTIONS.map(
              ([heading, pages]) => html`
                <div class="nav-heading">${heading}</div>
                ${pages.map(([id, label, icon]) =>
                  pageNav(
                    id,
                    html`<span class="${icon}"></span>
                      <span class="label">${label}</span>`
                  )
                )}
              `
            )}
          </div>
        </nav>
        <main>
          ${this.view === 'space' ? html`<space-view class="full-size"></space-view>` : ''}
          ${this.view === 'drives'
            ? html`
                <drives-view
                  class="full-size"
                  .filter=${this.filter}
                  .viewMode=${this.viewMode}
                  loadable
                ></drives-view>
              `
            : ''}
          ${this.view === 'listings'
            ? html`<listings-view class="full-size" .filter=${this.filter} loadable></listings-view>`
            : ''}
          ${this.view === 'names'
            ? html`<names-view class="full-size" .filter=${this.filter}></names-view>`
            : ''}
          ${this.view === 'personas'
            ? html`<personas-view class="full-size" .filter=${this.filter}></personas-view>`
            : ''}
          ${this.view === 'mods'
            ? html`<mods-view class="full-size" .filter=${this.filter}></mods-view>`
            : ''}
          ${this.view === 'jobs'
            ? html`<jobs-view class="full-size" .filter=${this.filter}></jobs-view>`
            : ''}
          ${this.view === 'secrets'
            ? html`<secrets-view class="full-size" .filter=${this.filter}></secrets-view>`
            : ''}
          ${this.view === 'passwords'
            ? html`<passwords-view class="full-size" .filter=${this.filter}></passwords-view>`
            : ''}
          ${this.view === 'passkeys'
            ? html`<passkeys-view class="full-size" .filter=${this.filter}></passkeys-view>`
            : ''}
          ${this.view === 'sharing'
            ? html`<sharing-view class="full-size"></sharing-view>`
            : ''}
          ${this.view === 'bookmarks'
            ? html`
                <bookmarks-view
                  class="full-size"
                  .filter=${this.filter}
                  .viewMode=${this.viewMode}
                  loadable
                ></bookmarks-view>
              `
            : ''}
          ${this.view === 'contacts'
            ? html`
                <contacts-view
                  class="full-size"
                  .filter=${this.filter}
                  .viewMode=${this.viewMode}
                  loadable
                ></contacts-view>
              `
            : ''}
          ${this.view === 'history'
            ? html`
                <history-view
                  class="full-size"
                  .filter=${this.filter}
                  loadable
                ></history-view>
              `
            : ''}
          ${this.view === 'downloads'
            ? html`
                <downloads-view
                  class="full-size"
                  .filter=${this.filter}
                  loadable
                ></downloads-view>
              `
            : ''}
          ${this.view === 'import' ? html`<import-view class="full-size"></import-view>` : ''}
        </main>
      </div>
    `;
  }

  renderViewToggle() {
    if (
      this.view !== 'drives' &&
      this.view !== 'bookmarks' &&
      this.view !== 'contacts'
    )
      return '';
    return html`
      <span class="view-toggle">
        <button
          class="${this.viewMode === 'list' ? 'active' : ''}"
          title="List view"
          @click=${() => this.setViewMode('list')}
        ><span class="fas fa-list"></span></button>
        <button
          class="${this.viewMode === 'card' ? 'active' : ''}"
          title="Card view"
          @click=${() => this.setViewMode('card')}
        ><span class="fas fa-th"></span></button>
      </span>
    `;
  }

  // A page's own settings, right of the search box: for now only Passwords has them.
  renderSettingsBtn() {
    if (this.view !== 'passwords') return '';
    return html`
      <button
        class="settings-btn"
        title="Password settings"
        aria-label="Password settings"
        aria-haspopup="dialog"
        @click=${() => this.shadowRoot.querySelector('passwords-view')?.openSettings()}
      >
        <span class="fas fa-cog"></span>
      </button>
    `;
  }

  renderNewBtn() {
    if (this.view === 'drives') {
      return html`<button class="new-action-btn" @click=${this.onCreateDrive}>New Hyperdrive</button>`;
    }
    if (this.view === 'bookmarks') {
      return html`<button class="new-action-btn" @click=${this.onCreateBookmark}>New Bookmark</button>`;
    }
    if (this.view === 'contacts') {
      return html`<button class="new-action-btn" @click=${this.onCreateContact}>New Nomad Contact</button>`;
    }
  }

  // events
  // =

  async onCreateDrive() {
    var drive = await nomad.fs.createDrive();
    toast.create('Drive created');
    nomad.browser.openUrl(drive.url, {
      setActive: true,
      addedPaneUrls: ['nomad://editor/'],
    });
    if (this.view === 'drives') {
      this.shadowRoot.querySelector('drives-view').load();
    }
  }

  async onCreateBookmark() {
    const folder = this.shadowRoot.querySelector('bookmarks-view')?.folder || '';
    try {
      await EditBookmarkPopup.create(undefined, { folder });
    } catch {
      return; // cancelled
    }
    toast.create('Bookmark added');
    if (this.view === 'bookmarks') {
      this.shadowRoot.querySelector('bookmarks-view').load();
    }
  }

  async onCreateContact() {
    try {
      await AddContactPopup.create();
    } catch (e) {
      return; // cancelled
    }
    toast.create('Contact added');
    if (this.view === 'contacts') {
      this.shadowRoot.querySelector('contacts-view').load();
    }
  }
}

customElements.define('app-main', LibraryApp);
