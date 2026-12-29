/* globals nomad */
import { html, css } from 'nomad://app-stdlib/vendor/lit-element/lit-element.js';
import { BasePopup } from 'nomad://app-stdlib/js/com/popups/base.js';
import popupsCSS from 'nomad://app-stdlib/css/com/popups.css.js';
import * as toast from 'nomad://app-stdlib/js/com/toast.js';
import './sealed-sync.js';

// My Library → Passwords' settings, opened from the gear right of the search box (main.js): offer
// to save, sync with the user's other computers (com/sealed-sync.js), and Touch ID on a Mac that
// has it (bg/passwords/unlock.ts). Each box saves as it changes; a problem that needs the user
// (no keychain, sync stopped) shows on the page itself too (views/passwords.js).

export class PasswordSettingsPopup extends BasePopup {
  static get properties() {
    return {
      offerSave: { type: Boolean },
      touchId: { type: Object }, // { mac, available, on }
      loaded: { type: Boolean },
    };
  }

  static get styles() {
    return [
      popupsCSS,
      css`
        .popup-inner {
          width: 480px;
        }
        .popup-inner .body > div.settings {
          display: flex;
          flex-direction: column;
          gap: 14px;
        }
        .popup-inner label.switch-row {
          display: flex;
          align-items: flex-start;
          gap: 8px;
          width: auto;
          margin: 0;
          font-size: 13px;
          font-weight: normal;
          color: var(--text-color--default);
          cursor: pointer;
        }
        .popup-inner label.switch-row input[type='checkbox'] {
          display: inline-block;
          width: auto;
          height: auto;
          margin: 2px 0 0;
          flex: 0 0 auto;
        }
        .hint {
          margin: 4px 0 0 21px;
          font-size: 12px;
          color: var(--text-color--pretty-light);
        }
        .popup-inner .actions {
          margin-top: 18px;
        }
      `,
    ];
  }

  constructor() {
    super();
    this.offerSave = true;
    this.touchId = { mac: false, available: false, on: false };
    this.loaded = false;
    this.load();
  }

  static async create() {
    return BasePopup.create(PasswordSettingsPopup);
  }

  static destroy() {
    return BasePopup.destroy('password-settings-popup');
  }

  async load() {
    try {
      const [offerSave, touchId] = await Promise.all([
        nomad.passwords.getOfferSave(),
        nomad.passwords.getTouchId().catch(() => this.touchId),
      ]);
      this.offerSave = offerSave;
      this.touchId = touchId;
    } catch {}
    this.loaded = true;
  }

  renderTitle() {
    return 'Password settings';
  }

  renderBody() {
    return html`
      <div class="settings">
        <div>
          <label class="switch-row">
            <input
              type="checkbox"
              class="offer-save"
              .checked=${this.offerSave}
              ?disabled=${!this.loaded}
              @change=${this.onOfferSave}
            />
            Offer to save passwords when I sign in
          </label>
        </div>
        <sealed-sync-switch></sealed-sync-switch>
        ${this.touchId.available
          ? html`
              <div>
                <label class="switch-row">
                  <input type="checkbox" class="touch-id" .checked=${this.touchId.on} @change=${this.onTouchId} />
                  Ask for Touch ID before filling, showing or copying a password
                </label>
                <div class="hint">One fingerprint lasts a minute, or until the Mac locks or sleeps.</div>
              </div>
            `
          : ''}
      </div>
      <div class="actions">
        <button type="button" class="btn primary" @click=${this.onDone}>Done</button>
      </div>
    `;
  }

  firstUpdated() {
    this.shadowRoot.querySelector('.actions .primary')?.focus();
  }

  async onOfferSave(e) {
    const box = e.currentTarget;
    const on = box.checked;
    try {
      await nomad.passwords.setOfferSave(on);
      this.offerSave = on;
    } catch (err) {
      box.checked = !on;
      toast.create(String(err?.message || err), 'error');
    }
  }

  async onTouchId(e) {
    const box = e.currentTarget;
    const on = box.checked;
    try {
      await nomad.passwords.setTouchId(on);
      this.touchId = { ...this.touchId, on };
    } catch (err) {
      box.checked = !on;
      toast.create(String(err?.message || err).replace(/^.*?Error: /, ''), 'error');
    }
  }

  onDone() {
    this.dispatchEvent(new CustomEvent('resolve'));
  }
}

customElements.define('password-settings-popup', PasswordSettingsPopup);
