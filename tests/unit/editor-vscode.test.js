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
