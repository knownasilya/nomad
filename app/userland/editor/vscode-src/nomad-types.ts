// Nomad's own types in the VS Code editor: the `nomad.*` page APIs and the walled.garden records
// (the same declarations as the classic editor's, app/userland/editor/js/types/). They are a
// read-only file in memory beside the drive's folder (/drive), never in the drive. The TypeScript
// extension's server doesn't look for `@types` packages there, so the editor keeps the file open as
// a document (never shown): every open document is part of the project TypeScript builds for the
// drive's files, and VS Code drops a document no editor shows after a few minutes, so it is opened
// again whenever it closes. Go to Definition on `nomad` opens it.
// TypeScript reads the drive's other files only in a cross-origin isolated page (bg/protocols/nomad.ts).
// .json files get the walled.garden JSON Schema through the `json.schemas` setting (./settings.ts).

import type * as vscodeType from 'vscode';
import { NOMAD_DTS } from '../js/types/nomad-dts.js';
import { SCHEMAS_DTS } from '../js/types/schemas-dts.js';

export const TYPES_FILE = '/types/nomad.d.ts';

export const typesText = (): string =>
  `// Nomad's page APIs (nomad.*) and walled.garden records, for the drive's code. Read-only.\n${NOMAD_DTS}\n${SCHEMAS_DTS}\n`;

export function keepTypesOpen(vscode: typeof vscodeType): Promise<void> {
  const uri = vscode.Uri.file(TYPES_FILE);
  const open = () => Promise.resolve(vscode.workspace.openTextDocument(uri)).then(
    () => {},
    () => {}
  );
  vscode.workspace.onDidCloseTextDocument((doc) => {
    if (doc.uri.scheme === 'file' && doc.uri.path === TYPES_FILE) setTimeout(open, 0);
  });
  return open();
}
