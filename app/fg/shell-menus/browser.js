import { LitElement, html, css } from 'lit';
import { repeat } from 'lit/directives/repeat.js';
import * as bg from './bg-process-rpc';
import commonCSS from './common.css';

class BrowserMenu extends LitElement {
  static get properties() {
    return {
      submenu: { type: String },
    };
  }

  constructor() {
    super();
    this.submenu = '';
    this.isDarwin = false;
  }

  reset() {
    this.submenu = '';
  }

  async init() {
    await this.requestUpdate();
    let browserInfo = await bg.beakerBrowser.getInfo();
    this.browserInfo = browserInfo;
    this.isDarwin = browserInfo.platform === 'darwin';
    await this.requestUpdate();
    this.daemonStatus = await bg.beakerBrowser.getDaemonStatus();
    this.requestUpdate();
  }

  render() {
    // auto-updater
    var autoUpdaterEl = html``;
    if (
      this.browserInfo &&
      this.browserInfo.updater.isBrowserUpdatesSupported &&
      this.browserInfo.updater.state === 'downloaded'
    ) {
      autoUpdaterEl = html`
        <div class="section auto-updater">
          <div class="menu-item auto-updater" @click=${this.onClickRestart}>
            <i class="fa fa-arrow-circle-up"></i>
            <span class="label">Restart to update Nomad</span>
          </div>
        </div>
      `;
    }

    if (this.submenu === 'developer') return this.renderDeveloper();

    return html`
      <link rel="stylesheet" href="nomad://assets/font-awesome.css" />
      <div class="wrapper">
        ${autoUpdaterEl}

        <div class="section">
          <div class="menu-item" @click=${(e) => this.onNewHyperdrive()}>
            <i class="fas fa-plus"></i>
            <span class="label">New Hyperdrive...</span>
          </div>

          <div class="menu-item" @click=${(e) => this.onNewHyperdriveFromFolder(e)}>
            <i class="fas fa-file-upload"></i>
            <span class="label">New Hyperdrive From Folder...</span>
          </div>
        </div>

        <div class="section">
          <div class="menu-item" @click=${(e) => this.onOpenPage(e, 'hyper://private')}>
            <i class="fas fa-lock"></i>
            <span class="label">My Private Drive</span>
          </div>
        </div>

        <div class="section">
          <div class="menu-item" @click=${(e) => this.onOpenPage(e, 'nomad://library')}>
            <img class="favicon" src="asset:favicon:nomad://library/" />
            <span class="label">My Library</span>
          </div>

          <div class="menu-item" @click=${(e) => this.onOpenPage(e, 'nomad://history')}>
            <img class="favicon" src="asset:favicon:nomad://history/" />
            <span class="label">History</span>
          </div>

          <div class="menu-item" @click=${(e) => this.onOpenPage(e, 'nomad://reader')}>
            <img class="favicon" src="asset:favicon:nomad://reader/" />
            <span class="label">Reader</span>
          </div>

          <div class="menu-item" @click=${(e) => this.onOpenPage(e, 'nomad://messages')}>
            <img class="favicon" src="asset:favicon:nomad://messages/" />
            <span class="label">Messages</span>
          </div>

          <div class="menu-item" @click=${(e) => this.onOpenPage(e, 'nomad://chat')}>
            <img class="favicon" src="asset:favicon:nomad://chat/" />
            <span class="label">Chat</span>
          </div>

          <div class="menu-item" @click=${(e) => this.onOpenPage(e, 'nomad://notes')}>
            <img class="favicon" src="asset:favicon:nomad://notes/" />
            <span class="label">Notes</span>
          </div>

          <div class="menu-item" @click=${(e) => this.onOpenPage(e, 'nomad://calendar')}>
            <img class="favicon" src="asset:favicon:nomad://calendar/" />
            <span class="label">Calendar</span>
          </div>

          <div class="menu-item" @click=${(e) => this.onOpenPage(e, 'nomad://assets')}>
            <img class="favicon" src="asset:favicon:nomad://assets/" />
            <span class="label">Assets</span>
          </div>

          <div class="menu-item" @click=${(e) => this.onOpenPage(e, 'nomad://tv')}>
            <img class="favicon" src="asset:favicon:nomad://tv/" />
            <span class="label">TV Mode</span>
          </div>

          <div class="menu-item" @click=${(e) => this.onOpenPage(e, 'nomad://ai')}>
            <img class="favicon" src="asset:favicon:nomad://ai/" />
            <span class="label">AI</span>
          </div>

          <div class="menu-item" @click=${(e) => this.onOpenPage(e, 'nomad://search')}>
            <img class="favicon" src="asset:favicon:nomad://search/" />
            <span class="label">Search</span>
          </div>

          <div class="menu-item" @click=${(e) => this.onOpenPage(e, 'nomad://settings')}>
            <img class="favicon" src="asset:favicon:nomad://settings/" />
            <span class="label">Settings</span>
          </div>
        </div>

        <div class="section">
          <div class="menu-item" @click=${() => this.onShowSubmenu('developer')}>
            <i class="fas fa-fw fa-code"></i>
            <span class="label">Developer</span>
            <i class="fas fa-angle-right more"></i>
          </div>
        </div>

        <div class="section">
          <div class="menu-item" @click=${(e) => this.onPrint()}>
            <i class="fas fa-print"></i>
            <span class="label">Print</span>
          </div>

          <div
            class="menu-item"
            @click=${(e) => this.onOpenPage(e, 'https://nomad.pages.dev/docs/api/')}
          >
            <i class="far fa-life-ring"></i>
            <span class="label">Help</span>
          </div>
        </div>

        ${this.daemonStatus?.active
          ? html`
              <div class="network-status">
                <div class="network-status-title">Network Status</div>
                <div class="network-status-line">
                  <span class="fa-fw fas fa-network-wired"></span>
                  ${this.daemonStatus.connections === 0
                    ? 'No connections'
                    : `${this.daemonStatus.connections} peer${this.daemonStatus.connections === 1 ? '' : 's'}`}
                </div>
                ${this.daemonStatus.connections > 0
                  ? html`
                      <div class="network-status-line">
                        ${this.daemonStatus.relayed
                          ? html`<span class="fa-fw fas fa-exchange-alt"></span> Via relay`
                          : html`<span class="fa-fw fas fa-check"></span> Direct`}
                      </div>
                    `
                  : ''}
              </div>
            `
          : ''}
      </div>
    `;
  }

  // The tools for building and debugging sites, in this menu's place. The toggles run the window
  // menu's own Developer items, so the two stay the same.
  renderDeveloper() {
    const mac = this.isDarwin;
    return html`
      <link rel="stylesheet" href="nomad://assets/font-awesome.css" />
      <div class="wrapper">
        <div class="header">
          <button class="btn" title="Back" aria-label="Back" @click=${() => this.onShowSubmenu('')}>
            <i class="fas fa-angle-left"></i>
          </button>
          <h2>Developer</h2>
        </div>

        <div class="section">
          <div class="menu-item" @click=${this.onClickMenuItem('Developer', 'toggleDevTools')}>
            <i class="fas fa-fw fa-tools"></i>
            <span class="label">Toggle DevTools</span>
            <span class="shortcut">${mac ? '⌥⌘I' : 'Ctrl+Shift+I'}</span>
          </div>

          <div class="menu-item" @click=${this.onClickMenuItem('Developer', 'toggleEditor')}>
            <i class="fas fa-fw fa-edit"></i>
            <span class="label">Toggle Editor</span>
            <span class="shortcut">${mac ? '⌘B' : 'Ctrl+B'}</span>
          </div>

          <div class="menu-item" @click=${this.onClickMenuItem('Developer', 'toggleTerminal')}>
            <i class="fas fa-fw fa-terminal"></i>
            <span class="label">Toggle Terminal</span>
            <span class="shortcut">${mac ? '⌃`' : 'Ctrl+`'}</span>
          </div>

          <div
            class="menu-item"
            @click=${this.onClickMenuItem('Developer', 'toggleHypercoreDevtools')}
          >
            <i class="fas fa-fw fa-network-wired"></i>
            <span class="label">Toggle Hypercore Devtools</span>
          </div>
        </div>

        <div class="section">
          <div class="menu-item" @click=${(e) => this.onOpenPage(e, 'nomad://webmcp')}>
            <i class="fas fa-fw fa-plug"></i>
            <span class="label">WebMCP Inspector</span>
          </div>

          <div class="menu-item" @click=${(e) => this.onOpenPage(e, 'nomad://objects')}>
            <i class="fas fa-fw fa-cubes"></i>
            <span class="label">Objects Inspector</span>
          </div>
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

  onShowSubmenu(v) {
    this.submenu = v;
  }

  onOpenNewTab() {
    bg.shellMenus.createTab();
    bg.shellMenus.close();
  }

  onClickMenuItem(menu, id) {
    return async (e) => {
      bg.shellMenus.triggerWindowMenuItemById(menu, id);
      bg.shellMenus.close();
    };
  }

  async onNewHyperdrive() {
    bg.shellMenus.close();
    const url = await bg.fs.createDrive();
    bg.beakerBrowser.openUrl(url, {
      setActive: true,
      addedPaneUrls: ['nomad://editor/'],
    });
  }

  async onNewHyperdriveFromFolder(e) {
    bg.shellMenus.close();

    var folder = await bg.beakerBrowser.showOpenDialog({
      title: 'Select folder',
      buttonLabel: 'Use folder',
      properties: ['openDirectory'],
    });
    if (!folder || !folder.length) return;

    var url = await bg.fs.createDrive({
      title: folder[0].split('/').pop(),
      prompt: false,
    });
    await bg.fs.importFromFilesystem({ src: folder[0], dst: url });

    bg.beakerBrowser.openUrl(url, { setActive: true });
  }

  onPrint(e) {
    bg.views.print('active');
  }

  onOpenPage(e, url) {
    bg.shellMenus.createTab(url);
    bg.shellMenus.close();
  }

  onClickRestart() {
    bg.shellMenus.close();
    bg.beakerBrowser.restartBrowser();
  }
}
BrowserMenu.styles = [
  commonCSS,
  css`
    .wrapper {
      width: 250px;
    }

    .wrapper::-webkit-scrollbar {
      display: none;
    }

    .section:last-child {
      border-bottom: 0;
    }

    .section.auto-updater {
      padding-bottom: 0;
      border-bottom: 0;
    }

    .section.gray {
      padding: 2px 0;
      background: #f5f5fa;
    }

    .section.gray .menu-item:hover {
      background: #e5e5ee;
    }

    .section.scrollable {
      max-height: 400px;
      overflow-y: auto;
    }

    .menu-item-group {
      display: flex;
      padding: 0 2px;
    }

    .menu-item-group > .menu-item:first-child {
      padding-right: 8px;
    }

    .menu-item-group > .menu-item:last-child {
      padding-left: 8px;
    }

    .menu-item-group > .menu-item .shortcut {
      padding-left: 10px;
    }

    .menu-item {
      height: 32px;
    }

    .menu-item[disabled] {
      color: #99a;
    }

    .menu-item[disabled]:hover {
      background: none;
    }

    .menu-item.auto-updater {
      height: 35px;
      background: #dcedc8;
      border-top: 1px solid #c5e1a5;
      border-bottom: 1px solid #c5e1a5;
      color: #000;
    }

    .menu-item.auto-updater i {
      color: #7cb342;
    }

    .menu-item.auto-updater:hover {
      background: #d0e7b5;
    }

    .menu-item i.more {
      margin-left: auto;
      padding-right: 0;
      text-align: right;
    }

    .menu-item i {
      color: var(--text-color--menu-item-icon--light);
    }

    .menu-item .more,
    .menu-item .shortcut {
      color: var(--text-color--menu-item-icon--light);
      margin-left: auto;
    }

    .menu-item .shortcut {
      font-size: 12px;
      -webkit-font-smoothing: antialiased;
    }

    .network-status {
      padding: 8px;
      background: var(--bg-color--bgtabs--main);
    }

    .network-status-title {
      font-size: 11px;
      font-weight: bold;
      padding: 0 3px 3px;
    }

    .network-status-line {
      font-size: 12px;
      white-space: nowrap;
      color: inherit;
      margin: 5px 2px 0;
    }

    .network-status-line .fa-fw,
    .network-status .help .fa-fw {
      margin: 0 5px;
    }

    .network-status .fa-exclamation-triangle {
      color: #ff8f00;
    }

    .network-status .help {
      margin: 5px 2px 0;
    }

    .network-status .help a {
      text-decoration: none;
      color: inherit;
    }

    .network-status .help a:hover {
      text-decoration: underline;
    }
  `,
];

customElements.define('browser-menu', BrowserMenu);
