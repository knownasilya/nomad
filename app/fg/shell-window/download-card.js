import { LitElement, html, css } from 'lit';
import { repeat } from 'lit/directives/repeat.js';
import * as bg from './bg-process-rpc';
import {
  cardDownloads,
  statusLine,
  fractionOf,
  actionsOf,
  mainTitle,
} from '../../lib/download-card';

// The downloads card in the tab sidebar, just above the Space switcher: how each download goes
// while the user stays on their page (bg/ui/downloads.ts no longer opens the Downloads page). A
// finished file opens with a click; on hover its folder button shows it in the folder and Add to
// Assets puts it in the Space's Assets. Each row has its own ×; the card goes with the last one.
// The rules (what shows, the status line, the actions) are app/lib/download-card.ts.
class ShellWindowDownloadCard extends LitElement {
  static get properties() {
    return {
      downloads: { type: Array },
      _missing: { state: true }, // ids whose file is gone (an open or show failed)
    };
  }

  constructor() {
    super();
    this.downloads = [];
    this._missing = new Set();
  }

  render() {
    const { shown, more } = cardDownloads(this.downloads);
    if (!shown.length) return '';
    return html`
      <link rel="stylesheet" href="nomad://assets/font-awesome.css" />
      <div class="card" role="status" aria-label="Downloads">
        ${repeat(
          shown,
          (d) => d.id,
          (d) => this._renderRow(d)
        )}
        ${more
          ? html`
              <button class="more" @click=${this._onClickMore}>
                ${more} more ${more === 1 ? 'download' : 'downloads'}
              </button>
            `
          : ''}
      </div>
    `;
  }

  _renderRow(d) {
    const missing = this._missing.has(d.id);
    const { main, buttons } = actionsOf(d);
    const fraction = fractionOf(d);
    const running = d.state === 'progressing';
    const status = missing ? 'File not found (moved or deleted)' : statusLine(d);
    const failed =
      !missing &&
      (d.state === 'interrupted' || d.asset?.state === 'failed');
    return html`
      <div class="row ${running ? 'running' : ''}">
        <button
          class="main"
          title=${missing ? d.name : mainTitle(d)}
          @mousedown=${(e) => e.preventDefault()}
          @click=${() => this._run(missing ? 'downloads' : main, d)}
        >
          <span class="icon ${this._iconClass(d, missing)}" aria-hidden="true">
            <span class="fas ${this._iconName(d, missing)}"></span>
          </span>
          <span class="text">
            <span class="name">${d.name}</span>
            <span class="status ${failed || missing ? 'failed' : ''}">${status}</span>
            ${running
              ? html`
                  <span class="bar ${fraction === null ? 'indeterminate' : ''}">
                    <span style="width: ${fraction === null ? 30 : Math.round(fraction * 100)}%"></span>
                  </span>
                `
              : ''}
          </span>
        </button>
        ${missing ? '' : buttons.map((b) => this._renderButton(b, d))}
        <button
          class="icon-btn dismiss"
          title="Dismiss"
          aria-label="Dismiss"
          @mousedown=${(e) => e.preventDefault()}
          @click=${() => this._dismiss(d)}
        >
          <svg viewBox="0 0 10 10" width="8" height="8" aria-hidden="true">
            <path d="M1.5 1.5l7 7M8.5 1.5l-7 7" />
          </svg>
        </button>
      </div>
    `;
  }

  _renderButton(action, d) {
    const label = action === 'folder' ? 'Show in folder' : 'Add to Assets';
    const icon = action === 'folder' ? 'fa-folder-open' : 'fa-photo-video';
    return html`
      <button
        class="icon-btn action"
        title=${label}
        aria-label=${label}
        @mousedown=${(e) => e.preventDefault()}
        @click=${() => this._run(action, d)}
      >
        <span class="fas ${icon}"></span>
      </button>
    `;
  }

  _iconName(d, missing) {
    if (missing) return 'fa-exclamation-circle';
    if (d.asset?.state === 'adding') return 'fa-spinner fa-spin';
    if (d.asset?.state === 'added') return 'fa-photo-video';
    if (d.asset?.state === 'failed') return 'fa-exclamation-circle';
    if (d.state === 'progressing') return d.isPaused ? 'fa-pause' : 'fa-arrow-down';
    if (d.state === 'completed') return 'fa-check';
    if (d.state === 'cancelled') return 'fa-ban';
    return 'fa-exclamation-circle';
  }

  _iconClass(d, missing) {
    if (missing || d.asset?.state === 'failed') return 'failed';
    if (d.asset) return 'assets';
    if (d.state === 'completed') return 'done';
    if (d.state === 'progressing') return 'running';
    if (d.state === 'interrupted') return 'failed';
    return '';
  }

  async _run(action, d) {
    try {
      if (action === 'open') await bg.downloads.open(d.id);
      else if (action === 'folder') await bg.downloads.showInFolder(d.id);
      else if (action === 'assets') await bg.downloads.addToAssets(d.id);
      else if (action === 'openAsset') {
        bg.views.createTab(`nomad://assets/?id=${encodeURIComponent(d.asset.id)}`, {
          setActive: true,
        });
      } else bg.views.openDownloadsPage();
    } catch (e) {
      // open and show fail when the file was moved or deleted; Add to Assets says why on the row
      if (action === 'open' || action === 'folder') {
        this._missing = new Set([...this._missing, d.id]);
      }
    }
  }

  _dismiss(d) {
    bg.downloads.dismiss([d.id]).catch(() => {});
  }

  _onClickMore() {
    bg.views.openDownloadsPage();
  }
}

ShellWindowDownloadCard.styles = css`
  :host {
    display: block;
    flex-shrink: 0;
  }

  .card {
    margin: 4px 6px;
    padding: 3px;
    border-radius: 8px;
    border: 1px solid var(--border-color--tab);
    background: var(--bg-color--tab--current);
    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.12);
    color: var(--text-color--tab--title);
    font-size: 12px;
    -webkit-user-select: none;
    user-select: none;
    animation: card-in 0.15s ease-out;
  }

  @keyframes card-in {
    from {
      opacity: 0;
      transform: translateY(6px);
    }
  }

  button {
    appearance: none;
    border: 0;
    margin: 0;
    padding: 0;
    background: transparent;
    color: inherit;
    font: inherit;
    cursor: default;
  }

  .row {
    display: flex;
    align-items: center;
    gap: 2px;
    border-radius: 6px;
  }

  .row + .row {
    margin-top: 2px;
  }

  .main {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 4px 4px 4px 5px;
    border-radius: 6px;
    text-align: left;
  }

  .main:hover {
    background: var(--bg-color--tab--hover);
  }

  .icon {
    flex-shrink: 0;
    width: 24px;
    height: 24px;
    border-radius: 6px;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 11px;
    background: color-mix(in srgb, var(--text-color--tab--title) 9%, transparent);
    color: var(--text-color--tab--title);
  }

  .icon.running,
  .icon.assets {
    background: color-mix(in srgb, var(--highlight-color--tab--current, #5b5ef4) 15%, transparent);
    color: var(--highlight-color--tab--current, #5b5ef4);
  }

  .icon.done {
    background: color-mix(in srgb, #1f9d55 15%, transparent);
    color: #1f9d55;
  }

  .icon.failed {
    background: color-mix(in srgb, #d64545 14%, transparent);
    color: #d64545;
  }

  .text {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .name,
  .status {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .name {
    font-weight: 500;
  }

  .status {
    font-size: 11px;
    opacity: 0.65;
    font-variant-numeric: tabular-nums;
  }

  .status.failed {
    color: #d64545;
    opacity: 1;
  }

  .bar {
    display: block;
    height: 3px;
    margin-top: 1px;
    border-radius: 2px;
    overflow: hidden;
    background: color-mix(in srgb, var(--text-color--tab--title) 12%, transparent);
  }

  .bar span {
    display: block;
    height: 100%;
    border-radius: 2px;
    background: var(--highlight-color--tab--current, #5b5ef4);
    transition: width 0.3s;
  }

  .bar.indeterminate span {
    animation: bar-slide 1.2s ease-in-out infinite;
  }

  @keyframes bar-slide {
    from {
      transform: translateX(-100%);
    }
    to {
      transform: translateX(340%);
    }
  }

  .icon-btn {
    flex-shrink: 0;
    width: 24px;
    height: 24px;
    border-radius: 5px;
    display: flex;
    align-items: center;
    justify-content: center;
    line-height: 0;
    color: var(--text-color--tab--title);
    opacity: 0.6;
    font-size: 12px;
  }

  .icon-btn:hover {
    opacity: 1;
    background: var(--bg-color--tab--hover);
  }

  /* Show in folder and Add to Assets show while the pointer is on the row (or a key is on it), so a
     narrow sidebar keeps room for the name; the row itself opens the file. */
  .icon-btn.action {
    display: none;
  }

  .row:hover .icon-btn.action,
  .row:focus-within .icon-btn.action {
    display: flex;
  }

  .icon-btn svg {
    display: block;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.4;
    stroke-linecap: round;
  }

  .more {
    display: block;
    width: 100%;
    margin-top: 2px;
    padding: 5px 8px;
    border-radius: 6px;
    text-align: left;
    font-size: 11px;
    color: var(--highlight-color--tab--current, #5b5ef4);
  }

  .more:hover {
    background: var(--bg-color--tab--hover);
  }

  @media (prefers-color-scheme: dark) {
    .icon.running,
    .icon.assets,
    .more {
      color: color-mix(in srgb, var(--highlight-color--tab--current, #5b5ef4) 55%, white);
    }

    .icon.running,
    .icon.assets {
      background: color-mix(in srgb, var(--highlight-color--tab--current, #5b5ef4) 28%, transparent);
    }

    .icon.done {
      color: #4ade80;
      background: color-mix(in srgb, #4ade80 16%, transparent);
    }

    .icon.failed,
    .status.failed {
      color: #f87171;
    }

    .icon.failed {
      background: color-mix(in srgb, #f87171 16%, transparent);
    }
  }
`;

customElements.define('shell-window-download-card', ShellWindowDownloadCard);
