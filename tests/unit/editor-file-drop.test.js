// Drag and drop in the editor (app/userland/editor/js/file-drop.ts).
import { describe, it, expect } from 'vitest';
import {
  TREE_DRAG_TYPE,
  addedMessage,
  clashPrompt,
  dropFolderFor,
  dropPath,
  fileToOpen,
  isFileDrag,
  isTreeDrag,
  keepBothPath,
  moveClash,
  moveError,
  moveTarget,
  planDrop,
  relativePath,
  resolveDrop,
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

describe('files already there', () => {
  it('keeps both the way Finder does', () => {
    const taken = new Set(['/img/a.png', '/img/a 2.png']);
    expect(keepBothPath('/img/a.png', (p) => taken.has(p))).toBe('/img/a 3.png');
    expect(keepBothPath('/README', () => false)).toBe('/README 2');
    expect(keepBothPath('/.env', () => false)).toBe('/.env 2');
    expect(keepBothPath('/x.tar.gz', () => false)).toBe('/x.tar 2.gz');
    expect(keepBothPath('/site.v2', () => false, true)).toBe('/site.v2 2');
  });

  it('replaces, skips, keeps both or cancels', () => {
    const plan = planDrop('/', ['a.txt', 'b.txt', 'c.txt'], (p) => p !== '/c.txt');
    expect(resolveDrop(plan, 'replace', () => false).map((w) => w.path)).toEqual(['/a.txt', '/b.txt', '/c.txt']);
    expect(resolveDrop(plan, 'skip', () => false).map((w) => w.path)).toEqual(['/c.txt']);
    expect(resolveDrop(plan, 'cancel', () => false)).toEqual([]);
    const kept = resolveDrop(plan, 'keep', (p) => ['/a.txt', '/b.txt', '/b 2.txt'].includes(p));
    expect(kept).toEqual([
      { rel: 'a.txt', path: '/a 2.txt' },
      { rel: 'b.txt', path: '/b 3.txt' },
      { rel: 'c.txt', path: '/c.txt' },
    ]);
  });

  it('never keeps two dropped files under one new name', () => {
    // a.txt is there, and the drop also brings "a 2.txt"
    const plan = planDrop('/', ['a.txt', 'a 2.txt'], (p) => p === '/a.txt');
    const kept = resolveDrop(plan, 'keep', (p) => p === '/a.txt');
    expect(kept.map((w) => w.path)).toEqual(['/a 3.txt', '/a 2.txt']);
  });

  it('says what is there and what each button does', () => {
    const one = clashPrompt(['/img/a.png']);
    expect(one.title).toBe('Replace “a.png”?');
    expect(one.body).toMatch(/already in \/img/);
    expect(one.replace).toBe('Replace');
    expect(one.skip).toBe('Skip');
    expect(clashPrompt(['/a.png'], { adding: 3 }).skip).toBe('Skip it');
    expect(clashPrompt(['/a.png']).body).toMatch(/the top of this drive/);

    const many = clashPrompt(['/1', '/2', '/3', '/4', '/5', '/6', '/7', '/8'], { adding: 10 });
    expect(many.title).toBe('Replace 8 files?');
    expect(many.names).toEqual(['1', '2', '3', '4', '5', '6']);
    expect(many.more).toBe(2);
    expect(many.replace).toBe('Replace all');
    expect(many.skip).toBe('Skip these');
    expect(many.body).toMatch(/other 2 go in either way/);

    const folder = clashPrompt(['/site'], { folder: true });
    expect(folder.title).toBe('Merge “site”?');
    expect(folder.replace).toBe('Merge');
    expect(clashPrompt(['/site'], { canReplace: false }).replace).toBe(null);
  });
});

describe('messages', () => {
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
    expect(moveError('/a.js', '/js')).toBe(null);
    expect(moveTarget('/a.js', '/js')).toBe('/js/a.js');
    expect(moveTarget('/js/a.js', '/')).toBe('/a.js');
  });
  it('does nothing where it already is', () => {
    expect(moveError('/js/a.js', '/js')).toBe('same');
  });
  it('refuses a folder into itself, and finds a name that is taken', () => {
    expect(moveError('/js', '/js/lib')).toBe('A folder can’t go inside itself');
    expect(moveError('/js', '/js')).toBe('A folder can’t go inside itself');
    expect(moveError('/a.js', '/js')).toBe(null);
    expect(moveClash('/a.js', ['util.js', 'A.js'])).toBe('A.js');
    expect(moveClash('/a.js', ['util.js'])).toBe(null);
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
