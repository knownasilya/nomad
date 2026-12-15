// Nomad's own commands in the VS Code editor, as a small built-in extension: Draft Mode (a status
// bar item: turn it on or off, Publish, Discard), View file, Open in New Tab, Copy Link, Open in
// Terminal, Import, Export, and "Skip the Draft" for a file or folder. Also the tab title and the
// attached pane's reload on save, as the classic editor did. Wording is ./draft-status.ts.

import { registerExtension } from '@codingame/monaco-vscode-api/extensions';
import { ExtensionHostKind } from '@codingame/monaco-vscode-extensions-service-override';
import type * as vscodeType from 'vscode';
import { skipsDraft, toggleLivePath } from '../../../../shared/draft-rules.mjs';
import type { DriveFileSystem } from './drive-fs';
import { DRIVE_ROOT, drivePath, driveUrl, pageTitle, parentPath } from './drive-paths';
import { draftLabel, draftTooltip, publishQuestion } from './draft-status';

declare const nomad: any;

const C = (id: string, title: string, icon?: string) => ({ command: `nomad.${id}`, title, category: 'Nomad', icon });

const manifest = {
  name: 'nomad',
  publisher: 'nomad',
  version: '1.0.0',
  engines: { vscode: '*' },
  contributes: {
    commands: [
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
      C('classicEditor', 'Open in the Classic Editor'),
    ],
    menus: {
      'editor/title': [{ command: 'nomad.viewFile', group: 'navigation', when: 'resourceScheme == file' }],
      'explorer/context': [
        { command: 'nomad.openInNewTab', group: 'navigation@90' },
        { command: 'nomad.copyLink', group: '6_copypath@0' },
        { command: 'nomad.openTerminal', group: 'navigation@91' },
        { command: 'nomad.importFiles', group: '2_workspace@10' },
        { command: 'nomad.importFolders', group: '2_workspace@11' },
        { command: 'nomad.export', group: '2_workspace@12' },
        { command: 'nomad.toggleSkipDraft', group: '2_workspace@13', when: 'nomad.draftMode' },
      ],
    },
  },
};

export async function setupNomadCommands(fs: DriveFileSystem, info: any) {
  const ext = registerExtension(manifest as any, ExtensionHostKind.LocalProcess);
  const vscode: typeof vscodeType = await ext.getApi();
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

  // --- The tab's title, and the pane attached to the editor ---
  const setTitle = () => {
    const doc = vscode.window.activeTextEditor?.document;
    const path = doc ? drivePath(doc.uri.path) : null;
    const name = path && path !== '/' ? path.split('/').pop()! : null;
    const live = path && state.mode && skipsDraft(path, state.live) ? ' (saves live)' : '';
    document.title = pageTitle(name ? name + live : null, driveTitle);
  };
  vscode.window.onDidChangeActiveTextEditor(setTitle);
  setTitle();
  vscode.workspace.onDidSaveTextDocument((doc) => {
    // the page beside the editor shows the saved file
    try {
      const pane = nomad.panes.getAttachedPane();
      if (pane?.url?.startsWith(origin)) nomad.panes.navigate(pane.id, pane.url);
    } catch {}
    if (state.mode) refreshDraft();
    void doc;
  });
}
