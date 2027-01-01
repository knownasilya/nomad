import {
  LitElement,
  html,
} from 'lit';
import viewCSS from '../../css/views/general.css.js';
import * as toast from '../../../app-stdlib/js/com/toast.js';
import { defaultEngine, selectEngine, removeEngine } from '../../../../lib/search-engines';

class GeneralSettingsView extends LitElement {
  static get properties() {
    return {};
  }

  static get styles() {
    return viewCSS;
  }

  constructor() {
    super();
    this.browserEvents = undefined;
    this.settings = undefined;
    this.browserInfo = undefined;
    this.defaultProtocolSettings = undefined;
    this.listingSelfState = undefined;
  }

  get isAutoUpdateEnabled() {
    return this.settings && +this.settings.auto_update_enabled === 1;
  }

  get isRemoteUpdateEnabled() {
    return this.settings && +(this.settings.remote_update_enabled ?? 1) === 1;
  }

  get isPrereleaseUpdateEnabled() {
    return this.settings && +this.settings.auto_update_prerelease === 1;
  }

  async load() {
    // wire up events
    this.browserEvents = nomad.browser.createEventsStream();
    this.browserEvents.addEventListener(
      'updater-state-changed',
      this.onUpdaterStateChanged.bind(this)
    );
    this.browserEvents.addEventListener(
      'updater-error',
      this.onUpdaterError.bind(this)
    );

    // fetch data
    this.browserInfo = await nomad.browser.getInfo();
    this.settings = await nomad.browser.getSettings();
    this.defaultProtocolSettings =
      await nomad.browser.getDefaultProtocolSettings();
    console.log('loaded', {
      browserInfo: this.browserInfo,
      settings: this.settings,
      defaultProtocolSettings: this.defaultProtocolSettings,
    });
    this.requestUpdate();

    this.requestUpdate();
  }

  unload() {
    this.browserEvents.close();
  }

  // rendering
  // =

  render() {
    if (!this.browserInfo) return html``;
    return html`
      <link rel="stylesheet" href="nomad://assets/font-awesome.css" />
      ${this.renderDaemonStatus()}
      <div class="form-group">
        <h2 id="auto-updater">Auto Updater</h2>
        ${this.renderAutoUpdater()}
      </div>
      <div class="form-group">
        <h2>Tab Settings</h2>
        ${this.renderNavLayoutSettings()}
        ${this.renderOnStartupSettings()} ${this.renderNewTabSettings()}
        ${this.renderTabSettings()} ${this.renderDefaultZoomSettings()}
      </div>
      <div class="form-group">
        <h2>Browser Settings</h2>
        ${this.renderRunBackgroundSettings()} ${this.renderStartupSettings()}
        ${this.renderBatterySaverSettings()}
        ${this.renderProtocolSettings()} ${this.renderThemeSettings()}
      </div>
      <div class="form-group">
        <h2 id="notifications">Notifications</h2>
        ${this.renderNotificationSettings()}
      </div>
      <div class="form-group">
        <h2 id="search">Search Settings</h2>
        ${this.renderSearchSettings()} ${this.renderCrawlerSettings()}
      </div>
      <div class="form-group">
        <h2>Nomad Analytics</h2>
        ${this.renderAnalyticsSettings()}
      </div>
    `;
  }

  renderDaemonStatus() {
    if (this.browserInfo && !this.browserInfo.isDaemonActive) {
      return html`
        <div class="section warning">
          <h2>
            <span class="fas fa-exclamation-triangle"></span> The Hyperdrive
            Daemon is Not Active
          </h2>
          <p>The "daemon" runs Nomad's Hyperdrive networking.</p>
          <p>
            <button @click=${this.onClickRestartDaemon}>
              Restart the Daemon
            </button>
          </p>
        </div>
      `;
    }
  }

  renderAutoUpdater() {
    if (
      this.browserInfo &&
      !this.browserInfo.updater.isBrowserUpdatesSupported
    ) {
      return html`
        <div class="section">
          <p class="message info">
            Sorry! Nomad auto-updates are only supported on the production build
            for macOS and Windows.
          </p>

          <p>
            To get the most recent version of Nomad, you'll need to
            <a href="https://github.com/knownasilya/nomad">
              build Nomad from source</a
            >.
          </p>
        </div>
      `;
    }

    switch (this.browserInfo.updater.state) {
      default:
      case 'idle':
        return html` <div class="section">
          ${this.browserInfo.updater.error
            ? html`
                <div class="message error">
                  <i class="fa fa-exclamation-triangle"></i>
                  ${this.browserInfo.updater.error.message ||
                  this.browserInfo.updater.error}
                </div>
              `
            : ''}

          <div class="auto-updater">
            <p>
              <button
                class="btn btn-default"
                @click=${this.onClickCheckUpdates}
              >
                Check for updates
              </button>

              <span class="up-to-date">
                <span class="fa fa-check"></span>
                Nomad v${this.browserInfo.version} is up-to-date
              </span>
            </p>

            <p>${this.renderAutoUpdateCheckbox()}</p>
            <p>${this.renderPrereleaseCheckbox()}</p>
            <p>${this.renderRemoteUpdateCheckbox()}</p>
          </div>
        </div>`;

      case 'checking':
        return html` <div class="section">
          <div class="auto-updater">
            <p>
              <button class="btn" disabled>Checking for updates</button>
              <span class="version-info">
                <div class="spinner"></div>
                Checking for updates...
              </span>
            </p>

            <p>${this.renderAutoUpdateCheckbox()}</p>
            <p>${this.renderPrereleaseCheckbox()}</p>
            <p>${this.renderRemoteUpdateCheckbox()}</p>
          </div>
        </div>`;

      case 'downloading':
        return html` <div class="section">
          <div class="auto-updater">
            <p>
              <button class="btn" disabled>Updating</button>
              <span class="version-info">
                <span class="spinner"></span>
                Downloading the latest version of Nomad...
              </span>
            </p>
            <p>${this.renderAutoUpdateCheckbox()}</p>
            <p>${this.renderPrereleaseCheckbox()}</p>
            <p>${this.renderRemoteUpdateCheckbox()}</p>
          </div>
        </div>`;

      case 'downloaded':
        return html` <div class="section">
          <div class="auto-updater">
            <p>
              <button class="btn" @click=${this.onClickRestart}>
                Restart now
              </button>
              <span class="version-info">
                <i class="fa fa-arrow-circle-o-up"></i>
                <strong>New version available.</strong> Restart Nomad to
                install.
              </span>
            </p>
            <p>${this.renderAutoUpdateCheckbox()}</p>
            <p>${this.renderPrereleaseCheckbox()}</p>
            <p>${this.renderRemoteUpdateCheckbox()}</p>
          </div>
        </div>`;
    }
  }

  renderAutoUpdateCheckbox() {
    return html`<label>
      <input
        type="checkbox"
        ?checked=${this.isAutoUpdateEnabled}
        @click=${this.onToggleAutoUpdate}
      />
      Check for updates automatically
    </label>`;
  }

  renderRemoteUpdateCheckbox() {
    return html`<label>
      <input
        type="checkbox"
        ?checked=${this.isRemoteUpdateEnabled}
        @click=${this.onToggleRemoteUpdate}
      />
      Let my other devices update and restart Nomad
      <span class="hint"
        >Your phone can ask this computer to install the newest version and restart. Only devices
        linked to you can ask.</span
      >
    </label>`;
  }

  renderPrereleaseCheckbox() {
    return html`<label>
      <input
        type="checkbox"
        ?checked=${this.isPrereleaseUpdateEnabled}
        @click=${this.onTogglePrereleaseUpdate}
      />
      Get beta releases
      <span class="hint">Test builds, before everyone else gets them. They can have bugs.</span>
    </label>`;
  }

  renderTabSettings() {
    return html`
      <div class="section">
        <div class="radio-item">
          <input
            type="checkbox"
            id="newTabsInForeground"
            ?checked=${this.settings.new_tabs_in_foreground == 1}
            @change=${this.onNewTabsInForegroundToggle}
          />
          <label for="newTabsInForeground">
            When you open a link in a new tab, switch to it immediately
          </label>
        </div>
      </div>
    `;
  }

  renderOnStartupSettings() {
    return html`
      <div class="section">
        <p>When Nomad starts</p>

        <div class="radio-item">
          <input
            type="radio"
            id="customStartPage1"
            name="custom-start-page"
            value="blank"
            ?checked=${this.settings.custom_start_page === 'blank'}
            @change=${this.onCustomStartPageChange}
          />
          <label for="customStartPage1">Show a new tab</label>
        </div>
        <div class="radio-item">
          <input
            type="radio"
            id="customStartPage2"
            name="custom-start-page"
            value="previous"
            ?checked=${this.settings.custom_start_page === 'previous'}
            @change=${this.onCustomStartPageChange}
          />
          <label for="customStartPage2">
            Show tabs from your last session
          </label>
        </div>
      </div>
    `;
  }

  renderNavLayoutSettings() {
    const isSidebar = this.settings.tab_layout === 'sidebar';
    return html`
      <div class="section">
        <p>Navigation layout:</p>
        <div class="radio-item">
          <input
            type="radio"
            id="navLayoutTopBar"
            name="nav-layout"
            value="top-bar"
            ?checked=${!isSidebar}
            @change=${this.onNavLayoutChange}
          />
          <label for="navLayoutTopBar">Top bar (default)</label>
        </div>
        <div class="radio-item">
          <input
            type="radio"
            id="navLayoutSidebar"
            name="nav-layout"
            value="sidebar"
            ?checked=${isSidebar}
            @change=${this.onNavLayoutChange}
          />
          <label for="navLayoutSidebar">Sidebar</label>
        </div>
        ${isSidebar
          ? html`
              <div style="margin-top: 10px; padding-left: 22px;">
                <p style="margin: 0 0 6px;">Sidebar position:</p>
                <div class="radio-item">
                  <input
                    type="radio"
                    id="sidebarLeft"
                    name="sidebar-side"
                    value="left"
                    ?checked=${this.settings.sidebar_side !== 'right'}
                    @change=${this.onSidebarSideChange}
                  />
                  <label for="sidebarLeft">Left</label>
                </div>
                <div class="radio-item">
                  <input
                    type="radio"
                    id="sidebarRight"
                    name="sidebar-side"
                    value="right"
                    ?checked=${this.settings.sidebar_side === 'right'}
                    @change=${this.onSidebarSideChange}
                  />
                  <label for="sidebarRight">Right</label>
                </div>
                <p class="sidebar-hint">Drag the sidebar's edge to change its width.</p>
              </div>
            `
          : ''}
      </div>
    `;
  }

  // OS notifications on this computer (bg/ui/desktop-notifications.js, bg/hyper/inbox.js).
  renderNotificationSettings() {
    const item = (key, label, hint) => html`<p>
      <label>
        <input
          type="checkbox"
          ?checked=${+(this.settings[key] ?? 1) === 1}
          @change=${(e) => this.onToggleNotify(key, e.target.checked)}
        />
        ${label}
        <span class="hint">${hint}</span>
      </label>
    </p>`;
    return html`
      <div class="section notifications">
        ${item(
          'notify_prompts',
          'When the AI or a site is waiting for your answer',
          "If Nomad isn't in front, or the question is on another tab. Click the notification to go there."
        )}
        ${item(
          'notify_jobs',
          'AI Job results',
          'When a Job set to notify finishes, on whichever of your devices ran it.'
        )}
        ${item(
          'notify_calendar',
          'Calendar reminders',
          'When an event you or someone in your shared Space set a reminder on is coming up.'
        )}
        ${item(
          'notify_space_notices',
          'Notices from your shared Spaces',
          'When a Job someone else in a shared Space made tells everyone, like “bins go out tonight”.'
        )}
        ${item(
          'notify_chat',
          'Chat in your shared Spaces',
          'When someone mentions you, or answers in a thread you wrote in.'
        )}
        ${item(
          'inbox_notify',
          'Messages',
          'A new message from one of your contacts.'
        )}
      </div>
    `;
  }

  onToggleNotify(key, on) {
    this.settings[key] = on ? 1 : 0;
    this.requestUpdate();
    nomad.browser.setSetting(key, this.settings[key]);
    toast.create(on ? 'Notifications on' : 'Notifications off');
  }

  renderRunBackgroundSettings() {
    return html`
      <div class="section run-background">
        <p>
          Running in the background helps keep your data online even if you're
          not using Nomad.
        </p>

        <div class="radio-item">
          <input
            type="checkbox"
            id="runBackground"
            ?checked=${this.settings.run_background == 1}
            @change=${this.onRunBackgroundToggle}
          />
          <label for="runBackground">Let Nomad run in the background</label>
        </div>
      </div>
    `;
  }

  renderBatterySaverSettings() {
    // hosting_pause_battery_saver (bg/hyper/hosting-pause.ts): unset counts as on.
    const on = +(this.settings.hosting_pause_battery_saver ?? 1) !== 0;
    return html`
      <div class="section battery-saver">
        <p>
          In battery saver mode, Nomad stops sharing drives you host for other
          people. Your own drives keep syncing either way.
        </p>

        <div class="radio-item">
          <input
            type="checkbox"
            id="batterySaverPause"
            ?checked=${on}
            @change=${this.onBatterySaverPauseToggle}
          />
          <label for="batterySaverPause"
            >Pause hosting in battery saver mode</label
          >
        </div>
      </div>
    `;
  }

  renderStartupSettings() {
    return html`<div class="section on-startup">
      <p>
        When running in the background it's helpful to also have the browser
        open on startup of your computer.
      </p>

      <div class="radio-item">
        <input
          type="checkbox"
          id="onStart"
          ?checked=${this.settings.launch_on_startup == 1}
          @change=${this.onLaunchOnStartupToggle}
        />
        <label for="onStart">Launch Nomad on computer startup</label>
      </div>
    </div>`;
  }

  renderNewTabSettings() {
    return html`
      <div class="section">
        <p>When you create a new tab, show</p>

        <div>
          <input
            name="new-tab"
            id="newTab"
            type="text"
            value=${this.settings.new_tab || 'nomad://desktop/'}
            @input=${this.onNewTabChange}
            style="width: 300px"
          />
          <button @click=${this.onClickBrowseNewTab}>Browse...</button>
          <button @click=${this.onClickDefaultNewTab}>Use Default</button>
        </div>
      </div>
    `;
  }

  renderSearchSettings() {
    return html`
      <div class="section">
        <div class="search-settings-list">
          ${this.settings.search_engines.map((engine, i) => {
            const url = new URL(engine.url);
            const isDefault = engine === defaultEngine(this.settings.search_engines);

            return html` <div class="radio-item">
              <input
                type="radio"
                id="engine${i}"
                name="search-engine"
                value="${i}"
                ?checked="${isDefault}"
                @change="${this.onSearchEngineChange}"
              />
              <label for="engine${i}">
                ${engine.name} (${url.origin})
                ${this.settings.search_engines.length === 1
                  ? ''
                  : html`
                      <a
                        role="button"
                        @click="${() => this.removeSearchEngine(i)}"
                        data-tooltip="Remove"
                        title="Remove ${engine.name}"
                        aria-label="Remove ${engine.name}"
                      >
                        <span class="fas fa-fw fa-times"></span>
                      </a>
                    `}
              </label>
            </div>`;
          })}
        </div>
        <form @submit=${this.onAddSearchEngine}>
          <input
            type="text"
            placeholder="Name"
            id="custom-engine-name"
            required
          />
          <input type="url" placeholder="URL" id="custom-engine-url" required />
          <button type="submit">Add</button>
        </form>
      </div>
    `;
  }

  // The discovery crawler behind nomad://search (bg/hyper/crawler-host.js). The setting syncs to
  // the user's other Devices.
  renderCrawlerSettings() {
    return html`
      <div class="section">
        <p>
          The search crawler finds drives that their owners listed, so you can
          search them at <code>nomad://search</code>. This setting applies to all
          your devices. To search other indexes too, add them as sources from
          the sliders button on that page.
        </p>

        <div class="radio-item">
          <input
            type="checkbox"
            id="crawlerEnabled"
            ?checked=${this.settings.crawler_enabled == 1}
            @change=${this.onCrawlerToggle}
          />
          <label for="crawlerEnabled">Run the search crawler</label>
        </div>
      </div>
    `;
  }

  renderDefaultZoomSettings() {
    const opt = (v, label) => html`
      <option value=${v} ?selected=${v === this.settings.default_zoom}>
        ${label}
      </option>
    `;
    return html`
      <div class="section">
        <p>Pages should use the following "zoom" setting by default:</p>

        <div>
          <select @change=${this.onChangeDefaultZoom}>
            ${opt(-3, '25%')} ${opt(-2.5, '33%')} ${opt(-2, '50%')}
            ${opt(-1.5, '67%')} ${opt(-1, '75%')} ${opt(-0.5, '90%')}
            ${opt(0, '100%')} ${opt(0.5, '110%')} ${opt(1, '125%')}
            ${opt(1.5, '150%')} ${opt(2, '175%')} ${opt(2.5, '200%')}
            ${opt(3, '250%')} ${opt(3.5, '300%')} ${opt(4, '400%')}
            ${opt(4.5, '500%')}
          </select>
        </div>
      </div>
    `;
  }

  renderProtocolSettings() {
    const toggleRegistered = (protocol) => {
      // update and optimistically render
      this.defaultProtocolSettings[protocol] =
        !this.defaultProtocolSettings[protocol];

      if (this.defaultProtocolSettings[protocol]) {
        nomad.browser.setAsDefaultProtocolClient(protocol);
      } else {
        nomad.browser.removeAsDefaultProtocolClient(protocol);
      }
      toast.create('Setting updated');
      this.requestUpdate();
    };

    return html` <div class="section">
      <p>Set Nomad as the default browser for:</p>

      ${Object.keys(this.defaultProtocolSettings).map(
        (proto) => html`
          <div class="radio-item">
            <input
              id="proto-${proto}"
              ?checked=${this.defaultProtocolSettings[proto]}
              type="checkbox"
              @change=${() => toggleRegistered(proto)}
            />
            <label for="proto-${proto}">
              <span class="text">
                ${proto === 'http' ? 'Web links (http:// and https://)' : `${proto}:// links`}
              </span>
            </label>
          </div>
        `
      )}
    </div>`;
  }

  renderThemeSettings() {
    return html`
      <div class="section">
        <p>Browser theme:</p>

        <div class="radio-item">
          <input
            type="radio"
            id="browserTheme1"
            name="browser-theme"
            value="system"
            ?checked=${this.settings.browser_theme === 'system'}
            @change=${this.onBrowserThemeChange}
          />
          <label for="browserTheme1"> Default (use system value) </label>
        </div>
        <div class="radio-item">
          <input
            type="radio"
            id="browserTheme2"
            name="browser-theme"
            value="light"
            ?checked=${this.settings.browser_theme === 'light'}
            @change=${this.onBrowserThemeChange}
          />
          <label for="browserTheme2"> Light mode </label>
        </div>
        <div class="radio-item">
          <input
            type="radio"
            id="browserTheme3"
            name="browser-theme"
            value="dark"
            ?checked=${this.settings.browser_theme === 'dark'}
            @change=${this.onBrowserThemeChange}
          />
          <label for="browserTheme3"> Dark mode </label>
        </div>
      </div>
    `;
  }

  renderAnalyticsSettings() {
    const toggle = () => {
      // update and optimistically render
      this.settings.analytics_enabled =
        this.settings.analytics_enabled == 1 ? 0 : 1;
      nomad.browser.setSetting(
        'analytics_enabled',
        this.settings.analytics_enabled
      );
      this.requestUpdate();
      toast.create('Setting updated');
    };

    return html` <div class="section analytics">
      <div class="radio-item">
        <input
          id="enable-analytics"
          ?checked=${this.settings.analytics_enabled == 1}
          type="checkbox"
          @change=${toggle}
        />
        <label for="enable-analytics">
          <span> Enable analytics </span>
        </label>
      </div>

      <div class="message">
        <p>
          Help us know how we${"'"}re doing! Enabling analytics will send us the
          following information once a week:
        </p>

        <ul>
          <li>An anonymous ID</li>
          <li>Your Nomad version, e.g. ${this.browserInfo.version}</li>
          <li>Your operating system, e.g. Windows 10</li>
        </ul>
      </div>
    </div>`;
  }

  // events
  // =

  onUpdaterStateChanged(e) {
    console.debug('onUpdaterStateChanged', e);
    if (!this.browserInfo) {
      return;
    }
    this.browserInfo.updater.state = e.state;
    this.browserInfo.updater.error = false;
    this.requestUpdate();
  }

  async onUpdaterError(err) {
    console.debug('onUpdaterError', err);
    if (!this.browserInfo) {
      return;
    }
    this.browserInfo = await nomad.browser.getInfo();
    this.requestUpdate();
  }

  onClickCheckUpdates() {
    // trigger check
    nomad.browser.checkForUpdates();
  }

  onClickRestart() {
    nomad.browser.restartBrowser();
  }

  onTogglePrereleaseUpdate() {
    this.settings.auto_update_prerelease = this.isPrereleaseUpdateEnabled
      ? 0
      : 1;
    this.requestUpdate();
    nomad.browser.setSetting(
      'auto_update_prerelease',
      this.settings.auto_update_prerelease
    );
    toast.create('Setting updated');
    if (this.settings.auto_update_prerelease) {
      nomad.browser.checkForUpdates();
    }
  }

  onToggleRemoteUpdate() {
    this.settings.remote_update_enabled = this.isRemoteUpdateEnabled ? 0 : 1;
    this.requestUpdate();
    nomad.browser.setSetting(
      'remote_update_enabled',
      this.settings.remote_update_enabled
    );
    toast.create('Setting updated');
  }

  onToggleAutoUpdate() {
    this.settings.auto_update_enabled = this.isAutoUpdateEnabled ? 0 : 1;
    this.requestUpdate();
    nomad.browser.setSetting(
      'auto_update_enabled',
      this.settings.auto_update_enabled
    );
    toast.create('Setting updated');
  }

  onCustomStartPageChange(e) {
    this.settings.custom_start_page = e.target.value;
    nomad.browser.setSetting(
      'custom_start_page',
      this.settings.custom_start_page
    );
    toast.create('Setting updated');
  }

  onBrowserThemeChange(e) {
    this.settings.browser_theme = e.target.value;
    nomad.browser.setSetting('browser_theme', this.settings.browser_theme);
    toast.create('Setting updated');
  }

  onNewTabsInForegroundToggle(e) {
    this.settings.new_tabs_in_foreground =
      this.settings.new_tabs_in_foreground == 1 ? 0 : 1;
    nomad.browser.setSetting(
      'new_tabs_in_foreground',
      this.settings.new_tabs_in_foreground
    );
    toast.create('Setting updated');
  }

  onNavLayoutChange(e) {
    this.settings.tab_layout = e.target.value;
    nomad.browser.setSetting('tab_layout', this.settings.tab_layout);
    toast.create('Setting updated');
    this.requestUpdate();
  }

  onSidebarSideChange(e) {
    this.settings.sidebar_side = e.target.value;
    nomad.browser.setSetting('sidebar_side', this.settings.sidebar_side);
    toast.create('Setting updated');
    this.requestUpdate();
  }

  onCrawlerToggle(e) {
    this.settings.crawler_enabled = e.target.checked ? 1 : 0;
    nomad.browser.setSetting('crawler_enabled', this.settings.crawler_enabled);
    toast.create(e.target.checked ? 'Search crawler on' : 'Search crawler off');
  }

  onRunBackgroundToggle(e) {
    this.settings.run_background = this.settings.run_background == 1 ? 0 : 1;
    nomad.browser.setSetting('run_background', this.settings.run_background);
    toast.create('Setting updated');
  }

  onBatterySaverPauseToggle(e) {
    const on = e.target.checked;
    this.settings.hosting_pause_battery_saver = on ? 1 : 0;
    nomad.browser.setSetting('hosting_pause_battery_saver', on ? 1 : 0);
    toast.create(
      on
        ? 'Hosting pauses in battery saver mode'
        : 'Hosting goes on in battery saver mode'
    );
  }

  async onLaunchOnStartupToggle(e) {
    const desiredState = e.target.checked;
    nomad.browser.setSetting('launch_on_startup', desiredState ? 1 : 0);
    await nomad.browser.setRunOnStartup(desiredState);
    toast.create('Setting updated');
  }

  onNewTabChange(e) {
    this.settings.new_tab = e.target.value;
    nomad.browser.setSetting('new_tab', this.settings.new_tab);
    toast.create('Setting updated');
  }

  async onClickBrowseNewTab(e) {
    var sel = await nomad.shell.selectFileDialog({
      allowMultiple: false,
    });
    if (sel) {
      this.settings.new_tab = sel[0].url;
      nomad.browser.setSetting('new_tab', this.settings.new_tab);
      toast.create('Setting updated');
      this.requestUpdate();
    }
  }

  onClickDefaultNewTab(e) {
    this.settings.new_tab = 'nomad://desktop/';
    nomad.browser.setSetting('new_tab', this.settings.new_tab);
    toast.create('Setting updated');
    this.requestUpdate();
  }

  onSearchEngineChange(e) {
    this.settings.search_engines = selectEngine(this.settings.search_engines, +e.target.value);
    nomad.browser.setSetting('search_engines', this.settings.search_engines);
    toast.create('Setting updated');
    this.requestUpdate();
  }

  removeSearchEngine(i) {
    // removing the default makes the first one left the default (lib/search-engines.ts)
    this.settings.search_engines = removeEngine(this.settings.search_engines, i);
    nomad.browser.setSetting('search_engines', this.settings.search_engines);
    toast.create('Setting updated');
    this.requestUpdate();
  }

  onAddSearchEngine(e) {
    e.preventDefault();
    const name = this.shadowRoot.getElementById('custom-engine-name');
    const url = this.shadowRoot.getElementById('custom-engine-url');
    this.settings.search_engines.push({ name: name.value, url: url.value });
    nomad.browser.setSetting('search_engines', this.settings.search_engines);
    name.value = '';
    url.value = '';
    this.requestUpdate();
  }

  onChangeDefaultZoom(e) {
    this.settings.default_zoom = +e.currentTarget.value;
    nomad.browser.setSetting('default_zoom', this.settings.default_zoom);
    toast.create('Setting updated');
  }

  async onClickRestartDaemon(e) {
    let el = e.currentTarget;
    el.innerHTML = '<span class="spinner"></span>';
    await nomad.browser.reconnectHyperdriveDaemon();
    this.browserInfo = await nomad.browser.getInfo();
    this.requestUpdate();
  }

  async onClickAddSiteToNomadNetwork(e) {
    this.listingSelfState = 'attempting';
    this.requestUpdate();

    await nomad.browser.addProfileToNomadNetwork();
    this.isProfileListedInNomadNetwork = true;
    this.listingSelfState = 'done';
    this.requestUpdate();
  }

}
customElements.define('general-settings-view', GeneralSettingsView);
