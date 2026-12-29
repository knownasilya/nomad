import { LitElement, html, css } from 'lit';
import * as bg from './bg-process-rpc';
import commonCSS from './common.css';
import { writeToClipboard } from '../lib/event-handlers';
import { isHyperOrPearUrl } from '../../lib/urls';
import { articleUrl } from '../../../shared/reader-articles.mjs';

class SiteMenu extends LitElement {
  static get properties() {
    return {};
  }

  constructor() {
    super();
  }

  reset() {
    this.submenu = '';
    this.url = undefined;
    this.mods = null;
    this.driveInfo = undefined;
    this.access = [];
    clearTimeout(this.accessTimer);
  }

  async init(params) {
    this.url = params.url;
    this.mods = params.mods || null;
    this.access = [];
    this.requestUpdate();
    if (params.pageAccess?.recent) this.loadAccess();

    if (isHyperOrPearUrl(this.url)) {
      try {
        this.driveInfo = await bg.fs.getInfo(this.url);
      } catch (e) {
        console.debug(e);
      }
      this.requestUpdate();
    }
  }

  // What used the page (bg/ui/page-access.ts). While one of them is at work, read again every few
  // seconds the menu stays open, so "now" turns into "just now" when it ends.
  async loadAccess() {
    clearTimeout(this.accessTimer);
    try {
      this.access = (await bg.views.getPageAccess('active')) || [];
    } catch (e) {
      console.debug(e);
      this.access = [];
    }
    this.requestUpdate();
    if (this.access.some((r) => r.live)) {
      this.accessTimer = setTimeout(() => this.isConnected && this.url && this.loadAccess(), 2000);
    }
  }

  render() {
    return html`
      <link rel="stylesheet" href="nomad://assets/font-awesome.css" />
      <div class="wrapper ${this.access.length ? 'wide' : ''}">
        ${this.access.length ? this.renderAccess() : ''}
        ${articleUrl(this.url)
          ? html`
              <div class="section">
                <div
                  class="menu-item"
                  @click=${this.onSaveToReader}
                  title="Keep this page in Reader. The AI sorts it into topics."
                >
                  <i class="fas fa-bookmark"></i>
                  <span class="label">Save to Reader</span>
                </div>
              </div>
            `
          : ''}
        ${this.mods ? this.renderModsItem() : ''}
        ${this.driveInfo
          ? html`
              <div class="section">
                <div class="menu-item" @click=${this.onCopyDriveKey}>
                  <i class="fas fa-fingerprint"></i>
                  <span class="label">Copy Drive Key</span>
                </div>
              </div>
            `
          : ''}
        ${this.driveInfo
          ? html`
              <div class="section">
                <div class="menu-item" @click=${this.onToggleLiveReload}>
                  <i class="fas fa-bolt"></i>
                  <span class="label">Toggle Live Reloading</span>
                </div>
                ${this.driveInfo.writable
                  ? html`
                      <div class="section">
                        <div class="menu-item" @click=${this.onSync}>
                          <i class="far fa-folder-open"></i>
                          <span class="label">Sync with Local Folder</span>
                        </div>
                      </div>
                    `
                  : ''}
              </div>
            `
          : ''}
      </div>
    `;
  }

  renderAccess() {
    return html`
      <div class="section access">
        <div class="section-title">Using this page</div>
        ${this.access.map(
          (row) => html`
            <div
              class="menu-item access-row ${row.live ? 'live' : ''} ${row.open ? '' : 'static'}"
              title=${row.tip}
              @click=${() => this.onOpenAccess(row)}
            >
              <i class=${row.icon}></i>
              <span class="access-text">
                <span class="label">${row.title}</span>
                <span class="sub">${row.live ? html`<span class="dot"></span>` : ''}${row.detail}</span>
                ${row.doing ? html`<span class="sub doing">${row.doing}</span>` : ''}
                ${row.via ? html`<span class="sub">${row.via}</span>` : ''}
              </span>
              ${row.canStop
                ? html`<button
                    class="stop"
                    title="Stop it"
                    aria-label="Stop it"
                    @click=${(e) => this.onStopAccess(e, row)}
                  >
                    <i class="fas fa-stop"></i>
                  </button>`
                : ''}
            </div>
          `
        )}
      </div>
    `;
  }

  // Mods (ADR-0023): opens the Mods menu in this menu's place.
  renderModsItem() {
    const { count, on } = this.mods;
    return html`
      <div class="section">
        <div
          class="menu-item"
          @click=${this.onOpenMods}
          title="Hide parts of this site, restyle it, or run your own script"
        >
          <i class="fas fa-magic ${on > 0 ? 'active' : ''}"></i>
          <span class="label">Mods</span>
          ${count ? html`<span class="detail">${on} of ${count} on</span>` : ''}
          <i class="fas fa-angle-right more"></i>
        </div>
      </div>
    `;
  }

  // events
  // =

  updated() {
    // adjust dimensions based on rendering
    var width = this.shadowRoot.querySelector('div').clientWidth | 0;
    var height = this.shadowRoot.querySelector('div').clientHeight | 0;
    bg.shellMenus.resizeSelf({ width, height });
  }

  onOpenPage(e, url) {
    bg.shellMenus.createTab(url);
    bg.shellMenus.close();
  }

  // Reader's saved articles (ADR-0033): bg reads the tab and shows a toast.
  onSaveToReader() {
    bg.shellMenus.close();
    bg.views.saveToReader('active');
  }

  onOpenAccess(row) {
    if (!row.open) return;
    bg.views.openPageAccess('active', row.key);
    bg.shellMenus.close();
  }

  async onStopAccess(e, row) {
    e.stopPropagation();
    await bg.views.stopPageAccess('active', row.key).catch(() => false);
    setTimeout(() => this.loadAccess(), 300);
  }

  onOpenMods() {
    bg.shellMenus.switchMenu('mods', { url: this.url });
  }

  onCopyDriveKey() {
    writeToClipboard(this.driveInfo.key);
    bg.shellMenus.close();
  }

  onToggleLiveReload() {
    bg.views.toggleLiveReloading('active');
    bg.shellMenus.close();
  }

  async onSync() {
    await bg.folderSync.syncDialog(this.driveInfo.url);
    await bg.beakerBrowser.refreshTabState();
  }
}
SiteMenu.styles = [
  commonCSS,
  css`
    .wrapper {
      width: 230px;
    }

    .wrapper.wide {
      width: 280px;
    }

    .wrapper::-webkit-scrollbar {
      display: none;
    }

    .section:last-child {
      border-bottom: 0;
    }

    .menu-item {
      height: 40px;
    }

    .menu-item i.active {
      color: #2864dc;
    }

    .menu-item .detail {
      margin-left: auto;
      padding-left: 8px;
      font-size: 12px;
      color: var(--text-color--menu-item-icon--light);
    }

    .menu-item .detail + i.more {
      margin-left: 0;
      width: 20px;
    }

    .section-title {
      padding: 2px 15px 4px;
      font-size: 11px;
      font-weight: 600;
      color: var(--text-color--menu-item-icon--light);
    }

    .menu-item.access-row {
      white-space: normal;
      height: auto;
      min-height: 40px;
      padding-top: 5px;
      padding-bottom: 5px;
      align-items: flex-start;
    }

    .menu-item.access-row.static:hover {
      background: none;
    }

    .menu-item.access-row > i {
      margin-top: 2px;
    }

    .menu-item.access-row.live > i {
      color: #2864dc;
    }

    .access-text {
      display: flex;
      flex-direction: column;
      min-width: 0;
      flex: 1;
    }

    .access-text .label {
      white-space: normal;
    }

    .access-text .sub {
      font-size: 11.5px;
      line-height: 15px;
      color: var(--text-color--menu-item-icon--light);
      white-space: normal;
      overflow-wrap: anywhere;
    }

    .access-text .doing {
      font-style: italic;
    }

    .dot {
      display: inline-block;
      width: 6px;
      height: 6px;
      margin-right: 5px;
      border-radius: 50%;
      background: #2864dc;
      vertical-align: 1px;
    }

    button.stop {
      flex: 0 0 auto;
      margin: 2px 0 0 6px;
      width: 24px;
      height: 24px;
      border: 0;
      border-radius: 4px;
      background: transparent;
      cursor: pointer;
    }

    button.stop i {
      width: auto;
      margin: 0;
      padding: 0;
      font-size: 11px;
      color: var(--text-color--menu-item-icon);
    }

    button.stop:hover {
      background: var(--bg-color--header-btn--hover);
    }

    button.stop:hover i {
      color: #d0342c;
    }

    @media (prefers-color-scheme: dark) {
      .menu-item.access-row.live > i,
      .dot {
        color: #8fb3ff;
      }
      .dot {
        background: #8fb3ff;
      }
    }
  `,
];

customElements.define('site-menu', SiteMenu);
