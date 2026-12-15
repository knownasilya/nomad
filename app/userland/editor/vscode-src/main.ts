// nomad://editor/vscode/: the drive editor as VS Code's own workbench (@codingame/monaco-vscode-api).
// The drive is a VS Code folder (./drive-fs.ts), so its explorer (several selection, cut/copy/
// paste, drag and drop, undo), search across files, tabs and split editors, the outline and the
// TypeScript extension's cross-file navigation all come with it. Nomad's own commands (Draft Mode,
// View file, Open in Terminal, Import, Export, …) are ./nomad-commands.ts.
// Built by scripts/tasks/build/bundle-vscode-editor.js into ../vscode/ (not in git).

import { initialize, type IWorkbenchConstructionOptions } from '@codingame/monaco-vscode-api';
import { initUserConfiguration } from '@codingame/monaco-vscode-configuration-service-override/common';
import getConfigurationServiceOverride from '@codingame/monaco-vscode-configuration-service-override';
import getFilesServiceOverride, { initFile, registerFileSystemOverlay } from '@codingame/monaco-vscode-files-service-override';
import getWorkbenchServiceOverride from '@codingame/monaco-vscode-workbench-service-override';
import getQuickAccessServiceOverride from '@codingame/monaco-vscode-quickaccess-service-override';
import getExplorerServiceOverride from '@codingame/monaco-vscode-explorer-service-override';
import getSearchServiceOverride from '@codingame/monaco-vscode-search-service-override';
import getTextmateServiceOverride from '@codingame/monaco-vscode-textmate-service-override';
import getThemeServiceOverride from '@codingame/monaco-vscode-theme-service-override';
import getLanguagesServiceOverride from '@codingame/monaco-vscode-languages-service-override';
import getModelServiceOverride from '@codingame/monaco-vscode-model-service-override';
import getKeybindingsServiceOverride from '@codingame/monaco-vscode-keybindings-service-override';
import getStorageServiceOverride from '@codingame/monaco-vscode-storage-service-override';
import getLifecycleServiceOverride from '@codingame/monaco-vscode-lifecycle-service-override';
import getExtensionServiceOverride from '@codingame/monaco-vscode-extensions-service-override';
import getLogServiceOverride from '@codingame/monaco-vscode-log-service-override';
import getNotificationServiceOverride from '@codingame/monaco-vscode-notifications-service-override';
import getDialogsServiceOverride from '@codingame/monaco-vscode-dialogs-service-override';
import getPreferencesServiceOverride from '@codingame/monaco-vscode-preferences-service-override';
import getEnvironmentServiceOverride from '@codingame/monaco-vscode-environment-service-override';
import getWorkingCopyServiceOverride from '@codingame/monaco-vscode-working-copy-service-override';
import getBulkEditServiceOverride from '@codingame/monaco-vscode-bulk-edit-service-override';
import getOutlineServiceOverride from '@codingame/monaco-vscode-outline-service-override';
import getMarkersServiceOverride from '@codingame/monaco-vscode-markers-service-override';
import getStatusBarServiceOverride from '@codingame/monaco-vscode-view-status-bar-service-override';
import * as vscode from 'vscode';
import 'vscode/localExtensionHost';

import '@codingame/monaco-vscode-theme-defaults-default-extension';
import '@codingame/monaco-vscode-theme-seti-default-extension';
import '@codingame/monaco-vscode-javascript-default-extension';
import '@codingame/monaco-vscode-typescript-basics-default-extension';
import '@codingame/monaco-vscode-typescript-language-features-default-extension';
import '@codingame/monaco-vscode-html-default-extension';
import '@codingame/monaco-vscode-html-language-features-default-extension';
import '@codingame/monaco-vscode-css-default-extension';
import '@codingame/monaco-vscode-css-language-features-default-extension';
import '@codingame/monaco-vscode-json-default-extension';
import '@codingame/monaco-vscode-json-language-features-default-extension';
import '@codingame/monaco-vscode-markdown-basics-default-extension';
import '@codingame/monaco-vscode-yaml-default-extension';
import '@codingame/monaco-vscode-xml-default-extension';
import '@codingame/monaco-vscode-shellscript-default-extension';
import '@codingame/monaco-vscode-python-default-extension';
import '@codingame/monaco-vscode-rust-default-extension';
import '@codingame/monaco-vscode-go-default-extension';
import '@codingame/monaco-vscode-sql-default-extension';
import '@codingame/monaco-vscode-ini-default-extension';
import '@codingame/monaco-vscode-docker-default-extension';

import editorWorkerUrl from '@codingame/monaco-vscode-api/workers/editor.worker?worker&url';
import extensionHostWorkerUrl from '@codingame/monaco-vscode-api/workers/extensionHost.worker?worker&url';
import textMateWorkerUrl from '@codingame/monaco-vscode-textmate-service-override/worker?worker&url';
import fileSearchWorkerUrl from '@codingame/monaco-vscode-search-service-override/worker?worker&url';

import { DriveFileSystem } from './drive-fs';
import { DRIVE_ROOT, parseTarget, workspaceName } from './drive-paths';
import { setupNomadCommands } from './nomad-commands';
import { userSettings } from './settings';
import { TYPES_FILE, typesText } from './nomad-types';

declare const nomad: any;

// Each worker is bundled by Vite on its own (`?worker&url`), so it carries its imports.
const workers: Record<string, string> = {
  editorWorkerService: editorWorkerUrl,
  extensionHostWorkerMain: extensionHostWorkerUrl,
  TextMateWorker: textMateWorkerUrl,
  LocalFileSearchWorker: fileSearchWorkerUrl,
};

(window as any).MonacoEnvironment = {
  getWorkerUrl: (_: string, label: string) => (workers[label] ? new URL(workers[label], location.href).toString() : undefined),
  getWorkerOptions: () => ({ type: 'module' }),
};

function fail(message: string) {
  document.body.innerHTML = '';
  const p = document.createElement('p');
  p.className = 'fatal';
  p.textContent = message;
  document.body.append(p);
}

// The editor opens beside a page (Ctrl/Cmd+E, the toolbar) as an attached pane with no `?url=`:
// the drive is the attached page's. When that page goes to another drive, the editor follows it.
async function findTarget() {
  const fromQuery = parseTarget(location.search);
  if (fromQuery) return fromQuery;
  try {
    const pane = await nomad.panes.attachToLastActivePane();
    if (pane?.url) return parseTarget('?url=' + encodeURIComponent(pane.url));
  } catch {}
  return null;
}

function followAttachedPane(origin: string) {
  const follow = (url: string | undefined) => {
    const next = url && parseTarget('?url=' + encodeURIComponent(url));
    if (next && next.origin !== origin) location.replace('?url=' + encodeURIComponent(url!));
  };
  try {
    nomad.panes.addEventListener('pane-attached', () => follow(nomad.panes.getAttachedPane()?.url));
    nomad.panes.addEventListener('pane-navigated', (e: any) => follow(e.detail?.url));
  } catch {}
}

async function start() {
  try {
    nomad.panes.setAttachable();
  } catch {}
  const target = await findTarget();
  if (!target) return fail('Open a hyper:// drive to edit it.');
  followAttachedPane(target.origin);

  const fsProvider = new DriveFileSystem(target.origin);
  let info: any = {};
  try {
    info = await fsProvider.drive.getInfo();
  } catch (e: any) {
    return fail(`Couldn’t open this drive: ${e?.message || e}`);
  }
  fsProvider.readOnly = !info.writable;
  try {
    const st = await fsProvider.drive.draftStatus();
    fsProvider.draft = !!st?.mode;
    if (st?.approval) fsProvider.readOnly = false;
  } catch {}
  registerFileSystemOverlay(1, fsProvider);

  // one folder, named after the drive
  // VS Code names the workspace after its file ("Recipe site (Workspace)" over the explorer)
  const workspaceFile = vscode.Uri.file(`/${workspaceName(info.title)}.code-workspace`);
  await initFile(
    workspaceFile,
    JSON.stringify({ folders: [{ path: DRIVE_ROOT, name: info.title || 'Drive' }] }, null, 2)
  );
  await initFile(vscode.Uri.file(TYPES_FILE), typesText());
  await initUserConfiguration(JSON.stringify(userSettings(fsProvider.readOnly), null, 2));

  const container = document.getElementById('workbench')!;
  const construct: IWorkbenchConstructionOptions = {
    productConfiguration: { nameShort: 'Nomad', nameLong: 'Nomad Editor' } as any,
    workspaceProvider: {
      trusted: true,
      workspace: { workspaceUri: workspaceFile },
      open: async () => false,
    },
    defaultLayout: target.path
      ? { editors: [{ uri: vscode.Uri.file(DRIVE_ROOT + target.path), viewColumn: 1 } as any] }
      : undefined,
  };
  await initialize(
    {
      ...getLogServiceOverride(),
      ...getExtensionServiceOverride({ enableWorkerExtensionHost: true }),
      ...getModelServiceOverride(),
      ...getNotificationServiceOverride(),
      ...getDialogsServiceOverride(),
      ...getConfigurationServiceOverride(),
      ...getKeybindingsServiceOverride(),
      ...getTextmateServiceOverride(),
      ...getThemeServiceOverride(),
      ...getLanguagesServiceOverride(),
      ...getPreferencesServiceOverride(),
      ...getStatusBarServiceOverride(),
      ...getStorageServiceOverride(),
      ...getLifecycleServiceOverride(),
      ...getEnvironmentServiceOverride(),
      ...getWorkingCopyServiceOverride(),
      ...getBulkEditServiceOverride(),
      ...getOutlineServiceOverride(),
      ...getMarkersServiceOverride(),
      ...getFilesServiceOverride(),
      ...getExplorerServiceOverride(),
      ...getSearchServiceOverride(),
      ...getWorkbenchServiceOverride(),
      ...getQuickAccessServiceOverride({ isKeybindingConfigurationVisible: () => false, shouldUseGlobalPicker: () => true }),
    },
    container,
    construct,
    { userHome: vscode.Uri.file('/') }
  );
  await setupNomadCommands(fsProvider, info, target.path || '/');
}

start().catch((e) => {
  console.error(e);
  fail(`The editor couldn’t start: ${e?.message || e}`);
});
