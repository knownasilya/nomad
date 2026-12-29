import {
  LitElement,
  html,
  css,
} from 'nomad://app-stdlib/vendor/lit-element/lit-element.js';
import { repeat } from 'nomad://app-stdlib/vendor/lit-element/lit-html/directives/repeat.js';
import * as toast from 'nomad://app-stdlib/js/com/toast.js';
import modsCSS from '../../css/views/mods.css.js';
import secretsCSS from '../../css/views/secrets.css.js';
import passkeysCSS from '../../css/views/passkeys.css.js';
import '../com/sealed-sync.js';

// The passwords Nomad keeps for websites (bg/passwords/store.ts, #303, ADR-0056), synced with the
// user's other computers (bg/lib/sealed-sync.ts, com/sealed-sync.js) unless they turn that off.
// Nomad offers to save one when you sign in to a site, and fills it in when you right-click the
// field. On a Mac with Touch ID, filling, showing and copying one asks for it first
// (bg/passwords/unlock.ts). This page lists them by site, shows or copies one, edits its site,
// username or password (lib/password-edit.ts), deletes them, and lists the sites you said Never
// for. ?site=<host> shows one site's.

export class PasswordsView extends LitElement {
  static get properties() {
    return {
      logins: { type: Array },
      never: { type: Array },
      status: { type: Object },
      offerSave: { type: Boolean },
      touchId: { type: Object }, // { mac, available, on }
      shown: { type: Object }, // id -> the password being shown
      editing: { type: Object }, // { id, site, username, password, showPassword, error, saving } or null
      filter: { type: String },
    };
  }

  static get styles() {
    return [
      modsCSS,
      secretsCSS,
      passkeysCSS,
      css`
        .switches {
          display: flex;
          flex-direction: column;
          align-items: flex-start;
          gap: 10px;
        }
        .switches input[type='checkbox'] {
          height: auto;
          margin: 0;
        }
          .card.editing {
          padding-bottom: 14px;
        }
        .editor .fields label {
          flex: 1 1 200px;
        }
        .editor .fields input {
          width: 100%;
        }
        .password-input {
          display: flex;
          gap: 4px;
        }
        .password-input input {
          flex: 1;
          font-family: var(--code-font);
        }
        .password-input input::placeholder {
          font-family: var(--system-font);
        }
        button.icon[aria-expanded='true'] {
          background: var(--mods-accent-soft);
          color: var(--mods-accent);
        }
        .editor .moved {
          font-size: 12px;
          color: var(--text-color--light);
        }
        .switch-hint {
          margin-left: 21px;
          margin-top: -6px;
          font-size: 12px;
          color: var(--text-color--pretty-light);
        }
      `,
    ];
  }

  constructor() {
    super();
    this.logins = undefined; // undefined = loading
    this.never = [];
    this.status = { ok: true };
    this.offerSave = true;
    this.touchId = { mac: false, available: false, on: false };
    this.shown = {};
    this.editing = null;
    this.filter = undefined;
    this.site = new URLSearchParams(location.search).get('site') || null;
    this.load();
    try {
      nomad.passwords.watch().addEventListener('changed', () => this.load());
    } catch {}
  }

  async load() {
    try {
      const [logins, never, status, offerSave, touchId] = await Promise.all([
        nomad.passwords.list(),
        nomad.passwords.neverList(),
        nomad.passwords.getStatus(),
        nomad.passwords.getOfferSave(),
        nomad.passwords.getTouchId().catch(() => this.touchId),
      ]);
      this.touchId = touchId;
      this.logins = logins;
      this.never = never;
      this.status = status;
      this.offerSave = offerSave;
    } catch {
      this.logins = [];
    }
  }

  filtered() {
    const f = (this.filter || '').toLowerCase();
    return (this.logins || []).filter(
      (l) => (!this.site || l.host === this.site) && (!f || l.host.includes(f) || l.username.toLowerCase().includes(f))
    );
  }

  render() {
    if (typeof this.logins === 'undefined') return html`<div class="empty">Loading…</div>`;
    const rows = this.filtered();
    const groups = new Map();
    for (const l of rows) groups.set(l.origin, [...(groups.get(l.origin) || []), l]);
    return html`
      <link rel="stylesheet" href="nomad://app-stdlib/css/fontawesome.css" />
      <div class="intro">
        When you sign in to a site, Nomad offers to save the password. To fill one in, or to make a
        strong new one, right-click the password field. Passwords are encrypted with this computer’s
        keychain, and with sync on they reach your other computers sealed with a key only those
        computers hold. They never go into shared spaces, and the AI can’t read them.${this.touchId.available && this.touchId.on
          ? ' On a Mac with Touch ID, Nomad asks for your fingerprint before it fills, shows or copies one.'
          : ''}
        To bring passwords in from Arc or a CSV file, go to
        <a href="nomad://library/import">Import</a>.
      </div>
      ${this.status.ok ? '' : html`<div class="notice">${this.status.reason}</div>`}
      <div class="toolbar">
        <div class="switches">
          <label class="switch-row">
            <input type="checkbox" .checked=${this.offerSave} @change=${this.onOfferSave} />
            Offer to save passwords when I sign in
          </label>
          <sealed-sync-switch></sealed-sync-switch>
          ${this.touchId.available
            ? html`
                <label class="switch-row">
                  <input type="checkbox" .checked=${this.touchId.on} @change=${this.onTouchId} />
                  Ask for Touch ID before filling, showing or copying a password
                </label>
              `
            : ''}
        </div>
        ${this.site ? html`<button @click=${this.onAllSites}>Show all sites</button>` : ''}
      </div>
      ${rows.length === 0
        ? html`<div class="empty">
            ${this.logins.length ? 'No passwords match.' : 'No passwords yet. Sign in to a site and Nomad offers to save it here.'}
          </div>`
        : [...groups].map(([origin, list]) => this.renderGroup(origin, list))}
      ${this.never.length && !this.site
        ? html`
            <div class="group">
              <div class="group-head"><span class="label">Never saved for</span></div>
              ${this.never.map(
                (origin) => html`
                  <div class="card">
                    <div class="row-head">
                      <div class="meta"><div class="title">${origin.replace(/^[a-z]+:\/\//, '')}</div></div>
                      <div class="actions">
                        <button
                          class="icon"
                          title="Offer to save passwords on this site again"
                          aria-label="Offer to save passwords on ${origin} again"
                          @click=${() => this.onUnNever(origin)}
                        >
                          <span class="fas fa-fw fa-undo"></span>
                        </button>
                      </div>
                    </div>
                  </div>
                `
              )}
            </div>
          `
        : ''}
    `;
  }

  renderGroup(origin, list) {
    return html`
      <div class="group">
        <div class="group-head">
          <img src="asset:favicon:${origin}/" alt="" @error=${(e) => (e.target.style.visibility = 'hidden')} />
          <span class="site">${list[0].host}</span>
        </div>
        ${repeat(list, (l) => l.id, (l) => this.renderLogin(l))}
      </div>
    `;
  }

  renderLogin(l) {
    const name = l.username || 'No username';
    const shown = this.shown[l.id];
    const e = this.editing?.id === l.id ? this.editing : null;
    return html`
      <div class="card ${e ? 'editing' : ''}">
        <div class="row-head">
          <span class="key"><span class="fas fa-fw fa-key" aria-hidden="true"></span></span>
          <div class="meta">
            <div class="title">${name}</div>
            <div class="summary">
              ${shown !== undefined ? html`<code class="password">${shown}</code>` : html`<span class="dots">••••••••••</span>`}
              · ${summary(l)}
            </div>
          </div>
          <div class="actions">
            <button
              class="icon"
              title=${shown !== undefined ? 'Hide password' : 'Show password'}
              aria-label="${shown !== undefined ? 'Hide' : 'Show'} the password for ${name} on ${l.host}"
              @click=${() => this.onToggleShow(l)}
            >
              <span class="fas fa-fw ${shown !== undefined ? 'fa-eye-slash' : 'fa-eye'}"></span>
            </button>
            <button
              class="icon"
              title="Copy password"
              aria-label="Copy the password for ${name} on ${l.host}"
              @click=${() => this.onCopy(l)}
            >
              <span class="far fa-fw fa-copy"></span>
            </button>
            <button
              class="icon"
              title="Edit site, username or password"
              aria-label="Edit the password for ${name} on ${l.host}"
              aria-expanded=${e ? 'true' : 'false'}
              @click=${() => this.onEdit(l)}
            >
              <span class="fas fa-fw fa-pen"></span>
            </button>
            <button
              class="icon danger"
              title="Delete password"
              aria-label="Delete the password for ${name} on ${l.host}"
              @click=${() => this.onDelete(l)}
            >
              <span class="fas fa-fw fa-trash"></span>
            </button>
          </div>
        </div>
        ${e ? this.renderEditor(l, e) : ''}
      </div>
    `;
  }

  renderEditor(l, e) {
    const set = (patch) => (this.editing = { ...this.editing, ...patch, error: '' });
    const typed = siteHost(e.site);
    const moved = typed && typed !== l.host;
    return html`
      <form class="editor" autocomplete="off" @submit=${(ev) => this.onSaveEdit(ev, l)} @keydown=${this.onEditorKey}>
        <div class="fields">
          <label>
            <span>Site</span>
            <input
              class="edit-site"
              spellcheck="false"
              placeholder="example.com"
              .value=${e.site}
              @input=${(ev) => set({ site: ev.target.value })}
            />
          </label>
          <label>
            <span>Username</span>
            <input
              class="edit-username"
              spellcheck="false"
              autocomplete="off"
              placeholder="No username"
              .value=${e.username}
              @input=${(ev) => set({ username: ev.target.value })}
            />
          </label>
          <label>
            <span>Password</span>
            <span class="password-input">
              <input
                class="edit-password"
                type=${e.showPassword ? 'text' : 'password'}
                autocomplete="new-password"
                spellcheck="false"
                placeholder="Leave empty to keep it"
                .value=${e.password}
                ?disabled=${!this.status.ok}
                @input=${(ev) => set({ password: ev.target.value })}
              />
              <button
                type="button"
                class="icon"
                title=${e.showPassword ? 'Hide what you typed' : 'Show what you typed'}
                aria-label=${e.showPassword ? 'Hide the new password' : 'Show the new password'}
                @click=${() => set({ showPassword: !e.showPassword })}
              >
                <span class="fas fa-fw ${e.showPassword ? 'fa-eye-slash' : 'fa-eye'}"></span>
              </button>
            </span>
          </label>
        </div>
        ${moved
          ? html`<div class="moved">Nomad will offer this password on ${typed} instead of ${l.host}.</div>`
          : ''}
        ${e.error ? html`<div class="error" role="alert">${e.error}</div>` : ''}
        <div class="buttons">
          <button type="submit" class="primary" ?disabled=${e.saving}>Save</button>
          <button type="button" @click=${() => (this.editing = null)}>Cancel</button>
        </div>
      </form>
    `;
  }

  // events
  // =

  onAllSites() {
    this.site = null;
    history.replaceState({}, '', location.pathname);
    this.requestUpdate();
  }

  async onOfferSave(e) {
    try {
      await nomad.passwords.setOfferSave(e.currentTarget.checked);
      this.offerSave = e.currentTarget.checked;
    } catch (err) {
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

  async onToggleShow(l) {
    if (this.shown[l.id] !== undefined) {
      const { [l.id]: _, ...rest } = this.shown;
      this.shown = rest;
      return;
    }
    try {
      this.shown = { ...this.shown, [l.id]: await nomad.passwords.reveal(l.id) };
    } catch (err) {
      toast.create(String(err?.message || err).replace(/^.*?Error: /, ''), 'error');
    }
  }

  onEdit(l) {
    if (this.editing?.id === l.id) {
      this.editing = null;
      return;
    }
    // A password already shown on the card goes in the field; otherwise it stays empty, so editing
    // never asks for Touch ID.
    const shown = this.shown[l.id];
    this.editing = {
      id: l.id,
      site: l.origin.startsWith('https://') ? l.host : l.origin,
      username: l.username,
      password: shown !== undefined ? shown : '',
      showPassword: shown !== undefined,
      error: '',
      saving: false,
    };
    this.updateComplete.then(() => this.shadowRoot.querySelector('.edit-site')?.focus());
  }

  onEditorKey(ev) {
    if (ev.key === 'Escape') {
      ev.preventDefault();
      this.editing = null;
    }
  }

  async onSaveEdit(ev, l) {
    ev.preventDefault();
    const e = this.editing;
    if (!e || e.saving) return;
    this.editing = { ...e, saving: true, error: '' };
    try {
      const rec = await nomad.passwords.update(l.id, { site: e.site, username: e.username, password: e.password || null });
      // The card shows the password again only after Show.
      const { [l.id]: _, ...rest } = this.shown;
      this.shown = rest;
      this.editing = null;
      if (this.site && rec.host !== this.site) {
        this.site = rec.host;
        history.replaceState({}, '', `${location.pathname}?site=${encodeURIComponent(rec.host)}`);
      }
      await this.load();
      toast.create('Password saved', 'success');
    } catch (err) {
      if (this.editing?.id === l.id) {
        this.editing = { ...this.editing, saving: false, error: String(err?.message || err).replace(/^.*?Error: /, '') };
      }
    }
  }

  async onCopy(l) {
    try {
      await nomad.passwords.copy(l.id);
      toast.create('Password copied', 'success');
    } catch (err) {
      toast.create(String(err?.message || err).replace(/^.*?Error: /, ''), 'error');
    }
  }

  async onDelete(l) {
    if (!confirm(`Delete the password for ${l.username || 'no username'} on ${l.host}? Your account on the site stays as it is.`)) return;
    try {
      await nomad.passwords.remove(l.id);
      await this.load();
      toast.create('Password deleted', 'success');
    } catch (err) {
      toast.create(String(err?.message || err).replace(/^.*?Error: /, ''), 'error');
    }
  }

  async onUnNever(origin) {
    try {
      await nomad.passwords.setNever(origin, false);
      await this.load();
    } catch (err) {
      toast.create(String(err?.message || err), 'error');
    }
  }
}

// The host a typed site is kept for, as the list shows it (lib/password-edit.ts siteOrigin decides
// for real when it's saved): a bare host is https, localhost http.
function siteHost(text) {
  const t = String(text || '').trim();
  if (!t) return '';
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : `${/^(localhost|127\.0\.0\.1)(:|\/|$)/i.test(t) ? 'http' : 'https'}://${t}`);
    return u.host.toLowerCase();
  } catch {
    return '';
  }
}

function summary(l) {
  const parts = [`Saved ${ago(l.createdAt)}`];
  if (l.updatedAt && l.updatedAt !== l.createdAt) parts.push(`changed ${ago(l.updatedAt)}`);
  parts.push(l.lastUsedAt ? `last filled ${ago(l.lastUsedAt)}` : 'not filled yet');
  return parts.join(' · ');
}

// "5 minutes ago", "yesterday", or a date.
function ago(iso) {
  const ms = Date.now() - new Date(iso).getTime();
  const min = Math.round(ms / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} minute${min === 1 ? '' : 's'} ago`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h} hour${h === 1 ? '' : 's'} ago`;
  const d = Math.round(h / 24);
  return d === 1 ? 'yesterday' : d < 7 ? `${d} days ago` : new Date(iso).toLocaleDateString();
}

customElements.define('passwords-view', PasswordsView);
