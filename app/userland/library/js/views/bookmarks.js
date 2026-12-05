import {
  LitElement,
  html,
} from 'nomad://app-stdlib/vendor/lit-element/lit-element.js';
import { repeat } from 'nomad://app-stdlib/vendor/lit-element/lit-html/directives/repeat.js';
import { writeToClipboard } from 'nomad://app-stdlib/js/clipboard.js';
import { emit } from 'nomad://app-stdlib/js/dom.js';
import * as toast from 'nomad://app-stdlib/js/com/toast.js';
import { EditBookmarkPopup } from 'nomad://app-stdlib/js/com/popups/edit-bookmark.js';
import {
  cleanFolder,
  folderView,
  folderTrail,
  folderName,
  parentFolder,
  moveFolderError,
} from 'nomad://app-stdlib/js/bookmark-folders.js';
import { setItemTitle } from '../lib/page-title.js';
import bookmarksCSS from '../../css/views/bookmarks.css.js';

// The bookmarks of this tab's Space, in folders (nomad.bookmarks; a folder is a path on each
// bookmark, app-stdlib/js/bookmark-folders.js). ?folder=Work/Docs opens a folder. Drag a bookmark
// or a folder onto a folder, or onto a step of the trail above, to move it there.

const DRAG_TYPE = 'application/x-nomad-bookmark';

export class BookmarksView extends LitElement {
  static get properties() {
    return {
      bookmarks: { type: Array },
      filter: { type: String },
      viewMode: { type: String },
      folder: { type: String },
      renaming: { type: Boolean },
      creating: { type: Boolean },
      renameError: { type: String },
      dropTarget: { type: String },
      showHeader: { type: Boolean, attribute: 'show-header' },
      hideEmpty: { type: Boolean, attribute: 'hide-empty' },
    };
  }

  static get styles() {
    return bookmarksCSS;
  }

  constructor() {
    super();
    this.bookmarks = undefined;
    this.filter = undefined;
    this.viewMode = 'list';
    this.folder = cleanFolder(new URLSearchParams(location.search).get('folder') || '');
    this.renaming = false;
    this.creating = false;
    this.renameError = '';
    this.dropTarget = null;
    this.showHeader = false;
    this.hideEmpty = false;
    this._onPopState = () => {
      if (location.pathname !== '/bookmarks') return;
      this.folder = cleanFolder(new URLSearchParams(location.search).get('folder') || '');
      this.renaming = false;
    };
    this.load();
  }

  connectedCallback() {
    super.connectedCallback();
    window.addEventListener('popstate', this._onPopState);
  }

  disconnectedCallback() {
    window.removeEventListener('popstate', this._onPopState);
    super.disconnectedCallback();
  }

  async load() {
    var bookmarks = await nomad.bookmarks.list();
    bookmarks.sort((a, b) => a.title.localeCompare(b.title));
    this.bookmarks = bookmarks;
  }

  updated() {
    setItemTitle(this, this.folder ? folderName(this.folder) : '');
  }

  openFolder(folder) {
    folder = cleanFolder(folder);
    this.renaming = false;
    this.renameError = '';
    this.creating = false;
    if (folder === this.folder) return;
    this.folder = folder;
    const url = folder ? `/bookmarks?folder=${encodeURIComponent(folder)}` : '/bookmarks';
    window.history.pushState({}, '', url);
  }

  async bookmarkMenu(bookmark) {
    var items = [
      {
        label: 'Open Link in New Tab',
        click: () => window.open(bookmark.href),
      },
      {
        label: 'Copy Link Address',
        click: () => writeToClipboard(bookmark.href),
      },
      { type: 'separator' },
      { label: 'Edit…', click: () => this.onClickEdit(bookmark) },
      ...(bookmark.folder
        ? [{ label: 'Move Out of Folder', click: () => this.moveBookmark(bookmark, parentFolder(bookmark.folder)) }]
        : []),
      {
        type: 'checkbox',
        checked: bookmark.pinned,
        label: 'Pin to start page',
        click: () => this.onToggleBookmarkPinned(null, bookmark),
      },
      { type: 'separator' },
      { label: 'Delete', click: () => this.onClickRemove(bookmark) },
    ];
    await this.showMenu(items);
  }

  async folderMenu(folder) {
    await this.showMenu([
      { label: 'Open', click: () => this.openFolder(folder.path) },
      { label: 'Open All in New Tabs', click: () => this.openAll(folder.path) },
      { type: 'separator' },
      {
        label: 'Rename…',
        click: () => {
          this.openFolder(folder.path);
          this.startRename();
        },
      },
      { label: 'Remove Folder', click: () => this.removeFolder(folder.path) },
    ]);
  }

  async showMenu(items) {
    var fns = {};
    for (let i = 0; i < items.length; i++) {
      if (items[i].id) continue;
      let id = `item=${i}`;
      items[i].id = id;
      fns[id] = items[i].click;
      delete items[i].click;
    }
    var choice = await nomad.browser.showContextMenu(items);
    if (fns[choice]) fns[choice]();
  }

  // rendering
  // =

  render() {
    var all = this.bookmarks;
    const isCard = this.viewMode === 'card';
    if (!all) {
      return html`
        <link rel="stylesheet" href="nomad://app-stdlib/css/fontawesome.css" />
        <div class="loading"><span class="spinner"></span></div>
      `;
    }
    // A search looks in every folder and names each bookmark's folder.
    const searching = !!this.filter;
    const view = folderView(all, this.folder);
    const folders = searching ? [] : view.folders;
    const bookmarks = searching
      ? all.filter(
          (b) =>
            b.href.toLowerCase().includes(this.filter) ||
            b.title.toLowerCase().includes(this.filter) ||
            (b.folder || '').toLowerCase().includes(this.filter)
        )
      : view.bookmarks;
    const empty = folders.length === 0 && bookmarks.length === 0;
    return html`
      <link rel="stylesheet" href="nomad://app-stdlib/css/fontawesome.css" />
      ${searching ? '' : this.renderTrail()}
      ${!isCard
        ? html`
            <div class="bookmarks-header">
              <span class="col col-icon"></span>
              <span class="col col-title">Name</span>
              <span class="col col-url">${searching ? 'Folder' : 'URL'}</span>
            </div>
          `
        : ''}
      <div class="${isCard ? 'bookmarks card-view' : 'bookmarks'}">
        ${repeat(folders, (f) => 'folder:' + f.path, (f) => this.renderFolder(f, isCard))}
        ${repeat(bookmarks, (b) => b.href, (b) => this.renderBookmark(b, isCard, searching))}
        ${empty
          ? searching
            ? html`
                <div class="empty">
                  <span class="fas fa-search"></span>
                  <div>No matches for "${this.filter}"</div>
                </div>
              `
            : this.folder
              ? html`
                  <div class="empty">
                    <span class="far fa-folder-open"></span>
                    <div>
                      This folder is empty. Add a bookmark with New Bookmark, or drag one here from
                      another folder.
                    </div>
                  </div>
                `
              : html`
                  <div class="empty">
                    <span class="far fa-star"></span>
                    <div>No bookmarks yet.</div>
                  </div>
                `
          : ''}
      </div>
    `;
  }

  // Where you are, each step a place to go back to and to drop things on; the folder's own actions.
  renderTrail() {
    const trail = folderTrail(this.folder);
    return html`
      <div class="trail">
        <div class="crumbs">
          ${trail.map(
            (step, i) => html`
              ${i ? html`<span class="sep fas fa-angle-right" aria-hidden="true"></span>` : ''}
              <button
                class="crumb ${i === trail.length - 1 ? 'current' : ''} ${this.dropTarget === 'crumb:' + step.path ? 'drop' : ''}"
                @click=${() => this.openFolder(step.path)}
                @dragover=${(e) => this.onDragOver(e, 'crumb:' + step.path)}
                @dragleave=${() => this.onDragLeave('crumb:' + step.path)}
                @drop=${(e) => this.onDrop(e, step.path)}
              >
                ${i === 0
                  ? html`<span class="far fa-star" aria-hidden="true"></span> Bookmarks`
                  : step.name}
              </button>
            `
          )}
        </div>
        <div class="trail-actions">
          ${this.folder
            ? this.renaming
              ? html`
                  <form class="rename" @submit=${this.onSubmitRename}>
                    <input
                      name="path"
                      aria-label="Folder name"
                      title="Use / to put it inside another folder"
                      .value=${this.folder}
                      @keydown=${(e) => e.key === 'Escape' && this.cancelRename()}
                    />
                    <button type="submit" class="primary">Save</button>
                    <button type="button" @click=${this.cancelRename}>Cancel</button>
                  </form>
                  ${this.renameError ? html`<span class="error">${this.renameError}</span>` : ''}
                `
              : html`
                  <button @click=${this.startRename}>Rename</button>
                  <button @click=${() => this.removeFolder(this.folder)}>Remove folder</button>
                `
            : ''}
          ${this.renaming
            ? ''
            : this.creating
              ? html`
                  <form class="rename" @submit=${this.onSubmitNewFolder}>
                    <input
                      name="name"
                      aria-label="New folder name"
                      placeholder="New folder name"
                      @keydown=${(e) => e.key === 'Escape' && (this.creating = false)}
                    />
                    <button type="submit" class="primary">Add</button>
                    <button type="button" @click=${() => (this.creating = false)}>Cancel</button>
                  </form>
                `
              : html`<button @click=${this.onNewFolder}>
                  <span class="fas fa-folder-plus" aria-hidden="true"></span> New folder
                </button>`}
        </div>
      </div>
    `;
  }

  renderFolder(folder, isCard = false) {
    const key = 'folder:' + folder.path;
    return html`
      <a
        class="bookmark folder ${this.dropTarget === key ? 'drop' : ''}"
        href="#"
        title=${folder.name}
        draggable="true"
        @click=${(e) => {
          e.preventDefault();
          e.stopPropagation();
          this.openFolder(folder.path);
        }}
        @contextmenu=${(e) => {
          e.preventDefault();
          e.stopPropagation();
          this.folderMenu(folder);
        }}
        @dragstart=${(e) => this.onDragStart(e, { folder: folder.path })}
        @dragover=${(e) => this.onDragOver(e, key)}
        @dragleave=${() => this.onDragLeave(key)}
        @drop=${(e) => this.onDrop(e, folder.path)}
      >
        <span class="favicon folder-icon fas fa-folder" aria-hidden="true"></span>
        <div class="title">${folder.name}</div>
        <div class="href">${folder.count === 1 ? '1 bookmark' : `${folder.count} bookmarks`}</div>
        <div class="ctrls">
          <button
            title="Folder options"
            aria-label="Folder options"
            @click=${(e) => {
              e.preventDefault();
              e.stopPropagation();
              this.folderMenu(folder);
            }}
          >
            <span class="fas fa-fw fa-ellipsis-h"></span>
          </button>
        </div>
      </a>
    `;
  }

  renderBookmark(bookmark, isCard = false, showFolder = false) {
    var { href, title } = bookmark;
    let domain = '';
    try { domain = new URL(href).hostname; } catch (e) {}
    const second = showFolder
      ? bookmark.folder
        ? html`<span class="far fa-folder" aria-hidden="true"></span> ${bookmark.folder}`
        : ''
      : isCard
        ? domain
        : href;
    return html`
      <a
        class="bookmark"
        href=${href}
        title=${title || ''}
        draggable="true"
        @dragstart=${(e) => this.onDragStart(e, { href })}
        @contextmenu=${(e) => this.onContextmenuBookmark(e, bookmark)}
      >
        <img class="favicon" src="asset:favicon:${href}" alt="" />
        <div class="title">${title || html`<em>Untitled</em>`}</div>
        <div class="href">${second}</div>
        <div class="ctrls">
          <button title="More" aria-label="More" @click=${(e) => this.onClickBookmarkMenuBtn(e, bookmark)}>
            <span class="fas fa-fw fa-ellipsis-h"></span>
          </button>
        </div>
      </a>
    `;
  }

  // events
  // =

  async onContextmenuBookmark(e, bookmark) {
    e.preventDefault();
    e.stopPropagation();
    await this.bookmarkMenu(bookmark);
  }

  onClickBookmarkMenuBtn(e, bookmark) {
    e.preventDefault();
    e.stopPropagation();
    this.bookmarkMenu(bookmark);
  }

  onDragStart(e, what) {
    e.dataTransfer.setData(DRAG_TYPE, JSON.stringify(what));
    e.dataTransfer.effectAllowed = 'move';
  }

  onDragOver(e, key) {
    if (!e.dataTransfer.types.includes(DRAG_TYPE)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    this.dropTarget = key;
  }

  onDragLeave(key) {
    if (this.dropTarget === key) this.dropTarget = null;
  }

  async onDrop(e, folder) {
    this.dropTarget = null;
    let what;
    try {
      what = JSON.parse(e.dataTransfer.getData(DRAG_TYPE));
    } catch {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    if (what.href) {
      const bookmark = this.bookmarks.find((b) => b.href === what.href);
      if (bookmark) await this.moveBookmark(bookmark, folder);
    } else if (what.folder) {
      const to = cleanFolder((folder ? folder + '/' : '') + folderName(what.folder));
      if (to === what.folder) return;
      const err = moveFolderError(what.folder, to);
      if (err) return toast.create(err, 'error');
      await nomad.bookmarks.moveFolder(what.folder, to);
      toast.create(`Moved ${folderName(what.folder)} to ${folder ? folderName(folder) : 'Bookmarks'}`);
      this.load();
    }
  }

  async moveBookmark(bookmark, folder) {
    folder = cleanFolder(folder);
    if ((bookmark.folder || '') === folder) return;
    await nomad.bookmarks.add({ href: bookmark.href, folder });
    toast.create(`Moved to ${folder ? folderName(folder) : 'Bookmarks'}`);
    this.load();
  }

  openAll(folder) {
    for (const b of this.bookmarks.filter((b) => (b.folder || '') === folder)) window.open(b.href);
  }

  startRename() {
    this.renaming = true;
    this.renameError = '';
    this.updateComplete.then(() => {
      const input = this.shadowRoot.querySelector('.rename input');
      input?.focus();
      input?.select();
    });
  }

  cancelRename() {
    this.renaming = false;
    this.renameError = '';
  }

  async onSubmitRename(e) {
    e.preventDefault();
    const to = cleanFolder(e.target.path.value);
    const from = this.folder;
    if (to === from) return this.cancelRename();
    const err = moveFolderError(from, to);
    if (err) {
      this.renameError = err;
      return;
    }
    try {
      await nomad.bookmarks.moveFolder(from, to);
    } catch (err) {
      this.renameError = err?.message || String(err);
      return;
    }
    this.renaming = false;
    this.folder = to;
    window.history.replaceState({}, '', `/bookmarks?folder=${encodeURIComponent(to)}`);
    this.load();
  }

  async removeFolder(folder) {
    const name = folderName(folder);
    const up = parentFolder(folder);
    if (!confirm(`Remove the folder “${name}”? Its bookmarks move to ${up ? folderName(up) : 'Bookmarks'}.`)) return;
    await nomad.bookmarks.removeFolder(folder);
    toast.create(`Removed ${name}`);
    if (this.folder && (this.folder === folder || this.folder.startsWith(folder + '/'))) this.openFolder(up);
    this.load();
  }

  onNewFolder() {
    this.creating = true;
    this.updateComplete.then(() => this.shadowRoot.querySelector('.rename input')?.focus());
  }

  // A folder lives in its bookmarks' paths, so a new one opens empty, ready for them.
  onSubmitNewFolder(e) {
    e.preventDefault();
    const name = cleanFolder(e.target.name.value).replace(/\//g, '-');
    this.creating = false;
    if (name) this.openFolder((this.folder ? this.folder + '/' : '') + name);
  }

  async onToggleBookmarkPinned(e, bookmark) {
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }
    await nomad.bookmarks.add({ href: bookmark.href, pinned: !bookmark.pinned });
    this.load();
    emit(this, 'update-pins');
  }

  async onClickEdit(bookmark) {
    try {
      await EditBookmarkPopup.create(bookmark);
      this.load();
    } catch (e) {
      // ignore
    }
  }

  async onClickRemove(bookmark) {
    if (!confirm('Are you sure?')) return;
    await nomad.bookmarks.remove(bookmark.href);
    toast.create('Bookmark removed', '', 10e3);
    this.load();
  }
}

customElements.define('bookmarks-view', BookmarksView);
