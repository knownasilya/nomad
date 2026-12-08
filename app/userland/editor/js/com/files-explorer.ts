// The editor's files panel: the whole drive as a tree. Folders open in place (click, or the arrow
// keys), the open file's folders open to show it, and new files, new folders and renames are typed
// into the tree itself. The editor (main.js) does the writes: it answers `create-entry` and
// `rename-entry` by setting `detail.wait` to the promise of the write.
// Rules (rows, names, targets) are ../file-tree.ts.

import { LitElement, html } from 'lit';
import { classMap } from 'lit/directives/class-map.js';
import { emit } from '../../../app-stdlib/js/dom.js';
import sidebarFilesViewCSS from '../../css/com/files-explorer.css.js';
import {
  ancestors,
  joinTreePath,
  moveFocus,
  nameError,
  parentOf,
  sortEntries,
  targetFolder,
  treeRows,
  type TreeEdit,
  type TreeEntry,
  type TreeRow,
} from '../file-tree';

/** An entry as the editor's context menu knows it (`stat` is the drive's own). */
export type ExplorerItem = TreeEntry & {
  url: string;
  shareUrl: string;
  stat: any;
  isMount: boolean;
};

declare const nomad: any;

// Which folders are open, per drive, kept while the panel is hidden and shown again.
const openFolders = new Map<string, Set<string>>();

// Folders made here that hold no file yet. A drive has no empty folders (a folder is the
// files under it), so the panel shows them itself until a file lands in one.
const newFolders = new Map<string, Set<string>>();

const withTimeout = <T,>(p: Promise<T>, ms: number, label: string): Promise<T> =>
  Promise.race([p, new Promise<T>((_, reject) => setTimeout(() => reject(new Error(label + ' timed out')), ms))]);

export class FilesExplorer extends LitElement {
  static properties = {
    url: { type: String, reflect: true },
    isCollaborative: { type: Boolean, attribute: 'is-collaborative' },
    openFilePath: { type: String, attribute: 'open-file-path' },
    readOnly: { state: true },
    driveTitle: { state: true },
    edit: { state: true },
    focusedPath: { state: true },
  };

  static styles = [sidebarFilesViewCSS];

  declare url: string;
  declare isCollaborative: boolean;
  declare openFilePath: string;
  declare readOnly: boolean;
  declare driveTitle: string;
  declare edit: TreeEdit | null;
  declare focusedPath: string | null;

  /** Each loaded folder's entries. */
  listings = new Map<string, ExplorerItem[]>();
  expanded = new Set<string>();
  loading = new Set<string>();
  private origin = '';
  private watcher: any = null;
  private reloadTimer: any = null;
  private committing = false;

  constructor() {
    super();
    this.url = '';
    this.isCollaborative = false;
    this.openFilePath = '';
    this.readOnly = true;
    this.driveTitle = '';
    this.edit = null;
    this.focusedPath = null;
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.closeWatcher();
  }

  get isDrive() {
    return !!this.url && this.url.startsWith('hyper:');
  }

  get drive() {
    // nomad.fs picks the backend (Hyperdrive or Autobase collaborative drive)
    return nomad.fs.drive(this.origin);
  }

  // --- Loading ---

  updated(changed: Map<string, unknown>) {
    if (changed.has('url') && this.isDrive) {
      const origin = new URL(this.url).origin + '/';
      if (origin !== this.origin) this.openDrive(origin);
    }
    if (changed.has('openFilePath') && this.openFilePath) this.reveal(this.openFilePath);
    if (changed.has('edit') && this.edit) {
      const input = this.renderRoot.querySelector('input.name-input') as HTMLInputElement | null;
      if (input && (this.renderRoot as ShadowRoot).activeElement !== input) {
        input.focus();
        // select the name without its extension, as file managers do
        const dot = this.edit.mode === 'rename' || this.edit.mode === 'new-file' ? input.value.lastIndexOf('.') : -1;
        input.setSelectionRange(0, dot > 0 ? dot : input.value.length);
      }
    }
  }

  private async openDrive(origin: string) {
    this.closeWatcher();
    this.origin = origin;
    this.listings = new Map();
    this.loading = new Set();
    if (!openFolders.has(origin)) openFolders.set(origin, new Set());
    this.expanded = openFolders.get(origin)!;
    this.edit = null;
    this.focusedPath = null;
    try {
      const info = await this.drive.getInfo();
      if (this.origin !== origin) return;
      this.readOnly = !info.writable;
      this.driveTitle = info.title || '';
    } catch (e) {
      console.warn('files panel: getInfo failed', e);
    }
    await this.loadDir('/');
    await Promise.all([...this.expanded].map((p) => this.loadDir(p)));
    if (this.openFilePath) this.reveal(this.openFilePath);
    try {
      let first = true;
      this.watcher = this.drive.watch(() => {
        // the watch stream fires once at the start; skip that one
        if (first) {
          first = false;
          return;
        }
        clearTimeout(this.reloadTimer);
        this.reloadTimer = setTimeout(() => this.load(), 300);
      });
    } catch (e) {
      /* a drive that can't be watched still lists; it just won't refresh by itself */
    }
  }

  private closeWatcher() {
    clearTimeout(this.reloadTimer);
    try {
      this.watcher?.close?.();
    } catch {}
    this.watcher = null;
  }

  /** Read every folder that's showing again (after a write, or the drive changed). */
  async load() {
    if (!this.origin) return;
    try {
      const info = await this.drive.getInfo();
      this.readOnly = !info.writable;
    } catch {}
    const dirs = ['/', ...[...this.expanded].filter((p) => this.listings.has(parentOf(p)))];
    await Promise.all(dirs.map((p) => this.loadDir(p)));
  }

  async loadDir(path: string) {
    const origin = this.origin;
    this.loading.add(path);
    this.requestUpdate();
    try {
      const list: any[] = await withTimeout(this.drive.readdir(path, { includeStats: true }), 6000, 'readdir ' + path);
      if (origin !== this.origin) return;
      const items: ExplorerItem[] = list.map((it) => {
        const itemPath = joinTreePath(path, it.name);
        const url = this.origin + itemPath.slice(1);
        const isMount = !!it.stat?.mount;
        return {
          name: it.name,
          path: itemPath,
          isDir: isMount || !!it.stat?.isDirectory?.(),
          isMount,
          url,
          shareUrl: url,
          stat: it.stat,
        };
      });
      const pending = newFolders.get(origin);
      if (pending) {
        for (const folder of [...pending]) {
          if (items.some((it) => it.path === folder || it.path.startsWith(folder + '/'))) pending.delete(folder);
          else if (parentOf(folder) === path) {
            const url = this.origin + folder.slice(1);
            items.push({ name: folder.slice(path.length).replace(/^\//, ''), path: folder, isDir: true, isMount: false, url, shareUrl: url, stat: null });
          }
        }
      }
      this.listings.set(path, sortEntries(items));
    } catch (e) {
      console.warn('files panel: could not list', path, e);
      if (!this.listings.has(path)) this.listings.set(path, []);
    } finally {
      this.loading.delete(path);
      this.requestUpdate();
    }
  }

  /** Open the folders above a file so it shows, and scroll to it. */
  async reveal(path: string) {
    if (!this.origin) return;
    for (const dir of ancestors(path)) {
      this.expanded.add(dir);
      if (!this.listings.has(dir)) await this.loadDir(dir);
    }
    this.requestUpdate();
    await this.updateComplete;
    this.rowEl(path)?.scrollIntoView({ block: 'nearest' });
  }

  private rowEl(path: string) {
    return this.renderRoot.querySelector(`[data-path="${CSS.escape(path)}"]`) as HTMLElement | null;
  }

  async toggle(path: string, open = !this.expanded.has(path)) {
    if (open) {
      this.expanded.add(path);
      this.requestUpdate();
      if (!this.listings.has(path)) await this.loadDir(path);
      else this.loadDir(path); // refresh in the background
    } else {
      this.expanded.delete(path);
      this.requestUpdate();
    }
  }

  collapseAll() {
    this.expanded.clear();
    this.requestUpdate();
  }

  entryAt(path: string): ExplorerItem | undefined {
    return this.listings.get(parentOf(path))?.find((e) => e.path === path);
  }

  // --- Inline new file, new folder, rename ---

  /** Put a name field at the top of `folder` (opening it). `name` is a suggestion. */
  async startCreate(kind: 'file' | 'folder', folder?: string, name = '') {
    if (this.readOnly) return;
    const parent = folder ?? this.headerTarget();
    if (parent !== '/') {
      for (const dir of [...ancestors(parent), parent]) await this.toggle(dir, true);
    }
    this.edit = { mode: kind === 'file' ? 'new-file' : 'new-folder', parent, value: name };
    await this.updateComplete;
    this.renderRoot.querySelector('.row.new')?.scrollIntoView({ block: 'nearest' });
  }

  /** Turn an entry's name into a field. */
  async startRename(path: string) {
    if (this.readOnly) return;
    await this.reveal(path);
    const entry = this.entryAt(path);
    if (!entry) return;
    this.edit = { mode: 'rename', parent: parentOf(path), path, isDir: entry.isDir, value: entry.name };
  }

  private headerTarget() {
    const focused = this.focusedPath ? this.entryAt(this.focusedPath) : null;
    const dir = focused ? (focused.isDir ? focused.path : parentOf(focused.path)) : null;
    return targetFolder(dir, this.openFilePath || null);
  }

  private siblings(parent: string) {
    return (this.listings.get(parent) || []).map((e) => e.name);
  }

  private onEditInput(e: InputEvent) {
    if (!this.edit) return;
    const value = (e.target as HTMLInputElement).value;
    const current = this.edit.mode === 'rename' ? this.entryAt(this.edit.path)?.name : undefined;
    const error = value.trim() ? nameError(value, this.siblings(this.edit.parent), current) : undefined;
    this.edit = { ...this.edit, value, error: error || undefined };
  }

  private onEditKeydown(e: KeyboardEvent) {
    e.stopPropagation();
    if (e.key === 'Enter') {
      e.preventDefault();
      this.commitEdit();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      this.cancelEdit();
    }
  }

  private onEditBlur() {
    // clicking elsewhere keeps a good name, and drops an empty or bad one
    setTimeout(() => {
      if (!this.edit || this.committing) return;
      if (this.edit.value.trim() && !this.edit.error) this.commitEdit();
      else this.cancelEdit();
    }, 120);
  }

  cancelEdit() {
    const wasRename = this.edit?.mode === 'rename' ? this.edit.path : null;
    this.edit = null;
    if (wasRename) this.focusedPath = wasRename;
    this.focusTree();
  }

  // A folder made here that has no file yet only lives in the panel; these change it there.
  isNewFolder(path: string) {
    return !!newFolders.get(this.origin)?.has(path);
  }

  forgetNewFolder(path: string) {
    const pending = newFolders.get(this.origin);
    if (!pending?.has(path)) return false;
    for (const f of [...pending]) if (f === path || f.startsWith(path + '/')) pending.delete(f);
    return true;
  }

  private moveNewFolder(from: string, to: string) {
    const pending = newFolders.get(this.origin)!;
    for (const f of [...pending]) {
      if (f === from || f.startsWith(from + '/')) {
        pending.delete(f);
        pending.add(to + f.slice(from.length));
      }
    }
  }

  async commitEdit() {
    const edit = this.edit;
    if (!edit || this.committing) return;
    const name = edit.value.trim().replace(/\/+$/, '');
    const current = edit.mode === 'rename' ? this.entryAt(edit.path)?.name : undefined;
    if (edit.mode === 'rename' && name === current) return this.cancelEdit();
    const error = nameError(name, this.siblings(edit.parent), current);
    if (error) {
      this.edit = { ...edit, error };
      return;
    }
    const path = joinTreePath(edit.parent, name);
    const detail: any =
      edit.mode === 'rename'
        ? { from: edit.path, to: path, isDir: edit.isDir }
        : { path, kind: edit.mode === 'new-file' ? 'file' : 'folder' };
    this.committing = true;
    try {
      if (edit.mode === 'rename' && this.isNewFolder(edit.path)) this.moveNewFolder(edit.path, path);
      else {
        emit(this, edit.mode === 'rename' ? 'rename-entry' : 'create-entry', { detail });
        await detail.wait;
      }
      this.edit = null;
      if (edit.mode === 'new-folder') {
        if (!newFolders.has(this.origin)) newFolders.set(this.origin, new Set());
        newFolders.get(this.origin)!.add(path);
      }
      await this.loadDir(edit.parent);
      for (const dir of ancestors(path)) if (this.listings.has(dir) || dir === edit.parent) await this.loadDir(dir);
      if (edit.mode === 'new-folder') await this.toggle(path, true);
      if (edit.mode === 'rename' && edit.isDir && this.expanded.delete(edit.path)) await this.toggle(path, true);
      this.focusedPath = path;
      await this.reveal(path);
      if (edit.mode !== 'new-file') this.focusTree();
    } catch (e: any) {
      this.edit = { ...edit, error: e?.message || String(e) };
    } finally {
      this.committing = false;
    }
  }

  private focusTree() {
    this.updateComplete.then(() => (this.renderRoot.querySelector('.tree') as HTMLElement | null)?.focus());
  }

  // --- Events ---

  private onClickRow(e: MouseEvent, item: ExplorerItem) {
    this.focusedPath = item.path;
    if (item.isDir) this.toggle(item.path);
    else emit(this, 'open', { bubbles: true, composed: true, detail: { url: item.url } });
  }

  private onContextmenuRow(e: MouseEvent, item: ExplorerItem) {
    e.preventDefault();
    e.stopPropagation();
    this.focusedPath = item.path;
    emit(this, 'show-menu', {
      detail: { x: e.clientX, y: e.clientY, folderPath: parentOf(item.path), item },
    });
  }

  private onContextmenuTree(e: MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    emit(this, 'show-menu', {
      detail: {
        x: e.clientX,
        y: e.clientY,
        folderPath: '/',
        folderItemUrls: (this.listings.get('/') || []).map((i) => i.url),
      },
    });
  }

  private onTreeKeydown(e: KeyboardEvent, rows: TreeRow[]) {
    if (this.edit) return;
    const focused = this.focusedPath ? this.entryAt(this.focusedPath) : undefined;
    switch (e.key) {
      case 'ArrowDown':
      case 'ArrowUp': {
        e.preventDefault();
        this.focusedPath = moveFocus(rows, this.focusedPath, e.key === 'ArrowDown' ? 1 : -1);
        if (this.focusedPath) this.updateComplete.then(() => this.rowEl(this.focusedPath!)?.scrollIntoView({ block: 'nearest' }));
        break;
      }
      case 'ArrowRight':
        if (focused?.isDir) {
          e.preventDefault();
          if (!this.expanded.has(focused.path)) this.toggle(focused.path, true);
          else this.focusedPath = moveFocus(rows, focused.path, 1);
        }
        break;
      case 'ArrowLeft':
        if (focused) {
          e.preventDefault();
          if (focused.isDir && this.expanded.has(focused.path)) this.toggle(focused.path, false);
          else if (parentOf(focused.path) !== '/') this.focusedPath = parentOf(focused.path);
        }
        break;
      case 'Enter':
      case ' ':
        if (focused) {
          e.preventDefault();
          this.onClickRow(e as any, focused);
        }
        break;
      case 'F2':
        if (focused) {
          e.preventDefault();
          this.startRename(focused.path);
        }
        break;
    }
  }

  // --- Rendering ---

  render() {
    if (!this.isDrive) {
      return html`
        <link rel="stylesheet" href="nomad://assets/font-awesome.css" />
        <div class="empty">
          <span class="fas fa-fw fa-info-circle"></span> This site doesn't support file listings
        </div>
      `;
    }
    const rows = treeRows('/', this.listings as Map<string, TreeEntry[]>, this.expanded, this.loading, this.edit);
    const rootLoading = !this.listings.has('/') && this.loading.has('/');
    return html`
      <link rel="stylesheet" href="nomad://assets/font-awesome.css" />
      <div class="header">
        <span class="title" title=${this.origin}>${this.driveTitle || 'Files'}</span>
        ${this.loading.size ? html`<span class="spinner"></span>` : ''}
        ${!this.readOnly
          ? html`
              <button class="icon-btn" title="New file" aria-label="New file" @click=${() => this.startCreate('file')}>
                <span class="far fa-fw fa-file"></span><span class="badge fas fa-plus"></span>
              </button>
              <button class="icon-btn" title="New folder" aria-label="New folder" @click=${() => this.startCreate('folder')}>
                <span class="fas fa-fw fa-folder-plus"></span>
              </button>
            `
          : ''}
        <button class="icon-btn" title="Collapse folders" aria-label="Collapse folders" @click=${() => this.collapseAll()}>
          <span class="far fa-fw fa-minus-square"></span>
        </button>
        <button class="icon-btn" title="Refresh files" aria-label="Refresh files" @click=${() => this.load()}>
          <span class="fas fa-fw fa-sync-alt"></span>
        </button>
      </div>
      <div
        class="tree"
        role="tree"
        aria-label="Files"
        tabindex="0"
        @keydown=${(e: KeyboardEvent) => this.onTreeKeydown(e, rows)}
        @contextmenu=${this.onContextmenuTree}
      >
        ${rootLoading ? html`<div class="empty">Loading…</div>` : ''}
        ${rows.map((row) => this.renderRow(row))}
        ${!rootLoading && !rows.length ? html`<div class="empty">No files yet</div>` : ''}
      </div>
    `;
  }

  private indent(depth: number) {
    return `padding-left: ${6 + depth * 14}px`;
  }

  private renderInput() {
    const edit = this.edit!;
    const label =
      edit.mode === 'new-file' ? 'New file name' : edit.mode === 'new-folder' ? 'New folder name' : 'New name';
    return html`
      <input
        class=${classMap({ 'name-input': true, invalid: !!edit.error })}
        type="text"
        spellcheck="false"
        aria-label=${label}
        aria-invalid=${edit.error ? 'true' : 'false'}
        placeholder=${edit.mode === 'new-folder' ? 'folder name' : 'file name'}
        .value=${edit.value}
        @input=${this.onEditInput}
        @keydown=${this.onEditKeydown}
        @blur=${this.onEditBlur}
        @click=${(e: Event) => e.stopPropagation()}
      />
    `;
  }

  private renderError() {
    return this.edit?.error ? html`<div class="name-error" role="alert">${this.edit.error}</div>` : '';
  }

  private renderRow(row: TreeRow) {
    if (row.kind === 'empty') {
      const hint = this.isNewFolder(row.parent) ? 'Empty: add a file to keep this folder' : 'Empty folder';
      return html`<div class="row placeholder" style=${this.indent(row.depth + 1)}>${hint}</div>`;
    }
    if (row.kind === 'new') {
      return html`
        <div class="row new editing" style=${this.indent(row.depth)}>
          <span class="twisty"></span>
          <span class="icon"><span class="fa-fw ${row.isDir ? 'fas fa-folder' : 'far fa-file'}"></span></span>
          ${this.renderInput()}
        </div>
        ${this.renderError()}
      `;
    }
    const item = row.entry as ExplorerItem;
    const icon = item.isMount
      ? 'fas fa-external-link-square-alt'
      : item.isDir
      ? row.expanded
        ? 'fas fa-folder-open'
        : 'fas fa-folder'
      : 'far fa-file';
    return html`
      <div
        class=${classMap({
          row: true,
          dir: item.isDir,
          selected: !item.isDir && item.path === this.openFilePath,
          focused: item.path === this.focusedPath,
          editing: row.editing,
        })}
        role="treeitem"
        aria-level=${row.depth + 1}
        aria-expanded=${item.isDir ? String(row.expanded) : (undefined as any)}
        aria-selected=${String(item.path === this.openFilePath)}
        data-path=${item.path}
        title=${item.path}
        style=${this.indent(row.depth)}
        @click=${(e: MouseEvent) => !row.editing && this.onClickRow(e, item)}
        @contextmenu=${(e: MouseEvent) => this.onContextmenuRow(e, item)}
      >
        <span class="twisty">
          ${item.isDir
            ? row.loading
              ? html`<span class="spinner small"></span>`
              : html`<span class="fas fa-fw fa-chevron-right ${row.expanded ? 'open' : ''}"></span>`
            : ''}
        </span>
        <span class="icon"><span class="fa-fw ${icon}"></span></span>
        ${row.editing ? this.renderInput() : html`<span class="name">${item.name}</span>`}
      </div>
      ${row.editing ? this.renderError() : ''}
    `;
  }
}

customElements.define('files-explorer', FilesExplorer);
