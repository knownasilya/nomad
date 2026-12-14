import { LitElement, html, css } from 'nomad://app-stdlib/vendor/lit-element/lit-element.js';
import { repeat } from 'nomad://app-stdlib/vendor/lit-element/lit-html/directives/repeat.js';
import * as toast from 'nomad://app-stdlib/js/com/toast.js';
import commonCSS from '../../css/views/common.css.js';
import { cleanError, timeAgo, highlight } from '../util.js';

// The user's packages (bg/ai/packages.ts, ADR-0058): modules the assistant saved, or the user wrote,
// to import again in its code (import { fn } from 'nomad:@me/<name>/<file>'). Vault records, so they
// sync to linked devices. The rules (names, sizes, what a file may contain) live in
// shared/ai-packages.mjs; bg checks that every file compiles on save.

const STARTER = `// What this file does, in a line: the assistant reads it.
import { nomad } from 'nomad:runtime'

export async function hello(params) {
  return 'Hello, ' + (params.name || 'you')
}
`;

class AiPackagesView extends LitElement {
  static get properties() {
    return {
      query: { type: String },
      packages: { type: Array },
      limits: { type: Object },
      editing: { type: Object },
      expanded: { type: String },
      fileShown: { type: Object },
    };
  }

  static get styles() {
    return [commonCSS, viewCSS];
  }

  constructor() {
    super();
    this.query = '';
    this.packages = undefined; // undefined = loading
    this.limits = { name: 48, description: 500, files: 20, source: 32000 };
    // { name, origName (null for a new package), description, file, origFile (null for a new file), code, error }
    this.editing = null;
    // the package whose files show; ?name= (My Library → Secrets links here) opens one
    this.expanded = new URLSearchParams(location.search).get('name') || '';
    this.fileShown = {}; // package -> the file shown
    this._timer = null;
    this._seq = 0;
  }

  connectedCallback() {
    super.connectedCallback();
    this.load();
    try {
      this._watch = nomad.vault.watchAppData();
      this._watch.addEventListener('changed', () => this.load());
    } catch {}
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    try {
      this._watch?.close?.();
    } catch {}
  }

  updated(changed) {
    if (changed.has('query') && changed.get('query') !== undefined) {
      clearTimeout(this._timer);
      this._timer = setTimeout(() => this.load(), 150);
    }
  }

  async load() {
    const seq = ++this._seq;
    try {
      const res = await nomad.vault.listPackages({ query: this.query || '' });
      if (seq !== this._seq) return;
      this.packages = res.packages || [];
      this.limits = res.limits || this.limits;
    } catch (err) {
      if (seq !== this._seq) return;
      this.packages = [];
      toast.create(cleanError(err), 'error');
    }
  }

  // The header's New package button.
  startNew() {
    this.editing = { name: '', origName: null, description: '', file: 'index', origFile: null, code: STARTER, error: '' };
    this.focusEditor();
  }

  focusEditor() {
    this.updateComplete.then(() => {
      const form = this.shadowRoot.querySelector('form.editor');
      form?.scrollIntoView({ block: 'nearest' });
      form?.querySelector(this.editing?.origName ? 'textarea.code' : 'input[name="name"]')?.focus();
    });
  }

  render() {
    if (typeof this.packages === 'undefined') return html`<div class="notice">Loading…</div>`;
    const searching = !!(this.query || '').trim();
    const words = (this.query || '').trim().split(/\s+/).filter(Boolean);
    const isNew = this.editing && !this.editing.origName;
    return html`
      <link rel="stylesheet" href="nomad://app-stdlib/css/fontawesome.css" />
      <h2>Packages</h2>
      <div class="intro">
        Code the assistant keeps to use again. When it writes something worth keeping, it can save it
        here (it asks first), and later chats import it instead of writing it out again. Its code can
        only do what the chat that runs it can: every action still asks you the usual way. Pages that use
        AI never see your packages. They sync to your linked devices.
      </div>

      ${isNew ? this.renderEditor() : ''}
      ${this.packages.length === 0
        ? searching
          ? html`<div class="notice">
              <div class="notice-icon"><span class="fas fa-search"></span></div>
              <h3>No packages match “${this.query.trim()}”</h3>
            </div>`
          : isNew
          ? ''
          : html`<div class="notice">
              <div class="notice-icon"><span class="fas fa-cube"></span></div>
              <h3>No packages yet</h3>
              <p>Ask the assistant to keep code it wrote for you, or write one yourself.</p>
              <div class="buttons center">
                <button class="primary" @click=${() => this.startNew()}>
                  <span class="fas fa-plus"></span> New package
                </button>
              </div>
            </div>`
        : html`
            <div class="toolbar">
              <span>
                ${this.packages.length} ${this.packages.length === 1 ? 'package' : 'packages'}${searching ? ' found' : ''}
              </span>
            </div>
            ${repeat(this.packages, (p) => p.name, (p) => this.renderPackage(p, words))}
          `}
    `;
  }

  // The secrets its code names (ADR-0058 amendment). In a chat, each asks as usual; a Job may send
  // one through this package only once the user ticks the package on the secret, in My Library.
  renderSecrets(p) {
    const list = p.secrets || [];
    if (!list.length) return '';
    const state = (x) =>
      !x.saved
        ? html`<span class="secret-state warn">not saved on this computer</span>`
        : x.jobs === 'allowed'
        ? html`<span class="secret-state ok">Jobs may use it through this package</span>`
        : x.jobs === 'changed'
        ? html`<span class="secret-state warn">the code changed since you let Jobs use it</span>`
        : html`<span class="secret-state">asks in chats; Jobs only once you allow it</span>`;
    return html`
      <div class="secrets">
        <span class="secrets-label"><span class="fas fa-fw fa-key" aria-hidden="true"></span> Secrets</span>
        ${list.map(
          (x) => html`<span class="secret">
            <a
              href="nomad://library/secrets?name=${encodeURIComponent(x.name)}${x.saved ? '' : '&new=1'}"
              target="_blank"
              title=${x.saved ? `Open ${x.name} in My Library → Secrets` : `Add ${x.name} in My Library → Secrets`}
              ><code>${x.name}</code></a
            >
            ${state(x)}
          </span>`
        )}
      </div>
    `;
  }

  renderPackage(p, words) {
    const open = this.expanded === p.name;
    const editingHere = this.editing?.origName === p.name;
    const files = p.files || [];
    const shown = files.find((f) => f.file === this.fileShown[p.name]) || files[0];
    return html`
      <div class="card pkg ${open ? 'open' : ''}">
        <div class="row-head">
          <span class="pkg-icon fas fa-fw fa-cube"></span>
          <div class="meta clickable" @click=${() => (this.expanded = open ? '' : p.name)}>
            <div class="name-row">
              <span class="name">${highlight(p.name, words)}</span>
              ${p.by === 'ai' ? html`<span class="badge muted" title="The assistant saved it">By the assistant</span>` : ''}
            </div>
            <div class="description">${highlight(p.description, words)}</div>
            <div class="summary">
              ${files.length} ${files.length === 1 ? 'file' : 'files'} · Edited ${timeAgo(p.updatedAt)}${(p.secrets || []).length
                ? html` · Uses ${p.secrets.map((x) => x.name).join(', ')}`
                : ''}
              <span class="fas fa-fw ${open ? 'fa-chevron-up' : 'fa-chevron-down'}"></span>
            </div>
          </div>
          <div class="actions">
            <button class="icon" title="Add a file" aria-label=${`Add a file to ${p.name}`} @click=${() => this.onAddFile(p)}>
              <span class="fas fa-fw fa-plus"></span>
            </button>
            <button class="icon danger" title="Delete" aria-label=${`Delete ${p.name}`} @click=${() => this.onDelete(p)}>
              <span class="fas fa-fw fa-trash"></span>
            </button>
          </div>
        </div>
        ${editingHere ? this.renderEditor() : ''}
        ${open && shown && !editingHere
          ? html`
              <div class="files">
                <div class="file-tabs" role="tablist">
                  ${files.map(
                    (f) => html`<button
                      role="tab"
                      class="file-tab ${f.file === shown.file ? 'current' : ''}"
                      aria-selected=${f.file === shown.file ? 'true' : 'false'}
                      @click=${() => (this.fileShown = { ...this.fileShown, [p.name]: f.file })}
                    >
                      ${f.file}.js
                    </button>`
                  )}
                </div>
                <div class="file-head">
                  <code class="spec">import { ${shown.importNames || '…'} } from '${shown.specifier}'</code>
                  <span class="file-actions">
                    <button class="icon" title="Edit this file" aria-label=${`Edit ${shown.file}.js`} @click=${() => this.onEdit(p, shown)}>
                      <span class="fas fa-fw fa-pen"></span>
                    </button>
                    ${files.length > 1
                      ? html`<button
                          class="icon danger"
                          title="Delete this file"
                          aria-label=${`Delete ${shown.file}.js`}
                          @click=${() => this.onDeleteFile(p, shown)}
                        >
                          <span class="fas fa-fw fa-trash"></span>
                        </button>`
                      : ''}
                  </span>
                </div>
                ${this.renderSecrets(p)}
                ${shown.error ? html`<div class="error">${shown.error}</div>` : ''}
                <pre class="code-view">${highlight(shown.source, words)}</pre>
              </div>
            `
          : ''}
      </div>
    `;
  }

  renderEditor() {
    const e = this.editing;
    const set = (field) => (ev) => (this.editing = { ...this.editing, [field]: ev.target.value, error: '' });
    const keys = (ev) => {
      if (ev.key === 'Escape') this.onCancel();
      if (ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey)) this.onSave(ev);
    };
    const title = !e.origName ? 'New package' : e.origFile ? `Edit ${e.origName}/${e.origFile}.js` : `New file in ${e.origName}`;
    return html`
      <form class="card editor editing" @submit=${this.onSave} @keydown=${keys}>
        <div class="editor-head">${title}</div>
        <div class="row2">
          <label>
            <span class="label">Package</span>
            <input
              name="name"
              maxlength=${this.limits.name}
              placeholder="blog-tools"
              spellcheck="false"
              autocomplete="off"
              .value=${e.name}
              @input=${set('name')}
            />
          </label>
          <label>
            <span class="label">File</span>
            <input
              name="file"
              placeholder="index"
              spellcheck="false"
              autocomplete="off"
              .value=${e.file}
              @input=${set('file')}
            />
          </label>
        </div>
        <span class="hint">
          Imported as <code>nomad:@me/${e.name.trim() || '<package>'}${e.file.trim() && e.file.trim() !== 'index' ? '/' + e.file.trim().replace(/\.m?js$/, '') : ''}</code>.
        </span>
        <label>
          <span class="label">What it’s for</span>
          <input
            name="description"
            maxlength=${this.limits.description}
            placeholder="Publishing and listing posts on my blog drive"
            .value=${e.description}
            @input=${set('description')}
          />
        </label>
        <label>
          <span class="label">Code</span>
          <textarea class="code" name="code" rows="16" spellcheck="false" .value=${e.code} @input=${set('code')}></textarea>
          <span class="hint">
            A module with named exports. It may <code>import { nomad } from 'nomad:runtime'</code> and other
            packages, and nothing else.
          </span>
        </label>
        ${e.error ? html`<div class="error">${e.error}</div>` : ''}
        <div class="buttons">
          <button type="submit" class="primary" ?disabled=${!e.name.trim() || !e.description.trim() || !e.code.trim()}>
            ${e.origName ? 'Save' : 'Add package'}
          </button>
          <button type="button" @click=${this.onCancel}>Cancel</button>
        </div>
      </form>
    `;
  }

  // events
  // =

  onEdit(p, f) {
    this.editing = { name: p.name, origName: p.name, description: p.description, file: f.file, origFile: f.file, code: f.source, error: '' };
    this.focusEditor();
  }

  onAddFile(p) {
    this.expanded = p.name;
    this.editing = { name: p.name, origName: p.name, description: p.description, file: '', origFile: null, code: STARTER, error: '' };
    this.updateComplete.then(() => this.shadowRoot.querySelector('form.editor input[name="file"]')?.focus());
  }

  onCancel() {
    this.editing = null;
  }

  async onSave(ev) {
    ev.preventDefault();
    const e = this.editing;
    if (!e) return;
    const file = e.file.trim() || 'index';
    try {
      const rec = await nomad.vault.savePackage({
        name: e.name,
        rename: e.origName && e.origName !== e.name.trim() ? e.origName : undefined,
        description: e.description,
        files: { [file]: e.code },
        // A renamed file takes the old one's place.
        remove: e.origFile && e.origFile !== file.replace(/\.m?js$/, '') ? [e.origFile] : undefined,
      });
      this.editing = null;
      this.expanded = rec.name;
      this.fileShown = { ...this.fileShown, [rec.name]: file.replace(/\.m?js$/, '') };
      await this.load();
      toast.create(e.origName ? `Saved ${rec.name}` : `Added ${rec.name}`, 'success');
    } catch (err) {
      this.editing = { ...e, error: cleanError(err) };
    }
  }

  async onDelete(p) {
    if (!confirm(`Delete the package ${p.name}? Code that imports it will stop working. This can’t be undone.`)) return;
    try {
      await nomad.vault.deletePackage({ name: p.name });
      if (this.editing?.origName === p.name) this.editing = null;
      this.packages = this.packages.filter((x) => x.name !== p.name);
      toast.create(`Deleted ${p.name}`);
    } catch (err) {
      toast.create(cleanError(err), 'error');
    }
  }

  async onDeleteFile(p, f) {
    if (!confirm(`Delete ${f.file}.js from ${p.name}? Code that imports it will stop working.`)) return;
    try {
      await nomad.vault.deletePackage({ name: p.name, file: f.file });
      await this.load();
      toast.create(`Deleted ${f.file}.js`);
    } catch (err) {
      toast.create(cleanError(err), 'error');
    }
  }
}

const viewCSS = css`
  .row-head {
    align-items: flex-start;
  }

  .pkg-icon {
    margin-top: 3px;
    color: var(--text-color--light);
  }

  .name {
    font-family: var(--code-font);
    font-size: 13px;
    font-weight: 600;
    overflow-wrap: anywhere;
  }

  .badge.muted {
    background: var(--bg-color--semi-light);
    color: var(--text-color--light);
  }

  .description {
    margin-top: 2px;
    line-height: 1.45;
    overflow-wrap: anywhere;
  }

  .meta .summary {
    margin-top: 4px;
  }

  .meta .summary .fas {
    font-size: 9px;
  }

  .files {
    margin: 10px 0 2px 28px;
  }

  .file-tabs {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    margin-bottom: 6px;
  }

  .file-tab {
    font-family: var(--code-font);
    font-size: 12px;
    padding: 3px 9px;
    border-radius: 5px;
  }

  .file-tab.current {
    background: var(--bg-color--selected);
    border-color: var(--bg-color--selected);
    color: #fff;
  }

  .file-head {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 6px;
  }

  .file-head .spec {
    flex: 1;
    font-size: 12px;
    color: var(--text-color--lightish);
    overflow-wrap: anywhere;
  }

  .file-actions {
    display: flex;
    gap: 2px;
  }

  .code-view {
    margin: 0;
    padding: 10px 12px;
    max-height: 420px;
    overflow: auto;
    border-radius: 6px;
    background: var(--bg-color--secondary);
    color: var(--text-color--default);
    font-family: var(--code-font);
    font-size: 12px;
    line-height: 1.5;
    white-space: pre;
  }

  .editor {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 14px;
    margin: 10px 0 16px;
  }

  .editor-head {
    font-weight: 600;
  }

  .editor label {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .editor .row2 {
    display: grid;
    grid-template-columns: minmax(0, 340px) minmax(0, 200px);
    gap: 10px;
  }

  .editor .label {
    font-size: 12px;
    font-weight: 600;
    color: var(--text-color--lightish);
  }

  .secrets {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 14px;
    padding: 8px 12px;
    border-bottom: 1px solid var(--border-color--light);
    font-size: 12px;
  }
  .secrets-label {
    color: var(--text-color--light);
  }
  .secret {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .secret code {
    font-size: 12px;
  }
  .secret-state {
    color: var(--text-color--light);
  }
  .secret-state.ok {
    color: var(--ai-ok, #15803d);
  }
  .secret-state.warn {
    color: var(--ai-warn, #b45309);
  }
  @media (prefers-color-scheme: dark) {
    .secret-state.ok {
      color: var(--ai-ok, #4ade80);
    }
    .secret-state.warn {
      color: var(--ai-warn, #fbbf24);
    }
  }
  .editor input[name='name'],
  .editor input[name='file'] {
    font-family: var(--code-font);
  }

  .editor textarea.code {
    min-height: 260px;
    font-family: var(--code-font);
    font-size: 12px;
    tab-size: 2;
  }

  .editor .hint {
    font-size: 11px;
    color: var(--text-color--pretty-light);
  }

  .buttons {
    align-items: center;
  }

  .buttons.center {
    justify-content: center;
  }

  .buttons .fas {
    margin-right: 3px;
  }
`;

customElements.define('ai-packages-view', AiPackagesView);
