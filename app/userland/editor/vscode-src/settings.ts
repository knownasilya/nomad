// VS Code settings the drive editor starts with. The user can change them in Settings (Cmd/Ctrl+,);
// these only fill in what they haven't set. Light and dark follow the system, like the rest of Nomad.

import { WALLED_GARDEN_JSON_SCHEMA } from '../js/types/schemas-json.js';
import { TYPES_FILE } from './nomad-types';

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
    // Nomad's types (./nomad-types.ts) can't be changed
    'files.readonlyInclude': readOnly ? { '**': true, [TYPES_FILE]: true } : { [TYPES_FILE]: true },
    'files.exclude': { '**/.data/nomad': true },
    'explorer.confirmDelete': true,
    'explorer.confirmDragAndDrop': true,
    'explorer.fileNesting.enabled': false,
    'search.followSymlinks': false,
    'typescript.tsserver.web.projectWideIntellisense.enabled': true,
    // the drive's code has no packages to fetch types for
    'typescript.tsserver.web.typeAcquisition.enabled': false,
    // a .json file whose `type` is a walled.garden record gets its schema (as in the classic editor)
    'json.schemas': [{ fileMatch: ['*.json'], schema: WALLED_GARDEN_JSON_SCHEMA }],
    'extensions.ignoreRecommendations': true,
    'telemetry.telemetryLevel': 'off',
    'security.workspace.trust.enabled': false,
  };
}
