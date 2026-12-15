// The VS Code editor (nomad://editor/vscode/): which editor nomad://editor serves
// (app/lib/editor-route.ts), where the drive sits in VS Code's file system
// (app/userland/editor/vscode-src/drive-paths.ts) and what its Draft item says (draft-status.ts).
import { describe, it, expect } from 'vitest';
import { editorRoute } from '../../app/lib/editor-route.ts';
import {
  childPath,
  drivePath,
  driveUrl,
  isInside,
  listingChanges,
  pageTitle,
  parentPath,
  workspaceName,
  parseTarget,
} from '../../app/userland/editor/vscode-src/drive-paths.ts';
import { draftLabel, draftTooltip, publishQuestion } from '../../app/userland/editor/vscode-src/draft-status.ts';

describe('editorRoute', () => {
  it('serves the classic editor while the setting is off', () => {
    expect(editorRoute('nomad://editor/?url=hyper://abc/', false)).toEqual({ vscode: false });
    expect(editorRoute('nomad://editor', false)).toEqual({ vscode: false });
  });
  it('sends the editor page to VS Code with its query when on', () => {
    expect(editorRoute('nomad://editor/?url=hyper%3A%2F%2Fabc%2Fa.js', true)).toEqual({
      vscode: true,
      redirect: 'nomad://editor/vscode/?url=hyper%3A%2F%2Fabc%2Fa.js',
    });
    expect(editorRoute('nomad://editor', true).redirect).toBe('nomad://editor/vscode/');
    expect(editorRoute('nomad://editor/index.html', true).redirect).toBe('nomad://editor/vscode/');
  });
  it('keeps the classic editor for ?classic and for its own files', () => {
    expect(editorRoute('nomad://editor/?classic=1&url=hyper://abc/', true)).toEqual({ vscode: false });
    expect(editorRoute('nomad://editor/js/main.build.js', true)).toEqual({ vscode: false });
  });
  it('gives everything under /vscode/ the VS Code page, with or without the setting', () => {
    expect(editorRoute('nomad://editor/vscode/assets/index.js', false)).toEqual({ vscode: true });
    expect(editorRoute('nomad://editor/vscode/?url=x', true)).toEqual({ vscode: true });
    expect(editorRoute('nomad://editor/vscode?url=x', false).redirect).toBe('nomad://editor/vscode/?url=x');
  });
});

describe('drive paths', () => {
  it('maps VS Code paths to drive paths', () => {
    expect(drivePath('/drive')).toBe('/');
    expect(drivePath('/drive/')).toBe('/');
    expect(drivePath('/drive/css/a.css')).toBe('/css/a.css');
    expect(drivePath('/drives/x')).toBe(null);
    expect(drivePath('/nomad.code-workspace')).toBe(null);
  });
  it('joins and splits paths', () => {
    expect(parentPath('/a/b.js')).toBe('/a');
    expect(parentPath('/b.js')).toBe('/');
    expect(childPath('/', 'a')).toBe('/a');
    expect(childPath('/a', 'b')).toBe('/a/b');
    expect(isInside('/a/b', '/a')).toBe(true);
    expect(isInside('/ab', '/a')).toBe(false);
    expect(isInside('/x', '/')).toBe(true);
  });
  it('finds what changed in a folder', () => {
    const before = new Map([['a', 'f'], ['b', 'f'], ['c', 'f']]);
    const now = new Map([['a', 'f'], ['c', 'd'], ['d', 'f']]);
    expect(listingChanges(before, now)).toEqual({ added: ['c', 'd'], removed: ['b', 'c'] });
  });
  it('reads the drive and file from ?url=', () => {
    expect(parseTarget('?url=' + encodeURIComponent('hyper://abc/css/a%20b.css'))).toEqual({
      origin: 'hyper://abc/',
      path: '/css/a b.css',
    });
    expect(parseTarget('?url=hyper://abc/')).toEqual({ origin: 'hyper://abc/', path: null });
    expect(parseTarget('?url=hyper://abc/css/')).toEqual({ origin: 'hyper://abc/', path: null });
    expect(parseTarget('?url=https://example.com/')).toBe(null);
    expect(parseTarget('')).toBe(null);
  });
  it('builds drive URLs and the tab title', () => {
    expect(driveUrl('hyper://abc/', '/drive/a b.js')).toBe('hyper://abc/a%20b.js');
    expect(driveUrl('hyper://abc/', '/elsewhere')).toBe(null);
    expect(pageTitle('a.js', 'Blog')).toBe('a.js · Blog · Editor');
    expect(pageTitle(null, 'Blog')).toBe('Blog · Editor');
  });
});

describe('Draft item', () => {
  const s = (o) => ({ mode: true, count: 0, conflicts: 0, approval: false, ...o });
  it('labels the status bar item', () => {
    expect(draftLabel(s({ mode: false }))).toBe('$(circle-slash) Draft off');
    expect(draftLabel(s({ mode: false, count: 2 }))).toBe('$(circle-slash) Draft off · 2 changes staged');
    expect(draftLabel(s({}))).toBe('$(edit) Draft');
    expect(draftLabel(s({ count: 1, conflicts: 1 }))).toBe('$(edit) Draft · 1 change $(warning) 1');
  });
  it('explains it and asks before publishing', () => {
    expect(draftTooltip(s({ mode: false }))).toMatch(/straight to the drive/);
    expect(draftTooltip(s({ conflicts: 2 }))).toMatch(/2 changed on the drive/);
    expect(publishQuestion(s({ count: 3 }))).toMatch(/^Publish 3 changes/);
    expect(publishQuestion(s({ count: 1, approval: true }))).toMatch(/^Send 1 change for approval/);
  });
});

describe('the extension host frame', () => {
  it('is told apart from the rest of the page', () => {
    expect(editorRoute('nomad://editor/vscode/assets/webWorkerExtensionHostIframe-Cln55oZg.html?x=1', false)).toEqual({
      vscode: true,
      hostFrame: true,
    });
    expect(editorRoute('nomad://editor/vscode/assets/index-abc.js', true).hostFrame).toBeUndefined();
  });
});

describe('workspaceName', () => {
  it('names the workspace file after the drive', () => {
    expect(workspaceName('Recipe site')).toBe('Recipe site');
    expect(workspaceName('a/b: c?')).toBe('a b c');
    expect(workspaceName('')).toBe('Drive');
    expect(workspaceName(undefined)).toBe('Drive');
  });
});

import {
  agentContext,
  detailRows,
  forkedUrl,
  formatBytes,
  metadataEntries,
  metadataKeyError,
  pageFileCandidates,
  previewUrl,
  saveBeforeAgentQuestion,
  PREVIEW_ON_OPEN,
  previewOnOpen,
} from '../../app/userland/editor/vscode-src/editor-extras.ts';
import { typesText, TYPES_FILE } from '../../app/userland/editor/vscode-src/nomad-types.ts';
import { userSettings } from '../../app/userland/editor/vscode-src/settings.ts';
import { ISOLATION_HEADERS } from '../../app/lib/cross-origin-isolation.ts';

describe('the AI sidebar hooks', () => {
  it('tells the model the drive and the open file', () => {
    const t = agentContext('hyper://abc/', '/app.js', false);
    expect(t).toMatch(/editing the Nomad drive at hyper:\/\/abc\//);
    expect(t).toMatch(/currently open in the editor is \/app\.js/);
    expect(t).not.toMatch(/READ-ONLY/);
    expect(agentContext('hyper://abc/', null, true)).toMatch(/No single file is open[\s\S]*READ-ONLY/);
  });
  it('asks to save before the assistant runs', () => {
    expect(saveBeforeAgentQuestion(['app.js'])).toBe(
      "Save app.js before the assistant runs? It may change the file you're editing."
    );
    expect(saveBeforeAgentQuestion(['a', 'b'])).toMatch(/^Save 2 unsaved files/);
  });
});

describe('File Details', () => {
  it('formats sizes', () => {
    expect(formatBytes(1)).toBe('1 byte');
    expect(formatBytes(900)).toBe('900 bytes');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(20 * 1024 * 1024)).toBe('20 MB');
  });
  it('lists size, times and executable', () => {
    const rows = detailRows({ size: 2048, mtime: 1765800000000, ctime: 1765700000000, mode: 33261 }, 'en-US');
    expect(rows.map((r) => r.label)).toEqual(['Size', 'Modified', 'Created', 'Executable']);
    expect(rows[0].value).toBe('2 KB');
    expect(detailRows({ size: 0, mtime: 0, ctime: 0, mode: 32768 }).map((r) => r.label)).toEqual(['Size']);
    expect(detailRows(null)).toEqual([]);
  });
  it('lists a file’s own fields without type, sorted', () => {
    expect(metadataEntries({ metadata: { type: 'x', title: 'Hi', a: 1 } })).toEqual([
      ['a', '1'],
      ['title', 'Hi'],
    ]);
    expect(metadataEntries({ metadata: {} })).toEqual([]);
    expect(metadataEntries(null)).toEqual([]);
  });
  it('checks a new field name', () => {
    expect(metadataKeyError(' ', [])).toMatch(/Type a name/);
    expect(metadataKeyError('type', [])).toMatch(/kept by the drive/);
    expect(metadataKeyError('a b', [])).toMatch(/no spaces/);
    expect(metadataKeyError('title', ['title'])).toMatch(/already there/);
    expect(metadataKeyError('title', [])).toBe(null);
  });
});

describe('Fork', () => {
  it('opens the same file in the new drive', () => {
    expect(forkedUrl('hyper://new', '/css/a b.css')).toBe('hyper://new/css/a%20b.css');
    expect(forkedUrl({ url: 'hyper://new/' }, null)).toBe('hyper://new/');
    expect(forkedUrl(null, '/x')).toBe(null);
  });
});

describe('preview beside the editor', () => {
  const o = 'hyper://abc/';
  it('shows a page, Markdown or picture as it is', () => {
    expect(previewUrl(o, '/index.html')).toBe('hyper://abc/index.html');
    expect(previewUrl(o, '/posts/a b.md')).toBe('hyper://abc/posts/a%20b.md');
    expect(previewUrl(o, '/img/logo.SVG', 'hyper://abc/about.html')).toBe('hyper://abc/img/logo.SVG');
  });
  it('shows a script or stylesheet through the page already beside the editor', () => {
    expect(previewUrl(o, '/app.js', 'hyper://abc/recipes/')).toBe('hyper://abc/recipes/');
    expect(previewUrl(o, '/css/site.css', 'hyper://other/')).toBe(o);
    expect(previewUrl(o, '/app.js')).toBe(o);
    expect(previewUrl(o, null, null)).toBe(o);
  });
  it('finds the file behind a page', () => {
    expect(pageFileCandidates(o, 'hyper://abc/')).toEqual(['/index.html', '/index.htm', '/index.md']);
    expect(pageFileCandidates(o, 'hyper://abc/recipes/soup.html?x=1#top')).toEqual(['/recipes/soup.html']);
    expect(pageFileCandidates(o, 'hyper://abc/about')).toEqual(['/about', '/about.html', '/about/index.html']);
    expect(pageFileCandidates(o, 'hyper://abc/a%20b.html')).toEqual(['/a b.html']);
    expect(pageFileCandidates(o, 'hyper://other/index.html')).toEqual([]);
  });
});

describe('preview as the editor opens', () => {
  it('opens unless the setting is off or a page is already beside the editor', () => {
    expect(PREVIEW_ON_OPEN).toBe('nomad.preview.openOnStart');
    expect(previewOnOpen(undefined, false)).toBe(true);
    expect(previewOnOpen(true, false)).toBe(true);
    expect(previewOnOpen(false, false)).toBe(false);
    expect(previewOnOpen(true, true)).toBe(false);
  });
});

describe("Nomad's types in the VS Code editor", () => {
  it('is a read-only file beside the drive folder, never inside it', () => {
    expect(TYPES_FILE.startsWith('/drive/')).toBe(false);
    expect(TYPES_FILE.endsWith('.d.ts')).toBe(true);
    const dts = typesText();
    expect(dts).toContain('declare const nomad: Nomad.Root;');
    expect(dts).toContain('declare namespace WalledGarden');
    expect(userSettings(false)['files.readonlyInclude']).toEqual({ [TYPES_FILE]: true });
    expect(userSettings(true)['files.readonlyInclude']).toEqual({ '**': true, [TYPES_FILE]: true });
  });
  it('gives .json files the walled.garden schema and fetches no packages', () => {
    const s = userSettings(false);
    expect(s['json.schemas'][0].fileMatch).toEqual(['*.json']);
    expect(s['json.schemas'][0].schema).toBeTruthy();
    expect(s['typescript.tsserver.web.typeAcquisition.enabled']).toBe(false);
  });
  it('serves the editor cross-origin isolated, so the TypeScript server can read the types', () => {
    expect(ISOLATION_HEADERS['Cross-Origin-Opener-Policy']).toBe('same-origin');
    expect(editorRoute('nomad://editor/vscode/index.html', false).vscode).toBe(true);
  });
});
