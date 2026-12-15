// VS Code settings the drive editor starts with. The user can change them in Settings (Cmd/Ctrl+,);
// these only fill in what they haven't set. Light and dark follow the system, like the rest of Nomad.

export function userSettings(readOnly: boolean): Record<string, unknown> {
  return {
    'window.autoDetectColorScheme': true,
    'workbench.preferredDarkColorTheme': 'Default Dark Modern',
    'workbench.preferredLightColorTheme': 'Default Light Modern',
    'workbench.colorTheme': 'Default Dark Modern',
    'workbench.iconTheme': 'vs-seti',
    'workbench.startupEditor': 'none',
    'workbench.tips.enabled': false,
    'workbench.layoutControl.enabled': false,
    'workbench.editor.enablePreview': true,
    'window.commandCenter': false,
    'editor.fontSize': 13,
    'editor.minimap.enabled': false,
    'editor.wordWrap': 'off',
    '[markdown]': { 'editor.wordWrap': 'on' },
    '[plaintext]': { 'editor.wordWrap': 'on' },
    'files.readonlyInclude': readOnly ? { '**': true } : {},
    'files.exclude': { '**/.data/nomad': true },
    'explorer.confirmDelete': true,
    'explorer.confirmDragAndDrop': true,
    'explorer.fileNesting.enabled': false,
    'search.followSymlinks': false,
    'typescript.tsserver.web.projectWideIntellisense.enabled': true,
    'extensions.ignoreRecommendations': true,
    'telemetry.telemetryLevel': 'off',
    'security.workspace.trust.enabled': false,
  };
}
