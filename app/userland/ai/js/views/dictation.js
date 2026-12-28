import { LitElement, html } from 'nomad://app-stdlib/vendor/lit-element/lit-element.js';
import viewCSS from '../../css/views/setup.css.js';
import * as toast from 'nomad://app-stdlib/js/com/toast.js';

// Setup's Dictation section: the language the AI Sidebar's microphone listens for, and the speech
// models downloaded for it (internal nomad.dictation, bg/dictation). The phone has its own
// (mobile/components/DictationSettings.tsx).
class AiDictationSettings extends LitElement {
  static get properties() {
    return { status: { type: Object }, pct: { type: Number } };
  }

  static get styles() {
    return viewCSS;
  }

  constructor() {
    super();
    this.status = null;
    this.pct = null;
    this.load();
    try {
      this.watcher = nomad.dictation.watch();
      this.watcher.addEventListener('changed', () => this.load());
      this.watcher.addEventListener('download', (e) => {
        this.pct = e.total > 0 ? Math.min(99, Math.floor((e.received / e.total) * 100)) : null;
      });
    } catch {}
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.watcher?.close?.();
  }

  async load() {
    try {
      this.status = await nomad.dictation.status();
    } catch {
      this.status = null;
    }
    if (!this.status?.downloading) this.pct = null;
  }

  render() {
    const s = this.status;
    if (!s) return html``;
    const autoName = s.languages.find((l) => l.code === s.auto)?.name || s.auto;
    return html`
      <link rel="stylesheet" href="nomad://assets/font-awesome.css" />
      <div class="form-group"><div class="section">
        <label for="dictation-language">Dictation</label>
        <p class="description">
          The microphone in the AI sidebar types what you say. It's recognized on this computer by
          <a href="https://github.com/dkaraush/tinyasr" target="_blank">TinyASR</a>, so your voice
          never leaves it. The speech files are downloaded the first time you use a language.
        </p>
        <select id="dictation-language" @change=${this.onLanguage}>
          <option value="" ?selected=${!s.picked}>Same as this computer (${autoName})</option>
          ${s.languages.map(
            (l) => html`<option value=${l.code} ?selected=${s.picked === l.code}>${l.name}</option>`
          )}
        </select>
        ${s.downloading
          ? html`<p class="description">
              <span class="fas fa-circle-notch fa-spin"></span>
              Downloading the speech model${this.pct != null ? `, ${this.pct}%` : ''}…
              <button class="btn" @click=${() => nomad.dictation.stopDownload()}>Stop</button>
            </p>`
          : s.ready
            ? html`<p class="description">${s.languageName} is ready.</p>`
            : html`<p class="description">
                ${s.languageName} needs ${mb(s.needBytes)}.
                <button class="btn" @click=${this.onDownload}>Download now</button>
              </p>`}
        ${s.packs.length
          ? html`<label style="margin-top: 14px">Speech models on this computer</label>
              ${s.packs.map(
                (p) => html`<div class="dictation-pack">
                  <span>${p.names.join(', ')} <span class="size">${mb(p.bytes)}</span></span>
                  <button
                    class="btn"
                    title="Remove the ${p.names.join(', ')} speech model"
                    @click=${() => this.onRemove(p)}
                  >
                    Remove
                  </button>
                </div>`
              )}`
          : ''}
      </div></div>
    `;
  }

  async onLanguage(e) {
    await nomad.dictation.setLanguage(e.currentTarget.value);
    await this.load();
  }

  async onDownload() {
    this.status = { ...this.status, downloading: { received: 0, total: this.status.needBytes } };
    this.pct = 0;
    try {
      await nomad.dictation.prepare();
      toast.create('Dictation is ready');
    } catch (err) {
      if (!/stopped/i.test(String(err?.message))) toast.create(`Couldn’t download: ${clean(err)}`, 'error');
    }
    await this.load();
  }

  async onRemove(p) {
    await nomad.dictation.removePack(p.id);
    toast.create(`Removed the ${p.names.join(', ')} speech model`);
    await this.load();
  }
}

const mb = (bytes) => `${Math.max(1, Math.round(bytes / 1e6))} MB`;
const clean = (e) => String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

customElements.define('ai-dictation-settings', AiDictationSettings);
