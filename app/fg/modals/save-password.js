import { LitElement, html, css } from 'lit';
import * as bg from './bg-process-rpc';
import commonCSS from './common.css';
import buttonsCSS from './buttons2.css';

// Save a password (#303, ADR-0056): the user just signed in to a site, and bg/ui/passwords.ts asks
// whether to keep the password on this computer. It gets back { action: 'save', username },
// { action: 'never' } (don't ask again on this site) or { action: 'dismiss' }. The password itself
// never comes here: bg keeps it until the answer.
//
//   kind 'save'    a login Nomad doesn't have
//   kind 'update'  a new password for a login Nomad has

class SavePasswordModal extends LitElement {
  static get properties() {
    return {
      p: { type: Object },
      username: { type: String },
    };
  }

  constructor() {
    super();
    this.cbs = null;
    this.p = null;
    this.username = '';
  }

  async init(params, cbs) {
    this.cbs = cbs;
    document.body.classList.add('themed');
    this.p = params || {};
    this.username = this.p.username || '';
    await this.requestUpdate();
    this.shadowRoot.querySelector('button.primary')?.focus();
  }

  updated() {
    const el = this.shadowRoot.querySelector('.wrapper');
    if (el) bg.modals.resizeSelf({ width: 400, height: el.scrollHeight });
  }

  render() {
    if (!this.p) return html`<div class="wrapper"></div>`;
    const p = this.p;
    const s = p.site || {};
    const update = p.kind === 'update';
    return html`
      <link rel="stylesheet" href="nomad://assets/font-awesome.css" />
      <div class="wrapper" @keydown=${this.onKeydown}>
        <h1 class="title">
          <span><span class="fas fa-fw fa-key" aria-hidden="true"></span> ${update ? 'Update password?' : 'Save password?'}</span>
        </h1>
        <div class="body">
          <div class="party">
            <img class="icon" src=${s.icon} alt="" @error=${hideImg} />
            <div class="who">
              <div class="name" title=${s.host}>${s.host}</div>
              <div class="sub">
                ${s.secure
                  ? html`<span class="fas fa-fw fa-lock"></span> Secure connection`
                  : html`<span class="fas fa-fw fa-exclamation-triangle warn"></span> Not a secure connection`}
              </div>
            </div>
          </div>
          ${update
            ? html`<p class="hint">You signed in as <strong>${this.username || 'no username'}</strong> with a new password. Nomad will fill the new one from now on.</p>`
            : html`
                <label class="field">
                  <span>Username</span>
                  <input type="text" .value=${this.username} @input=${(e) => (this.username = e.target.value)} placeholder="No username" spellcheck="false" />
                </label>
              `}
          ${p.canSave
            ? html`<p class="hint">
                Nomad keeps it on this computer, encrypted with its keychain. It doesn’t sync to your other devices. Fill it
                in from the list under the sign-in field, or by right-clicking it.
              </p>`
            : html`<p class="hint"><span class="fas fa-fw fa-exclamation-triangle warn"></span> ${p.reason}</p>`}
        </div>
        <div class="actions">
          <button type="button" @click=${this.onDismiss}>Not now</button>
          <button type="button" class="primary" ?disabled=${!p.canSave} @click=${this.onSave}>${update ? 'Update' : 'Save'}</button>
        </div>
        ${update
          ? ''
          : html`<div class="other">
              <button type="button" class="link" @click=${this.onNever}>Never for this site</button>
            </div>`}
      </div>
    `;
  }

  onKeydown(e) {
    if (e.key === 'Escape') this.onDismiss();
    if (e.key === 'Enter' && e.target?.tagName !== 'BUTTON') this.shadowRoot.querySelector('button.primary:not([disabled])')?.click();
  }

  onSave() {
    this.cbs.resolve({ action: 'save', username: this.username });
  }

  onNever() {
    this.cbs.resolve({ action: 'never' });
  }

  onDismiss() {
    this.cbs.resolve({ action: 'dismiss' });
  }
}

function hideImg(e) {
  e.target.style.visibility = 'hidden';
}

SavePasswordModal.styles = [
  commonCSS,
  buttonsCSS,
  css`
    :host {
      --sp-bg: #fff;
      --sp-card: #f7f7fa;
      --sp-warn: #b45309;
    }

    @media (prefers-color-scheme: dark) {
      :host {
        --m-border: #34343e;
        --m-bg-secondary: #26262d;
        --m-text-default: #ececf1;
        --m-text-light: #a8a8b8;
        --m-text-very-light: #7c7c8c;
        --m-blue: #8b8bff;
        --m-focus-ring: rgba(139, 139, 255, 0.25);
        --sp-bg: #1c1c21;
        --sp-card: #26262d;
        --sp-warn: #fbbf24;
      }

      button {
        background: #2a2a32;
        border-color: #3e3e4a;
        color: #ececf1;
        box-shadow: none;
      }

      button:hover {
        background: #33333d;
        border-color: #4a4a58;
      }

      button.primary {
        background: #4f4fe8;
        border-color: #4f4fe8;
        color: #fff;
      }

      input {
        background: #26262d;
        border-color: #3e3e4a;
        color: #ececf1;
      }
    }

    .wrapper {
      background: var(--sp-bg);
    }

    .title .fas {
      color: var(--m-blue);
    }

    .body {
      padding: 14px 20px 4px;
    }

    .party {
      display: flex;
      align-items: center;
      gap: 12px;
      padding: 10px 12px;
      border: 1px solid var(--m-border);
      border-radius: 8px;
      background: var(--sp-card);
      min-width: 0;
    }

    .icon {
      flex: 0 0 32px;
      width: 32px;
      height: 32px;
      border-radius: 8px;
      object-fit: cover;
    }

    .who {
      display: flex;
      flex-direction: column;
      flex: 1;
      min-width: 0;
    }

    .name {
      overflow: hidden;
      font-size: 14px;
      font-weight: 600;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .sub {
      color: var(--m-text-light);
      font-size: 12px;
    }

    .warn {
      color: var(--sp-warn);
    }

    .field {
      display: flex;
      flex-direction: column;
      gap: 4px;
      margin-top: 12px;
      font-size: 12px;
      color: var(--m-text-light);
    }

    .field input {
      height: 32px;
      padding: 0 10px;
      border: 1px solid var(--m-border);
      border-radius: 6px;
      font-size: 13px;
    }

    .hint {
      margin: 12px 2px 0;
      color: var(--m-text-light);
      font-size: 12.5px;
      line-height: 1.45;
    }

    .actions {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 8px;
      padding: 14px 20px 10px;
    }

    .actions button {
      height: 34px;
      font-size: 13px;
    }

    .other {
      padding: 0 20px 14px;
      text-align: center;
    }

    button.link,
    button.link:hover {
      height: auto;
      padding: 2px 4px;
      border: 0;
      background: none;
      box-shadow: none;
      color: var(--m-blue);
      font-size: 12px;
      cursor: pointer;
    }

    button.link:hover {
      text-decoration: underline;
    }
  `,
];

customElements.define('save-password-modal', SavePasswordModal);
