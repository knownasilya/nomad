// The editor's code navigation rules (app/userland/editor/js/navigation.ts): which strings name
// a file, where they point, and how Quick Open ranks files.
import { describe, it, expect } from 'vitest';
import {
  findFileLinks,
  linkAt,
  resolveSpec,
  candidatePaths,
  pickExisting,
  codeFilesToLoad,
  openablePaths,
  rankFiles,
  fuzzyMatch,
  quickOpenOrder,
  NavHistory,
} from '../../app/userland/editor/js/navigation.ts';

const ORIGIN = 'hyper://abc/';
const specs = (text, lang) => findFileLinks(text, lang).map((l) => l.spec);

describe('findFileLinks', () => {
  it('finds JavaScript imports, re-exports, dynamic imports and workers', () => {
    const text = [
      "import { a } from './a.js'",
      'import b, {',
      '  c,',
      "} from '../b.js'",
      "import './side-effect.js'",
      "export * from './c.js'",
      "export { d } from \"./d.js\"",
      "const e = await import('./e.js')",
      "new Worker('./worker.js')",
      "const u = new URL('./data.json', import.meta.url)",
      "import lit from 'lit'",
      "import type { T } from './types.ts'",
    ].join('\n');
    expect(specs(text, 'javascript')).toEqual([
      './a.js',
      '../b.js',
      './side-effect.js',
      './c.js',
      './d.js',
      './e.js',
      './worker.js',
      './data.json',
      'lit',
      './types.ts',
    ]);
  });

  it('gives the offsets of the spec itself', () => {
    const text = "import { a } from './a.js'";
    const [link] = findFileLinks(text, 'typescript');
    expect(text.slice(link.start, link.end)).toBe('./a.js');
    expect(linkAt([link], link.start + 2)).toBe(link);
    expect(linkAt([link], 2)).toBeUndefined();
  });

  it('finds src and href in HTML, and imports in its inline scripts', () => {
    const text =
      '<link rel="stylesheet" href="/style.css">\n<img src=\'img/a.png\'>\n<script type="module">import x from "./x.js"</script>\n<a href="#top">top</a>';
    expect(specs(text, 'html')).toEqual(['/style.css', 'img/a.png', './x.js', '#top']);
  });

  it('finds @import and url() in CSS', () => {
    expect(specs("@import './cards.css';\nbody { background: url(img/bg.png) }\n.a { background: url( \"x.svg\" ) }", 'css')).toEqual([
      './cards.css',
      'img/bg.png',
      'x.svg',
    ]);
  });

  it('finds Markdown links and images', () => {
    expect(specs('See [the guide](docs/guide.md "Guide") and ![](</img/a b.png>).', 'markdown')).toEqual([
      'docs/guide.md',
      '/img/a b.png',
    ]);
  });

  it('finds nothing in other languages', () => {
    expect(findFileLinks("import './a.js'", 'json')).toEqual([]);
  });
});

describe('resolveSpec', () => {
  it('resolves relative and absolute paths in the drive', () => {
    expect(resolveSpec('./a.js', '/js/app.js', ORIGIN, 'js')).toBe('hyper://abc/js/a.js');
    expect(resolveSpec('../lib/b.js', '/js/app.js', ORIGIN, 'js')).toBe('hyper://abc/lib/b.js');
    expect(resolveSpec('/style.css', '/pages/x.html', ORIGIN, 'html')).toBe('hyper://abc/style.css');
    expect(resolveSpec('img/a.png?v=2#top', '/pages/x.html', ORIGIN, 'html')).toBe('hyper://abc/pages/img/a.png');
    expect(resolveSpec('../../../a.js', '/app.js', ORIGIN, 'js')).toBe('hyper://abc/a.js');
    expect(resolveSpec('my%20file.md', '/README.md', ORIGIN, 'markdown')).toBe('hyper://abc/my file.md');
  });

  it('treats a bare name as a package in JavaScript and a relative path elsewhere', () => {
    expect(resolveSpec('lit', '/app.js', ORIGIN, 'js')).toBeNull();
    expect(resolveSpec('@scope/pkg', '/app.js', ORIGIN, 'js')).toBeNull();
    expect(resolveSpec('style.css', '/index.html', ORIGIN, 'html')).toBe('hyper://abc/style.css');
  });

  it('opens another drive by its hyper:// URL, and leaves everything else alone', () => {
    expect(resolveSpec('hyper://other/lib.js?x=1', '/app.js', ORIGIN, 'js')).toBe('hyper://other/lib.js');
    for (const s of ['https://example.com/a.js', 'data:text/css,', 'mailto:a@b.c', '#top', '//cdn.example/a.js', 'node:fs', '', './${name}.js']) {
      expect(resolveSpec(s, '/app.js', ORIGIN, 'js')).toBeNull();
    }
  });
});

describe('candidatePaths / pickExisting', () => {
  it('tries extensions and index files for an extensionless import', () => {
    expect(candidatePaths('/js/util', 'js').slice(0, 3)).toEqual(['/js/util', '/js/util.js', '/js/util.ts']);
    expect(candidatePaths('/js/util', 'js')).toContain('/js/util/index.js');
  });

  it('maps a .js import to its TypeScript source', () => {
    expect(candidatePaths('/a.js', 'js')).toEqual(['/a.js', '/a.ts', '/a.tsx']);
  });

  it('keeps other links as they are', () => {
    expect(candidatePaths('/style', 'css')).toEqual(['/style']);
  });

  it('picks the first file the drive has, else the path as written', () => {
    const has = (p) => p === '/js/util.ts';
    expect(pickExisting(candidatePaths('/js/util', 'js'), has)).toBe('/js/util.ts');
    expect(pickExisting(candidatePaths('/js/nope', 'js'), has)).toBe('/js/nope');
  });
});

describe('codeFilesToLoad / openablePaths', () => {
  it('loads code files, shallow first, without hidden or vendored ones', () => {
    const paths = ['/js/b.ts', '/a.js', '/README.md', '/.data/x.js', '/node_modules/lit/index.js', '/js/a.mjs', '/x.d.ts'];
    expect(codeFilesToLoad(paths)).toEqual(['/a.js', '/x.d.ts', '/js/a.mjs', '/js/b.ts']);
    expect(codeFilesToLoad(paths, 2)).toHaveLength(2);
  });

  it("lists every file in Quick Open but Nomad's own data", () => {
    expect(openablePaths(['/b.md', '/.data/nomad/x.json', '/.ui/ui.html', '/a.js', '/.well-known/x'])).toEqual([
      '/.well-known/x',
      '/a.js',
      '/b.md',
    ]);
  });
});

describe('Quick Open ranking', () => {
  const files = ['/index.html', '/js/app.js', '/js/apple-pie.js', '/css/app.css', '/docs/application-notes.md', '/README.md'];

  it('matches characters in order, ignoring case', () => {
    expect(fuzzyMatch('APJS', '/js/app.js')).not.toBeNull();
    expect(fuzzyMatch('xyz', '/js/app.js')).toBeNull();
    expect(fuzzyMatch('', '/a')).toEqual({ path: '/a', score: 0, positions: [] });
  });

  it('puts file-name and word-start matches first', () => {
    const ranked = rankFiles('app', files).map((m) => m.path);
    expect(ranked.slice(0, 2).sort()).toEqual(['/css/app.css', '/js/app.js']);
    expect(ranked).toContain('/docs/application-notes.md');
    expect(rankFiles('appjs', files)[0].path).toBe('/js/app.js');
    expect(rankFiles('readme', files)[0].path).toBe('/README.md');
  });

  it('marks the matched characters', () => {
    const m = fuzzyMatch('ap', '/js/app.js');
    expect(m.positions.map((i) => m.path[i]).join('')).toBe('ap');
    expect(m.positions[0]).toBe(4);
  });

  it('keeps the given order for an empty query', () => {
    expect(rankFiles('', files).map((m) => m.path)).toEqual(files);
  });

  it('lists recent files first, without the open one', () => {
    expect(quickOpenOrder(['/a', '/b', '/c', '/d'], ['/c', '/gone', '/a'], '/a')).toEqual(['/c', '/b', '/d']);
  });
});

describe('NavHistory', () => {
  const at = (url, line = 1) => ({ url, line, column: 1 });

  it('goes back and forward between places', () => {
    const h = new NavHistory();
    h.push(at('a', 3));
    h.push(at('b', 5));
    expect(h.goBack(at('c'))).toEqual(at('b', 5));
    expect(h.goBack(at('b', 5))).toEqual(at('a', 3));
    expect(h.goBack(at('a', 3))).toBeUndefined();
    expect(h.goForward(at('a', 3))).toEqual(at('b', 5));
    expect(h.goForward(at('b', 5))).toEqual(at('c'));
  });

  it('drops forward after a new jump, skips repeats, and is capped', () => {
    const h = new NavHistory(3);
    h.push(at('a'));
    h.goBack(at('b'));
    h.push(at('x'));
    expect(h.forward).toEqual([]);
    h.push(at('x'));
    expect(h.back).toHaveLength(1);
    for (const u of ['1', '2', '3', '4']) h.push(at(u));
    expect(h.back.map((p) => p.url)).toEqual(['2', '3', '4']);
  });
});
