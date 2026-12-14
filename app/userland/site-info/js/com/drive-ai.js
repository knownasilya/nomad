// Site info's AI tab (#299): which AI runtime and model this drive's own pages use when they call
// nomad.ai.chat(). It is the user's pick, kept on this computer (bg/ai/drive-ai.ts); "The AI
// page's choice" leaves the drive on nomad://ai/setup's runtime and model.

import { LitElement, html, css as litCss } from 'lit';
import * as toast from '../../../app-stdlib/js/com/toast.js';
import css from '../../css/com/drive-online.css.js';

class DriveAi extends LitElement {
  static get properties() {
    return {
      url: { type: String },
      pick: { type: Object },
      choices: { type: Object },
      busy: { type: Boolean },
    };
  }

  static get styles() {
    return [
      css,
      litCss`
        label.item {
          cursor: default;
        }
        select {
          max-width: 150px;
          padding: 3px 4px;
          border: 1px solid var(--border-color--default);
          border-radius: 4px;
          background: var(--bg-color--default);
          color: var(--text-color--default);
          font: inherit;
          font-size: 12px;
        }
      `,
    ];
  }

  constructor() {
    super();
    this.url = '';
    this.pick = undefined; // undefined: loading, null: the AI page's choice
    this.choices = undefined;
    this.busy = false;
  }

  updated(changed) {
    if (changed.has('url') && this.url) this.load();
    this.dispatchEvent(new CustomEvent('resized', { bubbles: true, composed: true }));
  }

  async load() {
    this.pick = await nomad.aiSites.driveAi(this.url).catch(() => null);
    this.choices = await nomad.aiSites.runtimes().catch(() => ({ active: '', model: '', runtimes: [] }));
  }

  get runtimes() {
    return this.choices?.runtimes || [];
  }

  render() {
    if (this.pick === undefined) return html`<div class="hint">Loading…</div>`;
    const runtimes = this.runtimes;
    const runtime = this.pick ? runtimes.find((r) => r.id === this.pick.runtime) : null;
    const models = runtime ? [...new Set([...(runtime.models || []), ...(this.pick?.model ? [this.pick.model] : [])])] : [];
    const active = runtimes.find((r) => r.id === this.choices?.active);
    return html`
      <link rel="stylesheet" href="nomad://assets/font-awesome.css" />
      <div class="heading">When this drive's pages use AI</div>
      <div class="hint">
        Pages on this drive can ask your AI for answers. Pick what runs them. The drive can't change
        this; it's kept on this computer.
      </div>
      <div class="list">
        <label class="item">
          <span class="fas fa-fw fa-microchip muted"></span>
          <div class="grow">
            <div>Runtime</div>
            <div class="hint">
              ${this.choices
                ? this.pick
                  ? runtime
                    ? runtime.available
                      ? ''
                      : `${runtime.name} isn't reachable now`
                    : 'That runtime is gone. Pick another.'
                  : `The AI page's choice${active ? `: ${active.name}${this.choices.model ? `, ${this.choices.model}` : ''}` : ''}`
                : 'Asking your runtimes…'}
            </div>
          </div>
          <select ?disabled=${this.busy || !this.choices} @change=${this.onRuntime} aria-label="Runtime">
            <option value="" ?selected=${!this.pick}>The AI page's choice</option>
            ${runtimes.map(
              (r) => html`<option value=${r.id} ?selected=${this.pick?.runtime === r.id}>${r.name}</option>`
            )}
            ${this.pick && !runtime ? html`<option value=${this.pick.runtime} selected>${this.pick.runtime}</option>` : ''}
          </select>
        </label>
        ${this.pick
          ? html`
              <label class="item">
                <span class="fas fa-fw fa-brain muted"></span>
                <div class="grow"><div>Model</div></div>
                <select ?disabled=${this.busy} @change=${this.onModel} aria-label="Model">
                  <option value="" ?selected=${!this.pick.model}>
                    ${runtime?.model ? `Its usual (${runtime.labels?.[runtime.model] || runtime.model})` : 'Its usual'}
                  </option>
                  ${models.map(
                    (m) => html`<option value=${m} ?selected=${this.pick.model === m}>${runtime?.labels?.[m] || m}</option>`
                  )}
                </select>
              </label>
            `
          : ''}
      </div>
    `;
  }

  async save(pick) {
    this.busy = true;
    try {
      this.pick = await nomad.aiSites.setDriveAi(this.url, pick);
      toast.create(this.pick ? 'This drive’s pages use your pick now' : 'This drive’s pages use the AI page’s choice');
    } catch (e) {
      toast.create(e.message || String(e), 'error');
    } finally {
      this.busy = false;
    }
  }

  onRuntime(e) {
    const id = e.currentTarget.value;
    this.save(id ? { runtime: id, model: '' } : null);
  }

  onModel(e) {
    this.save({ runtime: this.pick.runtime, model: e.currentTarget.value });
  }
}

customElements.define('drive-ai', DriveAi);
