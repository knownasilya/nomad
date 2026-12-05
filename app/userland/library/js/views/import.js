import {
  LitElement,
  html,
} from 'nomad://app-stdlib/vendor/lit-element/lit-element.js';
import { repeat } from 'nomad://app-stdlib/vendor/lit-element/lit-html/directives/repeat.js';
import * as toast from 'nomad://app-stdlib/js/com/toast.js';
import modsCSS from '../../css/views/mods.css.js';
import importCSS from '../../css/views/import.css.js';

// My Library → Import: bring Arc's Spaces in (nomad.browserImport, bg/web-apis/bg/browser-import.ts;
// the mapping is shared/arc-import.mjs). Each Arc Space goes into a Nomad Space with its name, made
// if there's none; its Favorites and top-level pinned tabs are pinned there, and the tabs in its
// folders are bookmarked with their folder.

const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;

export class ImportView extends LitElement {
  static get properties() {
    return {
      file: { type: String },
      preview: { type: Object },
      selected: { type: Object },
      favorites: { type: Boolean },
      pinTabs: { type: Boolean },
      state: { type: String }, // 'looking' | 'missing' | 'ready' | 'importing' | 'done'
      error: { type: String },
      results: { type: Array },
    };
  }

  static get styles() {
    return [modsCSS, importCSS];
  }

  constructor() {
    super();
    this.file = null;
    this.preview = null;
    this.selected = new Set();
    this.favorites = true;
    this.pinTabs = true;
    this.state = 'looking';
    this.error = '';
    this.results = [];
    this.find();
  }

  async find() {
    try {
      const { path, found } = await nomad.browserImport.findArc();
      if (found) return this.load(path);
    } catch {}
    this.state = 'missing';
  }

  async load(file) {
    this.error = '';
    try {
      const preview = await nomad.browserImport.previewArc(file);
      this.file = file;
      this.preview = preview;
      this.selected = new Set(preview.spaces.map((s) => s.arcId));
      this.results = [];
      this.state = 'ready';
    } catch (err) {
      this.error = err?.message || String(err);
      if (!this.preview) this.state = 'missing';
    }
  }

  // rendering
  // =

  render() {
    return html`
      <link rel="stylesheet" href="nomad://app-stdlib/css/fontawesome.css" />
      <div class="intro">
        Bring your Arc browser’s Spaces into Nomad. Each Arc Space becomes a Nomad Space with the same
        name, or goes into the one you already have. Its Favorites and pinned tabs are pinned at the
        top of the sidebar, and the tabs in its folders are saved as bookmarks in that Space. Today’s
        tabs stay in Arc. Importing again adds only what’s new.
      </div>
      ${this.state === 'looking' ? html`<div class="empty">Looking for Arc…</div>` : ''}
      ${this.state === 'missing' ? this.renderMissing() : ''}
      ${this.preview && this.state !== 'missing' ? this.renderPreview() : ''}
    `;
  }

  renderMissing() {
    return html`
      <div class="card source">
        <div class="row-head">
          <span class="badge"><span class="fas fa-fw fa-file-import" aria-hidden="true"></span></span>
          <div class="meta">
            <div class="title">Nomad didn’t find Arc on this computer</div>
            <div class="summary">
              Choose Arc’s <code>StorableSidebar.json</code>. On a Mac it’s in
              <code>~/Library/Application Support/Arc/</code>.
            </div>
          </div>
          <div class="actions">
            <button class="primary" @click=${this.onPick}>Choose file…</button>
          </div>
        </div>
        ${this.error ? html`<div class="error">${this.error}</div>` : ''}
      </div>
    `;
  }

  renderPreview() {
    const spaces = this.preview.spaces;
    const busy = this.state === 'importing';
    const count = this.selected.size;
    return html`
      <div class="card source">
        <div class="row-head">
          <span class="badge"><span class="fas fa-fw fa-file-import" aria-hidden="true"></span></span>
          <div class="meta">
            <div class="title">Arc</div>
            <div class="summary path" title=${this.file}>${this.file}</div>
          </div>
          <div class="actions">
            <button @click=${this.onPick} ?disabled=${busy}>Choose another file…</button>
          </div>
        </div>
        ${this.error ? html`<div class="error">${this.error}</div>` : ''}
      </div>

      ${spaces.length === 0
        ? html`<div class="empty">This file has no Spaces in it.</div>`
        : html`
            <div class="group-head"><span class="site">Spaces</span></div>
            ${repeat(spaces, (s) => s.arcId, (s) => this.renderSpace(s, busy))}
            <div class="options">
              <label class="check">
                <input type="checkbox" .checked=${this.favorites} ?disabled=${busy}
                  @change=${(e) => (this.favorites = e.target.checked)} />
                Pin Arc’s Favorites in each Space
              </label>
              <label class="check">
                <input type="checkbox" .checked=${this.pinTabs} ?disabled=${busy}
                  @change=${(e) => (this.pinTabs = e.target.checked)} />
                Pin the pinned tabs that aren’t in a folder (otherwise they’re bookmarked)
              </label>
            </div>
            <div class="buttons">
              <button class="primary" ?disabled=${busy || !count} @click=${this.onImport}>
                ${busy ? 'Importing…' : count === 1 ? 'Import 1 Space' : `Import ${count} Spaces`}
              </button>
            </div>
          `}
      ${this.preview.skipped
        ? html`<div class="hint">
            ${plural(this.preview.skipped, 'pinned item')} can’t come across (easels, notes and
            arc:// pages).
          </div>`
        : ''}
      ${this.results.length ? this.renderResults() : ''}
    `;
  }

  renderSpace(s, busy) {
    const on = this.selected.has(s.arcId);
    const parts = [];
    if (s.favorites) parts.push(plural(s.favorites, 'Favorite'));
    if (s.pinned) parts.push(plural(s.pinned, 'pinned tab'));
    if (s.inFolders) parts.push(`${plural(s.inFolders, 'tab')} in ${plural(s.folders, 'folder')}`);
    if (!parts.length) parts.push('Nothing pinned');
    return html`
      <label class="card space ${on ? '' : 'off'}">
        <div class="row-head">
          <span class="switch">
            <input type="checkbox" .checked=${on} ?disabled=${busy}
              aria-label="Import ${s.title}"
              @change=${(e) => this.onToggle(s.arcId, e.target.checked)} />
            <span class="track"></span>
          </span>
          <span class="dot" style="background: ${s.color || 'var(--import-dot)'}" aria-hidden="true"></span>
          <div class="meta">
            <div class="title">${s.title}</div>
            <div class="summary">${parts.join(' · ')}</div>
          </div>
          <div class="into">
            ${s.into
              ? html`Into your <strong>${s.into.name}</strong> Space`
              : html`New Space`}
          </div>
        </div>
      </label>
    `;
  }

  renderResults() {
    return html`
      <div class="group-head"><span class="site">Imported</span></div>
      ${this.results.map(
        (r) => html`
          <div class="card">
            <div class="row-head">
              <span class="badge ${r.error ? 'bad' : 'good'}">
                <span class="fas fa-fw ${r.error ? 'fa-exclamation' : 'fa-check'}" aria-hidden="true"></span>
              </span>
              <div class="meta">
                <div class="title">${r.name}</div>
                <div class="summary">${resultSummary(r)}</div>
                ${r.error ? html`<div class="error">${r.error}</div>` : ''}
              </div>
              ${r.spaceId
                ? html`<div class="actions">
                    <button @click=${() => this.onOpen(r.spaceId)}>Open Space</button>
                  </div>`
                : ''}
            </div>
          </div>
        `
      )}
    `;
  }

  // events
  // =

  async onPick() {
    try {
      const file = await nomad.browserImport.pickArcFile();
      if (file) await this.load(file);
    } catch (err) {
      this.error = err?.message || String(err);
    }
  }

  onToggle(arcId, on) {
    const next = new Set(this.selected);
    if (on) next.add(arcId);
    else next.delete(arcId);
    this.selected = next;
  }

  async onImport() {
    this.state = 'importing';
    this.error = '';
    try {
      const { results } = await nomad.browserImport.importArc(this.file, {
        spaces: [...this.selected],
        favorites: this.favorites,
        pinTabs: this.pinTabs,
      });
      this.results = results;
      const failed = results.filter((r) => r.error).length;
      toast.create(
        failed ? `${plural(failed, 'Space')} couldn’t be imported` : `Imported ${plural(results.length, 'Space')}`,
        failed ? 'error' : ''
      );
      // The Spaces it made or used now have names to match.
      const preview = await nomad.browserImport.previewArc(this.file).catch(() => null);
      if (preview) this.preview = preview;
    } catch (err) {
      this.error = err?.message || String(err);
    }
    this.state = 'ready';
  }

  async onOpen(spaceId) {
    try {
      await nomad.vault.openSpace(spaceId);
    } catch (err) {
      toast.create(err?.message || String(err), 'error');
    }
  }
}

function resultSummary(r) {
  const parts = [r.created ? 'New Space' : 'Existing Space'];
  if (r.pins) parts.push(plural(r.pins, 'page') + ' pinned');
  if (r.bookmarks) parts.push(plural(r.bookmarks, 'bookmark') + ' added');
  if (!r.pins && !r.bookmarks && !r.error) parts.push('nothing new');
  return parts.join(' · ');
}

customElements.define('import-view', ImportView);
