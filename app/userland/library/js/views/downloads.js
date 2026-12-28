import {
  LitElement,
  html,
} from 'nomad://app-stdlib/vendor/lit-element/lit-element.js';
import { repeat } from 'nomad://app-stdlib/vendor/lit-element/lit-html/directives/repeat.js';
import { writeToClipboard } from 'nomad://app-stdlib/js/clipboard.js';
import bytes from 'nomad://app-stdlib/vendor/bytes/index.js';
import { toNiceDomain } from 'nomad://app-stdlib/js/strings.js';
import downloadsCSS from '../../css/views/downloads.css.js';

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
    dlEvents.addEventListener('updated', this.onUpdateDownload.bind(this));
    dlEvents.addEventListener('done', this.onUpdateDownload.bind(this));
  }

  // rendering
  // =

  render() {
    var downloads = this.downloads;
    if (downloads && this.filter) {
      downloads = downloads.filter((download) =>
        download.name.toLowerCase().includes(this.filter)
      );
    }
    return html`
      <link rel="stylesheet" href="nomad://app-stdlib/css/fontawesome.css" />
      ${downloads
        ? html`
            <div class="downloads">
              ${repeat(downloads, (download) => this.renderDownload(download))}
              ${downloads.length === 0
                ? html` <div class="empty">No recent downloads</div> `
                : ''}
            </div>
          `
        : html` <div class="loading"><span class="spinner"></span></div> `}
    `;
  }

  renderDownload(download) {
    var metadataEl = '';
    var progressEl = '';

    if (download.state == 'progressing') {
      var status = download.isPaused
        ? 'Paused'
        : bytes(download.downloadSpeed || 0) + '/s';
      var controls = '';
      var cls = 'progressing';

      var cancelBtn = html`
        <button
          data-tooltip="Cancel download"
          aria-label="Cancel download"
          @click=${() => this.onCancelDownload(download)}
          class="transparent tooltip-left"
        >
          <i class="fa fa-stop"></i>
        </button>
      `;

      // The total is 0 while it isn't known (a server that sends the file compressed): show a
      // bar that moves without an end and only what has arrived, never "Infinity%".
      const progressPercentage = download.totalBytes
        ? Math.min(100, Math.floor((download.receivedBytes / download.totalBytes) * 100))
        : null;
      progressEl =
        progressPercentage === null
          ? html`<progress max="100"></progress>`
          : html`
              <progress max="100" value="${progressPercentage}">
                ${progressPercentage}%
              </progress>
            `;

      if (download.isPaused) {
        controls = html`
          ${cancelBtn}
          <button
            data-tooltip="Resume download"
            aria-label="Resume download"
            class="transparent tooltip-left"
            @click=${() => this.onResumeDownload(download)}
          >
            <i class="fa fa-play"></i>
          </button>
        `;
      } else {
        controls = html`
          ${cancelBtn}
          <button
            data-tooltip="Pause download"
            aria-label="Pause download"
            class="transparent tooltip-left"
            @click=${() => this.onPauseDownload(download)}
          >
            <i class="fa fa-pause"></i>
          </button>
        `;
      }

      metadataEl = html`
        <div class="metadata">
          ${progressEl} ${bytes(download.receivedBytes || 0)}
          ${download.totalBytes ? html`/ ${bytes(download.totalBytes)}` : ''} (${status})
        </div>
      `;
    } else {
      // actions
      var actions;
      if (!download.fileNotFound) {
        var removeBtn = html`
          <button
            data-tooltip="Remove from downloads"
            aria-label="Remove from downloads"
            @click=${(e) => this.onRemoveDownload(download)}
            class="transparent tooltip-left"
          >
            <i class="fa fa-times"></i>
          </button>
        `;

        actions = download.toAssets
          ? []
          : [
              html`
                <span
                  class="link show"
                  @click=${(e) => {
                    e.stopPropagation();
                    this.onShowDownload(download);
                  }}
                >
                  Show in folder
                </span>
              `,
            ];
        if (download.state === 'completed') actions.push(this.renderAssetAction(download));
      } else {
        actions = [html`<span>File not found (moved or deleted)</span>`];
      }

      metadataEl = html`
        <div class="metadata">
          <span>${bytes(download.totalBytes || download.receivedBytes || 0)}</span>
          ${actions}
        </div>
      `;
    }

    // render download
    return html`
      <div
        class="download ${cls}"
        @dblclick=${(e) => (download.toAssets ? null : this.onOpenDownload(download))}
      >
        <div class="title">
          <strong>${download.name}</strong>
          <span class="url">${toNiceDomain(download.url)}</span>
        </div>
        ${metadataEl}
        <div class="controls">${controls} ${removeBtn}</div>
      </div>
    `;
  }

  // A finished download can go into the Space's Assets (bg/ui/downloads.ts addToAssets); one saved
  // there from the page menu ("Save Link to Assets") only says so.
  renderAssetAction(download) {
    const asset = download.asset;
    if (asset?.state === 'adding') return html`<span>Adding to Assets…</span>`;
    if (asset?.state === 'added') {
      return html`
        <a class="link" href="nomad://assets/?id=${encodeURIComponent(asset.id)}" @click=${(e) => e.stopPropagation()}>
          ${download.toAssets ? 'Saved to Assets' : 'Added to Assets'}
        </a>
      `;
    }
    return html`
      ${asset?.state === 'failed' ? html`<span class="error">${asset.error}</span>` : ''}
      <span
        class="link"
        @click=${(e) => {
          e.stopPropagation();
          nomad.downloads.addToAssets(download.id).catch(() => {});
        }}
      >
        ${asset?.state === 'failed' ? 'Try again' : 'Add to Assets'}
      </span>
    `;
  }

  // events
  // =

  onUpdateDownload(download) {
    // patch data each time we get an update
    var target = this.downloads.find((d) => d.id === download.id);
    if (target) {
      // patch item
      for (var k in download) target[k] = download[k];
    } else {
      this.downloads.push(download);
    }
    this.requestUpdate();
  }

  onPauseDownload(download) {
    nomad.downloads.pause(download.id);
  }

  onResumeDownload(download) {
    nomad.downloads.resume(download.id);
  }

  onCancelDownload(download) {
    nomad.downloads.cancel(download.id);
  }

  onCopyDownloadLink(download) {
    writeToClipboard(download.url);
  }

  onShowDownload(download) {
    nomad.downloads.showInFolder(download.id).catch((err) => {
      download.fileNotFound = true;
      this.requestUpdate();
    });
  }

  onOpenDownload(download) {
    nomad.downloads.open(download.id).catch((err) => {
      download.fileNotFound = true;
      this.requestUpdate();
    });
  }

  onRemoveDownload(download) {
    nomad.downloads.remove(download.id);
    this.downloads.splice(this.downloads.indexOf(download), 1);
    this.requestUpdate();
  }
}

customElements.define('downloads-view', DownloadsView);
