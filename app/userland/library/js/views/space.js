import {
  LitElement,
  html,
  css,
} from 'nomad://app-stdlib/vendor/lit-element/lit-element.js';
import * as toast from 'nomad://app-stdlib/js/com/toast.js';

// This Space (#295): the one place for how the Space the tab is in is set up. Its name and color,
// its Persona, how browsing works here (search engine, new tab page, zoom), its home page, and who
// it is shared with, with links to the rest of My Library that belongs to the Space, and which Linux
// machine its terminal and AI use (ADR-0050 amendment 7, `linux_machine_space`). Every setting
// here is the Space's own (nomad.browser.getSetting/setSetting answer for the caller's Space);
// computer-wide settings stay in nomad://settings.

// A copy of SPACE_COLORS in shared/space-records.mjs (this page isn't bundled, so it can't import
// it); tests/unit/library-space-page.test.js keeps them equal.
export const SPACE_COLORS = ['#6c6cff', '#e85d4a', '#e8a025', '#3ab36e', '#2b9fd4', '#9b59b6', '#e91e8c', '#607d8b'];

const ZOOMS = [
  [-3, '50%'], [-2, '67%'], [-1, '80%'], [0, '100%'], [1, '120%'], [2, '144%'], [3, '172%'],
];

export class SpaceView extends LitElement {
  static get properties() {
    return {
      space: { type: Object },
      settings: { type: Object },
      name: { type: String },
      color: { type: String },
      saving: { type: Boolean },
      linux: { type: Object },
    };
  }

  static get styles() {
    return cssStr;
  }

  constructor() {
    super();
    this.space = undefined; // undefined = loading
    this.settings = {};
    this.name = '';
    this.color = '';
    this.saving = false;
    this.load();
  }

  async load() {
    try {
      const [space, settings, linux] = await Promise.all([
        nomad.browser.getCurrentSpace(),
        nomad.browser.getSettings(),
        // The Linux machines, while they are on (Settings → Experimental).
        nomad.machines ? nomad.machines.status().catch(() => null) : null,
      ]);
      this.linux = linux && linux.enabled ? linux : null;
      this.space = space;
      this.settings = settings || {};
      this.name = space?.name || '';
      this.color = space?.color || SPACE_COLORS[0];
    } catch (err) {
      this.space = null;
    }
  }

  render() {
    if (typeof this.space === 'undefined') return html`<div class="empty">Loading…</div>`;
    if (!this.space) return html`<div class="empty">Couldn’t read this Space.</div>`;
    const sp = this.space;
    return html`
      <link rel="stylesheet" href="nomad://app-stdlib/css/fontawesome.css" />
      <div class="intro">
        How <strong>${sp.name}</strong> is set up. These settings belong to this Space: another Space
        has its own. Settings for the whole computer are in <a href="nomad://settings/">Settings</a>.
      </div>

      <section class="card">
        <h2><span class="dot" style="background:${this.color}"></span> Name and color</h2>
        <div class="row">
          <input
            class="name"
            .value=${this.name}
            aria-label="Space name"
            maxlength="60"
            @input=${(e) => (this.name = e.currentTarget.value)}
            @keydown=${(e) => e.key === 'Enter' && this.onSaveName()}
          />
          <div class="swatches" role="radiogroup" aria-label="Space color">
            ${SPACE_COLORS.map(
              (c) => html`<button
                class="swatch ${c === this.color ? 'on' : ''}"
                style="background:${c}"
                role="radio"
                aria-checked=${c === this.color ? 'true' : 'false'}
                title="Color ${c}"
                aria-label="Color ${c}"
                @click=${() => (this.color = c)}
              ></button>`
            )}
          </div>
          <button
            class="btn primary"
            ?disabled=${this.saving || (this.name.trim() === sp.name && this.color === sp.color) || !this.name.trim()}
            @click=${this.onSaveName}
          >
            Save
          </button>
        </div>
        ${sp.personal ? html`<p class="hint">Your Personal Space is always here. It can be renamed but not deleted.</p>` : ''}
      </section>

      <section class="card">
        <h2><span class="fas fa-fw fa-id-badge"></span> Persona</h2>
        <p class="hint">Who you are when you sign in to sites in this Space.</p>
        ${sp.personas.length
          ? html`<select aria-label="Persona for this Space" @change=${this.onPersona}>
              <option value="" ?selected=${!sp.personaId}>
                Your default${defaultLabel(sp)}
              </option>
              ${sp.personas.map(
                (p) => html`<option value=${p.id} ?selected=${p.id === sp.personaId}>${p.label || p.title || 'Persona'}</option>`
              )}
            </select>
            <a class="more" href="/personas">Manage Personas</a>`
          : html`<p class="hint">You have no Personas yet. <a href="/personas">Make one</a>.</p>`}
      </section>

      <section class="card">
        <h2><span class="fas fa-fw fa-globe"></span> Browsing here</h2>
        <label class="field">
          <span>Search engine</span>
          <select @change=${this.onEngine}>
            ${(this.settings.search_engines || []).map(
              (e, i) => html`<option value=${i} ?selected=${e === defaultEngine(this.settings.search_engines)}>${e.name}</option>`
            )}
          </select>
        </label>
        <label class="field">
          <span>New tab page</span>
          <input
            .value=${this.settings.new_tab || 'nomad://desktop/'}
            @change=${(e) => this.set('new_tab', e.currentTarget.value.trim() || 'nomad://desktop/')}
          />
        </label>
        <label class="field">
          <span>Page zoom</span>
          <select @change=${(e) => this.set('default_zoom', +e.currentTarget.value)}>
            ${ZOOMS.map(([v, label]) => html`<option value=${v} ?selected=${v === Number(this.settings.default_zoom || 0)}>${label}</option>`)}
          </select>
        </label>
        <label class="check">
          <input
            type="checkbox"
            .checked=${this.settings.new_tabs_in_foreground == 1}
            @change=${(e) => this.set('new_tabs_in_foreground', e.currentTarget.checked ? 1 : 0)}
          />
          Switch to a link’s new tab when it opens
        </label>
        <a class="more" href="nomad://settings/">More in Settings</a>
      </section>

      ${this.renderLinux()}

      <section class="card">
        <h2><span class="fas fa-fw fa-home"></span> Home page</h2>
        <p class="hint">
          The new tab page’s dashboard: what needs you, your Jobs, calendar, notes and pinned cards.
          ${sp.shared ? 'Everyone in this Space sees the same one.' : ''}
        </p>
        <div class="row">
          <button class="btn" @click=${() => nomad.browser.openUrl('nomad://desktop/', { setActive: true })}>Open it</button>
          <button class="btn" ?disabled=${sp.shared && sp.role === 'viewer'} @click=${this.onResetHome}>Reset the layout</button>
        </div>
      </section>

      <section class="card">
        <h2><span class="fas fa-fw fa-user-friends"></span> Sharing</h2>
        <p class="hint">
          ${sp.personal
            ? 'Your Personal Space is only yours. To share things, make a Space for them and share that.'
            : sp.shared
              ? `Shared with other people. You ${sp.role === 'viewer' ? 'can view it' : sp.role === 'owner' ? 'own it' : 'can edit it'}.`
              : 'Only you. Share it to give your household or team the same drives, bookmarks, notes and home page.'}
        </p>
        ${sp.personal ? '' : html`<a class="more" href="/sharing">${sp.shared ? 'People and permissions' : 'Share this Space'}</a>`}
      </section>

      <section class="card">
        <h2><span class="fas fa-fw fa-folder-open"></span> In this Space</h2>
        <div class="links">
          <a href="/drives"><span class="fas fa-fw fa-sitemap"></span> Hyperdrives</a>
          <a href="/bookmarks"><span class="far fa-fw fa-star"></span> Bookmarks</a>
          <a href="/names"><span class="fas fa-fw fa-tag"></span> Names</a>
          <a href="/listings"><span class="fas fa-fw fa-broadcast-tower"></span> Listings</a>
        </div>
      </section>
    `;
  }

  // Which Linux machine this Space's terminal and AI use when they name none.
  renderLinux() {
    const l = this.linux;
    if (!l || !Array.isArray(l.machines) || !l.machines.length) return '';
    const computer = l.machines.find((m) => m.isDefault) || l.machines[0];
    const picked = l.spaceDefaultId || '';
    return html`<section class="card">
      <h2><span class="fas fa-fw fa-terminal"></span> Linux machine</h2>
      <p class="hint">
        The machine the drive terminal’s <code>linux</code> and your AI use in this Space, unless they
        name another. Programs you install in it stay there.
      </p>
      ${l.machines.length > 1
        ? html`<select aria-label="Linux machine for this Space" @change=${this.onLinux}>
            <option value="" ?selected=${!picked}>This computer’s default (${computer.name})</option>
            ${l.machines.map(
              (m) => html`<option value=${m.id} ?selected=${m.id === picked}>${m.name}</option>`
            )}
          </select>`
        : html`<p class="hint">This computer has one machine, ${computer.name}. Make more to keep each Space’s programs apart.</p>`}
      <a class="more" href="nomad://settings/?view=experimental">Machines in Settings</a>
    </section>`;
  }

  // events
  // =

  async onLinux(e) {
    const id = e.currentTarget.value || '';
    await this.set('linux_machine_space', id);
    this.linux = { ...this.linux, spaceDefaultId: id || null };
  }

  async set(key, value) {
    this.settings = { ...this.settings, [key]: value };
    try {
      await nomad.browser.setSetting(key, value);
      toast.create('Saved', 'success', 1200);
    } catch (err) {
      toast.create(String(err?.message || err), 'error');
    }
  }

  onEngine(e) {
    const idx = +e.currentTarget.value;
    const list = (this.settings.search_engines || []).map((se, i) => ({ ...se, selected: i === idx }));
    this.set('search_engines', list);
  }

  async onSaveName() {
    const name = this.name.trim();
    if (!name) return;
    this.saving = true;
    try {
      await nomad.browser.updateCurrentSpace({ name, color: this.color });
      await this.load();
      toast.create('Saved', 'success', 1200);
    } catch (err) {
      toast.create(String(err?.message || err).replace(/^.*?Error: /, ''), 'error');
    }
    this.saving = false;
  }

  async onPersona(e) {
    try {
      await nomad.browser.updateCurrentSpace({ personaId: e.currentTarget.value || null });
      await this.load();
      toast.create('Saved', 'success', 1200);
    } catch (err) {
      toast.create(String(err?.message || err).replace(/^.*?Error: /, ''), 'error');
    }
  }

  async onResetHome() {
    if (!confirm('Put the home page back to its first layout? Pinned cards stay, and the layout it replaces is kept.')) return;
    try {
      await nomad.vault.resetHomeLayout();
      toast.create('Home page reset', 'success');
    } catch (err) {
      toast.create(String(err?.message || err).replace(/^.*?Error: /, ''), 'error');
    }
  }
}

function defaultEngine(list) {
  return (Array.isArray(list) && (list.find((se) => se.selected) || list[0])) || null;
}

function defaultLabel(sp) {
  const p = sp.personas.find((x) => x.id === sp.defaultPersonaId);
  return p ? ` (${p.label || p.title})` : '';
}

const cssStr = css`
  /* Fill the main area like the other pages: cards side by side on a wide window. */
  :host {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(420px, 1fr));
    gap: 14px;
    align-items: start;
    padding: 14px 0 40px;
  }

  a {
    color: var(--text-color--link, var(--blue));
  }

  .intro {
    grid-column: 1 / -1;
    margin: 0 2px 2px;
    font-size: 13px;
    line-height: 1.5;
    color: var(--text-color--light);
  }

  .intro strong {
    color: var(--text-color--default);
  }

  .card {
    margin: 0;
    padding: 14px 16px;
    border: 1px solid var(--border-color--light);
    border-radius: 8px;
    background: var(--bg-color--default);
  }

  h2 {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 0 0 10px;
    font-size: 14px;
    font-weight: 600;
    color: var(--text-color--default);
  }

  h2 .fas {
    color: var(--text-color--light);
  }

  .dot {
    display: inline-block;
    width: 12px;
    height: 12px;
    border-radius: 50%;
  }

  .hint {
    margin: 0 0 10px;
    font-size: 12.5px;
    line-height: 1.45;
    color: var(--text-color--light);
  }

  .row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px;
  }

  input,
  select {
    height: 30px;
    padding: 0 8px;
    border: 1px solid var(--border-color--default);
    border-radius: 6px;
    background: var(--bg-color--default);
    color: var(--text-color--default);
    font: inherit;
    font-size: 13px;
  }

  input.name {
    flex: 1;
    min-width: 160px;
  }

  .swatches {
    display: flex;
    gap: 6px;
  }

  .swatch {
    width: 22px;
    height: 22px;
    padding: 0;
    border: 2px solid transparent;
    border-radius: 50%;
    cursor: pointer;
  }

  .swatch.on {
    border-color: var(--text-color--default);
    box-shadow: 0 0 0 2px var(--bg-color--default) inset;
  }

  .field {
    display: grid;
    grid-template-columns: 140px 1fr;
    align-items: center;
    gap: 10px;
    margin-bottom: 8px;
    font-size: 13px;
    color: var(--text-color--default);
  }

  .check {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 4px 0 10px;
    font-size: 13px;
    color: var(--text-color--default);
  }

  .check input {
    height: auto;
  }

  .more {
    display: inline-block;
    margin-top: 4px;
    font-size: 12.5px;
  }

  select + .more {
    margin-left: 10px;
  }

  .links {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
    gap: 6px;
  }

  .links a {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 8px 10px;
    border: 1px solid var(--border-color--light);
    border-radius: 6px;
    color: var(--text-color--default);
    text-decoration: none;
    font-size: 13px;
  }

  .links a:hover {
    background: var(--bg-color--light);
  }

  .btn {
    height: 30px;
    padding: 0 14px;
    border: 1px solid var(--border-color--default);
    border-radius: 6px;
    background: var(--bg-color--default);
    color: var(--text-color--default);
    font-size: 13px;
    cursor: pointer;
  }

  .btn:hover:not([disabled]) {
    background: var(--bg-color--light);
  }

  .btn.primary {
    border-color: var(--blue, #2864dc);
    background: var(--blue, #2864dc);
    color: #fff;
  }

  .btn[disabled] {
    opacity: 0.5;
    cursor: default;
  }

  .empty {
    padding: 40px 0;
    color: var(--text-color--light);
    text-align: center;
  }
`;

customElements.define('space-view', SpaceView);
