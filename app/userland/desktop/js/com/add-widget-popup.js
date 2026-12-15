/* globals nomad */
// Customize → Add a Widget From a Drive (ADR-0060): the drives in this Space's library that list
// widgets in their index.json, each widget with how it stays fresh and an Add button. Resolves with
// nomad.vault.addHomeWidget's answer ({ card: { id, title }, added }).

import { html, css } from 'nomad://app-stdlib/vendor/lit-element/lit-element.js';
import { BasePopup } from 'nomad://app-stdlib/js/com/popups/base.js';
import buttonsCSS from 'nomad://app-stdlib/css/buttons2.css.js';
import popupsCSS from 'nomad://app-stdlib/css/com/popups.css.js';
import spinnerCSS from 'nomad://app-stdlib/css/com/spinner.css.js';
import { refreshLabel } from '../lib/widget-frame.js';

const DOCS = 'https://nomad.pages.dev/docs/api/developers/home-widgets/';

export class AddWidgetPopup extends BasePopup {
  static get properties() {
    return {
      choices: { type: Array },
      busy: { type: String },
      error: { type: String },
    };
  }

  static get styles() {
    return [
      buttonsCSS,
      popupsCSS,
      spinnerCSS,
      css`
        .popup-inner {
          width: 560px;
          max-width: calc(100vw - 40px);
          background: var(--bg-color--default);
          color: var(--text-color--default);
          color-scheme: light dark;
        }
        .popup-inner .body {
          padding: 0;
        }
        main {
          max-height: calc(100vh - 240px);
          overflow-y: auto;
          padding: 6px 0;
        }
        .intro {
          margin: 0;
          padding: 12px 16px 6px;
          color: var(--text-color--lightish);
          font-size: 13px;
          line-height: 1.45;
        }
        .drive {
          padding: 8px 16px 4px;
        }
        .drive + .drive {
          border-top: 1px solid var(--border-color--light);
        }
        .drive-head {
          display: flex;
          align-items: center;
          gap: 8px;
          margin: 4px 0 6px;
          font-weight: 600;
          font-size: 13px;
          min-width: 0;
        }
        .drive-head img {
          width: 16px;
          height: 16px;
          border-radius: 3px;
          flex: none;
        }
        .drive-head span {
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .widget {
          display: flex;
          align-items: center;
          gap: 12px;
          padding: 8px 10px;
          margin: 0 -10px;
          border-radius: 8px;
        }
        .widget:hover {
          background: var(--bg-color--light);
        }
        .widget .about {
          flex: 1;
          min-width: 0;
        }
        .widget .title {
          font-size: 13.5px;
          font-weight: 500;
        }
        .widget .desc,
        .widget .how {
          font-size: 12px;
          color: var(--text-color--lightish);
          margin-top: 2px;
        }
        .widget .how .fas {
          margin-right: 3px;
          font-size: 10px;
        }
        .widget button {
          flex: none;
          min-width: 70px;
        }
        .notice {
          margin: 16px;
          padding: 16px;
          border-radius: 8px;
          background: var(--bg-color--light);
          color: var(--text-color--light);
          font-size: 13px;
          line-height: 1.5;
        }
        .notice a {
          color: var(--text-color--link);
        }
        .loading {
          display: flex;
          align-items: center;
          gap: 10px;
          padding: 24px 16px;
          color: var(--text-color--lightish);
          font-size: 13px;
        }
        .error {
          margin: 8px 16px;
          color: var(--home-err);
          font-size: 12.5px;
        }
      `,
    ];
  }

  constructor() {
    super();
    this.choices = null;
    this.busy = '';
    this.error = '';
    this.load();
  }

  static async create() {
    return BasePopup.create(AddWidgetPopup);
  }

  static destroy() {
    return BasePopup.destroy('add-widget-popup');
  }

  async load() {
    try {
      this.choices = (await nomad.vault.homeWidgetChoices()) || [];
    } catch (e) {
      this.choices = [];
      this.error = e.message || String(e);
    }
  }

  renderTitle() {
    return 'Add a widget from a drive';
  }

  renderBody() {
    return html`
      <link rel="stylesheet" href="nomad://assets/font-awesome.css" />
      <main>
        ${this.choices === null
          ? html`<div class="loading"><span class="spinner"></span> Looking at the drives in this Space…</div>`
          : this.choices.length
            ? html`
                <p class="intro">
                  A widget is a small page a drive makes for your home page. It shows here as a card.
                </p>
                ${this.choices.map((d) => this.renderDrive(d))}
              `
            : html`<div class="notice">
                None of the drives in this Space offer a widget yet. A drive lists its widgets in its
                <code>index.json</code>, and site info offers them too when you visit one.
                <a href=${DOCS} target="_blank">How to make one</a>
              </div>`}
        ${this.error ? html`<div class="error">${this.error}</div>` : ''}
      </main>
    `;
  }

  renderDrive(d) {
    return html`<section class="drive" aria-label=${d.title || 'Untitled drive'}>
      <div class="drive-head">
        <img src="asset:favicon:${d.url}" alt="" aria-hidden="true" />
        <span>${d.title || 'Untitled drive'}</span>
      </div>
      ${d.widgets.map((w) => {
        const added = d.added.includes(w.id);
        const key = `${d.drive}:${w.id}`;
        return html`<div class="widget">
          <div class="about">
            <div class="title">${w.title}</div>
            ${w.description ? html`<div class="desc">${w.description}</div>` : ''}
            <div class="how">
              <span
                class="fas fa-fw ${w.refresh === 'live' ? 'fa-bolt' : w.refresh === 'polled' ? 'fa-clock' : 'fa-hand-pointer'}"
                aria-hidden="true"
              ></span
              >${refreshLabel(w)}
            </div>
          </div>
          <button
            class="btn ${added ? '' : 'primary'}"
            ?disabled=${added || !!this.busy}
            aria-label=${added ? `${w.title} is on your home page` : `Add ${w.title} to your home page`}
            @click=${() => this.onAdd(d, w)}
          >
            ${this.busy === key
              ? html`<span class="spinner small"></span>`
              : added
                ? html`<span class="fas fa-check" aria-hidden="true"></span> Added`
                : 'Add'}
          </button>
        </div>`;
      })}
    </section>`;
  }

  async onAdd(d, w) {
    this.busy = `${d.drive}:${w.id}`;
    this.error = '';
    try {
      const res = await nomad.vault.addHomeWidget(d.url, w.id);
      this.dispatchEvent(new CustomEvent('resolve', { detail: res }));
    } catch (e) {
      this.error = e.message || String(e);
      this.busy = '';
    }
  }
}

customElements.define('add-widget-popup', AddWidgetPopup);
