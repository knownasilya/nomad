import { LitElement, html, css } from 'nomad://app-stdlib/vendor/lit-element/lit-element.js';
import * as toast from 'nomad://app-stdlib/js/com/toast.js';

// The switch for syncing passwords, passkeys and Secrets with the user's other computers, and what
// the sync is doing (bg/lib/sealed-sync.ts, ADR-0056 amendment). My Library's Passwords, Passkeys
// and Secrets pages each show it; it is one setting for all three.

export class SealedSyncSwitch extends LitElement {
  static get properties() {
    return {
      sync: { type: Object }, // { on, state, computers, at }
    };
  }

  static get styles() {
    return css`
      :host {
        display: block;
      }
      label {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        font-size: 13px;
        color: var(--text-color--default);
      }
      input[type='checkbox'] {
        height: auto;
        margin: 0;
      }
      .hint {
        margin: 4px 0 0 21px;
        font-size: 12px;
        color: var(--text-color--pretty-light);
      }
      a {
        color: var(--text-color--link);
      }
    `;
  }

  constructor() {
    super();
    this.sync = null;
    this.load();
    try {
      nomad.passwords.watch().addEventListener('changed', () => this.load());
    } catch {}
    // "checked 2 minutes ago" stays true while the page is open.
    this._tick = setInterval(() => this.requestUpdate(), 30_000);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    clearInterval(this._tick);
  }

  async load() {
    try {
      this.sync = await nomad.passwords.getSync();
    } catch {
      this.sync = null;
    }
  }

  render() {
    if (!this.sync || this.sync.state === 'no-keychain') return '';
    return html`
      <label>
        <input type="checkbox" .checked=${this.sync.on} @change=${this.onChange} />
        Sync passwords, passkeys and secrets with my other computers
      </label>
      <div class="hint">${hint(this.sync)}</div>
    `;
  }

  async onChange(e) {
    const box = e.currentTarget;
    const on = box.checked;
    try {
      this.sync = await nomad.passwords.setSync(on);
    } catch (err) {
      box.checked = !on;
      toast.create(String(err?.message || err).replace(/^.*?Error: /, ''), 'error');
    }
  }
}

// What the sync is doing, under its switch (SyncState in bg/lib/sealed-sync.ts).
export function hint(sync) {
  const devices = html`<a href="nomad://settings/?view=devices">Settings → Devices</a>`;
  switch (sync.state) {
    case 'off':
      return 'What you save here stays on this computer.';
    case 'on':
      return sync.computers
        ? `In step with ${sync.computers === 1 ? 'one of your other devices' : `${sync.computers} of your other devices`}${
            sync.at ? `, checked ${ago(sync.at)}` : ''
          }. Sealed with a key only your own devices hold. Phones keep passwords only.`
        : html`None of your other computers syncs these yet. Each one starts once it runs this
            version of Nomad. To add a computer, go to ${devices}.`;
    case 'waiting':
      return 'Waiting for one of your other computers to come online and hand this one the key.';
    case 'removed':
      return 'This computer was removed from your devices, so it no longer syncs. What it has stays here.';
    case 'no-vault':
      return html`This computer isn’t linked to any other yet. To link one, go to ${devices}.`;
    case 'not-ready':
      return 'This computer can’t write to your Vault yet. Keep your other computer online until it syncs.';
    case 'error':
      return `Sync stopped: ${sync.error || 'something went wrong'}. Nomad tries again on the next change.`;
    default:
      return 'Checking…';
  }
}

function ago(iso) {
  const min = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} minute${min === 1 ? '' : 's'} ago`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h} hour${h === 1 ? '' : 's'} ago`;
  return new Date(iso).toLocaleDateString();
}

customElements.define('sealed-sync-switch', SealedSyncSwitch);
