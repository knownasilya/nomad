// Drag and drop in the editor (app/userland/editor/js/file-drop.ts).
import { describe, it, expect } from 'vitest';
import {
  TREE_DRAG_TYPE,
  addedMessage,
  dropFolderFor,
  dropPath,
  fileToOpen,
  isFileDrag,
  isTreeDrag,
  moveError,
  moveTarget,
  planDrop,
  relativePath,
  replaceQuestion,
} from '../../app/userland/editor/js/file-drop.ts';

describe('what is being dragged', () => {
  it('tells files from the computer and panel rows apart', () => {
    expect(isFileDrag(['Files'])).toBe(true);
    expect(isFileDrag(['text/plain'])).toBe(false);
    expect(isFileDrag(undefined)).toBe(false);
    expect(isTreeDrag([TREE_DRAG_TYPE, 'text/plain'])).toBe(true);
    expect(isTreeDrag(['Files'])).toBe(false);
  });
});

describe('where a drop lands', () => {
  it('goes into a folder, or the folder a file is in, or the top', () => {
    expect(dropFolderFor({ path: '/img', isDir: true })).toBe('/img');
    expect(dropFolderFor({ path: '/img/a.png', isDir: false })).toBe('/img');
    expect(dropFolderFor({ path: '/a.js', isDir: false })).toBe('/');
    expect(dropFolderFor(null)).toBe('/');
  });

  it('keeps a dropped folder’s layout and never climbs out', () => {
    expect(dropPath('/', 'logo.png')).toBe('/logo.png');
    expect(dropPath('/img', 'site/css/main.css')).toBe('/img/site/css/main.css');
    expect(dropPath('/img', '../../etc/passwd')).toBe('/img/etc/passwd');
    expect(dropPath('/', 'a\\b.txt')).toBe('/a_b.txt');
    expect(dropPath('/', '..')).toBe(null);
  });
});

describe('planDrop', () => {
  it('lists the files already there', () => {
    const plan = planDrop('/img', ['a.png', 'b.png', 'x/c.png'], (p) => p === '/img/b.png');
    expect(plan.writes.map((w) => w.path)).toEqual(['/img/a.png', '/img/b.png', '/img/x/c.png']);
    expect(plan.replaces).toEqual(['/img/b.png']);
  });

  it('keeps the last of two files with one path, and skips empty names', () => {
    const plan = planDrop('/', ['a.txt', './a.txt', '..'], () => false);
    expect(plan.writes).toEqual([{ rel: './a.txt', path: '/a.txt' }]);
    expect(plan.skipped).toEqual(['..']);
  });
});

describe('messages', () => {
  it('asks before replacing', () => {
    expect(replaceQuestion(['/img/a.png'])).toBe('a.png is already in /img. Replace it?');
    const many = replaceQuestion(['/1', '/2', '/3', '/4', '/5', '/6', '/7']);
    expect(many).toMatch(/^7 files are already there \(1, 2, 3, 4, 5, and 2 more\)/);
    expect(many).toMatch(/Cancel adds only the new files/);
  });

  it('says what was added', () => {
    expect(addedMessage(1, '/')).toBe('Added 1 file to the drive');
    expect(addedMessage(3, '/img')).toBe('Added 3 files to /img');
    expect(addedMessage(0, '/')).toBe('No files added');
  });
});

describe('fileToOpen', () => {
  const bin = (name) => /\.(png|zip)$/.test(name);
  it('opens the first text file, else the first file', () => {
    expect(fileToOpen(['/a.png', '/b.js'], bin)).toBe('/b.js');
    expect(fileToOpen(['/a.png'], bin)).toBe('/a.png');
    expect(fileToOpen([], bin)).toBe(null);
  });
  it('opens nothing for a dropped folder of many files', () => {
    expect(fileToOpen(['/s/a.js', '/s/b.js'], bin, true)).toBe(null);
    expect(fileToOpen(['/s/a.js'], bin, true)).toBe('/s/a.js');
  });
});

describe('moving in the panel', () => {
  it('moves into another folder', () => {
    expect(moveError('/a.js', '/js', ['util.js'])).toBe(null);
    expect(moveTarget('/a.js', '/js')).toBe('/js/a.js');
    expect(moveTarget('/js/a.js', '/')).toBe('/a.js');
  });
  it('does nothing where it already is', () => {
    expect(moveError('/js/a.js', '/js', ['a.js'])).toBe('same');
  });
  it('refuses a folder into itself, and a name that is taken', () => {
    expect(moveError('/js', '/js/lib', [])).toBe('A folder can’t go inside itself');
    expect(moveError('/js', '/js', [])).toBe('A folder can’t go inside itself');
    expect(moveError('/a.js', '/js', ['A.js'])).toBe('a.js is already in /js');
  });
});

describe('relativePath', () => {
  it('writes a row’s path from the open file', () => {
    expect(relativePath('/index.html', '/js/app.js')).toBe('./js/app.js');
    expect(relativePath('/js/app.js', '/js/util.js')).toBe('./util.js');
    expect(relativePath('/js/lib/x.js', '/img/logo.png')).toBe('../../img/logo.png');
    expect(relativePath('/js/app.js', '/index.html')).toBe('../index.html');
    expect(relativePath('', '/a.js')).toBe('/a.js');
  });
});
