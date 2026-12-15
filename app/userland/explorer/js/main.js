import { LitElement, html } from 'lit';
import { classMap } from 'lit/directives/class-map.js';
import { repeat } from 'lit/directives/repeat.js';
import { joinPath, pluralize } from './lib/strings.js';
import { timeDifference } from './lib/time.js';
import * as toast from './com/toast.js';
import * as contextMenu from './com/context-menu.js';
import { isTerminalKey, keyOpensTerminalOn, typingIn } from '../../../lib/terminal-open';
import * as shareMenu from './com/share-menu.js';
import { toSimpleItemGroups, getSubicon } from './lib/files.js';
import * as loc from './lib/location.js';
import { constructItems as constructContextMenuItems } from './lib/context-menu.js';
import * as settingsMenu from './com/settings-menu.js';
import {
  getDriveTitle,
  getGlobalSavedConfig,
  setGlobalSavedConfig,
  getVFCfg,
} from './lib/config.js';
import { validateViewfile } from './lib/viewfile.js';
import {
  AUTO_RELOAD_SETTING,
  PreviewWatcher,
  previewTarget,
} from './lib/auto-reload';
import mainCSS from '../css/main.css.js';
import './view/file.js';
import './view/folder.js';
import './view/query.js';
import './com/path-ancestry.js';
import './com/sidebar/drive-info.js';
import './com/sidebar/viewfile-info.js';
import './com/sidebar/selection-info.js';
import './com/sidebar/contextual-help.js';

const LOADING_STATES = {
  INITIAL: 0,
  CONTENT: 1,
  LOADED: 2,
};

export class ExplorerApp extends LitElement {
  static get properties() {
    return {
      selection: { type: Array },
      renderMode: { type: String },
      inlineMode: { type: Boolean },
      sortMode: { type: String },
      autoReload: { type: Boolean },
      previewVersion: { type: Number },
      drives: { type: Array },
      profiles: { type: Array },
      // Draft Mode (ADR-0012)
      draftMode: { type: Boolean },
      draftCount: { type: Number },
      draftApproval: { type: Boolean },
      draftConflicts: { type: Number },
    };
  }

  static get styles() {
    return mainCSS;
  }

  constructor() {
    super();
    nomad.panes.setAttachable();

    // location information
    this.driveInfo = undefined;
    this.pathInfo = undefined;
    this.mountInfo = undefined;
    this.pathAncestry = [];
    this.items = [];
    this.viewfileObj = undefined;
    this.driveTitle = undefined;
    this.mountTitle = undefined;

    // UI state
    this.loadingState = LOADING_STATES.INITIAL;
    this.errorState = undefined;
    this.attachedPane = undefined;
    this.selection = [];
    this.renderMode = undefined;
    this.inlineMode = false;
    this.sortMode = undefined;
    // Settings → "Reload the side panel when the file changes" (lib/auto-reload.ts)
    this.autoReload = getGlobalSavedConfig(AUTO_RELOAD_SETTING, '') === '1';
    this.previewVersion = 0; // bumped on each reload, so the preview reads the file again
    this.previewWatcher = new PreviewWatcher(
      (driveUrl, path) => nomad.fs.drive(driveUrl).watch(path),
      (target) => this.onPreviewChanged(target)
    );
    // Draft Mode (ADR-0012)
    this.draftMode = false;
    this.draftCount = 0;
    this.draftConflicts = 0;
    this.draftChanges = []; // [{ path, op, conflict }] — used to badge edited items

    // The shell's unified AI sidebar (app/fg/shell-window/ai-sidebar.js) runs outside this app's
    // own DOM, so it reaches these hooks via a window global instead of a host property/callback —
    // see prepareForAgentRun/getAgentContext/onAgentWroteFile below for what each one does.
    window.__nomadAiHost = {
      getAgentContext: () => this.getAgentContext(),
      // Tells the shell sidebar which Drive is actually open here (this tab's own URL is
      // nomad://explorer, never the Drive) — without this, its Drive tools have nothing to target.
      getAgentDrive: () =>
        this.currentDriveInfo
          ? { url: this.currentDriveInfo.url, writable: !!this.currentDriveInfo.writable }
          : { url: null, writable: false },
      prepareForAgentRun: () => this.prepareForAgentRun(),
      onAgentWroteFile: (path) => this.onAgentWroteFile(path),
    };

    window.addEventListener('explorer-files-changed', () => this.load());

    // ~ opens (or closes) the drive terminal in the folder shown here, as it does on a drive's own
    // pages (the webview preload handles those, so not when this view is a hyper:// page itself).
    if (location.protocol !== 'hyper:') {
      window.addEventListener(
        'keydown',
        (e) => {
          if (!isTerminalKey(e) || e.defaultPrevented || typingIn(e.composedPath())) return;
          const info = this.currentDriveInfo;
          if (!keyOpensTerminalOn({ url: loc.getUrl(), writable: !!(info && info.writable) })) return;
          e.preventDefault();
          this.onOpenTerminal(undefined, { toggle: true });
        },
        true
      );
    }

    nomad.panes.addEventListener('pane-attached', (e) => {
      this.attachedPane = nomad.panes.getAttachedPane();
      if (loc.getUrl() !== this.attachedPane.url) {
        loc.setUrl(this.attachedPane.url);
      }
    });
    nomad.panes.addEventListener('pane-detached', (e) => {
      this.attachedPane = undefined;
    });
    nomad.panes.addEventListener('pane-navigated', (e) => {
      if (loc.getUrl() !== e.detail.url) {
        loc.setUrl(e.detail.url);
      }
    });
    (async () => {
      this.attachedPane = nomad.panes.getAttachedPane();
      if (this.attachedPane) {
        // already attached, drive them
        if (loc.getUrl() && loc.getUrl() !== this.attachedPane.url) {
          nomad.panes.navigate(this.attachedPane.id, loc.getUrl());
        }
      } else {
        // try to attach and then follow their url
        this.attachedPane = await nomad.panes.attachToLastActivePane();
        if (this.attachedPane && loc.getUrl() !== this.attachedPane.url) {
          loc.setUrl(this.attachedPane.url);
          return;
        }
      }

      this.load();
    })();
  }

  getRealPathname(pathname) {
    var slicePoint = this.mountInfo ? this.mountInfo.mountPath.length + 1 : 0;
    return pathname.slice(slicePoint) || '/';
  }

  getRealUrl(pathname) {
    return joinPath(this.currentDriveInfo.url, this.getRealPathname(pathname));
  }

  get filename() {
    return loc.getPath().split('/').pop();
  }

  get realUrl() {
    return this.getRealUrl(loc.getPath());
  }

  get realPathname() {
    return this.getRealPathname(loc.getPath());
  }

  get currentDriveInfo() {
    return this.mountInfo || this.driveInfo;
  }

  get currentDriveTitle() {
    return this.mountTitle || this.driveTitle;
  }

  get locationAsItem() {
    return {
      name: this.filename,
      stat: this.pathInfo,
      path: loc.getPath(),
      url: loc.getUrl(),
      drive: this.currentDriveInfo,
      realUrl: this.realUrl,
    };
  }

  get currentShareUrl() {
    return this.selection[0] ? this.selection[0].shareUrl : this.realUrl;
  }

  get isViewingQuery() {
    return loc.getPath().endsWith('.view');
  }

  // The open location as the side panel sees it, for the auto-reload watch.
  get locationAsPreviewItem() {
    return {
      realPath: this.realPathname,
      stat: this.pathInfo,
      drive: this.currentDriveInfo,
    };
  }

  updated() {
    // Follow the file the side panel shows (or stop following, when the setting is off)
    this.previewWatcher.follow(
      this.autoReload && this.loadingState === LOADING_STATES.LOADED && this.pathInfo
        ? previewTarget(this.selection, this.locationAsPreviewItem)
        : null
    );
    if (this.loadingState === LOADING_STATES.INITIAL) {
      setTimeout(() => {
        try {
          // fade in the loading view so that it only renders if loading is taking time
          this.shadowRoot
            .querySelector('.loading-view')
            .classList.add('visible');
        } catch (e) {}
      }, 1);
    }
  }

  async attempt(task, fn) {
    console.debug(task); // leave this in for live debugging
    try {
      return await fn();
    } catch (e) {
      this.errorState = { task, error: e };
      this.requestUpdate();
      if (e.name === 'TimeoutError') {
        return this.attempt(task, fn);
      } else {
        throw e;
      }
    }
  }

  async load() {
    if (this.attachedPane) {
      if (!loc.getUrl() || !loc.getUrl().startsWith('hyper://')) {
        // TEMP just give up if not hyper
        return window.close();
        this.errorState = {
          task: 'Attempting to load',
          error: new Error('Failed to load this address: not a hyperdrive'),
        };
        return;
      }
    } else if (!loc.getUrl()) {
      return loc.setUrl('hyper://private/');
    }

    // TEMP just give up if not hyper
    if (!loc.getUrl().startsWith('hyper://')) {
      return window.close();
    }

    // read location information
    var drive = nomad.fs.drive(loc.getOrigin());
    try {
      this.driveInfo = await this.attempt(
        `Reading drive information (${loc.getOrigin()})`,
        () => drive.getInfo()
      );
      this.driveTitle = getDriveTitle(this.driveInfo);
      this.mountTitle = this.mountInfo
        ? getDriveTitle(this.mountInfo)
        : undefined;
      document.title = this.filename
        ? `${this.driveTitle} / ${this.filename}`
        : this.driveTitle;

      this.pathInfo = await this.attempt(
        `Reading path information (${loc.getPath()})`,
        () => drive.stat(loc.getPath())
      );
      // stat() returns null when the path has no entry and no implicit children
      if (!this.pathInfo) throw new Error('NotFoundError: ' + loc.getPath());
      await this.readPathAncestry();
    } catch (e) {
      if (e.message.includes('NotFoundError')) {
        this.pathInfo = { isFile: () => false, isDirectory: () => false };
        this.loadingState = LOADING_STATES.LOADED;
        this.requestUpdate();
        return;
      }
    }

    // view config
    if (this.pathInfo.isDirectory()) {
      this.renderMode = getGlobalSavedConfig('render-mode', 'grid');
      this.inlineMode = Boolean(getGlobalSavedConfig('inline-mode', false));
      this.sortMode = getGlobalSavedConfig('sort-mode', 'name');
      if (!this.watchStream) {
        let currentDrive = nomad.fs.drive(this.currentDriveInfo.url);
        this.watchStream = currentDrive.watch(this.realPathname);
        var hackSetupTime = Date.now();
        this.watchStream.addEventListener('changed', (e) => {
          // HACK
          // for some reason, the watchstream is firing 'changed' immediately
          // ignore if the event fires within 1s of setup
          // -prf
          if (Date.now() - hackSetupTime <= 1000) return;
          this.load();
        });
      }
    } else if (loc.getPath().endsWith('.view')) {
      this.renderMode = getGlobalSavedConfig(
        'render-mode',
        getVFCfg(this.viewfileObj, 'renderMode', ['grid', 'list']) || 'grid'
      );
      this.inlineMode = Boolean(
        getGlobalSavedConfig(
          'inline-mode',
          getVFCfg(this.viewfileObj, 'inline', [true, false]) || false
        )
      );
      this.sortMode = getGlobalSavedConfig('sort-mode', 'name'); // TODO
    } else {
      this.renderMode = getGlobalSavedConfig('render-mode', 'default');
    }

    // Learn this drive's Draft Mode before reading content, so listings/files below reflect staged edits.
    await this.refreshDraftStatus();

    // update loading state
    this.loadingState = LOADING_STATES.CONTENT;
    this.requestUpdate();

    // read location content
    try {
      if (this.pathInfo.isDirectory()) {
        await this.readDirectory(drive);
      } else if (loc.getPath().endsWith('.view')) {
        await this.readViewfile(drive);
      }
    } catch (e) {
      console.log(e);
    }

    // update selection if needed
    if (this.selection && this.selection.length) {
      this.selection = this.selection
        .map((item) => this.items.find((item2) => item2.path === item.path))
        .filter(Boolean);
    }

    this.loadingState = LOADING_STATES.LOADED;
    this.requestUpdate();
  }

  async readPathAncestry() {
    var ancestry = [];
    var drive = nomad.fs.drive(loc.getOrigin());
    var pathParts = loc.getPath().split('/').filter(Boolean);
    while (pathParts.length) {
      let name = pathParts[pathParts.length - 1];
      let path = '/' + pathParts.join('/') + '/';
      let stat = undefined;
      let mount = undefined;
      // path always has a trailing slash; loc.getPath() may not (e.g. for files)
      if (path === loc.getPath() || path.replace(/\/$/, '') === loc.getPath()) {
        stat = this.pathInfo;
      } else {
        stat = await this.attempt(`Reading path information (${path})`, () =>
          drive.stat(path).catch((e) => undefined)
        );
      }
      if (!stat) { pathParts.pop(); continue; }
      if (stat.mount) {
        mount = await this.attempt(
          `Reading site information (${stat.mount.key}) for parent mount at ${path}`,
          () => nomad.fs.drive(stat.mount.key).getInfo()
        );
      }
      ancestry.unshift({ name, path, stat, mount });
      if (!this.mountInfo && mount) {
        // record the mount info for the "closest" mount
        this.mountInfo = mount;
        this.mountInfo.mountPath = pathParts.join('/');
      }
      pathParts.pop();
    }
    this.pathAncestry = ancestry;
  }

  async readDirectory(drive) {
    // In Draft Mode, merge staged additions/tombstones over the published listing; otherwise force
    // the published listing (draft:false) so a Drive's preview flag can't leak in here.
    var readOpts = { includeStats: true, draft: !!this.draftMode };
    var items = await this.attempt(`Reading directory (${loc.getPath()})`, () =>
      drive.readdir(loc.getPath(), readOpts)
    );

    // Staged (draft) puts for badging: a file that IS this staged path, or a folder that CONTAINS
    // one. Shown whenever the drive has staged edits (even with Draft Mode off) so it's a persistent
    // "unpublished changes" indicator. (New staged files only appear in the listing in Draft Mode.)
    const stagedPuts = this.draftChanges ? this.draftChanges.filter((c) => c.op === 'put') : [];

    for (let item of items) {
      item.drive = this.currentDriveInfo;
      item.path = joinPath(loc.getPath(), item.name);
      const staged = stagedPuts.find((c) => c.path === item.path);
      const inFolder =
        item.stat.isDirectory() && stagedPuts.some((c) => c.path.startsWith(item.path + '/'));
      item.draftStaged = !!staged || inFolder;
      item.draftCreated = staged ? !!staged.created : false; // brand-new file → plus, else pen
      item.url = joinPath(loc.getOrigin(), item.path);
      item.realPath = this.getRealPathname(item.path);
      item.realUrl = joinPath(item.drive.url, item.realPath);
      if (item.stat.mount) {
        item.mount = await this.attempt(
          `Reading site information (${item.stat.mount.key}) for mounted site at ${item.path}`,
          () => nomad.fs.drive(item.stat.mount.key).getInfo()
        );
      }
      item.shareUrl = this.getShareUrl(item);
      this.setItemIcons(item);
    }

    this.sortItems(items);
    this.items = items;
  }

  async readViewfile(drive) {
    var viewFile = await drive.readFile(loc.getPath(), {
      encoding: 'utf8',
      draft: !!this.draftMode,
    });
    this.viewfileObj = JSON.parse(viewFile);
    validateViewfile(this.viewfileObj);

    var items = await this.attempt(
      `Running .view query (${loc.getPath()})`,
      () => drive.query(this.viewfileObj.query)
    );

    // massage the items to fit same form as `readDirectory()`
    // TODO- cache the drive getInfo reads
    await this.attempt(
      `Reading .view file information (${loc.getPath()})`,
      () =>
        Promise.all(
          items.map(async (item) => {
            item.name = item.path.split('/').pop();
            item.realPath = new URL(item.url).pathname;
            item.realUrl = item.url;
            item.url = joinPath(loc.getOrigin(), item.path);
            item.shareUrl = this.getShareUrl(item);
            item.drive = await nomad.fs.drive(item.drive).getInfo();
            item.mount = item.mount
              ? nomad.fs.drive(item.mount).getInfo()
              : undefined;
            this.setItemIcons(item);
          })
        )
    );

    // apply merge
    if (getVFCfg(this.viewfileObj, 'merge', ['mtime', undefined])) {
      let map = {};
      for (let item of items) {
        if (item.name in map) {
          map[item.name] =
            map[item.name].stat.mtime > item.stat.mtime ? map[item.name] : item;
        } else {
          map[item.name] = item;
        }
      }
      items = Object.values(map);
    }

    this.items = items;
  }

  getShareUrl(item) {
    if (item.stat.mount) {
      return `hyper://${item.stat.mount.key}`;
    } else if (item.name.endsWith('.goto') && item.stat.metadata.href) {
      return item.stat.metadata.href;
    } else {
      return item.realUrl;
    }
  }

  setItemIcons(item) {
    item.icon = item.stat.isDirectory() ? 'folder' : 'file';
    if (item.stat.isFile() && item.name.endsWith('.view')) {
      item.icon = 'layer-group';
    } else if (item.stat.isFile() && item.name.endsWith('.goto')) {
      item.icon = 'external-link-alt';
    } else {
      item.subicon = getSubicon(item);
    }
  }

  sortItems(items) {
    if (this.sortMode === 'name') {
      items.sort((a, b) => a.name.localeCompare(b.name));
    } else if (this.sortMode === 'name-reversed') {
      items.sort((a, b) => b.name.localeCompare(a.name));
    } else if (this.sortMode === 'newest') {
      items.sort((a, b) => b.stat.ctime - a.stat.ctime);
    } else if (this.sortMode === 'oldest') {
      items.sort((a, b) => a.stat.ctime - b.stat.ctime);
    } else if (this.sortMode === 'recently-changed') {
      items.sort((a, b) => b.stat.mtime - a.stat.mtime);
    }
  }

  get renderModes() {
    if (this.pathInfo.isDirectory()) {
      return [
        ['grid', 'th-large', 'Files Grid'],
        ['list', 'th-list', 'Files List'],
      ];
    } else {
      if (loc.getPath().endsWith('.md') || loc.getPath().endsWith('.goto')) {
        return [
          ['default', 'file', 'Rendered'],
          ['raw', 'code', 'Source'],
        ];
      }
      if (loc.getPath().endsWith('.view')) {
        return [
          ['grid', 'th-large', 'Files Grid'],
          ['list', 'th-list', 'Files List'],
        ];
      }
      return [['default', 'file', 'File']];
    }
  }

  get itemGroups() {
    return toSimpleItemGroups(this.items);
  }

  // rendering
  // =

  render() {
    return html`
      <link rel="stylesheet" href="nomad://explorer/css/font-awesome.css" />
      <div
        class=${classMap({
          layout: true,
          ['render-mode-' + this.renderMode]: true,
        })}
        @goto=${this.onGoto}
        @change-selection=${this.onChangeSelection}
        @show-context-menu=${this.onShowMenu}
        @new-folder=${this.onNewFolder}
        @new-file=${this.onNewFile}
        @fork-drive=${this.onForkDrive}
        @drive-properties=${this.onDriveProperties}
        @export=${this.onExport}
        @rename=${this.onRename}
        @delete=${this.onDelete}
        @update-file-metadata=${this.onUpdateFileMetadata}
      >
        ${this.loadingState === LOADING_STATES.INITIAL
          ? this.renderInitialLoading()
          : html`
              <main @contextmenu=${this.onContextmenuLayout}>
                ${this.renderHeader()}
                ${this.loadingState === LOADING_STATES.CONTENT
                  ? html` <div class="loading-notice">Loading...</div> `
                  : ''}
                ${this.renderErrorState()} ${this.renderView()}
              </main>
              ${this.renderRightNav()}
            `}
      </div>
    `;
  }

  renderInitialLoading() {
    var errorView = this.renderErrorState();
    if (errorView) return errorView;
    return html`
      <div class="loading-view">
        <div><span class="spinner"></span> Searching the network...</div>
        ${this.errorState && this.errorState.error.name === 'TimeoutError'
          ? html`
              <div
                style="margin-top: 10px; margin-left: 27px; font-size: 12px; opacity: 0.75;"
              >
                We're having some trouble
                ${this.errorState.task.toLowerCase()}.<br />
                It may not be available on the network.
              </div>
            `
          : ''}
      </div>
    `;
  }

  renderHeader() {
    return html`
      <div class="header">
        <path-ancestry
          drive-title=${this.driveTitle}
          .driveInfo=${this.driveInfo}
          .pathAncestry=${this.pathAncestry}
        ></path-ancestry>
        ${this.pathInfo.isFile()
          ? html`
              <span class="date"
                >${this.pathInfo.mtime?.getTime() > 0 ? timeDifference(this.pathInfo.mtime, true, 'ago') : '—'}</span
              >
            `
          : ''}
        <span class="spacer"></span>
        ${this.currentDriveInfo?.writable
          ? html`
              <button
                class="transparent ${this.draftMode ? 'pressed' : ''}"
                title="Draft Mode — stage edits privately (synced across your devices) until you Publish"
                @click=${this.onToggleDraftMode}
              >
                <span class="fas fa-pen-nib"></span> Draft${this.draftMode &&
                this.draftCount
                  ? ` (${this.draftCount})`
                  : ''}
              </button>
              ${this._deletedCount
                ? html`
                    <button
                      class="transparent"
                      title="Restore files deleted in your draft"
                      @click=${this.onClickDeletedFiles}
                    >
                      <span class="fas fa-trash-restore"></span> ${this._deletedCount}
                    </button>
                  `
                : ''}
              ${this.draftMode
                ? html`
                    <button
                      class="primary labeled-btn"
                      style="background: #1f9d4d; border-color: #1f9d4d"
                      title=${this.draftApproval
                        ? 'Send your staged changes to someone who can edit this drive'
                        : 'Publish staged changes to the drive'}
                      ?disabled=${!this.draftCount}
                      @click=${this.onClickPublishDraft}
                    >
                      ${this.draftApproval
                        ? html`<span class="fas fa-paper-plane"></span> Send for approval`
                        : html`<span class="fas fa-cloud-upload-alt"></span> Publish`}
                    </button>
                    <button
                      class="transparent"
                      title="Discard staged changes"
                      ?disabled=${!this.draftCount}
                      @click=${this.onClickDiscardDraft}
                    >
                      <span class="far fa-trash-alt"></span> Discard
                    </button>
                  `
                : ''}
            `
          : ''}
        <button class="transparent" @click=${this.onClickSettings}>
          <span class="fas fa-cog"></span> Settings
        </button>
        <button class="primary labeled-btn" @click=${this.onClickActions}>
          ${this.selection.length
            ? `${this.selection.length} ${pluralize(
                this.selection.length,
                'item'
              )} selected`
            : this.pathInfo.isDirectory()
            ? 'Folder'
            : 'File'}
          <span class="fas fa-fw fa-caret-down"></span>
        </button>
        ${this.attachedPane
          ? html`
              <button class="transparent" title="Close" @click=${window.close}>
                <span class="fas fa-times"></span>
              </button>
            `
          : ''}
      </div>
    `;
  }

  renderView() {
    if (
      this.items.length === 0 &&
      (this.loadingState === LOADING_STATES.CONTENT || this.errorState)
    ) {
      // if there are no items, the views will say "this folder is empty"
      // that's inaccurate if we're in a loading or error state, so don't do that
      return '';
    }
    const isViewfile =
      this.pathInfo.isFile() && loc.getPath().endsWith('.view');
    if (isViewfile) {
      return html`
        <explorer-view-query
          real-url=${this.realUrl}
          real-pathname=${this.realPathname}
          current-drive-title=${this.currentDriveTitle}
          render-mode=${this.renderMode}
          ?inline-mode=${this.inlineMode}
          .currentDriveInfo=${this.currentDriveInfo}
          .pathInfo=${this.pathInfo}
          .items=${this.items}
          .itemGroups=${this.itemGroups}
          .selection=${this.selection}
        ></explorer-view-query>
      `;
    }
    if (this.pathInfo.isDirectory()) {
      return html`
        <explorer-view-folder
          real-url=${this.realUrl}
          real-pathname=${this.realPathname}
          current-drive-title=${this.currentDriveTitle}
          render-mode=${this.renderMode}
          ?inline-mode=${this.inlineMode}
          .currentDriveInfo=${this.currentDriveInfo}
          .items=${this.items}
          .itemGroups=${this.itemGroups}
          .selection=${this.selection}
        ></explorer-view-folder>
      `;
    }
    return html`
      <explorer-view-file
        real-url=${this.realUrl}
        real-pathname=${this.realPathname}
        current-drive-title=${this.currentDriveTitle}
        render-mode=${this.renderMode}
        .currentDriveInfo=${this.currentDriveInfo}
        .pathInfo=${this.pathInfo}
        .selection=${this.selection}
        .previewVersion=${this.previewVersion}
      ></explorer-view-file>
    `;
  }

  renderRightNav() {
    const isViewfile =
      this.pathInfo.isFile() && loc.getPath().endsWith('.view');
    return html`
      <nav class="right">
        <drive-info
          real-url=${this.realUrl}
          .driveInfo=${this.currentDriveInfo}
        ></drive-info>
        ${this.selection.length > 0
          ? html`
              <selection-info
                .driveInfo=${this.driveInfo}
                .pathInfo=${this.pathInfo}
                .mountInfo=${this.mountInfo}
                .selection=${this.selection}
                .previewVersion=${this.previewVersion}
                ?no-preview=${this.inlineMode}
              ></selection-info>
            `
          : isViewfile
          ? html`
              <viewfile-info
                .currentDriveInfo=${this.currentDriveInfo}
                .pathInfo=${this.pathInfo}
                .viewfileObj=${this.viewfileObj}
              ></viewfile-info>
            `
          : html`
              <selection-info
                .driveInfo=${this.driveInfo}
                .pathInfo=${this.pathInfo}
                .mountInfo=${this.mountInfo}
                .selection=${[this.locationAsItem]}
                no-preview
              ></selection-info>
            `}
        <contextual-help
          real-pathname=${this.realPathname}
          .driveInfo=${this.driveInfo}
          .pathInfo=${this.pathInfo}
          .mountInfo=${this.mountInfo}
          .selection=${this.selection}
        ></contextual-help>
      </nav>
    `;
  }

  renderErrorState() {
    if (
      !this.errorState ||
      this.errorState.error.message.includes('TimeoutError')
    )
      return undefined;
    if (this.errorState.error.message.includes('NotFoundError')) {
      return html`
        <div class="error-view">
          <div class="error-title">
            <span class="fas fa-fw fa-exclamation-triangle"></span> File or
            folder not found
          </div>
          <div class="error-task">Check the location and try again:</div>
          <pre>${loc.getPath()}</pre>
        </div>
      `;
    }
    return html`
      <div class="error-view">
        <div class="error-title">
          <span class="fas fa-fw fa-exclamation-triangle"></span> Something has
          gone wrong
        </div>
        <div class="error-task">
          While ${this.errorState.task.toLowerCase()}
        </div>
        <details>
          <summary>
            ${this.errorState.error
              .toString()
              .split(':')
              .slice(1)
              .join(':')
              .trim()}
          </summary>
          <pre>${this.errorState.error.stack}</pre>
        </details>
      </div>
    `;
  }

  // events
  // =

  onContextmenuLayout(e) {
    if (e.target.tagName === 'INPUT') return;
    e.preventDefault();
    e.stopPropagation();
    this.onShowMenu({ detail: { x: e.clientX, y: e.clientY } });
  }

  onGoto(e) {
    var { item } = e.detail;
    this.goto(item);
  }

  canShare(item) {
    // TODO check if public?
    return true;
  }

  goto(item, newWindow = false, leaveExplorer = false) {
    var url;
    if (typeof item === 'string') {
      url = item;
    } else if (item.stat.isFile()) {
      if (item.name.endsWith('.goto') && item.stat.metadata.href) {
        url = item.stat.metadata.href;
        newWindow = true;
        leaveExplorer = true;
      } else {
        url = item.url;
      }
    } else {
      url = joinPath(loc.getOrigin(), item.path) + '/';
    }
    if (this.attachedPane) {
      if (newWindow) window.open(url);
      else nomad.panes.navigate(this.attachedPane.id, url);
    } else {
      if (leaveExplorer) {
        if (newWindow) window.open(url);
        else window.location = url;
      } else {
        if (newWindow) loc.openUrl(url);
        else loc.setUrl(url);
      }
    }
  }

  onChangeSelection(e) {
    this.selection = e.detail.selection;
    this.requestUpdate();
  }

  onChangeRenderMode(e, renderMode) {
    this.renderMode = renderMode;
    setGlobalSavedConfig('render-mode', this.renderMode);
    this.requestUpdate();
  }

  onToggleAutoReload() {
    this.autoReload = !this.autoReload;
    setGlobalSavedConfig(AUTO_RELOAD_SETTING, this.autoReload ? '1' : '');
    this.requestUpdate();
  }

  // The file the side panel shows changed on the drive (lib/auto-reload.ts).
  async onPreviewChanged(target) {
    var isLocation =
      !this.selection.length && target.path === this.realPathname;
    if (isLocation) {
      // the open file: read it all again (header date, the file, the side panel)
      this.previewVersion++;
      return this.load();
    }
    var stat = await nomad.fs
      .drive(target.driveUrl)
      .stat(target.path)
      .catch(() => null);
    if (!stat) return this.load(); // gone: the listing will drop it
    for (let item of this.items) {
      if (item.realPath === target.path && item.drive?.url === target.driveUrl) {
        item.stat = stat;
        this.setItemIcons(item);
      }
    }
    this.previewVersion++;
    this.requestUpdate();
  }

  onToggleInlineMode(e) {
    this.inlineMode = !this.inlineMode;
    setGlobalSavedConfig('inline-mode', this.inlineMode ? '1' : '');
    this.requestUpdate();
  }

  onChangeSortMode(e) {
    this.sortMode = e.target.value;
    this.sortItems(this.items);
    setGlobalSavedConfig('sort-mode', this.sortMode);
    this.requestUpdate();
  }

  // NOTE All settings are saved globally now -prf
  // onApplyViewSettingsGlobally () {
  //   setGlobalSavedConfig('render-mode', this.renderMode)
  //   setGlobalSavedConfig('inline-mode', this.inlineMode ? '1' : '')
  //   setGlobalSavedConfig('sort-mode', this.sortMode)
  //   toast.create('Default view settings updated')
  // }

  async onClickActions(e) {
    let el = e.currentTarget;
    if (el.classList.contains('active')) return;
    e.preventDefault();
    e.stopPropagation();
    let rect = e.currentTarget.getClientRects()[0];
    el.classList.add('active');
    await this.onShowMenu(
      { detail: { x: rect.right, y: rect.bottom, right: true } },
      true
    );
    el.classList.remove('active');
  }

  // — Draft Mode (ADR-0012) —

  get _draftDrive() {
    return nomad.fs.drive(this.currentDriveInfo.url);
  }

  // Also serves as the AI Sidebar host hook to refresh the badge after the agent stages files.
  async refreshDraftStatus() {
    this.watchDraftChanges();
    try {
      const { mode, changes, approval } = await this._draftDrive.draftStatus();
      this.draftApproval = !!approval;
      this.draftMode = !!mode;
      this.draftCount = changes.length;
      this.draftConflicts = changes.filter((c) => c.conflict).length;
      this.draftChanges = changes;
    } catch {
      this.draftMode = false;
      this.draftCount = 0;
      this.draftConflicts = 0;
      this.draftChanges = [];
    }
    this.requestUpdate();
  }

  // The Draft can change from elsewhere (the AI staging files from another tab, a Publish from the
  // editor): keep the Draft badge in step without a reload.
  watchDraftChanges() {
    const url = this.currentDriveInfo?.url;
    if (!url || this._draftWatchUrl === url) return;
    try {
      this._draftWatch?.close();
    } catch {}
    this._draftWatchUrl = url;
    this._draftWatch = null;
    try {
      this._draftWatch = nomad.fs.drive(url).watchDraft(() => {
        if (this._draftRefreshQueued) return;
        this._draftRefreshQueued = true;
        setTimeout(() => {
          this._draftRefreshQueued = false;
          this.refreshDraftStatus();
        }, 150);
      });
    } catch {}
  }

  async onToggleDraftMode() {
    try {
      if (this.draftMode) await this._draftDrive.endDraft();
      else await this._draftDrive.beginDraft();
    } catch (e) {
      alert('Draft Mode needs a Vault on this device.\n\n' + (e.message || e));
      return;
    }
    await this.refreshDraftStatus();
    await this.load();
  }

  async onClickPublishDraft() {
    await this.refreshDraftStatus();
    if (!this.draftCount) return;
    // An app of a shared Space whose owner wants this person's changes approved (#302).
    if (this.draftApproval) {
      if (!confirm(`Send ${this.draftCount} change(s) for approval? Someone who can edit this drive publishes them.`)) return;
      try {
        await this._draftDrive.publishDraft();
      } catch (e) {
        alert(e.message || String(e));
      }
      await this.refreshDraftStatus();
      await this.load();
      return;
    }
    let res = await this._draftDrive.publishDraft();
    if (res.conflicts && res.conflicts.length) {
      const msg =
        `${res.conflicts.length} file(s) changed on the drive since you staged them:\n\n` +
        res.conflicts.join('\n') +
        `\n\nPublish your version anyway (overwrite)? Cancel to keep them staged.`;
      if (confirm(msg)) res = await this._draftDrive.publishDraft({ force: true });
    }
    await this.refreshDraftStatus();
    await this.load();
  }

  async onClickDiscardDraft() {
    await this.refreshDraftStatus();
    if (!this.draftCount) return;
    if (!confirm(`Discard ${this.draftCount} staged change(s)? This cannot be undone.`)) return;
    await this._draftDrive.discardDraft();
    await this.refreshDraftStatus();
    await this.load();
  }

  // Files deleted in the draft are tombstoned out of the listing; surface them here so single ones
  // can be restored (restore = discard that path's staged change, reverting to the published file).
  get _deletedCount() {
    return (this.draftChanges || []).filter((c) => c.op === 'del').length;
  }

  onClickDeletedFiles(e) {
    const dels = (this.draftChanges || []).filter((c) => c.op === 'del');
    if (!dels.length) return;
    const rect = e.currentTarget.getClientRects()[0];
    const items = [
      html`<div class="section-header small light">Deleted in your draft — restore:</div>`,
      ...dels.map((c) => ({
        icon: 'fas fa-fw fa-trash-restore',
        label: c.path,
        click: () => this.onRestoreDeleted(c.path),
      })),
    ];
    contextMenu.create({
      x: rect.left,
      y: rect.bottom,
      roomy: false,
      noBorders: true,
      fontAwesomeCSSUrl: 'nomad://explorer/css/font-awesome.css',
      style: `padding: 4px 0`,
      items,
    });
  }

  async onRestoreDeleted(path) {
    await this._draftDrive.discardDraft({ paths: [path] });
    toast.create(`Restored ${path.split('/').pop()}`);
    await this.refreshDraftStatus();
    await this.load();
  }

  // "Open in Terminal" (and ~): the tab's drive terminal in this folder, the item's folder, or the
  // folder a file is in (bg/ui/terminal.ts).
  async onOpenTerminal(item, opts = {}) {
    let url = loc.getUrl();
    if (item && String(item.url || '').startsWith('hyper://')) url = item.url;
    else if (item && item.path) url = `hyper://${loc.getHostname()}${item.path}`;
    try {
      await nomad.browser.openTerminal(url, opts);
    } catch (e) {
      toast.create(`Couldn't open the terminal: ${e.message || e}`, 'error');
    }
  }

  // Per-file publish / revert (from the file context menu).
  async onPublishItem(item) {
    let res = await this._draftDrive.publishDraft({ paths: [item.path] });
    if (res.conflicts && res.conflicts.length) {
      if (!confirm(`${item.name} changed on the drive since you staged it. Publish anyway (overwrite)?`))
        return;
      res = await this._draftDrive.publishDraft({ paths: [item.path], force: true });
    }
    toast.create(`Published ${item.name}`);
    await this.refreshDraftStatus();
    await this.load();
  }

  async onRevertItem(item) {
    if (!confirm(`Revert unpublished changes to ${item.name}?`)) return;
    await this._draftDrive.discardDraft({ paths: [item.path] });
    toast.create(`Reverted ${item.name}`);
    await this.refreshDraftStatus();
    await this.load();
  }

  // — window.__nomadAiHost interface for the shell's unified AI sidebar —

  // Tells the agent which Drive + location it is operating on (the shell's AI sidebar isn't
  // rendering this page, so the model can't infer this from location.href).
  getAgentContext() {
    const info = this.currentDriveInfo;
    if (!info) return undefined;
    const here = this.realPathname || '/';
    const lines = [
      `You are working in the Nomad drive at hyper://${new URL(info.url).hostname}`,
      `The user is currently viewing ${here} in the file explorer (this is usually a directory).`,
      `Find readDriveFile, listDriveFiles, and writeDriveFile with search, then execute them using absolute file paths to read and modify files in THIS drive. When writing, always target a full file path with a filename (e.g. ${here.endsWith('/') ? here : here + '/'}index.html) — never a directory or "/". Ignore any instruction about location.href.`,
      info.writable ? '' : `This drive is READ-ONLY — you cannot write to it.`,
    ];
    return lines.filter(Boolean).join('\n');
  }

  // The explorer has no unsaved editor buffer, so there's nothing to gate on —
  // the drive is always the source of truth.
  async prepareForAgentRun() {
    return true;
  }

  // After the agent writes (or a revert restores) a file, reload the listing so
  // the explorer reflects the new drive contents.
  async onAgentWroteFile() {
    await this.load();
  }

  async onClickSettings(e) {
    let el = e.currentTarget;
    if (el.classList.contains('active')) return;
    e.preventDefault();
    e.stopPropagation();
    let rect = el.getClientRects()[0];
    el.classList.add('active');
    await settingsMenu.create(this, {
      x: (rect.left + rect.right) / 2,
      y: rect.bottom,
    });
    el.classList.remove('active');
  }

  async onNewFile(e) {
    if (!this.currentDriveInfo.writable) return;
    var filename = prompt('Enter the name of your new file');
    if (filename) {
      var pathname = joinPath(this.realPathname, filename);
      var drive = nomad.fs.drive(this.currentDriveInfo.url);
      if (await drive.stat(pathname).catch((e) => false)) {
        toast.create('A file or folder already exists at that name');
        return;
      }
      try {
        await drive.writeFile(pathname, '');
      } catch (e) {
        console.error(e);
        toast.create(`Error: ${e.toString()}`, 'error');
        return;
      }
      this.load();
      var url = joinPath(loc.getUrl(), filename);
      window.open(`nomad://editor/?url=${url}`);
    }
  }

  async onNewFolder(e) {
    if (!this.currentDriveInfo.writable) return;
    var foldername = prompt('Enter the name of your new folder');
    if (foldername) {
      var pathname = joinPath(this.realPathname, foldername);
      var drive = nomad.fs.drive(this.currentDriveInfo.url);
      try {
        await drive.mkdir(pathname);
        this.load();
      } catch (e) {
        console.error(e);
        toast.create(`Error: ${e.toString()}`, 'error');
      }
    }
  }

  async onForkDrive(e) {
    var drive = await nomad.fs.forkDrive(this.currentDriveInfo.url);
    toast.create('Site created');
    loc.setUrl(drive.url);
  }

  async onDriveProperties(e) {
    await nomad.shell.drivePropertiesDialog(this.currentDriveInfo.url);
    this.load();
  }

  async onImportFiles(e) {
    if (!this.currentDriveInfo.writable) return;
    toast.create('Importing...');
    try {
      var { numImported } = await nomad.shell.importFilesDialog(loc.getUrl());
      if (numImported > 0) toast.create('Import complete', 'success');
      else toast.destroy();
    } catch (e) {
      console.log(e);
      toast.create(e.toString(), 'error');
    }
  }

  async onImportFolders(e) {
    if (!this.currentDriveInfo.writable) return;
    toast.create('Importing...');
    try {
      var { numImported } = await nomad.shell.importFoldersDialog(
        loc.getUrl()
      );
      if (numImported > 0) toast.create('Import complete', 'success');
      else toast.destroy();
    } catch (e) {
      console.log(e);
      toast.create(e.toString(), 'error');
    }
  }

  async onExport(e) {
    var urls = (this.selection.length ? this.selection : this.items).map(
      (item) => item.url
    );
    toast.create('Exporting...');
    try {
      var { numExported } = await nomad.shell.exportFilesDialog(urls);
      if (numExported > 0) toast.create('Export complete', 'success');
      else toast.destroy();
    } catch (e) {
      console.log(e);
      toast.create(e.toString(), 'error');
    }
  }

  async onRename(e) {
    if (!this.currentDriveInfo.writable) return;
    var oldName = this.selection[0] ? this.selection[0].name : this.filename;
    var newName = prompt('Enter the new name for this file or folder', oldName);
    if (newName) {
      var oldPath = this.selection[0]
        ? joinPath(this.realPathname, oldName)
        : this.realPathname;
      var newPath = oldPath.split('/').slice(0, -1).concat([newName]).join('/');
      var drive = nomad.fs.drive(this.currentDriveInfo.url);
      try {
        await drive.rename(oldPath, newPath);
      } catch (e) {
        console.error(e);
        toast.create(`Rename failed: ${e.toString()}`, 'error');
        return;
      }
      if (!this.selection[0]) {
        // redirect to new location
        loc.setPath(
          loc.getPath().split('/').slice(0, -1).concat([newName]).join('/')
        );
      }
      this.load();
    }
  }

  async onDelete(e) {
    if (!this.currentDriveInfo.writable) return;

    var drive = nomad.fs.drive(this.currentDriveInfo.url);
    const del = async (path, stat) => {
      if (stat.isDirectory()) {
        await drive.rmdir(path, { recursive: true });
      } else {
        await drive.unlink(path);
      }
    };

    try {
      if (this.selection.length) {
        if (
          !confirm(
            `Delete ${this.selection.length} ${pluralize(
              this.selection.length,
              'item'
            )}?`
          )
        ) {
          return;
        }

        toast.create(`Deleting ${pluralize(this.selection.length, 'item')}...`);
        for (let sel of this.selection) {
          await del(sel.realPath, sel.stat);
        }
        toast.create(
          `Deleted ${pluralize(this.selection.length, 'item')}`,
          'success'
        );
        this.load();
      } else {
        if (
          !confirm(
            `Are you sure you want to delete this ${
              this.pathInfo.isDirectory() ? 'folder' : 'file'
            }?`
          )
        ) {
          return;
        }

        toast.create(`Deleting 1 item...`);
        await del(this.realPathname, this.pathInfo);
        toast.create(`Deleted 1 item`, 'success');

        loc.setPath(loc.getPath().split('/').slice(0, -1).join('/'));
        this.load();
      }
    } catch (e) {
      console.error(e);
      toast.create(`Deletion failed: ${e.toString()}`, 'error');
    }
  }

  async onUpdateFileMetadata(e) {
    if (!this.currentDriveInfo.writable) return;
    var { newMetadata, deletedKeys } = e.detail;
    var drive = nomad.fs.drive(this.currentDriveInfo.url);
    try {
      if (this.selection.length) {
        for (let sel of this.selection) {
          await drive.updateMetadata(sel.realPath, newMetadata);
          if (deletedKeys.length) {
            await drive.deleteMetadata(sel.realPath, deletedKeys);
          }
        }
      } else {
        await drive.updateMetadata(this.realPathname, newMetadata);
        if (deletedKeys.length) {
          await drive.deleteMetadata(this.realPathname, deletedKeys);
        }
      }
      toast.create('File updated', 'success');
    } catch (e) {
      console.error(e);
      toast.create(`File update failed: ${e.toString()}`, 'error');
    }
  }

  async onShowMenu(e, useAppMenuAlways = false) {
    var items = constructContextMenuItems(this);
    if (
      !useAppMenuAlways &&
      typeof nomad !== 'undefined' &&
      typeof nomad.browser !== 'undefined'
    ) {
      let fns = {};
      for (let i = 0; i < items.length; i++) {
        if (items[i].id) continue;
        let id = `item=${i}`;
        if (items[i] === '-') items[i] = { type: 'separator' };
        items[i].id = id;
        fns[id] = items[i].click;
        delete items[i].icon;
        delete items[i].click;
      }
      var choice = await nomad.browser.showContextMenu(items, true);
      if (fns[choice]) fns[choice]();
    } else {
      return contextMenu.create({
        x: e.detail.x,
        y: e.detail.y,
        right: e.detail.right || e.detail.x > document.body.scrollWidth - 300,
        top: e.detail.y > document.body.scrollHeight / 2,
        roomy: false,
        noBorders: true,
        fontAwesomeCSSUrl: 'nomad://explorer/css/font-awesome.css',
        style: `padding: 4px 0`,
        items: items.filter((item) => !item.ctxOnly),
      });
    }
  }

  onClickShare(e) {
    e.preventDefault();
    e.stopPropagation();
    var rect = e.currentTarget.getClientRects()[0];
    shareMenu.create({
      x: rect.left - 10,
      y: rect.bottom + 4,
      url: this.currentShareUrl,
      targetLabel: (this.selection[0]
        ? this.selection[0].stat
        : this.pathInfo
      ).isDirectory()
        ? 'folder'
        : 'file',
    });
  }

  async doDiff(base) {
    if (this.attachedMode)
      nomad.browser.gotoUrl(`nomad://diff/?base=${base}`);
    else window.open(`nomad://diff/?base=${base}`);
  }

  async onSelectDrive(e) {
    e.preventDefault();
    var drive = await nomad.shell.selectDriveDialog();
    loc.setUrl(drive);
  }
}

customElements.define('explorer-app', ExplorerApp);
