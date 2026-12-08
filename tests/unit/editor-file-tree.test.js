// The editor's files panel tree rules (app/userland/editor/js/file-tree.ts).
import { describe, it, expect } from 'vitest';
import {
  ancestors,
  joinTreePath,
  moveFocus,
  nameError,
  parentOf,
  sortEntries,
  targetFolder,
  treeRows,
} from '../../app/userland/editor/js/file-tree.ts';

const f = (path) => ({ name: path.split('/').pop(), path, isDir: false });
const d = (path) => ({ name: path.split('/').pop(), path, isDir: true });

const children = new Map([
  ['/', [d('/css'), d('/js'), f('/app.js'), f('/index.html')]],
  ['/js', [d('/js/lib'), f('/js/store.js')]],
  ['/js/lib', []],
  ['/css', [f('/css/cards.css')]],
]);

const shape = (rows) =>
  rows.map((r) =>
    r.kind === 'entry'
      ? `${'  '.repeat(r.depth)}${r.entry.name}${r.entry.isDir ? (r.expanded ? '/ v' : '/ >') : ''}${r.editing ? ' [rename]' : ''}`
      : r.kind === 'new'
      ? `${'  '.repeat(r.depth)}[new ${r.isDir ? 'folder' : 'file'}]`
      : `${'  '.repeat(r.depth)}(empty)`
  );

describe('paths', () => {
  it('parentOf / joinTreePath / ancestors', () => {
    expect(parentOf('/a/b/c.js')).toBe('/a/b');
    expect(parentOf('/a.js')).toBe('/');
    expect(parentOf('/a/')).toBe('/');
    expect(joinTreePath('/', 'a.js')).toBe('/a.js');
    expect(joinTreePath('/js/', 'a.js')).toBe('/js/a.js');
    expect(ancestors('/a/b/c.js')).toEqual(['/a', '/a/b']);
    expect(ancestors('/c.js')).toEqual([]);
  });

  it('sorts folders first, then names with numbers in order', () => {
    const sorted = sortEntries([f('/b10.js'), f('/B2.js'), d('/z'), f('/a.js'), d('/m')]);
    expect(sorted.map((e) => e.name)).toEqual(['m', 'z', 'a.js', 'B2.js', 'b10.js']);
  });
});

describe('treeRows', () => {
  it('shows open folders in place, indented', () => {
    const rows = treeRows('/', children, new Set(['/js', '/js/lib']), new Set(), null);
    expect(shape(rows)).toEqual(['css/ >', 'js/ v', '  lib/ v', '    (empty)', '  store.js', 'app.js', 'index.html']);
  });

  it('marks a folder still loading', () => {
    const rows = treeRows('/', children, new Set(['/css']), new Set(['/css']), null);
    expect(rows.find((r) => r.kind === 'entry' && r.entry.path === '/css').loading).toBe(true);
  });

  it('puts a new file field first in its folder, in place of "empty"', () => {
    let rows = treeRows('/', children, new Set(['/js']), new Set(), { mode: 'new-file', parent: '/js', value: '' });
    expect(shape(rows).slice(1, 3)).toEqual(['js/ v', '  [new file]']);
    rows = treeRows('/', children, new Set(['/js', '/js/lib']), new Set(), { mode: 'new-folder', parent: '/js/lib', value: '' });
    expect(shape(rows)).toContain('    [new folder]');
    expect(shape(rows)).not.toContain('    (empty)');
    rows = treeRows('/', children, new Set(), new Set(), { mode: 'new-file', parent: '/', value: '' });
    expect(shape(rows)[0]).toBe('[new file]');
  });

  it('turns the renamed row into a field', () => {
    const rows = treeRows('/', children, new Set(), new Set(), { mode: 'rename', parent: '/', path: '/app.js', isDir: false, value: 'app.js' });
    expect(shape(rows)).toContain('app.js [rename]');
  });
});

describe('targetFolder', () => {
  it('uses the chosen folder, else the open file’s folder, else the top', () => {
    expect(targetFolder('/js', '/css/a.css')).toBe('/js');
    expect(targetFolder(null, '/css/a.css')).toBe('/css');
    expect(targetFolder(null, null)).toBe('/');
  });
});

describe('nameError', () => {
  const siblings = ['app.js', 'js'];
  it('accepts a new name, and folders on the way', () => {
    expect(nameError('util.js', siblings)).toBeNull();
    expect(nameError('lib/util.js', siblings)).toBeNull();
    expect(nameError('js/util.js', siblings)).toBeNull(); // into the existing folder
  });

  it('refuses empty, taken, odd names', () => {
    expect(nameError('  ', siblings)).toBe('Type a name');
    expect(nameError('APP.js', siblings)).toMatch(/already here/);
    expect(nameError('/abs.js', siblings)).toMatch(/start with/);
    expect(nameError('a//b.js', siblings)).toMatch(/empty part/);
    expect(nameError('../x.js', siblings)).toMatch(/\.\./);
    expect(nameError('a\\b', siblings)).toMatch(/backslash/);
  });

  it('lets a rename keep its own name', () => {
    expect(nameError('app.js', siblings, 'app.js')).toBeNull();
  });
});

describe('moveFocus', () => {
  const rows = treeRows('/', children, new Set(['/js']), new Set(), null);
  it('steps through the visible entries', () => {
    expect(moveFocus(rows, null, 1)).toBe('/css');
    expect(moveFocus(rows, null, -1)).toBe('/index.html');
    expect(moveFocus(rows, '/js', 1)).toBe('/js/lib');
    expect(moveFocus(rows, '/index.html', 1)).toBe('/index.html');
    expect(moveFocus(rows, '/css', -1)).toBe('/css');
  });
});
