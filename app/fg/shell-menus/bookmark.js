import { LitElement, html, css } from 'lit';
import * as bg from './bg-process-rpc';
import commonCSS from './common.css';
import inputsCSS from './inputs.css';
import buttonsCSS from './buttons.css';

class BookmarkMenu extends LitElement {
  static get properties() {
    return {
      href: { type: String },
      title: { type: String },
      pinned: { type: Boolean },
      folder: { type: String },
      folders: { type: Array },
    };
  }

  constructor() {
    super();
    this.reset();
  }

  reset() {
    this.bookmark = null;
    this.href = '';
    this.title = '';
    this.pinned = false;
    this.folder = '';
    this.folders = [];
    this.existingBookmark = undefined;
  }

  async init(params) {
    // The window's Space's bookmarks and folders (filesystem/bookmarks.js).
    bg.bookmarks
      .folders()
      .then((list) => (this.folders = list || []))
      .catch(() => {});
    this.existingBookmark = await bg.bookmarks.get(params.url);
    if (this.existingBookmark) {
      this.href = this.existingBookmark.href || params.url;
      this.title = this.existingBookmark.title || params.metadata.title || '';
      this.pinned = this.existingBookmark.pinned;
      this.folder = this.existingBookmark.folder || '';
    } else {
      this.href = params.url;
      this.title = params.metadata && params.metadata.title ? params.metadata.title : '';
    }
    await this.requestUpdate();

    // focus and highlight input
    var input = this.shadowRoot.querySelector('input[type=text]');
    input.focus();
    input.setSelectionRange(0, input.value.length);
  }

  // rendering
  // =

  render() {
    return html`
      <link rel="stylesheet" href="nomad://assets/font-awesome.css" />
      <div class="wrapper">
        <form @submit=${this.onSaveBookmark}>
          <div class="input-group">
            <label for="title">Title</label>
            <input
              type="text"
              name="title"
              placeholder="Title"
              value="${this.title}"
              @keyup=${this.onChangeTitle}
            />
          </div>

          <div class="input-group">
            <label for="href">URL</label>
            <input
              type="text"
              name="href"
              placeholder="URL"
              value="${this.href}"
              @keyup=${this.onChangeHref}
            />
          </div>

          <div class="input-group">
            <label for="folder">Folder</label>
            <input
              type="text"
              id="folder"
              name="folder"
              list="bookmark-folders"
              placeholder="None"
              title="Pick a folder, or type a new one. Work/Docs puts it in Docs inside Work."
              .value=${this.folder}
              @input=${(e) => (this.folder = e.target.value)}
            />
            <datalist id="bookmark-folders">
              ${this.folders.map((f) => html`<option value=${f}></option>`)}
            </datalist>
          </div>

          <div class="input-group" style="margin: 5px 0">
            <label for="pinned-checkbox">
              <input
                id="pinned-checkbox"
                type="checkbox"
                name="pinned"
                value="1"
                ?checked=${this.pinned}
                @change=${this.onChangePinned}
              />
              Pin to start page
            </label>
          </div>

          <div class="buttons">
            <button type="button" class="btn remove" @click=${this.onClickCancel}>
              ${this.existingBookmark ? 'Delete' : 'Cancel'}
            </button>
            <button class="btn primary" type="submit">
              ${this.existingBookmark ? 'Save' : 'Done'}
            </button>
          </div>
        </form>
      </div>
    `;
  }

  // events
  // =

  async onSaveBookmark(e) {
    e.preventDefault();
    if (this.existingBookmark && this.href !== this.existingBookmark.href) {
      await bg.bookmarks.remove(this.existingBookmark.href);
    }
    await bg.bookmarks.add({
      href: this.href,
      title: this.title,
      pinned: this.pinned,
      folder: this.folder,
    });
    bg.views.refreshState('active');
    bg.shellMenus.close();
  }

  async onClickCancel(e) {
    e.preventDefault();
    if (this.existingBookmark) {
      await bg.bookmarks.remove(this.href);
      bg.views.refreshState('active');
    }
    bg.shellMenus.close();
  }

  onChangeHref(e) {
    this.href = e.target.value;
  }

  onChangeTitle(e) {
    this.title = e.target.value;
  }

  onChangePinned(e) {
    this.pinned = !this.pinned;
  }
}
BookmarkMenu.styles = [
  commonCSS,
  inputsCSS,
  buttonsCSS,
  css`
    .wrapper {
      box-sizing: border-box;
      padding: 15px 15px 0;
      height: 245px;
      overflow: hidden;
    }

    form {
      font-size: 13px;
      margin: 0;
    }

    .input-group {
      display: flex;
      flex-direction: column;
      margin-bottom: 10px;
    }

    .input-group label {
      display: block;
      font-size: 12px;
      margin-bottom: 2px;
    }

    .input-group input,
    .input-group textarea {
      display: inline-block;
      font-size: 0.725rem;
    }

    .input-group textarea {
      height: 50px;
      padding-top: 5px;
      resize: none;
    }

    .input-group input[type='text'] {
      height: 28px;
      line-height: 28px;
    }

    .input-group input[type='checkbox'] {
      display: inline;
      width: auto;
      height: auto;
      margin: 0 5px;
      position: relative;
      top: 2px;
    }

    .buttons {
      display: flex;
      justify-content: flex-end;
      padding: 0;
      margin: 15px -20px 0;
    }

    .buttons button {
      height: 40px;
      flex: 1;
      text-align: center;
      border-radius: 0;
    }
  `,
];

customElements.define('bookmark-menu', BookmarkMenu);

class BookmarkEditMenu extends BookmarkMenu {}
customElements.define('bookmark-edit-menu', BookmarkEditMenu);
