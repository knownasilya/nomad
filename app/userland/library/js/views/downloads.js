import {
  LitElement,
  html,
} from 'nomad://app-stdlib/vendor/lit-element/lit-element.js';
import { repeat } from 'nomad://app-stdlib/vendor/lit-element/lit-html/directives/repeat.js';
import { toNiceDomain } from 'nomad://app-stdlib/js/strings.js';
import downloadsCSS from '../../css/views/downloads.css.js';
import {
  groupByDay,
  fileIcon,
  destinations,
  metaLine,
  clearableCount,
  startedAt,
  dayLabel,
} from '../lib/download-list.js';

// My Library → Downloads: every download kept on this computer, under the day it started, with when
// it came, its size, and where it went (a folder on this computer, Assets, or both). Running ones
// pause, resume and cancel; finished ones open, show in their folder and go into Assets. Clear all
// takes the finished ones off the list (never the files). bg is bg/ui/downloads.ts; the rules are
// ../lib/download-list.js.
export class DownloadsView extends LitElement {
  static get properties() {
    return {
      downloads: { type: Array },
      filter: { type: String },
    };
  }

  static get styles() {
    return downloadsCSS;
  }

  constructor() {
    super();
    this.downloads = undefined;
    this.filter = undefined;
    this.load();
  }

  async load() {
    this.downloads = await nomad.downloads.getDownloads();
    var dlEvents = nomad.downloads.createEventsStream();
    dlEvents.addEventListener('new-download', this.onUpdateDownload.bind(this));
    dlEvents.addEventListener('updated', this.onUpdateDownload.bind(this));
    dlEvents.addEventListener('done', this.onUpdateDownload.bind(this));
    dlEvents.addEventListener('removed', ({ ids } = {}) => {
      const gone = new Set(ids || []);
      this.downloads = (this.downloads || []).filter((d) => !gone.has(d.id));
    });
  }

  // rendering
  // =

  render() {
    const all = this.downloads;
    if (!all) {
      return html`<div class="loading"><span class="spinner"></span></div>`;
    }
    const groups = groupByDay(all, Date.now(), this.filter);
    const clearable = clearableCount(all);
    return html`
      <link rel="stylesheet" href="nomad://assets/font-awesome.css" />
      <div class="toolbar" ?hidden=${all.length === 0}>
        <span class="count">
          ${all.length === 0
            ? ''
            : all.length === 1
              ? '1 download'
              : `${all.length} downloads`}
        </span>
        <button
          class="clear"
          ?disabled=${!clearable}
          title="Take every finished download off this list. The files stay where they are."
          @click=${this.onClearAll}
        >
          Clear all
        </button>
      </div>
      ${all.length === 0
        ? html`
            <div class="notice">
              <span class="fas fa-arrow-down"></span>
              <div>No downloads yet</div>
              <small>Files you download show here, with where each one went.</small>
            </div>
          `
        : groups.length === 0
          ? html`<div class="notice"><div>No downloads match “${this.filter}”</div></div>`
          : groups.map(
              (g) => html`
                <section class="day">
                  <h3>${g.label}</h3>
                  <div class="list">
                    ${repeat(
                      g.items,
                      (d) => d.id,
                      (d) => this.renderDownload(d)
                    )}
                  </div>
                </section>
              `
            )}
    `;
  }

  renderDownload(d) {
    const running = d.state === 'progressing';
    const failed = d.state === 'interrupted' || d.state === 'cancelled';
    const missing = d.fileNotFound;
    const canOpen = d.state === 'completed' && !d.toAssets && !missing;
    const fraction = running && d.totalBytes ? Math.min(1, d.receivedBytes / d.totalBytes) : null;
    const date = startedAt(d) ? new Date(startedAt(d)) : null;
    return html`
      <div class="download ${running ? 'running' : ''} ${failed ? 'failed' : ''}">
        <span class="file-icon" aria-hidden="true">
          <span class="fas ${fileIcon(d.name)}"></span>
        </span>
        <div class="body">
          ${canOpen
            ? html`
                <button class="name" title="Open ${d.name}" @click=${() => this.onOpenDownload(d)}>
                  ${d.name}
                </button>
              `
            : html`<span class="name" title=${d.name}>${d.name}</span>`}
          <div
            class="meta"
            title=${date ? `${dayLabel(date.getTime())}, ${date.toLocaleString()}` : ''}
          >
            ${metaLine(d, toNiceDomain(d.url || ''))}
          </div>
          ${running
            ? html`
                <div class="bar ${fraction === null ? 'indeterminate' : ''}">
                  <span style="width: ${fraction === null ? 30 : Math.round(fraction * 100)}%"></span>
                </div>
              `
            : ''}
          ${missing ? html`<div class="error">The file isn’t there any more (moved or deleted)</div>` : ''}
          ${d.asset?.state === 'failed' ? html`<div class="error">${d.asset.error}</div>` : ''}
        </div>
        <div class="where">${this.renderWhere(d, missing)}</div>
        <div class="controls">${this.renderControls(d)}</div>
      </div>
    `;
  }

  // Where it went: a chip for the folder on this computer and one for Assets, each with its icon.
  renderWhere(d, missing) {
    const chips = destinations(d).filter((c) => !(missing && c.kind === 'folder'));
    const adding = d.asset?.state === 'adding';
    return html`
      ${chips.map(
        (c) => html`
          <button
            class="chip ${c.kind}"
            title=${c.kind === 'folder' ? `On this computer, in ${c.label}. Show it there` : `In Assets. Open it there`}
            @click=${() => (c.kind === 'folder' ? this.onShowDownload(d) : this.onOpenAsset(c.id))}
          >
            <span class="fas ${c.kind === 'folder' ? 'fa-folder' : 'fa-images'}"></span>
            <span class="label">${c.label}</span>
          </button>
        `
      )}
      ${adding
        ? html`<span class="chip assets pending"><span class="fas fa-spinner fa-spin"></span> Adding to Assets…</span>`
        : ''}
    `;
  }

  renderControls(d) {
    if (d.state === 'progressing') {
      return html`
        ${d.isPaused
          ? html`
              <button class="icon" title="Resume download" aria-label="Resume download" @click=${() => this.onResumeDownload(d)}>
                <span class="fas fa-play"></span>
              </button>
            `
          : html`
              <button class="icon" title="Pause download" aria-label="Pause download" @click=${() => this.onPauseDownload(d)}>
                <span class="fas fa-pause"></span>
              </button>
            `}
        <button class="icon danger" title="Cancel download" aria-label="Cancel download" @click=${() => this.onCancelDownload(d)}>
          <span class="fas fa-stop"></span>
        </button>
      `;
    }
    const canAdd =
      d.state === 'completed' &&
      !d.toAssets &&
      !d.fileNotFound &&
      (!d.asset || d.asset.state === 'failed');
    return html`
      ${canAdd
        ? html`
            <button
              class="icon"
              title=${d.asset?.state === 'failed' ? 'Try adding to Assets again' : 'Add to Assets'}
              aria-label="Add to Assets"
              @click=${() => this.onAddToAssets(d)}
            >
              <span class="fas fa-images"></span>
            </button>
          `
        : ''}
      <button class="icon" title="Remove from this list" aria-label="Remove from this list" @click=${() => this.onRemoveDownload(d)}>
        <span class="fas fa-times"></span>
      </button>
    `;
  }

  // events
  // =

  onUpdateDownload(download) {
    if (!download?.id || !this.downloads) return;
    const i = this.downloads.findIndex((d) => d.id === download.id);
    const list = this.downloads.slice();
    if (i === -1) list.push(download);
    else list[i] = { ...list[i], ...download };
    this.downloads = list;
  }

  onPauseDownload(d) {
    nomad.downloads.pause(d.id);
  }

  onResumeDownload(d) {
    nomad.downloads.resume(d.id);
  }

  onCancelDownload(d) {
    nomad.downloads.cancel(d.id);
  }

  onAddToAssets(d) {
    nomad.downloads.addToAssets(d.id).catch(() => {});
  }

  onOpenAsset(id) {
    nomad.browser.openUrl(`nomad://assets/?id=${encodeURIComponent(id)}`, { setActive: true });
  }

  markMissing(d) {
    this.onUpdateDownload({ id: d.id, fileNotFound: true });
  }

  onShowDownload(d) {
    nomad.downloads.showInFolder(d.id).catch(() => this.markMissing(d));
  }

  onOpenDownload(d) {
    nomad.downloads.open(d.id).catch(() => this.markMissing(d));
  }

  onRemoveDownload(d) {
    nomad.downloads.remove(d.id);
    this.downloads = this.downloads.filter((x) => x.id !== d.id);
  }

  async onClearAll() {
    const n = clearableCount(this.downloads);
    if (!n) return;
    const what = n === 1 ? 'the finished download' : `all ${n} finished downloads`;
    if (!confirm(`Take ${what} off this list? The files stay where they are, and in Assets.`)) return;
    await nomad.downloads.clearFinished();
  }
}

customElements.define('downloads-view', DownloadsView);
