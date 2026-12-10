import { LitElement, html } from 'lit';
import { until } from 'lit/directives/until.js';
import { keyed } from 'lit/directives/keyed.js';
import { unsafeHTML } from 'lit/directives/unsafe-html.js';
import { joinPath } from '../../lib/strings.js';
import { freshUrl } from '../../lib/auto-reload';
import MarkdownIt from '../../../vendor/markdown-it.js';
import css from '../../../css/com/file/file-display.css.js';

const md = MarkdownIt({
  html: false, // Enable HTML tags in source
  xhtmlOut: false, // Use '/' to close single tags (<br />)
  breaks: false, // Convert '\n' in paragraphs into <br>
  langPrefix: 'language-', // CSS language prefix for fenced blocks
  linkify: false, // Autoconvert URL-like text to links

  // Enable some language-neutral replacement + quotes beautification
  typographer: true,

  // Double + single quotes replacement pairs, when typographer enabled,
  // and smartquotes on. Set doubles to '«»' for Russian, '„“' for German.
  quotes: '“”‘’',

  // Highlighter function. Should return escaped HTML,
  // or '' if the source string is not changed
  highlight: undefined,
});

export class FileDisplay extends LitElement {
  static get properties() {
    return {
      driveUrl: { type: String, attribute: 'drive-url' },
      pathname: { type: String },
      info: { type: Object },
      renderMode: { type: String, attribute: 'render-mode' },
      // bumped when the file changed on the drive (Settings → auto-reload): read it again
      version: { type: Number },
    };
  }

  static get styles() {
    return css;
  }

  get url() {
    return joinPath(this.driveUrl, this.pathname);
  }

  constructor() {
    super();
    this.driveUrl = undefined;
    this.pathname = undefined;
    this.info = undefined;
    this.renderMode = undefined;
    this.version = 0;
    this._shown = undefined; // { url, view }: the last text shown, kept up while it's read again
  }

  // A media file's address, with a cache-buster once the file has been reloaded.
  get mediaUrl() {
    return freshUrl(this.url, this.version);
  }

  // rendering
  // =

  render() {
    if (this.info.stat.isDirectory()) {
      if (this.info.stat.mount && this.info.stat.mount.key) {
        return html`${until(this.renderAndRenderMount(), 'Loading...')}`;
      }
      return this.renderIcon('fas fa-folder');
    }
    if (this.pathname.endsWith('.view')) {
      return this.renderIcon('fas fa-layer-group');
    }
    if (/\.(png|jpe?g|gif)$/.test(this.pathname)) {
      return this.renderImage();
    }
    if (/\.(mp4|webm|mov)$/.test(this.pathname)) {
      return this.renderVideo();
    }
    if (/\.(mp3|ogg)$/.test(this.pathname)) {
      return this.renderAudio();
    }
    if (this.info.stat.size > 1000000) {
      return html`<div class="too-big">This file is too big to display</div>`;
    }
    // While a reload reads the file, keep the last text up rather than flash "Loading..."
    const shown =
      this._shown && this._shown.url === this.url ? this._shown.view : 'Loading...';
    return html`${until(this.readAndRenderFile(), shown)}`;
  }

  renderImage() {
    return html`<img src=${this.mediaUrl} />`;
  }

  renderVideo() {
    // keyed: a <video> only loads its <source> once, so a reload needs a new element
    return keyed(
      this.mediaUrl,
      html`<video controls><source src=${this.mediaUrl} /></video>`
    );
  }

  renderAudio() {
    return keyed(
      this.mediaUrl,
      html`<audio controls><source src=${this.mediaUrl} /></audio>`
    );
  }

  renderIcon(icon) {
    return html`
      <link rel="stylesheet" href="nomad://explorer/css/font-awesome.css" />
      <div class="icon">
        <span class="${icon}"></span>
        ${this.info.subicon
          ? html`<span class="subicon ${this.info.subicon}"></span>`
          : ''}
      </div>
    `;
  }

  async renderAndRenderMount() {
    return html`
      <link rel="stylesheet" href="nomad://explorer/css/font-awesome.css" />
      <div class="mount">
        <img
          src="asset:thumb:${this.info.mount.url}?cache_buster=${Date.now()}"
        />
        <div class="info">
          <div class="title">${this.info.mount.title || 'Untitled'}</div>
          <div class="description">${this.info.mount.description}</div>
        </div>
      </div>
    `;
  }

  async readAndRenderFile() {
    const url = this.url;
    const view = await this.readFileView();
    this._shown = { url, view };
    return view;
  }

  async readFileView() {
    try {
      var drive = nomad.fs.drive(this.driveUrl);
      var file = await drive.readFile(this.pathname, 'utf8');

      if (this.pathname.endsWith('.md') && this.renderMode !== 'raw') {
        file = md.render(file);
        return html`<div class="markdown">${unsafeHTML(file)}</div>`;
      }
      if (this.pathname.endsWith('.goto') && this.renderMode !== 'raw') {
        return html`
          <link
            rel="stylesheet"
            href="nomad://explorer/css/font-awesome.css"
          />
          <div class="goto">
            <div class="title">
              <span class="fas fa-external-link-alt"></span> ${this.info.stat
                .metadata.title || this.info.name}
            </div>
            <div class="description">${this.info.stat.metadata.href}</div>
          </div>
        `;
      }

      return html`<div class="text">${file}</div>`;
    } catch (e) {
      return e.toString();
    }
  }

  // events
  // =
}

customElements.define('file-display', FileDisplay);
