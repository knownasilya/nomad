// Site info's "Widgets" (ADR-0060): the widgets a drive lists in its index.json, each with how it
// stays fresh, Add to Home, which puts it on this window's Space's home page as a card, and a pin
// button, which puts it on the Space's shelf in the sidebar (ADR-0060 amendment 2). Shows nothing for
// a drive that lists none.

import { LitElement, html, css } from 'lit';
import buttonsCSS from '../../../app-stdlib/css/buttons2.css.js';
import { refreshLabel } from '../../../../../shared/drive-widgets.mjs';

class DriveWidgetList extends LitElement {
  static get properties() {
    return {
      url: { type: String },
      info: { type: Object },
      // nomad.sidebarWidgets.forDrive(url): { pinned: [ids], count, max, writable }
      shelf: { type: Object },
      busy: { type: String },
      error: { type: String },
    };
  }

  static get styles() {
    return [
      buttonsCSS,
      css`
        :host {
          display: block;
          --site-info-pin: #2563eb;
          --site-info-pin-tint: 12%;
        }
        @media (prefers-color-scheme: dark) {
          :host {
            --site-info-pin: #7aa7ff;
            --site-info-pin-tint: 18%;
          }
        }
        .group {
          padding: 12px 18px;
        }
        .title {
          font-size: 11px;
          font-weight: 600;
          letter-spacing: 0.04em;
          text-transform: uppercase;
          color: var(--text-color--light);
          margin-bottom: 6px;
        }
        ul {
          list-style: none;
          margin: 0;
          padding: 0;
          display: flex;
          flex-direction: column;
          gap: 8px;
        }
        li {
          display: flex;
          align-items: center;
          gap: 10px;
        }
        .about {
          flex: 1;
          min-width: 0;
        }
        .name {
          font-size: 12.5px;
          font-weight: 500;
          color: var(--text-color--default);
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .how {
          font-size: 11.5px;
          color: var(--text-color--light);
        }
        .how .fas {
          font-size: 9px;
          margin-right: 3px;
        }
        .pin-btn {
          width: 26px;
          height: 26px;
          padding: 0;
          justify-content: center;
          font-size: 11px;
        }
        .pin-btn.pinned {
          color: var(--site-info-pin);
          background: color-mix(in srgb, var(--site-info-pin) var(--site-info-pin-tint), transparent);
          border-color: color-mix(in srgb, var(--site-info-pin) 40%, transparent);
        }
        button {
          flex: none;
          display: inline-flex;
          align-items: center;
          gap: 5px;
          font-size: 12px;
          padding: 4px 10px;
          border-radius: 6px;
          cursor: pointer;
        }
        .error {
          margin-top: 6px;
          font-size: 11.5px;
          color: var(--text-color--error, var(--text-color--light));
        }
      `,
    ];
  }

  constructor() {
    super();
    this.url = undefined;
    this.info = null; // nomad.vault.driveWidgets(url)
    this.shelf = null;
    this.busy = '';
    this.error = '';
    this.loadedFor = null;
  }

  updated(changed) {
    if (changed.has('url') && this.url !== this.loadedFor) {
      this.loadedFor = this.url;
      this.load();
    }
  }

  async load() {
    const url = this.url;
    this.info = null;
    this.shelf = null;
    if (!/^hyper:\/\//i.test(url || '')) return;
    try {
      const info = await nomad.vault.driveWidgets(url);
      if (url === this.url) this.info = info;
    } catch {
      this.info = null;
    }
    if (!this.info?.widgets?.length) return;
    try {
      const shelf = await nomad.sidebarWidgets.forDrive(url);
      if (url === this.url) this.shelf = shelf;
    } catch {
      this.shelf = null;
    }
  }

  render() {
    const d = this.info;
    if (!d?.widgets?.length) return '';
    return html`
      <link rel="stylesheet" href="nomad://assets/font-awesome.css" />
      <div class="group">
        <div class="title">Widgets</div>
        <ul>
          ${d.widgets.map((w) => {
            const added = d.added.includes(w.id);
            return html`<li>
              <div class="about">
                <div class="name" title=${w.description || w.title}>${w.title}</div>
                <div class="how">
                  <span
                    class="fas fa-fw ${w.refresh === 'live' ? 'fa-bolt' : w.refresh === 'polled' ? 'fa-clock' : 'fa-hand-pointer'}"
                    aria-hidden="true"
                  ></span
                  >${refreshLabel(w)}
                </div>
              </div>
              ${d.canChange === false
                ? ''
                : html`<button
                    class="btn ${added ? '' : 'primary'}"
                    ?disabled=${added || this.busy === w.id}
                    aria-label=${added ? `${w.title} is on your home page` : `Add ${w.title} to your home page`}
                    @click=${() => this.onAdd(w)}
                  >
                    ${added
                      ? html`<span class="fas fa-check" aria-hidden="true"></span> On Home`
                      : html`<span class="fas fa-plus" aria-hidden="true"></span> Add to Home`}
                  </button>`}
              ${this.renderPin(w)}
            </li>`;
          })}
        </ul>
        ${this.error ? html`<div class="error">${this.error}</div>` : ''}
      </div>
    `;
  }

  // Pin to the sidebar, or unpin. Hidden where the Space can't be changed.
  renderPin(w) {
    const sh = this.shelf;
    if (!sh || sh.writable === false) return '';
    const pinned = sh.pinned.includes(w.id);
    const full = !pinned && sh.count >= sh.max;
    const tip = pinned
      ? `Unpin ${w.title} from the sidebar`
      : full
        ? `The sidebar holds ${sh.max} widgets. Unpin one to pin ${w.title}.`
        : `Pin ${w.title} to the sidebar`;
    return html`<button
      class="btn pin-btn ${pinned ? 'pinned' : ''}"
      title=${tip}
      aria-label=${tip}
      aria-pressed=${pinned ? 'true' : 'false'}
      ?disabled=${full || this.busy === `pin:${w.id}`}
      @click=${() => this.onPin(w, pinned)}
    >
      <span class="fas fa-thumbtack" aria-hidden="true"></span>
    </button>`;
  }

  async onPin(w, pinned) {
    this.busy = `pin:${w.id}`;
    this.error = '';
    try {
      if (pinned) await nomad.sidebarWidgets.unpin(`${this.shelf.drive}/${w.id}`);
      else await nomad.sidebarWidgets.pin(this.url, w.id);
      this.shelf = await nomad.sidebarWidgets.forDrive(this.url);
    } catch (e) {
      this.error = e.message || String(e);
    }
    this.busy = '';
  }

  async onAdd(w) {
    this.busy = w.id;
    this.error = '';
    try {
      await nomad.vault.addHomeWidget(this.url, w.id);
      this.info = { ...this.info, added: [...this.info.added, w.id] };
    } catch (e) {
      this.error = e.message || String(e);
    }
    this.busy = '';
  }
}

customElements.define('drive-widget-list', DriveWidgetList);
