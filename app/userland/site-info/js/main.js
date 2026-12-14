import {
  LitElement,
  html,
} from 'lit';
import { classMap } from 'lit/directives/class-map.js';
import { toNiceDomain } from '../../app-stdlib/js/strings.js';
import { writeToClipboard } from '../../app-stdlib/js/clipboard.js';
import * as contextMenu from '../../app-stdlib/js/com/context-menu.js';
import * as toast from '../../app-stdlib/js/com/toast.js';
import * as nomadPermissions from '../../../lib/permissions';
import mainCSS from '../css/main.css.js';
import { nameTarget, normalizeName, suggestName } from '../../../../shared/names.mjs';
import './com/site-perms.js';
import './com/shared-files.js';
import './com/identity.js';
import './com/drive-forks.js';
import './com/drive-editors.js';
import './com/drive-online.js';
import './com/drive-ai.js';
import { aiOriginsElement } from '../../app-stdlib/js/ai-origin.js';
import { parseInviteUrl } from '../../../../shared/drive-invites.mjs';

const isHyperHashRegex = /^[a-z0-9]{64}/i;

class SiteInfoApp extends LitElement {
  static get properties() {
    return {
      url: { type: String },
      view: { type: String },
      user: { type: Object },
      isLoading: { type: Boolean },
      info: { type: Object },
      cert: { type: Object },
      requestedPerms: { type: Object },
      forks: { type: Array },
      names: { type: Array }, // the user's names for this page (nomad.vault.namesForUrl)
      naming: { type: Object }, // { value, previous, inSpace, error } while the name field is open
      edit: { type: Object }, // nomad.vault.driveEditStatus for a Drive this Device can't write
      askingEdit: { type: Boolean }, // a viewer of a shared Space is typing a note to ask to edit
      session: { type: Object }, // this site's Session in the window's Space (ADR-0031), or null
      aiOrigins: { type: Array }, // the AI chats that made or wrote this drive (ADR-0047)
    };
  }

  static get styles() {
    return [mainCSS];
  }

  get isDrive() {
    return this.url && this.url.startsWith('hyper:');
  }

  get isHttps() {
    return this.url && this.url.startsWith('https:');
  }

  get isHttp() {
    return this.url && this.url.startsWith('http:');
  }

  get isNomad() {
    return this.url && this.url.startsWith('nomad:');
  }

  get isRootDrive() {
    return this.origin === nomad.fs.drive('hyper://private/').url;
  }

  get drive() {
    return nomad.fs.drive(this.url);
  }

  get origin() {
    let urlp = new URL(this.url);
    return urlp.origin + '/';
  }

  get hostname() {
    let urlp = new URL(this.url);
    return urlp.hostname;
  }

  get pathname() {
    let urlp = new URL(this.url);
    return urlp.pathname;
  }

  constructor() {
    super();
    this.reset();

    // global event listeners
    window.addEventListener('blur', (e) => {
      nomad.browser.toggleSiteInfo(false);
      this.reset();
    });
    window.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        nomad.browser.toggleSiteInfo(false);
      }
    });
    // Only clicks on links: cancelling every click would also cancel a submit button's click,
    // and with it the name and ask-to-edit forms (Enter submits through that click too).
    const globalAnchorClickHandler = (isPopup) => (e) => {
      var a = (e.composedPath ? e.composedPath() : e.path || []).reduce(
        (acc, v) => acc || (v.tagName === 'A' ? v : undefined),
        undefined
      );
      if (a) {
        e.preventDefault();
        var href = a.getAttribute('href');
        if (href && href !== '#' && !href.startsWith('nomad://')) {
          if (isPopup || e.metaKey || a.getAttribute('target') === '_blank') {
            nomad.browser.openUrl(href, { setActive: true });
          } else {
            nomad.browser.gotoUrl(href);
          }
          nomad.browser.toggleSiteInfo(false);
        }
      }
    };
    document.body.addEventListener('auxclick', globalAnchorClickHandler(true));
    document.body.addEventListener('click', globalAnchorClickHandler(false));

    // export interface
    window.init = this.init.bind(this);
    window.reset = this.reset.bind(this);
  }

  init(params) {
    this.url = params.url;
    // The location bar's Persona icon opens the Session section.
    if (params.view) this.view = params.view;
    this.load();
  }

  reset() {
    this.url = '';
    this.view = undefined;
    this.isLoading = true;
    this.info = undefined;
    this.cert = undefined;
    this.driveCfg = undefined;
    this.requestedPerms = undefined;
    this.forks = undefined;
    this.edit = undefined;
    this.naming = null;
    this.askingEdit = false;
    this.session = null;
    this.aiOrigins = [];
    contextMenu.destroy();
  }

  async load() {
    this.isLoading = true;
    if (!this.url) return;
    try {
      this.info = {};
      this.driveCfg = undefined;
      if (this.isDrive) {
        // get drive info
        let drive = this.drive;
        [this.info, this.driveCfg, this.forks] = await Promise.all([
          drive.getInfo(),
          nomad.drives.get(this.url),
          nomad.drives.getForks(this.url),
        ]);
      } else {
        this.info = {
          title: this.hostname,
          domain: this.isHttps ? this.hostname : undefined,
        };
      }

      if (!this.view) {
        // Opened on an invite link to edit this drive: start where it's accepted.
        this.view = this.isDrive && !this.info?.writable && parseInviteUrl(this.url) ? 'editors' : 'identity';
      }

      // Who the user is on this site (ADR-0031): its Session in the window's Space.
      this.session = await nomad.personas.getSiteSession(this.url).catch(() => null);
      if (this.view === 'session' && !this.session) this.view = 'identity';

      // The AI chats that made this drive or wrote this page of it (ADR-0047).
      this.aiOrigins = this.isDrive ? await nomad.aiChats.driveOrigins(this.url, this.pathname).catch(() => []) : [];

      // The user's names for this page (bg/hyper/names.ts). nomad:// pages can be named too.
      this.names = await nomad.vault.namesForUrl(this.url).catch(() => []);

      // Can one of the user's other Devices let this one edit the Drive (bg/hyper/drive-writers.ts)?
      this.edit =
        this.isDrive && !this.info?.writable
          ? await nomad.vault.driveEditStatus(this.url).catch(() => null)
          : null;

      // all sites: get cert and requested perms
      var perms;
      [perms, this.cert] = await Promise.all([
        nomad.sitedata.getPermissions(this.origin),
        nomad.browser.getCertificate(this.url),
      ]);
      if (this.cert && this.cert.type === 'hyperdrive') {
        this.cert.driveInfo = this.info;
      }
      this.requestedPerms = await Promise.all(
        Object.entries(perms).map(async ([perm, value]) => {
          var opts = {};
          var permParam = nomadPermissions.getPermParam(perm);
          if (isHyperHashRegex.test(permParam)) {
            let driveInfo;
            try {
              driveInfo = await nomad.fs
                .drive(permParam)
                .getInfo();
            } catch (e) {
              /* ignore */
            }
            opts.title =
              driveInfo && driveInfo.title
                ? driveInfo.title
                : toNiceDomain(permParam);
          }
          return { perm, value, opts };
        })
      );
    } catch (e) {
      console.error(e);
    }
    this.isLoading = false;
  }

  // rendering
  // =

  render() {
    if (this.isLoading) {
      return html`<div class="loading">
        <span class="spinner"></span> Loading...
      </div>`;
    }
    if (this.isDrive && this.info && this.info.version === 0) {
      return html`
        <div class="site-info">
          <div class="details">
            <h1>Site not found</h1>
            <p class="protocol">
              Make sure the address is correct and try again
            </p>
          </div>
        </div>
      `;
    }
    return html`
      <link rel="stylesheet" href="nomad://assets/font-awesome.css" />
      <div>
        ${this.renderSiteInfo()} ${this.renderNav()} ${this.renderView()}
      </div>
    `;
  }

  renderSiteInfo() {
    var writable = this.info ? this.info.writable : false;
    var isSaved = this.driveCfg ? this.driveCfg.saved : false;
    var isInternal = this.driveCfg ? this.driveCfg.ident.internal : false;
    return html`
      <div class="site-info">
        <div class="details">
          <p class="buttons">
            <button @click=${this.onCopyUrl}>
              <span class="fas fa-fw fa-link"></span> Copy URL
            </button>
            ${this.isDrive && !isInternal
              ? html`
                  ${writable
                    ? html`
                        <button @click=${this.onToggleSaveDrive}>
                          ${isSaved
                            ? html`<span class="fas fa-fw fa-trash"></span>
                                Remove From Library`
                            : html`<span
                                  class="fas fa-fw fa-trash-restore"
                                ></span>
                                Readd To Library`}
                        </button>
                      `
                    : html`
                        <button @click=${this.onToggleSaveDrive}>
                          ${isSaved
                            ? html`<span class="fas fa-fw fa-times"></span> Stop
                                Hosting`
                            : html`<span class="fas fa-fw fa-share-alt"></span>
                                Host This Site`}
                        </button>
                      `}
                `
              : ''}
            ${this.isDrive
              ? html`
                  <button @click=${this.onClickDriveTools}>
                    Tools <span class="fa-fw fa fa-caret-down"></span>
                  </button>
                `
              : ''}
          </p>
          ${this.renderName()} ${this.renderEdit()} ${this.renderAiOrigins()}
        </div>
      </div>
    `;
  }

  // A short name for this page: typing it in the URL bar, or opening hyper://<name>/, comes here.
  renderName() {
    if (!this.url || !/^(hyper|https?|nomad):/.test(this.url)) return '';
    if (this.naming) {
      return html`
        <form class="name-row editing" @submit=${this.onSaveName}>
          <span class="name-prefix">hyper://</span>
          <input
            class="name-input"
            .value=${this.naming.value}
            placeholder="name"
            aria-label="Name"
            @input=${(e) => (this.naming = { ...this.naming, value: e.target.value, error: '' })}
            @keydown=${(e) => e.key === 'Escape' && this.onCancelName(e)}
          />
          <span class="name-prefix">/</span>
          <button type="submit" class="primary">Save</button>
          <button type="button" @click=${this.onCancelName}>Cancel</button>
          ${this.naming.error ? html`<div class="name-error">${this.naming.error}</div>` : ''}
        </form>
      `;
    }
    const [named] = this.names || [];
    if (named) {
      return html`
        <div class="name-row">
          <span class="fas fa-fw fa-tag"></span>
          <code class="name-chip">hyper://${named.name}/</code>
          <button @click=${() => this.onStartName(named.name, !!named.space)}>Rename</button>
          <button @click=${() => this.onRemoveName(named.name, !!named.space)}>Remove</button>
          ${named.auto ? html`<span class="name-hint">Named by the AI, as you visit often</span>` : ''}
          ${named.space ? html`<span class="name-hint">Only in this Space</span>` : ''}
        </div>
      `;
    }
    return html`
      <div class="name-row">
        <button @click=${() => this.onStartName('')}>
          <span class="fas fa-fw fa-tag"></span> Give it a name
        </button>
        <span class="name-hint">Then type the name in the URL bar, or ask the AI to use it.</span>
      </div>
    `;
  }

  // Editing a Drive one of the user's other Devices can write: ask them to add this Device's key.
  // In a shared Space (ADR-0029), a viewer asks the people who can edit the drive instead.
  // "Made in the AI chat …": each opens the chat in the AI Sidebar (app-stdlib/js/ai-origin.js).
  renderAiOrigins() {
    const node = aiOriginsElement(this.aiOrigins, { onError: (e) => toast.create(e.message || String(e), 'error') });
    if (!node) return '';
    node.addEventListener('click', (e) => {
      if (e.target.closest?.('button')) nomad.browser.toggleSiteInfo(false);
    });
    return html`<div class="ai-origin-row">${node}</div>`;
  }

  renderEdit() {
    const st = this.edit;
    if (!st || st.writable || this.info?.writable) return '';
    if (st.space && !st.legacy) return this.renderSpaceEdit(st);
    if (st.request?.granted) {
      return html`
        <div class="name-row">
          <span class="fas fa-fw fa-check"></span>
          <span class="name-hint">Allowed. You can edit once the drive syncs from your other device.</span>
        </div>
      `;
    }
    if (st.request?.pending) {
      return html`
        <div class="name-row">
          <span class="fas fa-fw fa-hourglass-half"></span>
          <span class="name-hint">
            Asked your other devices. One that can edit this drive allows it when it's on.
          </span>
        </div>
      `;
    }
    if (st.legacy && st.linked) {
      return html`
        <div class="name-row">
          <span class="fas fa-fw fa-lock"></span>
          <span class="name-hint">
            This device opened the drive before each drive had its own key, so it can't edit it yet.
          </span>
        </div>
      `;
    }
    if (!st.canAsk) return '';
    return html`
      <div class="name-row">
        <button @click=${this.onRequestEdit}>
          <span class="fas fa-fw fa-pen"></span> Edit on this device
        </button>
        <span class="name-hint">Your other devices allow it if one of them can edit this drive.</span>
      </div>
    `;
  }

  renderSpaceEdit(st) {
    const sp = st.space;
    const viewer = sp.ask === 'request';
    if (sp.state?.granted || st.request?.granted) {
      return html`
        <div class="name-row">
          <span class="fas fa-fw fa-check"></span>
          <span class="name-hint">Allowed. You can edit once the drive syncs.</span>
        </div>
      `;
    }
    if (sp.state?.pending || st.request?.pending) {
      return html`
        <div class="name-row">
          <span class="fas fa-fw fa-hourglass-half"></span>
          <span class="name-hint">
            ${viewer
              ? `Asked ${sp.name}. Someone who can edit this drive allows it when they’re on.`
              : 'Waiting for a device that can edit this drive to add this one.'}
          </span>
        </div>
      `;
    }
    if (!st.canAsk) return '';
    if (this.askingEdit) {
      return html`
        <form class="name-row" @submit=${this.onSubmitAskEdit}>
          <input
            class="name-input ask-note"
            placeholder="Why? (optional)"
            aria-label="Note for the people who can edit"
            maxlength="200"
          />
          <button type="submit" class="primary">Ask</button>
          <button type="button" @click=${() => (this.askingEdit = false)}>Cancel</button>
        </form>
      `;
    }
    return html`
      <div class="name-row">
        <button @click=${viewer ? this.onStartAskEdit : this.onRequestEdit}>
          <span class="fas fa-fw fa-pen"></span> ${viewer ? 'Ask to edit' : 'Edit on this device'}
        </button>
        <span class="name-hint">
          ${viewer
            ? `You can view ${sp.name}. Ask to edit just this drive.`
            : `You can edit ${sp.name}, so this device is added on its own.`}
        </span>
      </div>
    `;
  }

  onStartAskEdit() {
    this.askingEdit = true;
    this.updateComplete.then(() => this.shadowRoot.querySelector('.ask-note')?.focus());
  }

  async onSubmitAskEdit(e) {
    e.preventDefault();
    const note = this.shadowRoot.querySelector('.ask-note')?.value?.trim() || '';
    this.askingEdit = false;
    await this.onRequestEdit(note);
  }

  async onRequestEdit(note = '') {
    try {
      this.edit = await nomad.vault.requestDriveEdit(this.url, { note: typeof note === 'string' ? note : '' });
    } catch (err) {
      toast.create(err.message || String(err), 'error');
    }
  }

  // `inSpace`: the name being renamed is kept only in this Space, and stays there.
  onStartName(previous, inSpace = false) {
    this.naming = { value: previous || suggestName(this.info?.title), previous, inSpace, error: '' };
    this.updateComplete.then(() => this.shadowRoot.querySelector('.name-input')?.focus());
  }

  onCancelName(e) {
    e?.preventDefault();
    this.naming = null;
  }

  async onSaveName(e) {
    e.preventDefault();
    const name = normalizeName(this.naming.value);
    try {
      await nomad.vault.setName({
        name,
        url: nameTarget(this.url),
        title: this.info?.title || this.hostname,
        previous: this.naming.previous || undefined,
        inSpace: !!this.naming.inSpace,
        previousInSpace: !!this.naming.inSpace,
      });
      this.naming = null;
      this.names = await nomad.vault.namesForUrl(this.url);
      toast.create(`Named hyper://${name}/`, 'success');
    } catch (err) {
      this.naming = { ...this.naming, error: err.message || String(err) };
    }
  }

  async onRemoveName(name, inSpace = false) {
    try {
      await nomad.vault.removeName(name, { inSpace });
      this.names = await nomad.vault.namesForUrl(this.url);
    } catch (err) {
      toast.create(err.message || String(err), 'error');
    }
  }

  renderNav() {
    return html`
      <div class="nav">
        <div class="tabs">
          <a
            class=${classMap({ active: this.view === 'identity' })}
            @click=${(e) => this.onSetView(e, 'identity')}
          >
            <span class="fas fa-fw fa-user"></span>
            Identity
          </a>
          <a
            class=${classMap({ active: this.view === 'permissions' })}
            @click=${(e) => this.onSetView(e, 'permissions')}
          >
            <span class="fas fa-fw fa-key"></span>
            Permissions
          </a>
          ${this.session
            ? html`<a
                class=${classMap({ active: this.view === 'session' })}
                @click=${(e) => this.onSetView(e, 'session')}
              >
                <span class="fas fa-fw fa-id-badge"></span>
                Logged in
              </a>`
            : ''}
          ${this.isDrive
            ? html`
                ${this.info?.collaborative !== undefined
                  ? html`<a
                      class=${classMap({ active: this.view === 'editors' })}
                      @click=${(e) => this.onSetView(e, 'editors')}
                    >
                      <span class="fas fa-fw fa-user-friends"></span>
                      Editors
                    </a>`
                  : ''}
                <a
                  class=${classMap({ active: this.view === 'online' })}
                  @click=${(e) => this.onSetView(e, 'online')}
                >
                  <span class="fas fa-fw fa-cloud"></span>
                  Online
                </a>
                <a
                  class=${classMap({ active: this.view === 'ai' })}
                  @click=${(e) => this.onSetView(e, 'ai')}
                >
                  <span class="fas fa-fw fa-robot"></span>
                  AI
                </a>
                <a
                  class=${classMap({ active: this.view === 'forks' })}
                  @click=${(e) => this.onSetView(e, 'forks')}
                >
                  <span class="fas fa-fw fa-code-branch"></span>
                  Forks
                </a>
                ${
                  '' /* TODO <a class=${classMap({active: this.view === 'peers'})} @click=${e => this.onSetView(e, 'peers')}>
              <span class="fas fa-fw fa-share-alt"></span>
              ${this.info.peers} ${pluralize(this.info.peers, 'peer')}
            </a>*/
                }
              `
            : ''}
        </div>
      </div>
    `;
  }

  renderView() {
    return html`
      <div class="inner">
        ${this.view === 'identity'
          ? html`
              <identity-signals
                url=${this.url}
                .cert=${this.cert}
                @change-url=${this.onChangeUrl}
              ></identity-signals>
            `
          : ''}
        ${this.view === 'permissions'
          ? html`
              <site-perms
                origin=${this.origin}
                .requestedPerms=${this.requestedPerms}
              ></site-perms>
              <shared-files origin=${this.origin}></shared-files>
            `
          : ''}
        ${this.view === 'session' && this.session ? this.renderSession() : ''}
        ${this.view === 'editors' && this.isDrive
          ? html`
              <drive-editors
                url=${this.url}
                .info=${this.info}
                ?covered=${!!this.edit?.canAsk}
                @resized=${() => this.updated()}
              ></drive-editors>
            `
          : ''}
        ${this.view === 'online' && this.isDrive
          ? html`
              <drive-online
                url=${this.url}
                .info=${this.info}
                ?saved=${!!this.driveCfg?.saved}
                @resized=${() => this.updated()}
              ></drive-online>
            `
          : ''}
        ${this.view === 'ai' && this.isDrive
          ? html`<drive-ai url=${this.url} @resized=${() => this.updated()}></drive-ai>`
          : ''}
        ${this.view === 'forks'
          ? html`
              <drive-forks
                url=${this.url}
                origin=${this.origin}
                .info=${this.info}
                .forks=${this.forks}
                @change-url=${this.onChangeUrl}
              ></drive-forks>
            `
          : ''}
        ${this.isHttp
          ? html`
              <div class="notice">
                <p class="warning">
                  <span class="fas fa-exclamation-triangle"></span> Your
                  connection to this site is not secure.
                </p>
                <p>
                  You should not enter any sensitive information on this site
                  (for example, passwords or credit cards) because it could be
                  stolen by attackers.
                </p>
              </div>
            `
          : ''}
      </div>
    `;
  }

  // Who you are on this site, what its Session can do, and Log out (ADR-0031 §11).
  renderSession() {
    const s = this.session;
    const p = s.persona;
    const name = p ? p.title || p.label : 'A deleted Persona';
    const sentence = (token) => {
      const permId = nomadPermissions.getPermId(token);
      if (permId === 'profile') return nomadPermissions.renderPermDesc({ html, bg: null, url: this.url, permId, permParam: '', permOpts: { title: name } });
      if (permId === 'modifyDrive') return 'Change files in your profile drive';
      if (permId === 'email')
        return p?.email ? html`See your email, <strong>${p.email}</strong>` : 'See your email';
      if (permId === 'vouches') {
        const n = this.session?.vouches || 0;
        return n ? `See who vouched for you (${n} ${n === 1 ? 'vouch' : 'vouches'})` : 'See who vouched for you';
      }
      return token;
    };
    return html`
      <div class="session">
        <div class="session-who">
          ${p?.thumbUrl
            ? html`<img class="session-avatar" src=${p.thumbUrl} alt="" />`
            : html`<span class="session-avatar initial">${name.slice(0, 1).toUpperCase()}</span>`}
          <div>
            <div class="session-name">${name}</div>
            <div class="session-sub">Your Persona “${p?.label || '?'}” · since ${new Date(s.createdAt).toLocaleDateString()}${s.expiresAt ? html` · until ${new Date(s.expiresAt).toLocaleDateString()}` : ''}</div>
          </div>
        </div>
        <div class="session-can">This site can</div>
        <ul class="session-perms">
          <li><span class="fas fa-fw fa-fingerprint"></span> Know it’s the same visitor each time, by a random ID made only for this site</li>
          ${s.perms.map((t) => html`<li><span class="fas fa-fw fa-check"></span> ${sentence(t)}</li>`)}
        </ul>
        <div class="session-actions">
          <button @click=${this.onLogOut}><span class="fas fa-fw fa-sign-out-alt"></span> Log out</button>
          <a href="#" @click=${this.onManagePersonas}>Manage Personas</a>
        </div>
      </div>
    `;
  }

  async onLogOut(e) {
    e.preventDefault();
    try {
      await nomad.personas.endSiteSession(this.url);
      this.session = null;
      this.view = 'identity';
      toast.create('Logged out of this site', 'success');
    } catch (err) {
      toast.create(err.message || String(err), 'error');
    }
  }

  onManagePersonas(e) {
    e.preventDefault();
    nomad.browser.openUrl('nomad://library/personas', { setActive: true });
    nomad.browser.toggleSiteInfo(false);
  }

  async updated() {
    setTimeout(() => {
      // adjust height based on rendering
      var height = this.shadowRoot.querySelector('div').clientHeight;
      if (!height) return;
      nomad.browser.resizeSiteInfo({ height });
    }, 50);
  }

  // events
  // =

  onSetView(e, view) {
    e.preventDefault();
    this.view = view;
  }

  onChangeUrl(e) {
    this.url = e.detail.url;
    nomad.browser.gotoUrl(this.url);
    this.load();
  }

  onCopyUrl(e) {
    writeToClipboard(this.url);
    toast.create('URL Copied', '', 2e3);
  }

  async onClickDriveProperties(e) {
    await nomad.shell.drivePropertiesDialog(this.url);
    this.load();
  }

  async onToggleSaveDrive(e) {
    if (this.driveCfg && this.driveCfg.saved) {
      await nomad.drives.remove(this.origin);
    } else {
      await nomad.drives.configure(this.origin);
    }
    this.load();
  }

  async onClickDriveTools(e) {
    e.preventDefault();
    e.stopPropagation();
    let rect = e.currentTarget.getClientRects()[0];
    // An Autobase drive's durable objects (/objects/<name>.js) open in the Objects Inspector.
    const objectNames = this.info?.collaborative !== undefined
      ? await Promise.race([
          nomad.objectsDevtools.namesIn(this.origin).catch(() => []),
          new Promise((resolve) => setTimeout(() => resolve([]), 1500)),
        ])
      : [];
    return contextMenu.create({
      x: rect.right,
      y: rect.bottom,
      right: true,
      roomy: false,
      noBorders: true,
      fontAwesomeCSSUrl: 'nomad://assets/font-awesome.css',
      style: `padding: 4px 0`,
      items: [
        {
          icon: 'fas fa-fw fa-code-branch',
          label: 'Fork Drive',
          click: () => this.onForkDrive(),
        },
        this.info && this.info.writable
          ? {
              icon: 'far fa-fw fa-folder-open',
              label: 'Sync with local folder',
              click: async () => {
                await nomad.folderSync.syncDialog(this.info.url);
                await nomad.browser.refreshTabState();
              },
            }
          : undefined,
        {
          icon: 'fas fa-fw fa-history',
          label: 'Version history',
          click: () =>
            nomad.browser.openUrl(`nomad://versions/?drive=${encodeURIComponent(this.origin)}`, { setActive: true }),
        },
        objectNames.length
          ? {
              icon: 'fas fa-fw fa-cubes',
              label: objectNames.length === 1 ? `Inspect object “${objectNames[0]}”` : 'Inspect objects',
              click: () => {
                const u = new URL('nomad://objects/');
                u.searchParams.set('drive', this.origin);
                if (objectNames.length === 1) u.searchParams.set('name', objectNames[0]);
                nomad.browser.openUrl(u.toString(), { setActive: true });
              },
            }
          : undefined,
        {
          icon: 'far fa-fw fa-list-alt',
          label: 'Hyperdrive Properties',
          click: () => this.onDriveProps(),
        },
      ].filter(Boolean),
    });
  }

  async onForkDrive() {
    var drive = await nomad.fs.forkDrive(this.url, {
      detached: false,
    });
    nomad.browser.openUrl(drive.url, { setActive: true });
  }

  async onDriveProps() {
    await nomad.shell.drivePropertiesDialog(this.url);
    this.load();
  }
}

customElements.define('site-info-app', SiteInfoApp);
