// Picking several rows in the editor's files panel and acting on them
// (app/userland/editor/js/tree-selection.ts).
import { describe, it, expect } from 'vitest';
import {
  copyName,
  deleteQuestion,
  doneMessage,
  planTransfer,
  rangeBetween,
  resolveTransfers,
  rowPaths,
  toggled,
  topLevel,
} from '../../app/userland/editor/js/tree-selection.ts';

const entry = (path, isDir = false) => ({
  kind: 'entry',
  entry: { name: path.split('/').pop(), path, isDir },
  depth: path.split('/').length - 2,
  expanded: false,
  loading: false,
  editing: false,
});
const rows = [
  entry('/css', true),
  entry('/css/style.css'),
  { kind: 'empty', parent: '/img', depth: 1 },
  entry('/app.js'),
  entry('/index.html'),
  entry('/README.md'),
];

describe('picking rows', () => {
  it('lists the rows in tree order', () => {
    expect(rowPaths(rows)).toEqual([
      '/css',
      '/css/style.css',
      '/app.js',
      '/index.html',
      '/README.md',
    ]);
  });

  it('Shift picks a range either way', () => {
    expect(rangeBetween(rows, '/css/style.css', '/index.html')).toEqual([
      '/css/style.css',
      '/app.js',
      '/index.html',
    ]);
    expect(rangeBetween(rows, '/index.html', '/css/style.css')).toEqual([
      '/css/style.css',
      '/app.js',
      '/index.html',
    ]);
    expect(rangeBetween(rows, null, '/app.js')).toEqual(['/app.js']);
    expect(rangeBetween(rows, '/gone.js', '/app.js')).toEqual(['/app.js']);
    expect(rangeBetween(rows, '/app.js', '/gone.js')).toEqual([]);
  });

  it('Cmd/Ctrl adds and takes out', () => {
    expect(toggled(['/a'], '/b')).toEqual(['/a', '/b']);
    expect(toggled(new Set(['/a', '/b']), '/a')).toEqual(['/b']);
  });

  it('acts on a folder, not also on what is in it', () => {
    expect(topLevel(['/css', '/css/style.css', '/app.js', '/cssx'])).toEqual([
      '/css',
      '/app.js',
      '/cssx',
    ]);
  });
});

describe('delete', () => {
  it('names what goes', () => {
    expect(deleteQuestion([{ path: '/app.js', isDir: false }])).toBe(
      'Delete “app.js”?',
    );
    expect(deleteQuestion([{ path: '/css', isDir: true }])).toBe(
      'Delete the folder “css” and everything in it?',
    );
    const many = deleteQuestion([
      { path: '/css', isDir: true },
      { path: '/a.js', isDir: false },
    ]);
    expect(many).toMatch(
      /^Delete 2 items\? Folders go with everything in them\./,
    );
    expect(many).toMatch(/css\/\n  a\.js$/);
    const lots = deleteQuestion(
      Array.from({ length: 11 }, (_, i) => ({ path: `/f${i}`, isDir: false })),
    );
    expect(lots).toMatch(/and 3 more$/);
  });
});

describe('copy names', () => {
  it('names a duplicate beside the original', () => {
    const taken = new Set(['/app copy.js']);
    expect(copyName('/app.js', () => false)).toBe('/app copy.js');
    expect(copyName('/app.js', (p) => taken.has(p))).toBe('/app copy 2.js');
    expect(copyName('/css', () => false, true)).toBe('/css copy');
    expect(copyName('/.env', () => false)).toBe('/.env copy');
  });
});

describe('moving and copying several', () => {
  const siblings = [
    { path: '/old/app.js', isDir: false },
    { path: '/old/css', isDir: true },
  ];

  it('moves into a folder, leaving out what is inside a picked folder', () => {
    const plan = planTransfer(
      [
        { path: '/README.md', isDir: false },
        { path: '/img', isDir: true },
        { path: '/img/logo.png', isDir: false },
      ],
      '/old',
      'move',
      siblings,
    );
    expect(plan.transfers).toEqual([
      { from: '/README.md', to: '/old/README.md', isDir: false },
      { from: '/img', to: '/old/img', isDir: true },
    ]);
    expect(plan.clashes).toEqual([]);
  });

  it('finds names already there, case ignored, and says if the kinds match', () => {
    const plan = planTransfer(
      [
        { path: '/App.js', isDir: false },
        { path: '/css', isDir: true },
        { path: '/x/css', isDir: false },
      ],
      '/old',
      'move',
      siblings,
    );
    expect(plan.clashes).toEqual([
      {
        from: '/App.js',
        to: '/old/app.js',
        isDir: false,
        existing: '/old/app.js',
        sameKind: true,
      },
      {
        from: '/css',
        to: '/old/css',
        isDir: true,
        existing: '/old/css',
        sameKind: true,
      },
      {
        from: '/x/css',
        to: '/old/css',
        isDir: false,
        existing: '/old/css',
        sameKind: false,
      },
    ]);
  });

  it('skips a move to where it is, refuses a folder into itself, and duplicates a copy', () => {
    expect(
      planTransfer(
        [{ path: '/old/app.js', isDir: false }],
        '/old',
        'move',
        siblings,
      ).transfers,
    ).toEqual([]);
    expect(
      planTransfer(
        [{ path: '/old', isDir: true }],
        '/old/css',
        'move',
        siblings,
      ).errors,
    ).toEqual(['A folder can’t go inside itself']);
    expect(
      planTransfer(
        [{ path: '/old/app.js', isDir: false }],
        '/old',
        'copy',
        siblings,
      ).transfers,
    ).toEqual([{ from: '/old/app.js', to: '/old/app copy.js', isDir: false }]);
  });

  it('keeps two picked entries with one name apart', () => {
    const plan = planTransfer(
      [
        { path: '/a/x.js', isDir: false },
        { path: '/b/x.js', isDir: false },
      ],
      '/c',
      'copy',
      [],
    );
    expect(plan.transfers.map((t) => t.to)).toEqual(['/c/x.js', '/c/x 2.js']);
  });

  it('replaces, merges, keeps both or skips what is there', () => {
    const plan = planTransfer(
      [
        { path: '/README.md', isDir: false },
        { path: '/app.js', isDir: false },
        { path: '/css', isDir: true },
        { path: '/y/css', isDir: false },
      ],
      '/old',
      'move',
      siblings,
    );
    const taken = (p) => ['/old/app.js', '/old/css'].includes(p);
    expect(resolveTransfers(plan, 'replace', taken)).toEqual([
      { from: '/README.md', to: '/old/README.md', isDir: false },
      { from: '/app.js', to: '/old/app.js', isDir: false },
      { from: '/css', to: '/old/css', isDir: true },
      // a file never replaces a folder: it's kept beside it
      { from: '/y/css', to: '/old/css 2', isDir: false },
    ]);
    expect(resolveTransfers(plan, 'keep', taken).map((t) => t.to)).toEqual([
      '/old/README.md',
      '/old/app 2.js',
      '/old/css 2',
      '/old/css 3',
    ]);
    expect(resolveTransfers(plan, 'skip', taken).map((t) => t.to)).toEqual([
      '/old/README.md',
    ]);
    expect(resolveTransfers(plan, 'cancel', taken)).toEqual([]);
  });

  it('says what happened', () => {
    expect(doneMessage('Moved', 1)).toBe('Moved 1 item');
    expect(doneMessage('Deleted', 3)).toBe('Deleted 3 items');
  });
});
