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
// if there's none, or into whichever Space the user picks on its row (or a new one), and its pinned
// tabs are bookmarked there in their folders
// (shared/bookmark-folders.mjs). Arc's Favorites stay in Arc. Below that, saved passwords come in
// from Arc itself (macOS asks to let Nomad use Arc's keychain key) or from a passwords CSV
// (bg/passwords/arc.ts, ADR-0056 amendment); the page only ever sees counts.

const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;

export class ImportView extends LitElement {
  static get properties() {
    return {
      file: { type: String },
      preview: { type: Object },
      selected: { type: Object },
      pinTabs: { type: Boolean },
      into: { type: Object }, // { [arcId]: spaceId | 'new' }, only the rows the user changed
      ownFolder: { type: Boolean },
      state: { type: String }, // 'looking' | 'missing' | 'ready' | 'importing' | 'done'
      error: { type: String },
      results: { type: Array },
      pw: { type: Object }, // Arc's passwords: { state: 'looking'|'ready'|'importing', preview, error, result }
      csv: { type: Object }, // a passwords CSV: { file, preview, state, error, result, trashed }
      replace: { type: Boolean },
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
    this.pinTabs = false;
    this.into = {};
    this.ownFolder = true;
    this.state = 'looking';
    this.error = '';
    this.results = [];
    this.pw = { state: 'looking' };
    this.csv = {};
    this.replace = false;
    this.find();
    this.findPasswords();
  }

  async findPasswords() {
    try {
      const preview = await nomad.browserImport.previewArcPasswords();
      this.pw = { ...this.pw, state: 'ready', preview };
    } catch (err) {
      this.pw = { state: 'ready', preview: { supported: true, found: true }, error: err?.message || String(err) };
    }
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
      if (file !== this.loaded) this.into = {};
      this.loaded = file;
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
        name, or goes into the one you already have, or into any Space you pick. Its pinned tabs become
        bookmarks in that Space, in the same folders, and its saved passwords can come too. Arc’s Favorites and Today’s tabs stay
        in Arc. Importing again adds only what’s new.
      </div>
      ${this.state === 'looking' ? html`<div class="empty">Looking for Arc…</div>` : ''}
      ${this.state === 'missing' ? this.renderMissing() : ''}
      ${this.preview && this.state !== 'missing' ? this.renderPreview() : ''}
      ${this.renderPasswords()}
    `;
  }

  renderPasswords() {
    const p = this.pw.preview;
    if (this.pw.state === 'looking' || !p) return '';
    const status = p.status || this.csv.preview?.status || { ok: true };
    const busy = this.pw.state === 'importing' || this.csv.state === 'importing';
    const arcCard = p.supported && p.found;
    return html`
      <div class="group-head passwords-head"><span class="site">Passwords</span></div>
      ${!status.ok ? html`<div class="card"><div class="error">${status.reason}</div></div>` : ''}
      ${arcCard ? this.renderArcPasswords(p, busy || !status.ok) : ''}
      ${this.renderCsv(busy || !status.ok, arcCard)}
      <div class="options">
        <label class="check">
          <input type="checkbox" .checked=${this.replace} ?disabled=${busy}
            @change=${(e) => (this.replace = e.target.checked)} />
          Replace passwords Nomad already has for the same site and username
        </label>
      </div>
      <div class="hint">
        Passwords stay on this computer, encrypted with its keychain, like the ones Nomad saves itself.
        You’ll find them in <a href="nomad://library/passwords">My Library → Passwords</a>.
      </div>
    `;
  }

  renderArcPasswords(p, disabled) {
    const importing = this.pw.state === 'importing';
    return html`
      <div class="card source">
        <div class="row-head">
          <span class="badge"><span class="fas fa-fw fa-key" aria-hidden="true"></span></span>
          <div class="meta">
            <div class="title">Saved in Arc</div>
            <div class="summary">${p.logins ? passwordSummary(p) : 'Arc has no saved passwords'}</div>
          </div>
          <div class="actions">
            <button class="primary" ?disabled=${disabled || (!p.logins && !p.never)} @click=${this.onImportArcPasswords}>
              ${importing ? 'Importing…' : 'Import passwords'}
            </button>
          </div>
        </div>
        ${p.logins && !this.pw.result
          ? html`<div class="note">
              macOS asks to let Nomad use “Arc Safe Storage” from your keychain. Type your Mac’s password
              and choose Allow.
            </div>`
          : ''}
        ${this.pw.error ? html`<div class="error">${this.pw.error}</div>` : ''}
        ${this.pw.result ? this.renderPasswordResult(this.pw.result) : ''}
      </div>
    `;
  }

  renderCsv(disabled, arcCard) {
    const c = this.csv;
    const importing = c.state === 'importing';
    const name = c.file ? c.file.split(/[\\/]/).pop() : '';
    return html`
      <div class="card source">
        <div class="row-head">
          <span class="badge"><span class="fas fa-fw fa-file-csv" aria-hidden="true"></span></span>
          <div class="meta">
            <div class="title">${c.preview ? name : arcCard ? 'Or a passwords file' : 'A passwords file'}</div>
            <div class="summary ${c.preview ? '' : 'wrap'}" title=${c.file || ''}>
              ${c.preview
                ? c.preview.logins
                  ? passwordSummary(c.preview)
                  : 'No passwords Nomad can use in this file'
                : html`A <code>.csv</code> in Chrome’s format, which Arc, Chrome, Safari, Firefox and most
                    password managers export.`}
            </div>
          </div>
          <div class="actions">
            ${c.preview && !c.trashed
              ? html`<button class="primary" ?disabled=${disabled || !c.preview.logins} @click=${this.onImportCsv}>
                  ${importing ? 'Importing…' : 'Import passwords'}
                </button>`
              : ''}
            <button ?disabled=${disabled} @click=${this.onPickCsv}>
              ${c.preview ? 'Choose another file…' : 'Choose file…'}
            </button>
          </div>
        </div>
        ${c.error ? html`<div class="error">${c.error}</div>` : ''}
        ${c.result ? this.renderPasswordResult(c.result) : ''}
        ${c.result && !c.trashed
          ? html`<div class="note warn">
              <span class="fas fa-fw fa-exclamation-triangle" aria-hidden="true"></span>
              This file has your passwords in plain text. Once they’re in, move it to the Trash.
              <button class="small" @click=${this.onTrashCsv}>Move to Trash</button>
            </div>`
          : ''}
        ${c.trashed ? html`<div class="note">The file is in the Trash. Empty it to delete it for good.</div>` : ''}
      </div>
    `;
  }

  renderPasswordResult(r) {
    const failed = r.failed > 0;
    return html`
      <div class="result">
        <span class="badge ${failed ? 'bad' : 'good'}">
          <span class="fas fa-fw ${failed ? 'fa-exclamation' : 'fa-check'}" aria-hidden="true"></span>
        </span>
        <span>${resultLine(r)}</span>
      </div>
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
            <div class="group-head">
              <span class="site">Spaces</span>
              ${this.preview.targets?.length
                ? html`<select class="all-into" aria-label="Put every Arc Space into" title="Put every Arc Space into"
                    ?disabled=${busy} @change=${this.onAllInto}>
                    <option value="" selected>Put all into…</option>
                    <option value="default">Each its own Space</option>
                    <option value="new">New Spaces</option>
                    <optgroup label="One Space">
                      ${this.preview.targets.map((t) => html`<option value=${String(t.id)}>${t.name}</option>`)}
                    </optgroup>
                  </select>`
                : ''}
            </div>
            ${repeat(spaces, (s) => s.arcId, (s) => this.renderSpace(s, busy))}
            <div class="options">
              ${this.anyRenamed()
                ? html`<label class="check">
                    <input type="checkbox" .checked=${this.ownFolder} ?disabled=${busy}
                      @change=${(e) => (this.ownFolder = e.target.checked)} />
                    In a Space with another name, keep the Arc Space’s bookmarks in a folder named after it
                  </label>`
                : ''}
              <label class="check">
                <input type="checkbox" .checked=${this.pinTabs} ?disabled=${busy}
                  @change=${(e) => (this.pinTabs = e.target.checked)} />
                Also pin the pinned tabs that aren’t in a folder, as tiles at the top of the sidebar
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
          ${this.renderInto(s, busy)}
        </div>
      </label>
    `;
  }

  // Where the row's Arc Space goes: the Space with its name (or a new one) until the user picks.
  intoValue(s) {
    if (Object.prototype.hasOwnProperty.call(this.into, s.arcId)) return String(this.into[s.arcId]);
    return s.into ? String(s.into.id) : 'new';
  }

  // The Space a row goes into, or null for a new one.
  intoTarget(s) {
    const v = this.intoValue(s);
    return v === 'new' ? null : (this.preview.targets || []).find((t) => String(t.id) === v) || null;
  }

  // Whether a chosen Arc Space goes into a Space named something else.
  anyRenamed() {
    return this.preview.spaces.some((s) => {
      if (!this.selected.has(s.arcId)) return false;
      const t = this.intoTarget(s);
      return t && t.name.trim().toLowerCase() !== s.title.trim().toLowerCase();
    });
  }

  renderInto(s, busy) {
    const targets = this.preview.targets || [];
    const value = this.intoValue(s);
    const t = this.intoTarget(s);
    return html`
      <div class="into">
        <span class="into-label">Into</span>
        ${t ? html`<span class="dot small" style="background: ${t.color || 'var(--import-dot)'}" aria-hidden="true"></span>` : ''}
        <select aria-label="Where ${s.title} goes" title="Where ${s.title} goes" ?disabled=${busy}
          @change=${(e) => this.onInto(s.arcId, e.target.value)}>
          <option value="new" ?selected=${value === 'new'}>New Space “${s.newName || s.title}”</option>
          ${targets.length
            ? html`<optgroup label="Your Spaces">
                ${targets.map(
                  (x) => html`<option value=${String(x.id)} ?selected=${value === String(x.id)}>${x.name}</option>`
                )}
              </optgroup>`
            : ''}
        </select>
      </div>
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
                <div class="title">${r.title || r.name}</div>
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

  onInto(arcId, value) {
    this.into = { ...this.into, [arcId]: value };
  }

  onAllInto(e) {
    const value = e.target.value;
    e.target.value = '';
    if (!value) return;
    if (value === 'default') this.into = {};
    else this.into = Object.fromEntries(this.preview.spaces.map((s) => [s.arcId, value]));
  }

  async onImport() {
    this.state = 'importing';
    this.error = '';
    try {
      const { results } = await nomad.browserImport.importArc(this.file, {
        spaces: [...this.selected],
        pinTabs: this.pinTabs,
        into: this.into,
        ownFolder: this.ownFolder,
      });
      this.results = results;
      // A row sent to a new Space now names the one it made, so importing again doesn't make another.
      const into = { ...this.into };
      for (const r of results) if (r.created && into[r.arcId] === 'new') into[r.arcId] = r.spaceId;
      this.into = into;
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

  async onImportArcPasswords() {
    this.pw = { ...this.pw, state: 'importing', error: '', result: null };
    try {
      const result = await nomad.browserImport.importArcPasswords({ replace: this.replace });
      const preview = await nomad.browserImport.previewArcPasswords().catch(() => this.pw.preview);
      this.pw = { state: 'ready', preview, result };
      toast.create(result.failed ? `${plural(result.failed, 'password')} couldn’t be kept` : 'Imported Arc’s passwords', result.failed ? 'error' : '');
    } catch (err) {
      this.pw = { ...this.pw, state: 'ready', error: err?.message || String(err) };
    }
  }

  async onPickCsv() {
    try {
      const file = await nomad.browserImport.pickPasswordsCsv();
      if (!file) return;
      this.csv = { file, state: 'looking' };
      this.csv = { file, preview: await nomad.browserImport.previewPasswordsCsv(file) };
    } catch (err) {
      this.csv = { error: err?.message || String(err) };
    }
  }

  async onImportCsv() {
    const { file } = this.csv;
    this.csv = { ...this.csv, state: 'importing', error: '', result: null };
    try {
      const result = await nomad.browserImport.importPasswordsCsv(file, { replace: this.replace });
      const preview = await nomad.browserImport.previewPasswordsCsv(file).catch(() => this.csv.preview);
      this.csv = { file, preview, result };
      toast.create(result.failed ? `${plural(result.failed, 'password')} couldn’t be kept` : 'Imported the passwords', result.failed ? 'error' : '');
      // Arc's counts of what's already in Nomad change too.
      if (this.pw.preview?.found) this.findPasswords();
    } catch (err) {
      this.csv = { ...this.csv, state: '', error: err?.message || String(err) };
    }
  }

  async onTrashCsv() {
    try {
      await nomad.browserImport.trashPasswordsCsv(this.csv.file);
      this.csv = { ...this.csv, trashed: true };
    } catch (err) {
      this.csv = { ...this.csv, error: err?.message || String(err) };
    }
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
  const parts = [r.created ? `New Space “${r.name}”` : `Into ${r.name}`];
  if (r.pins) parts.push(plural(r.pins, 'page') + ' pinned');
  if (r.bookmarks) parts.push(plural(r.bookmarks, 'bookmark') + ' added');
  if (!r.pins && !r.bookmarks && !r.error) parts.push('nothing new');
  return parts.join(' · ');
}

// "235 passwords for 210 sites · 22 sites set to Never · 4 already in Nomad"
function passwordSummary(p) {
  const parts = [`${plural(p.logins, 'password')} for ${plural(p.sites, 'site')}`];
  if (p.never) parts.push(`${plural(p.never, 'site')} set to Never`);
  if (p.already) parts.push(`${p.already} already in Nomad`);
  if (p.skipped) parts.push(p.apps === p.skipped ? `${plural(p.apps, 'app login')} left out` : `${p.skipped} left out`);
  return parts.join(' · ');
}

function resultLine(r) {
  const parts = [];
  if (r.added) parts.push(`${plural(r.added, 'password')} added`);
  if (r.updated) parts.push(`${r.updated} replaced`);
  if (r.same) parts.push(`${r.same} already in Nomad`);
  if (r.kept) parts.push(`${r.kept} kept as Nomad had ${r.kept === 1 ? 'it' : 'them'}`);
  if (r.never) parts.push(`${plural(r.never, 'Never site')} added`);
  if (r.failed) parts.push(`${r.failed} couldn’t be kept`);
  if (!parts.length) parts.push('Nothing new');
  return parts.join(' · ');
}

customElements.define('import-view', ImportView);
