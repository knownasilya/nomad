import { LitElement, html, css } from 'lit';
import * as bg from './bg-process-rpc';
import { spaceDot } from '../lib/space-mark.js';
import buttonsCSS from './buttons2.css';
import { SPACE_COLORS as COLORS, SPACE_NAME_MAX } from '../../../shared/space-records.mjs';

const COLOR_NAMES = {
  '#6c6cff': 'Blue',
  '#e85d4a': 'Red',
  '#e8a025': 'Orange',
  '#3ab36e': 'Green',
  '#2b9fd4': 'Sky blue',
  '#9b59b6': 'Purple',
  '#e91e8c': 'Pink',
  '#607d8b': 'Gray',
};

class SpacesMenu extends LitElement {
  static get properties() {
    return {
      spaces: { type: Array },
      activeSpace: { type: Object },
      isCreating: { type: Boolean },
      newName: { type: String },
      newColor: { type: String },
      persona: { type: Object }, // { personas, defaultId, personaId, resolvedId } for the active Space
      pickingPersona: { type: Boolean },
      // The Space being edited: { id, name, color, personal, shared, confirming, busy, error }
      editing: { type: Object },
    };
  }

  constructor() {
    super();
    this.reset();
  }

  reset() {
    this.spaces = [];
    this.activeSpace = null;
    this.isCreating = false;
    this.newName = '';
    this.newColor = COLORS[0];
    this.persona = null;
    this.pickingPersona = false;
    this.editing = null;
  }

  async init() {
    this.spaces = await bg.spaces.list();
    this.activeSpace = await bg.spaces.getActive();
    this.persona = this.activeSpace ? await bg.spaces.getPersonas(this.activeSpace.id).catch(() => null) : null;
  }

  render() {
    if (this.editing) return this.renderEdit();
    return html`
      <link rel="stylesheet" href="nomad://assets/font-awesome.css" />
      <div class="wrapper">
        <div class="header">Spaces</div>
        <div class="spaces-list">
          ${(this.spaces || []).map(
            (s) => html`
              <div
                class="space-item ${s.id === this.activeSpace?.id ? 'active' : ''}"
                @click=${() => this.onSwitch(s.id)}
              >
                ${spaceDot(s)}
                <span class="name">${s.name}</span>
                ${s.id === this.activeSpace?.id ? html`<span class="fa fa-check"></span>` : ''}
                <button
                  class="edit-btn"
                  title="Edit ${s.name}"
                  aria-label="Edit ${s.name}"
                  @click=${(e) => this.onStartEdit(e, s)}
                >
                  <span class="fa fa-pen"></span>
                </button>
              </div>
            `
          )}
        </div>
        <div class="divider"></div>
        ${this.renderPersona()}
        ${this.isCreating
          ? this.renderForm()
          : html`
              <div class="new-btn" @click=${this.onStartCreate}>
                <span class="fa fa-plus"></span> New space
              </div>
              <div class="new-btn" @click=${this.onImportArc}>
                <span class="fa fa-file-import"></span> Import from Arc…
              </div>
            `}
      </div>
    `;
  }

  // Persona for this Space (ADR-0031 §11): the one the Space uses, and a short list to switch.
  renderPersona() {
    const st = this.persona;
    if (!st) return '';
    const byId = (id) => st.personas.find((p) => p.id === id) || null;
    const current = byId(st.resolvedId);
    const avatar = (p) =>
      p?.thumbUrl
        ? html`<img class="avatar" src=${p.thumbUrl} alt="" />`
        : html`<span class="avatar initial">${p ? (p.title || p.label).slice(0, 1).toUpperCase() : html`<span class="fa fa-user"></span>`}</span>`;
    if (!this.pickingPersona) {
      return html`
        <div class="persona-row" @click=${() => (this.pickingPersona = true)} title="Persona for this Space">
          ${avatar(current)}
          <span class="persona-text">
            <span class="persona-label">Persona for this Space</span>
            <span class="persona-name">${current ? current.label : 'None yet'}${current && !st.personaId ? ' (default)' : ''}</span>
          </span>
          <span class="fa fa-angle-right"></span>
        </div>
        <div class="divider"></div>
      `;
    }
    const def = byId(st.defaultId);
    return html`
      <div class="header">Persona for this Space</div>
      <div class="spaces-list">
        ${st.personas.length
          ? html`
              <div class="space-item ${!st.personaId ? 'active' : ''}" @click=${() => this.onSetPersona(null)}>
                <span class="name">Use the default${def ? ` (${def.label})` : ''}</span>
                ${!st.personaId ? html`<span class="fa fa-check"></span>` : ''}
              </div>
              ${st.personas.map(
                (p) => html`
                  <div class="space-item ${st.personaId === p.id ? 'active' : ''}" @click=${() => this.onSetPersona(p.id)}>
                    ${avatar(p)}
                    <span class="name">${p.label}</span>
                    ${st.personaId === p.id ? html`<span class="fa fa-check"></span>` : ''}
                  </div>
                `
              )}
            `
          : html`<div class="space-item muted">You have no Personas yet</div>`}
      </div>
      <div class="new-btn" @click=${this.onManagePersonas}><span class="fa fa-id-badge"></span> Manage Personas…</div>
      <div class="divider"></div>
    `;
  }

  async onSetPersona(id) {
    await bg.spaces.setPersona(this.activeSpace.id, id);
    bg.shellMenus.close();
  }

  // Arc's Spaces come in on My Library → Import (shared/arc-import.mjs).
  onImportArc() {
    bg.shellMenus.createTab('nomad://library/import');
    bg.shellMenus.close();
  }

  onManagePersonas() {
    bg.shellMenus.createTab('nomad://library/personas');
    bg.shellMenus.close();
  }

  renderForm() {
    return html`
      <div class="create-form">
        <input
          class="name-input"
          type="text"
          placeholder="Space name"
          maxlength=${SPACE_NAME_MAX}
          .value=${this.newName}
          @input=${(e) => {
            this.newName = e.target.value;
          }}
          @keydown=${this.onKeydown}
        />
        <div class="color-row">
          ${COLORS.map(
            (c) => html`
              <button
                class="swatch ${c === this.newColor ? 'selected' : ''}"
                style="background:${c}"
                title=${COLOR_NAMES[c]}
                aria-label=${COLOR_NAMES[c]}
                aria-pressed=${c === this.newColor ? 'true' : 'false'}
                @click=${() => {
                  this.newColor = c;
                }}
              ></button>
            `
          )}
        </div>
        <div class="form-btns">
          <button class="cancel" @click=${this.onCancel}>Cancel</button>
          <button class="create" ?disabled=${!this.newName.trim()} @click=${this.onCreate}>
            Create
          </button>
        </div>
      </div>
    `;
  }

  // Rename, recolor, and delete (or leave, for a Space shared with other people) one Space.
  renderEdit() {
    const ed = this.editing;
    const what = ed.shared ? 'Leave' : 'Delete';
    return html`
      <link rel="stylesheet" href="nomad://assets/font-awesome.css" />
      <div class="wrapper">
        <div class="header edit-header">
          <button class="back-btn" title="Back to Spaces" aria-label="Back to Spaces" @click=${this.onCancelEdit}>
            <span class="fa fa-angle-left"></span>
          </button>
          Edit space
        </div>
        ${ed.confirming
          ? html`
              <div class="create-form">
                <div class="confirm">
                  ${ed.shared
                    ? html`Leave <strong>${ed.name}</strong>? It goes from all your devices. The others keep it, and
                        you need a new invite to come back.`
                    : html`Delete <strong>${ed.name}</strong>? Its tabs close and it goes from all your devices.
                        This can’t be undone.`}
                </div>
                ${ed.error ? html`<div class="error">${ed.error}</div>` : ''}
                <div class="form-btns">
                  <button class="cancel" ?disabled=${ed.busy} @click=${() => this.setEdit({ confirming: false, error: '' })}>
                    Cancel
                  </button>
                  <button class="danger-btn" ?disabled=${ed.busy} @click=${this.onRemove}>
                    ${ed.busy ? `${what === 'Leave' ? 'Leaving' : 'Deleting'}…` : `${what} space`}
                  </button>
                </div>
              </div>
            `
          : html`
              <div class="create-form">
                <input
                  class="name-input"
                  type="text"
                  placeholder="Space name"
                  aria-label="Space name"
                  maxlength=${SPACE_NAME_MAX}
                  .value=${ed.name}
                  @input=${(e) => this.setEdit({ name: e.target.value, error: '' })}
                  @keydown=${this.onEditKeydown}
                />
                <div class="color-row">
                  ${COLORS.map(
                    (c) => html`
                      <button
                        class="swatch ${c === ed.color ? 'selected' : ''}"
                        style="background:${c}"
                        title=${COLOR_NAMES[c]}
                        aria-label=${COLOR_NAMES[c]}
                        aria-pressed=${c === ed.color ? 'true' : 'false'}
                        @click=${() => this.setEdit({ color: c, error: '' })}
                      ></button>
                    `
                  )}
                </div>
                ${ed.error ? html`<div class="error">${ed.error}</div>` : ''}
                <div class="form-btns">
                  <button class="cancel" @click=${this.onCancelEdit}>Cancel</button>
                  <button class="create" ?disabled=${!ed.name.trim() || ed.busy} @click=${this.onSaveEdit}>Save</button>
                </div>
              </div>
              ${ed.personal
                ? html`<div class="note">Your Personal Space can be renamed but not deleted.</div>`
                : html`
                    <div class="divider"></div>
                    <div class="danger-row" @click=${() => this.setEdit({ confirming: true, error: '' })}>
                      <span class="fa ${ed.shared ? 'fa-sign-out-alt' : 'fa-trash-alt'}"></span> ${what} space…
                    </div>
                  `}
            `}
      </div>
    `;
  }

  setEdit(changes) {
    this.editing = { ...this.editing, ...changes };
  }

  onStartEdit(e, s) {
    e.stopPropagation();
    this.isCreating = false;
    this.pickingPersona = false;
    this.editing = {
      id: s.id,
      name: s.name,
      color: s.color,
      personal: s.id === 1,
      shared: !!s.shared,
      confirming: false,
      busy: false,
      error: '',
    };
    this._focusEdit = true;
  }

  onCancelEdit() {
    this.editing = null;
  }

  async onSaveEdit() {
    const ed = this.editing;
    if (!ed.name.trim() || ed.busy) return;
    this.setEdit({ busy: true, error: '' });
    try {
      await bg.spaces.update(ed.id, { name: ed.name, color: ed.color });
      bg.shellMenus.close();
    } catch (err) {
      this.setEdit({ busy: false, error: errorText(err) });
    }
  }

  async onRemove() {
    const ed = this.editing;
    if (ed.busy) return;
    this.setEdit({ busy: true, error: '' });
    try {
      if (ed.shared) await bg.spaces.leave(ed.id);
      else await bg.spaces.remove(ed.id);
      bg.shellMenus.close();
    } catch (err) {
      this.setEdit({ busy: false, error: errorText(err) });
    }
  }

  onEditKeydown(e) {
    if (e.key === 'Enter') this.onSaveEdit();
    if (e.key === 'Escape') this.onCancelEdit();
  }

  updated() {
    var el = this.shadowRoot.querySelector('.wrapper');
    if (el) {
      bg.shellMenus.resizeSelf({
        width: el.clientWidth | 0,
        height: el.clientHeight | 0,
      });
    }
    if (this.isCreating) {
      this.shadowRoot.querySelector('.name-input')?.focus();
    }
    if (this.editing && this._focusEdit) {
      this._focusEdit = false;
      const input = this.shadowRoot.querySelector('.name-input');
      input?.focus();
      input?.select();
    }
  }

  async onSwitch(id) {
    bg.spaces.setActive(id);
    bg.shellMenus.close();
  }

  onStartCreate() {
    this.isCreating = true;
    this.newName = '';
    this.newColor = COLORS[0];
  }

  onCancel() {
    this.isCreating = false;
  }

  async onCreate() {
    const name = this.newName.trim();
    if (!name) return;
    await bg.spaces.create({ name, color: this.newColor });
    bg.shellMenus.close();
  }

  onKeydown(e) {
    if (e.key === 'Enter') this.onCreate();
    if (e.key === 'Escape') this.onCancel();
  }
}

SpacesMenu.styles = [
  buttonsCSS,
  css`
    :host {
      --spaces-danger: #d13b3b;
      --spaces-danger-bg: #d13b3b;
    }

    @media (prefers-color-scheme: dark) {
      :host {
        --spaces-danger: #ff7b72;
        --spaces-danger-bg: #c93a3a;
      }
    }

    .wrapper {
      width: 200px;
      background: var(--bg-color--background);
      border-radius: 4px;
    }

    .header {
      padding: 6px 10px;
      font-size: 10px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--text-color--light, #888);
      border-bottom: 1px solid var(--border-color--default);
    }

    .spaces-list {
      max-height: 240px;
      overflow-y: auto;
    }

    .space-item {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 7px 10px;
      cursor: default;
      font-size: 12px;
      color: inherit;
    }

    .space-item:hover {
      background: var(--bg-color--menu-item--hover);
    }

    .space-item.active {
      font-weight: 600;
    }

    .space-item .name {
      flex: 1;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .edit-btn,
    .back-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 20px;
      height: 20px;
      padding: 0;
      border: 0;
      border-radius: 3px;
      background: transparent;
      box-shadow: none;
      color: var(--text-color--menu-item-icon--light, #7a7a7a);
      font-size: 10px;
      cursor: default;
      outline: 0;
    }

    .edit-btn {
      margin: -2px -4px -2px 0;
      opacity: 0;
    }

    .space-item:hover .edit-btn,
    .edit-btn:focus-visible {
      opacity: 1;
    }

    .edit-btn:hover,
    .back-btn:hover {
      background: var(--bg-color--header-btn--hover);
      color: var(--text-color--menus-wrapper);
    }

    .edit-header {
      display: flex;
      align-items: center;
      gap: 4px;
      padding-left: 4px;
    }

    .back-btn {
      font-size: 13px;
    }

    .note,
    .confirm {
      font-size: 12px;
      line-height: 1.4;
    }

    .note {
      padding: 0 10px 8px;
      color: var(--text-color--menus-wrapper--light, #888);
      font-size: 11px;
    }

    .error {
      color: var(--spaces-danger);
      font-size: 11px;
      line-height: 1.35;
    }

    .danger-row {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 7px 10px;
      font-size: 12px;
      color: var(--spaces-danger);
      cursor: default;
    }

    .danger-row:hover {
      background: var(--bg-color--menu-item--hover);
    }

    .danger-btn {
      padding: 3px 10px;
      border-radius: 3px;
      border: 1px solid transparent;
      font-size: 11px;
      cursor: default;
      outline: 0;
      background: var(--spaces-danger-bg);
      color: #fff;
    }

    .danger-btn:disabled,
    .cancel:disabled {
      opacity: 0.5;
    }

    .dot {
      width: 10px;
      height: 10px;
      border-radius: 50%;
      flex: 0 0 10px;
    }

    .dot.home {
      width: 13px;
      height: 13px;
      flex-basis: 13px;
      margin: 0 -1.5px;
      border-radius: 0;
    }

    .persona-row {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 7px 10px;
      cursor: default;
      color: inherit;
    }

    .persona-row:hover {
      background: var(--bg-color--menu-item--hover);
    }

    .persona-text {
      display: flex;
      flex-direction: column;
      flex: 1;
      min-width: 0;
    }

    .persona-label {
      font-size: 10px;
      color: var(--text-color--light, #888);
    }

    .persona-name {
      overflow: hidden;
      font-size: 12px;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .avatar {
      flex: 0 0 18px;
      width: 18px;
      height: 18px;
      border-radius: 50%;
      object-fit: cover;
    }

    .avatar.initial {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      background: var(--color--blue, #5c5cff);
      color: #fff;
      font-size: 10px;
      font-weight: 600;
    }

    .space-item.muted {
      color: var(--text-color--light, #888);
    }

    .divider {
      height: 1px;
      background: var(--border-color--default);
      margin: 2px 0;
    }

    .new-btn {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 7px 10px;
      font-size: 12px;
      color: var(--text-color--link, #5c5cff);
      cursor: default;
    }

    .new-btn:hover {
      background: var(--bg-color--menu-item--hover);
    }

    .create-form {
      padding: 8px 10px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }

    .name-input {
      width: 100%;
      padding: 4px 7px;
      border: 1px solid var(--border-color--default);
      border-radius: 3px;
      font-size: 12px;
      background: transparent;
      color: inherit;
      outline: 0;
      box-sizing: border-box;
    }

    .color-row {
      display: flex;
      gap: 5px;
      flex-wrap: wrap;
    }

    .swatch {
      width: 18px;
      height: 18px;
      border-radius: 50%;
      border: 2px solid transparent;
      padding: 0;
      cursor: default;
      outline: 0;
    }

    .swatch.selected {
      border-color: var(--text-color--menus-wrapper);
    }

    .form-btns {
      display: flex;
      gap: 6px;
      justify-content: flex-end;
    }

    .cancel,
    .create {
      padding: 3px 10px;
      border-radius: 3px;
      border: 1px solid var(--border-color--default);
      font-size: 11px;
      cursor: default;
      outline: 0;
      background: transparent;
      color: inherit;
    }

    .create {
      background: var(--color--blue, #5c5cff);
      color: #fff;
      border-color: transparent;
    }

    .create:disabled {
      opacity: 0.5;
    }
  `,
];

// An RPC error's own words, without Electron's "Error invoking remote method" wrapper.
function errorText(err) {
  const msg = String(err?.message || err || 'Something went wrong');
  return msg.replace(/^Error invoking remote method '[^']*': (Error: )?/, '').replace(/^Error: /, '');
}

customElements.define('spaces-menu', SpacesMenu);
