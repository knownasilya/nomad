// Nomad's own commands in the VS Code editor, as a small built-in extension: Draft Mode (a status
// bar item: turn it on or off, Publish, Discard), View file, Open in New Tab, Copy Link, Open in
// Terminal, Import, Export, "Skip the Draft" for a file or folder, File Details (and a file's own
// metadata where the drive keeps it), Fork and Preview Beside (the running site in a pane next to
// the editor, as the classic editor's two panes: it reloads on save, and a page it goes to opens
// its file here). Also the tab title and the AI sidebar's hooks (window.__nomadAiHost). Wording is
// ./draft-status.ts and ./editor-extras.ts.

import { registerExtension } from '@codingame/monaco-vscode-api/extensions';
import { ExtensionHostKind } from '@codingame/monaco-vscode-extensions-service-override';
import type * as vscodeType from 'vscode';
import { skipsDraft, toggleLivePath } from '../../../../shared/draft-rules.mjs';
import type { DriveFileSystem } from './drive-fs';
import { keepTypesOpen } from './nomad-types';
import { DRIVE_ROOT, drivePath, driveUrl, pageTitle, parentPath } from './drive-paths';
import { draftLabel, draftTooltip, publishQuestion } from './draft-status';
import {
  agentContext,
  detailRows,
  forkedUrl,
  metadataEntries,
  pageFileCandidates,
  previewUrl,
  PREVIEW_ON_OPEN,
  previewOnOpen,
  metadataKeyError,
  saveBeforeAgentQuestion,
} from './editor-extras';

declare const nomad: any;

const C = (id: string, title: string, icon?: string) => ({ command: `nomad.${id}`, title, category: 'Nomad', icon });

const manifest = {
  name: 'nomad',
  publisher: 'nomad',
  version: '1.0.0',
  engines: { vscode: '*' },
  contributes: {
    commands: [
      C('preview', 'Preview Beside', '$(open-preview)'),
      C('viewFile', 'View File', '$(link-external)'),
      C('openInNewTab', 'Open in New Tab'),
      C('copyLink', 'Copy Link Address'),
      C('openTerminal', 'Open in Terminal'),
      C('importFiles', 'Import Files…'),
      C('importFolders', 'Import Folders…'),
      C('export', 'Export…'),
      C('toggleSkipDraft', 'Skip the Draft / Stop Skipping'),
      C('draft.menu', 'Draft Mode…'),
      C('draft.toggle', 'Turn Draft Mode On or Off'),
      C('draft.publish', 'Publish the Draft'),
      C('draft.discard', 'Discard the Draft'),
      C('fileDetails', 'File Details', '$(info)'),
      C('fork', 'Fork This Drive…'),
      C('classicEditor', 'Open in the Classic Editor'),
    ],
    configuration: {
      title: 'Nomad',
      properties: {
        [PREVIEW_ON_OPEN]: {
          type: 'boolean',
          default: true,
          description: 'Open the site in a pane beside the editor when the editor opens (Preview Beside).',
        },
      },
    },
    menus: {
      'editor/title': [
        { command: 'nomad.preview', group: 'navigation@0', when: 'resourceScheme == file' },
        { command: 'nomad.viewFile', group: 'navigation', when: 'resourceScheme == file' },
        { command: 'nomad.fileDetails', group: 'navigation@1', when: 'resourceScheme == file' },
      ],
      'explorer/context': [
        { command: 'nomad.preview', group: 'navigation@89', when: '!explorerResourceIsFolder' },
        { command: 'nomad.openInNewTab', group: 'navigation@90' },
        { command: 'nomad.copyLink', group: '6_copypath@0' },
        { command: 'nomad.openTerminal', group: 'navigation@91' },
        { command: 'nomad.importFiles', group: '2_workspace@10' },
        { command: 'nomad.importFolders', group: '2_workspace@11' },
        { command: 'nomad.export', group: '2_workspace@12' },
        { command: 'nomad.toggleSkipDraft', group: '2_workspace@13', when: 'nomad.draftMode' },
        { command: 'nomad.fileDetails', group: '7_modification@99', when: '!explorerResourceIsFolder' },
      ],
    },
  },
};

export async function setupNomadCommands(fs: DriveFileSystem, info: any, startPath = '/') {
  const ext = registerExtension(manifest as any, ExtensionHostKind.LocalProcess);
  const vscode: typeof vscodeType = await ext.getApi();
  keepTypesOpen(vscode);
  const origin = fs.origin;
  const driveTitle = info.title || '';

  const urlOf = (uri?: vscodeType.Uri) => {
    const u = uri || vscode.window.activeTextEditor?.document.uri;
    return u ? driveUrl(origin, u.path) : null;
  };
  /** The folder a command acts on: the folder itself, or the one a file is in. */
  const folderOf = async (uri?: vscodeType.Uri) => {
    const path = uri ? drivePath(uri.path) : '/';
    if (path == null) return '/';
    try {
      const st = await vscode.workspace.fs.stat(uri!);
      return st.type & vscode.FileType.Directory ? path : parentPath(path);
    } catch {
      return '/';
    }
  };
  const report = (e: any) => vscode.window.showErrorMessage(e?.message || String(e));
  const reg = (id: string, fn: (...args: any[]) => any) =>
    vscode.commands.registerCommand(`nomad.${id}`, async (...args) => {
      try {
        await fn(...args);
      } catch (e) {
        report(e);
      }
    });

  reg('viewFile', (uri) => {
    const url = urlOf(uri);
    if (url) nomad.browser.openUrl(url, { setActive: true });
  });
  reg('openInNewTab', (uri, uris) => {
    for (const u of uris?.length ? uris : [uri]) {
      const url = urlOf(u);
      if (url) nomad.browser.openUrl(url, { setActive: false });
    }
  });
  reg('copyLink', async (uri, uris) => {
    const urls = (uris?.length ? uris : [uri]).map((u: any) => urlOf(u)).filter(Boolean);
    await vscode.env.clipboard.writeText(urls.join('\n'));
  });
  reg('openTerminal', async (uri) => {
    const folder = await folderOf(uri);
    await nomad.browser.openTerminal(origin + folder.replace(/^\/+/, ''));
  });
  const importWith = (method: string) => async (uri: vscodeType.Uri) => {
    if (fs.readOnly) return;
    const folder = await folderOf(uri);
    const res = await nomad.shell[method](origin + folder.replace(/^\/+/, ''));
    const n = res?.numImported || 0;
    if (n) vscode.window.showInformationMessage(`Added ${n} ${n === 1 ? 'file' : 'files'}`);
    fs.refresh();
  };
  reg('importFiles', importWith('importFilesDialog'));
  reg('importFolders', importWith('importFoldersDialog'));
  reg('export', async (uri, uris) => {
    const urls = (uris?.length ? uris : [uri || vscode.Uri.file(DRIVE_ROOT)]).map((u: any) => urlOf(u)).filter(Boolean);
    await nomad.shell.exportFilesDialog(urls);
  });
  reg('fileDetails', (uri) => showFileDetails(uri));
  reg('fork', async () => {
    const doc = vscode.window.activeTextEditor?.document;
    const res = await nomad.fs.forkDrive(origin);
    const url = forkedUrl(res, doc ? drivePath(doc.uri.path) : null);
    if (!url) return;
    let pane: any = null;
    try {
      pane = nomad.panes.getAttachedPane();
    } catch {}
    // the editor follows its attached page to the new drive; with none, it goes there itself
    if (pane) nomad.panes.navigate(pane.id, url);
    else location.replace(`?url=${encodeURIComponent(url)}`);
  });
  reg('classicEditor', () => {
    const url = urlOf() || origin;
    location.href = `nomad://editor/?classic=1&url=${encodeURIComponent(url)}`;
  });

  // --- Draft Mode (ADR-0012) ---
  const state = { mode: fs.draft, count: 0, conflicts: 0, approval: false, live: [] as string[] };
  const item = vscode.window.createStatusBarItem('nomad.draft', vscode.StatusBarAlignment.Left, 100);
  item.name = 'Draft Mode';
  item.command = 'nomad.draft.menu';

  async function refreshDraft() {
    try {
      const st = await fs.drive.draftStatus();
      state.mode = !!st.mode;
      state.approval = !!st.approval;
      state.count = st.changes?.length || 0;
      state.conflicts = (st.changes || []).filter((c: any) => c.conflict).length;
      state.live = await nomad.drives.draftLivePaths(origin).catch(() => []);
    } catch {
      state.mode = false;
      state.count = 0;
    }
    item.text = draftLabel(state);
    item.tooltip = draftTooltip(state);
    vscode.commands.executeCommand('setContext', 'nomad.draftMode', state.mode);
    if (state.mode !== fs.draft) {
      fs.draft = state.mode;
      await fs.refresh(); // open files re-read through the Draft (or the published drive)
    }
    if (!fs.readOnly || state.approval) item.show();
  }
  try {
    fs.drive.watchDraft(() => refreshDraft());
  } catch {}
  await refreshDraft();

  reg('draft.toggle', async () => {
    if (state.approval && state.mode) {
      vscode.window.showInformationMessage('Your changes to this drive need approval, so they stay in the Draft until you send them.');
      return;
    }
    if (state.mode) await fs.drive.endDraft();
    else await fs.drive.beginDraft();
    await refreshDraft();
  });
  reg('draft.publish', async () => {
    await refreshDraft();
    if (!state.count) return;
    const action = state.approval ? 'Send for approval' : 'Publish';
    const yes = await vscode.window.showWarningMessage(publishQuestion(state), { modal: true }, action);
    if (yes !== action) return;
    let res = await fs.drive.publishDraft();
    if (res?.conflicts?.length) {
      const force = await vscode.window.showWarningMessage(
        `${res.conflicts.length} file(s) changed on the drive since you staged them: ${res.conflicts.join(', ')}. Publish your version anyway?`,
        { modal: true },
        'Publish anyway'
      );
      if (force === 'Publish anyway') res = await fs.drive.publishDraft({ force: true });
    }
    await refreshDraft();
    await fs.refresh();
  });
  reg('draft.discard', async () => {
    await refreshDraft();
    if (!state.count) return;
    const yes = await vscode.window.showWarningMessage(
      `Discard ${state.count} staged change${state.count === 1 ? '' : 's'}? This can’t be undone.`,
      { modal: true },
      'Discard'
    );
    if (yes !== 'Discard') return;
    await fs.drive.discardDraft();
    await refreshDraft();
    await fs.refresh();
  });
  reg('draft.menu', async () => {
    await refreshDraft();
    const picks: (vscodeType.QuickPickItem & { id: string })[] = [];
    if (state.count) {
      picks.push({ id: 'publish', label: state.approval ? '$(cloud-upload) Send for approval' : '$(cloud-upload) Publish', description: `${state.count} change${state.count === 1 ? '' : 's'}` });
      picks.push({ id: 'discard', label: '$(discard) Discard the Draft' });
    }
    if (!(state.approval && state.mode))
      picks.push({ id: 'toggle', label: state.mode ? '$(circle-slash) Turn Draft Mode off' : '$(edit) Turn Draft Mode on', description: state.mode ? 'Saves go straight to the drive' : 'Saves stage privately until you publish' });
    const pick = await vscode.window.showQuickPick(picks, { placeHolder: draftTooltip(state) });
    if (pick) await vscode.commands.executeCommand(`nomad.draft.${pick.id}`);
  });
  reg('toggleSkipDraft', async (uri) => {
    const u = uri || vscode.window.activeTextEditor?.document.uri;
    const path = u ? drivePath(u.path) : null;
    if (!path || path === '/') return;
    const st = await vscode.workspace.fs.stat(u!);
    const isFolder = !!(st.type & vscode.FileType.Directory);
    const next = toggleLivePath(state.live, path, isFolder);
    const added = next.length > state.live.length;
    state.live = await nomad.drives.setDraftLivePaths(origin, next);
    vscode.window.showInformationMessage(
      added ? `${path} saves straight to the drive, even in Draft Mode` : `${path} goes through the Draft again`
    );
  });

  // --- File Details: size and times, and a file's own metadata where the drive keeps it ---
  // An Autobase drive (every drive made since ADR-0010) stores only mtime, ctime and executable
  // per file, so its custom fields can't be kept; the classic editor's Metadata panel only
  // worked on older Hyperdrives, and so does editing here.
  const keepsMetadata = !(await nomad.fs.isCollaborativeDrive(origin).catch(() => true));
  type DetailItem = vscodeType.QuickPickItem & { key?: string; add?: boolean };
  async function showFileDetails(uri?: vscodeType.Uri) {
    const u = uri || vscode.window.activeTextEditor?.document.uri;
    const path = u ? drivePath(u.path) : null;
    if (!path || path === '/') return;
    const name = path.split('/').pop()!;
    const editable = keepsMetadata && !fs.readOnly;
    for (;;) {
      const st = await fs.drive.stat(path, { draft: fs.draft });
      const isDir = typeof st?.isDirectory === 'function' ? st.isDirectory() : false;
      if (!st || isDir) return;
      const entries = metadataEntries(st);
      const items: DetailItem[] = detailRows(st).map((r) => ({ label: r.label, description: r.value }));
      items.push({ label: 'Metadata', kind: vscode.QuickPickItemKind.Separator });
      for (const [k, v] of entries) items.push({ label: k, description: v, key: k, detail: editable ? 'Change or remove' : undefined });
      if (editable) items.push({ label: '$(add) Add a field', add: true });
      else if (!keepsMetadata) items.push({ label: '$(info) This drive keeps no fields of its own on files' });
      else if (!entries.length) items.push({ label: 'No metadata' });
      const pick = await vscode.window.showQuickPick(items, { title: `${name} · Details`, placeHolder: path });
      if (!pick || !editable || (!pick.key && !pick.add)) return;
      let key = pick.key;
      if (pick.add) {
        key = await vscode.window.showInputBox({
          title: `${name} · Add a field`,
          prompt: 'Field name',
          validateInput: (k) => metadataKeyError(k, entries.map(([e]) => e)),
        });
        if (!key) continue;
        key = key.trim();
      }
      const before = entries.find(([k]) => k === key)?.[1] ?? '';
      const value = await vscode.window.showInputBox({
        title: `${name} · ${key}`,
        prompt: pick.add ? 'Value' : 'Value (leave empty to remove the field)',
        value: before,
      });
      if (value === undefined) continue;
      if (value === '') await fs.drive.deleteMetadata(path, [key]);
      else await fs.drive.updateMetadata(path, { [key!]: value });
    }
  }
  if (fs.readOnly && !state.approval) {
    vscode.window
      .showInformationMessage('This drive is read-only. Fork it to make a copy of your own that you can edit.', 'Fork…')
      .then((yes) => yes && vscode.commands.executeCommand('nomad.fork'));
  }

  // --- The AI sidebar (app/bg/ai/active-tab.mjs asks these, as it does the classic editor) ---
  const openPath = () => {
    const doc = vscode.window.activeTextEditor?.document;
    const path = doc ? drivePath(doc.uri.path) : null;
    return path && path !== '/' ? path : null;
  };
  (window as any).__nomadAiHost = {
    getAgentDrive: () => ({ url: origin, writable: !fs.readOnly }),
    getAgentContext: () => agentContext(origin, openPath(), fs.readOnly),
    // the assistant writes straight to the drive: unsaved edits are saved first, or it doesn't run
    prepareForAgentRun: async () => {
      const dirty = vscode.workspace.textDocuments.filter((d) => d.isDirty && drivePath(d.uri.path) != null);
      if (!dirty.length) return true;
      const names = dirty.map((d) => d.uri.path.split('/').pop()!);
      const yes = await vscode.window.showWarningMessage(saveBeforeAgentQuestion(names), { modal: true }, 'Save and Continue');
      if (yes !== 'Save and Continue') return false;
      const saved = await Promise.all(dirty.map((d) => d.save()));
      return saved.every(Boolean);
    },
    onAgentWroteFile: async (path: string) => {
      await refreshDraft();
      if (typeof path === 'string' && path.startsWith('/')) fs.changed(path);
      await fs.refresh();
    },
  };

  // --- The tab's title, and the pane attached to the editor ---
  let wantedTitle = '';
  const setTitle = () => {
    const doc = vscode.window.activeTextEditor?.document;
    const path = doc ? drivePath(doc.uri.path) : null;
    const name = path && path !== '/' ? path.split('/').pop()! : null;
    const live = path && state.mode && skipsDraft(path, state.live) ? ' (saves live)' : '';
    wantedTitle = pageTitle(name ? name + live : null, driveTitle);
    if (document.title !== wantedTitle) document.title = wantedTitle;
  };
  vscode.window.onDidChangeActiveTextEditor(setTitle);
  setTitle();
  // VS Code writes its own window title ("a.js - Drive (Workspace) - …") after an editor change;
  // the tab keeps Nomad's
  new MutationObserver(() => {
    if (wantedTitle && document.title !== wantedTitle) document.title = wantedTitle;
  }).observe(document.head, { subtree: true, childList: true, characterData: true });
  // --- Preview Beside: the running site in a pane next to the editor ---
  const attachedPane = () => {
    try {
      return nomad.panes.getAttachedPane() || null;
    } catch {
      return null;
    }
  };
  // The pane's address as last seen, and one this editor sent it to: neither is "the user went
  // somewhere", so neither opens a file (a reload on save must not switch the open file).
  let paneUrl: string | null = attachedPane()?.url || null;
  let sentUrl: string | null = null;
  const showInPane = async (url: string) => {
    // a Draft shows in the pane only with the drive's preview flag on (the location bar's pen nib)
    if (state.mode) await nomad.fs.setDraftPreview(origin, true).catch(() => {});
    sentUrl = url;
    const pane = attachedPane();
    if (pane) await nomad.panes.navigate(pane.id, url);
    else await nomad.panes.create(url, { attach: true });
  };
  reg('preview', async (uri?: vscodeType.Uri) => {
    const path = uri ? drivePath(uri.path) : openPath();
    await showInPane(previewUrl(origin, path, attachedPane()?.url));
  });
  const openPageFile = async (url: string) => {
    for (const path of pageFileCandidates(origin, url)) {
      const uri = vscode.Uri.file(DRIVE_ROOT + path);
      try {
        const st = await vscode.workspace.fs.stat(uri);
        if (st.type !== vscode.FileType.File) continue;
      } catch {
        continue;
      }
      if (vscode.window.activeTextEditor?.document.uri.path === uri.path) return;
      await vscode.window.showTextDocument(uri, { preview: true, preserveFocus: true });
      return;
    }
  };
  try {
    nomad.panes.addEventListener('pane-attached', () => {
      paneUrl = attachedPane()?.url || null;
    });
    nomad.panes.addEventListener('pane-navigated', (e: any) => {
      const url = e?.detail?.url;
      if (!url) return;
      const moved = url !== paneUrl && url !== sentUrl;
      paneUrl = url;
      sentUrl = null;
      if (moved) openPageFile(url).catch(() => {});
    });
  } catch {}

  vscode.workspace.onDidSaveTextDocument(async () => {
    if (state.mode) await refreshDraft();
    // the page beside the editor shows the saved file
    const pane = attachedPane();
    if (pane?.url?.startsWith(origin)) await showInPane(pane.url).catch(() => {});
  });

  // The site opens beside the editor as it opens, like the classic editor's two panes, unless the
  // editor already sits beside a page (opened from one with Ctrl/Cmd+E) or the setting is off.
  const wanted = vscode.workspace.getConfiguration().get(PREVIEW_ON_OPEN);
  if (previewOnOpen(wanted, !!attachedPane())) {
    await showInPane(previewUrl(origin, openPath() || startPath)).catch(() => {});
  }
}
