// Which drive editor nomad://editor serves. With the `editor_vscode` setting on (Settings →
// Experimental), the editor's page goes to VS Code's workbench at nomad://editor/vscode/, keeping
// its query (`?url=`); `?classic=1` keeps the classic editor, which the VS Code editor's "Open in
// the Classic Editor" command uses. Everything under /vscode/ gets that page's CSP.
// Tests: tests/unit/editor-vscode.test.js.

export const VSCODE_EDITOR_PATH = '/vscode/';

// `hostFrame`: the frame VS Code runs its extension host Worker from. Its one inline script is
// allowed by the file's own meta CSP (a hash), so the header may allow inline scripts there: a
// page with two policies runs only what both allow.
export type EditorRoute = { vscode: boolean; redirect?: string; hostFrame?: boolean };

const HOST_FRAME = /^\/vscode\/assets\/webWorkerExtensionHostIframe[\w-]*\.html$/;

export function editorRoute(requestUrl: string, vscodeOn: boolean): EditorRoute {
  let u: URL;
  try {
    u = new URL(requestUrl);
  } catch {
    return { vscode: false };
  }
  const path = u.pathname || '/';
  if (path === '/vscode') return { vscode: true, redirect: `nomad://editor${VSCODE_EDITOR_PATH}${u.search}` };
  if (HOST_FRAME.test(path)) return { vscode: true, hostFrame: true };
  if (path.startsWith(VSCODE_EDITOR_PATH)) return { vscode: true };
  const isPage = path === '' || path === '/' || path === '/index.html';
  if (!vscodeOn || !isPage || u.searchParams.has('classic')) return { vscode: false };
  return { vscode: true, redirect: `nomad://editor${VSCODE_EDITOR_PATH}${u.search}` };
}
