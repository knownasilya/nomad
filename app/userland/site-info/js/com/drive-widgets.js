// Site info's "Widgets for your home page" (ADR-0060): the widgets a drive lists in its index.json,
// each with how it stays fresh and Add to Home, which puts it on this window's Space's home page as
// a card. Shows nothing for a drive that lists none.

import { LitElement, html, css } from 'lit';
import buttonsCSS from '../../../app-stdlib/css/buttons2.css.js';
import { refreshLabel } from '../../../../../shared/drive-widgets.mjs';

class DriveWidgetList extends LitElement {
  static get properties() {
    return {
      url: { type: String },
      info: { type: Object },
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
    if (!/^hyper:\/\//i.test(url || '')) return;
    try {
      const info = await nomad.vault.driveWidgets(url);
      if (url === this.url) this.info = info;
    } catch {
      this.info = null;
    }
  }

  render() {
    const d = this.info;
    if (!d?.widgets?.length) return '';
    return html`
      <link rel="stylesheet" href="nomad://assets/font-awesome.css" />
      <div class="group">
        <div class="title">Widgets for your home page</div>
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
            </li>`;
          })}
        </ul>
        ${this.error ? html`<div class="error">${this.error}</div>` : ''}
      </div>
    `;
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
