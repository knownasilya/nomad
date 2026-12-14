// search and execute. No Electron — the utility process is a thin parentPort loop
// around runModule, which is what these tests exercise.

import { describe, it, expect } from 'vitest';
import {
  search,
  buildCatalog,
  compileModule,
  moduleValue,
  runModule,
  splitGuides,
  capabilityCode,
  pageToolCode,
  assertCallAllowed,
  needsListedDrives,
  withListedDrives,
} from '../../app/bg/ai/search-execute.mjs';
import { timeoutMessage, unwrapMessage } from '../../app/bg/ai/execute-messages.mjs';

function catalog(overrides = {}) {
  return buildCatalog({
    allowWrite: true,
    allowVision: true,
    remote: false,
    pageTools: [
      { name: 'publishPost', description: 'Publish the open draft', inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } },
      { name: 'search', description: 'Search posts on this page', inputSchema: { type: 'object' } },
    ],
    ...overrides,
  });
}

describe('search', () => {
  it('lists domains when called with nothing', () => {
    const result = search({}, catalog());
    expect(result.kind).toBe('index');
    expect(result.domains.map((d) => d.domain)).toEqual(['capability', 'guide', 'page']);
    const caps = result.domains.find((d) => d.domain === 'capability');
    expect(caps.count).toBe(6);
    expect(caps.samples).toContain('readDriveFile');
  });

  it('ranks a capability and includes a module on the top hits', () => {
    const result = search({ query: 'write a file' }, catalog());
    expect(result.kind).toBe('hits');
    expect(result.hits[0].entity).toBe('capability:writeDriveFile');
    expect(result.hits[0].call.code).toBe(capabilityCode('writeDriveFile'));
    expect(result.hits[0].call.inputSchema.required).toEqual(['path']);
  });

  it('hides write and screenshot when those gates are closed', () => {
    const cat = catalog({ allowWrite: false, allowVision: false });
    const listed = search({ domain: 'capability' }, cat);
    const names = listed.hits.map((h) => h.entity);
    expect(names).toContain('capability:readDriveFile');
    expect(names).not.toContain('capability:writeDriveFile');
    expect(names).not.toContain('capability:screenshotCurrentPage');
    expect(() => search({ entity: 'capability:writeDriveFile' }, cat)).toThrow(/unknown capability/);
  });

  it('hides renderer capabilities and the page domain on a remote turn', () => {
    const cat = buildCatalog({ allowWrite: true, allowVision: true, remote: true, pageTools: null });
    const index = search({}, cat);
    expect(index.domains.map((d) => d.domain)).not.toContain('page');
    const names = search({ domain: 'capability' }, cat).hits.map((h) => h.entity);
    expect(names).not.toContain('capability:readCurrentPage');
    expect(names).not.toContain('capability:screenshotCurrentPage');
    expect(() => search({ domain: 'page' }, cat)).toThrow(/not available/);
  });

  it('opens a guide, a page tool, and several entities at once', () => {
    const cat = catalog();
    const guide = search({ entity: 'guide:nomad.fs' }, cat);
    expect(guide.details[0].type).toBe('guide');
    expect(guide.details[0].markdown).toContain('nomad.fs');

    const page = search({ entity: 'page:publishPost' }, cat);
    expect(page.details[0].code).toBe(pageToolCode('publishPost'));

    const both = search({ entity: ['capability:readDriveFile', 'page:search'] }, cat);
    expect(both.details.map((d) => d.entity)).toEqual(['capability:readDriveFile', 'page:search']);
    expect(both.details[1].code).toContain('nomad.page.search');
  });

  it('opens a guide heading and reports a missing one', () => {
    const cat = buildCatalog({
      pageTools: [],
    });
    // Real sections are long; the splitter is what fragment lookup uses.
    const guides = splitGuides('Intro\n\n## nomad.fs — files\n\n### Draft mode\n\nStage edits.\n\n### Publish\n\nFold them in.\n');
    cat.guides = guides;
    const hit = search({ entity: 'guide:nomad.fs#draft-mode' }, cat);
    expect(hit.details[0].markdown).toContain('Stage edits.');
    expect(hit.details[0].markdown).not.toContain('Fold them in.');
    const missing = search({ entity: 'guide:nomad.fs#nope' }, cat);
    expect(missing.details[0].fragmentNotFound).toBe(true);
  });
});

describe('guides from the API reference', () => {
  it('assigns stable ids to the shipped sections', () => {
    const ids = splitGuides().map((g) => g.id);
    expect(ids).toContain('nomad.fs');
    expect(ids).toContain('webmcp');
    expect(ids).toContain('spa');
    expect(ids).toContain('wasm');
  });
});

describe('execute modules', () => {
  it('runs a module that calls a capability and a page tool', async () => {
    const calls = [];
    const code = [
      "import { nomad } from 'nomad:runtime'",
      'export default async function main(params) {',
      '  const text = await nomad.readDriveFile(params)',
      '  const published = await nomad.page.publishPost({ path: params.path })',
      '  return { text, published }',
      '}',
    ].join('\n');
    const value = await runModule(code, { path: '/index.html' }, async (call) => {
      calls.push(call);
      if (call.target === 'readDriveFile') return 'hello';
      if (call.target === 'page') return 'ok';
      throw new Error('unexpected ' + call.target);
    });
    expect(JSON.parse(value)).toEqual({ text: 'hello', published: 'ok' });
    expect(calls[0]).toMatchObject({ target: 'readDriveFile', args: { path: '/index.html' } });
    expect(calls[1]).toMatchObject({ target: 'page', name: 'publishPost', args: { path: '/index.html' } });
  });

  it('runs WebAssembly a module read from a drive as base64, but still has no eval', async () => {
    // (module (func (export "add") (param i32 i32) (result i32) local.get 0 local.get 1 i32.add))
    const wasm = Buffer.from([
      0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 1, 7, 1, 0x60, 2, 0x7f, 0x7f, 1, 0x7f, 3, 2, 1, 0, 7, 7, 1, 3, 0x61, 0x64, 0x64,
      0, 0, 0x0a, 9, 1, 7, 0, 0x20, 0, 0x20, 1, 0x6a, 0x0b,
    ]).toString('base64');
    const code = [
      "import { nomad } from 'nomad:runtime'",
      'export default async function main() {',
      "  const b64 = await nomad.readDriveFile({ path: '/add.wasm', base64: true })",
      '  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))',
      '  const { instance } = await WebAssembly.instantiate(bytes)',
      '  return instance.exports.add(40, 2)',
      '}',
    ].join('\n');
    let asked;
    const value = await runModule(code, {}, async (call) => {
      asked = call.args;
      return wasm;
    });
    expect(asked).toEqual({ path: '/add.wasm', base64: true });
    expect(value).toBe('42');
    const evil = "import { nomad } from 'nomad:runtime'\nexport default async function main() { return eval('1 + 1') }";
    await expect(runModule(evil, {}, async () => null)).rejects.toThrow(/Code generation from strings disallowed/);
  });

  it('rejects any import other than nomad:runtime', () => {
    expect(() => compileModule("import fs from 'fs'\nexport default async function main() { return 1 }")).toThrow(
      /nomad:runtime/
    );
    expect(() =>
      compileModule(
        "import { nomad } from 'nomad:runtime'\nexport default async function main() { return import('fs') }"
      )
    ).toThrow(/only nomad:runtime and the user's packages/);
  });

  it('lets helpers sit above and below main', async () => {
    const code = [
      "import { nomad } from 'nomad:runtime'",
      'const PREFIX = "n:"',
      'function label(n) { return PREFIX + n.title }',
      'export default async function main() {',
      '  return (await nomad.listNotes({})).map(label).concat(shout("ok"))',
      '}',
      'const shout = (s) => s.toUpperCase()',
      'export function unused() {}',
    ].join('\n');
    const value = await runModule(code, {}, async () => JSON.stringify([{ title: 'a' }, { title: 'b' }]));
    expect(JSON.parse(value)).toEqual(['n:a', 'n:b', 'OK']);
  });

  it('runs an arrow default export and a default export by name', async () => {
    const arrow = "import { nomad } from 'nomad:runtime'\nconst two = 2\nexport default async () => two * 21";
    expect(await runModule(arrow, {}, async () => null)).toBe('42');
    const byName = [
      "import { nomad } from 'nomad:runtime'",
      'const main = async ({ n }) => helper(n)',
      'function helper(n) { return n + 1 }',
      'export default main',
    ].join('\n');
    expect(await runModule(byName, { n: 1 }, async () => null)).toBe('2');
  });

  it('still refuses two default exports', () => {
    expect(() =>
      compileModule(
        "import { nomad } from 'nomad:runtime'\nexport default async function a() {}\nexport default async function b() {}"
      )
    ).toThrow(/only one default export/);
  });

  it('gives a module parsed values, and text capabilities as text', async () => {
    const code = [
      "import { nomad } from 'nomad:runtime'",
      'export default async function main() {',
      '  const notes = await nomad.listNotes({})',
      '  const file = await nomad.readDriveFile({ path: "/index.json" })',
      '  const done = await nomad.writeNote({ body: "x" })',
      '  const page = await nomad.page.stats({})',
      '  return { count: notes.notes.length, fileType: typeof file, done, total: page.total }',
      '}',
    ].join('\n');
    const value = await runModule(code, {}, async (call) => {
      if (call.target === 'listNotes') return '{ "notes": [{ "id": "1" }, { "id": "2" }] }';
      if (call.target === 'readDriveFile') return '{ "title": "My drive" }';
      if (call.target === 'writeNote') return 'Saved the note';
      if (call.target === 'page') return '{"total":3}';
      throw new Error('unexpected ' + call.target);
    });
    expect(JSON.parse(value)).toEqual({ count: 2, fileType: 'string', done: 'Saved the note', total: 3 });
  });

  it('keeps JSON.parse of an already parsed result working', async () => {
    const code = [
      "import { nomad } from 'nomad:runtime'",
      'export default async function main() {',
      '  const res = JSON.parse(await nomad.httpRequest({ url: "https://example.com" }))',
      '  return JSON.parse(res.body).n + JSON.parse("1")',
      '}',
    ].join('\n');
    const value = await runModule(code, {}, async () => JSON.stringify({ ok: true, body: '{"n":41}' }));
    expect(value).toBe('42');
  });

  it('leaves a string that is not JSON alone', () => {
    expect(moduleValue('listNotes', '[not json')).toBe('[not json');
    expect(moduleValue('fetchUrl', '{"a":1}')).toBe('{"a":1}');
    expect(moduleValue('listNotes', '{"a":1}')).toEqual({ a: 1 });
  });

  it('blocks constructing a function from a string', async () => {
    const code = [
      "import { nomad } from 'nomad:runtime'",
      'export default async function main() {',
      "  const Fn = ({}).constructor.constructor;",
      "  return Fn('return 1')();",
      '}',
    ].join('\n');
    await expect(runModule(code, {}, async () => null)).rejects.toThrow(/eval|disabled|Code generation/i);
  });
});

describe('utility-process messages', () => {
  const run = { type: 'run', code: 'x', params: {} };

  it('reads the child parentPort event, which has data and ports and no type', () => {
    expect(unwrapMessage({ data: run, ports: [] })).toEqual(run);
  });

  it('reads a payload the parent receives directly', () => {
    expect(unwrapMessage({ type: 'call', callId: 1, target: 'writeDriveFile', args: {} })).toMatchObject({
      type: 'call',
      callId: 1,
    });
  });

  it('reads a message wrapper whose type is message', () => {
    expect(unwrapMessage({ type: 'message', data: { type: 'done', ok: true, value: 'ping' } })).toEqual({
      type: 'done',
      ok: true,
      value: 'ping',
    });
  });

  it('says when the module never reported back', () => {
    expect(timeoutMessage(false, '')).toMatch(/before the module reported back/);
    expect(timeoutMessage(true, 'boom')).toMatch(/waiting for the module to finish: boom/);
  });
});

describe('assertCallAllowed', () => {
  it('refuses a capability the catalog withheld and an unknown page tool', () => {
    const cat = catalog({ allowWrite: false });
    expect(() => assertCallAllowed('writeDriveFile', undefined, cat)).toThrow(/not available/);
    expect(() => assertCallAllowed('page', 'nope', cat)).toThrow(/unknown page tool/);
    expect(() => assertCallAllowed('page', 'publishPost', cat)).not.toThrow();
  });
});

describe('search: drives listed for public search', () => {
  const blogKey = 'a'.repeat(64);
  // What the search crawler returns for a query (listed-drives.mjs), best first.
  const listed = [
    {
      driveKey: blogKey,
      type: 'walled.garden/feed',
      title: 'My Blog',
      description: 'A peer-to-peer blog.',
      topics: ['blog'],
      keywords: ['personal'],
      score: 3,
    },
  ];

  it('hides the drive domain unless the host supplied listed drives', () => {
    expect(search({}, catalog()).domains.map((d) => d.domain)).not.toContain('drive');
    expect(() => search({ domain: 'drive' }, catalog())).toThrow(/not available/);
  });

  it('lists the domain with a count, 0 when the crawler is off', () => {
    const on = search({}, withListedDrives(catalog(), listed)).domains.find((d) => d.domain === 'drive');
    expect(on).toMatchObject({ count: 1, samples: [blogKey] });
    const off = search({}, withListedDrives(catalog(), [])).domains.find((d) => d.domain === 'drive');
    expect(off.count).toBe(0);
  });

  it('returns a listed drive as a hit with its URL and nothing to execute', () => {
    const { hits } = search({ query: 'pee', domain: 'drive' }, withListedDrives(catalog(), listed));
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({
      entity: `drive:${blogKey}`,
      type: 'drive',
      title: 'My Blog',
      url: `hyper://${blogKey}/`,
      topics: ['blog'],
    });
    expect(hits[0]).not.toHaveProperty('call');
    expect(hits[0]).not.toHaveProperty('score');
  });

  it('ranks drive hits among the other domains', () => {
    const { hits } = search({ query: 'blog' }, withListedDrives(catalog(), listed));
    expect(hits.map((h) => h.entity)).toContain(`drive:${blogKey}`);
  });

  it('opens a drive entity', () => {
    const [d] = search({ entity: `drive:${blogKey}` }, withListedDrives(catalog(), listed)).details;
    expect(d).toMatchObject({ entity: `drive:${blogKey}`, title: 'My Blog', keywords: ['personal'] });
    expect(() => search({ entity: 'drive:nope' }, withListedDrives(catalog(), listed))).toThrow(/unknown listed drive/);
  });

  it('tells the host which searches need listed drives', () => {
    expect(needsListedDrives({})).toBe(''); // the domain index counts them
    expect(needsListedDrives({ query: ' gardening ' })).toBe('gardening');
    expect(needsListedDrives({ query: 'x', domain: 'drive' })).toBe('x');
    expect(needsListedDrives({ domain: 'drive' })).toBe('');
    expect(needsListedDrives({ query: 'x', domain: 'guide' })).toBeNull();
    expect(needsListedDrives({ entity: 'guide:nomad.fs' })).toBeNull();
    expect(needsListedDrives({ entity: ['guide:nomad.fs', `drive:${blogKey}`] })).toBe('');
  });
});

describe('search: a personal turn (the user\'s own AI)', () => {
  const key = 'b'.repeat(64);
  const names = [
    { name: 'blog', url: `hyper://${key}/`, title: 'My Blog' },
    { name: 'todo', url: 'hyper://private/apps/todo/', title: 'Todo app' },
    { name: 'gh', url: 'https://github.com/knownasilya', title: 'GitHub' },
  ];
  const personal = (o = {}) => catalog({ personal: true, names, ...o });
  const VAULT_CAPS = ['listNotes', 'readNote', 'writeNote', 'listReaderPosts', 'readReaderPost', 'followFeed', 'unfollowFeed', 'markPostsRead'];

  it('hides the name domain unless the turn is personal', () => {
    expect(search({}, catalog()).domains.map((d) => d.domain)).not.toContain('name');
    expect(() => search({ domain: 'name' }, catalog())).toThrow(/not available/);
    expect(() => search({ entity: 'name:blog' }, catalog())).toThrow(/not available/);
    // Names a host passes by mistake on a page's turn still stay out.
    expect(catalog({ names }).names).toBe(null);
    const row = search({}, personal()).domains.find((d) => d.domain === 'name');
    expect(row).toMatchObject({ count: 3, samples: ['blog', 'todo', 'gh'] });
  });

  it('returns a name with what it points to and its short address', () => {
    const { hits } = search({ query: 'blog', domain: 'name' }, personal());
    expect(hits[0]).toMatchObject({ entity: 'name:blog', type: 'name', title: 'My Blog', url: `hyper://${key}/`, shortcut: 'hyper://blog/', kind: 'drive' });
    const [todo] = search({ entity: 'name:todo' }, personal()).details;
    expect(todo).toMatchObject({ kind: 'app', url: 'hyper://private/apps/todo/' });
    const [gh] = search({ entity: 'name:gh' }, personal()).details;
    expect(gh.kind).toBe('page');
    expect(() => search({ entity: 'name:nope' }, personal())).toThrow(/unknown name/);
  });

  it('lets the drive tools take a drive only on a personal turn', () => {
    const own = personal().capabilities;
    const page = catalog().capabilities;
    for (const n of ['readDriveFile', 'listDriveFiles', 'writeDriveFile']) {
      const named = own.find((c) => c.name === n);
      expect(named.inputSchema.properties).toHaveProperty('drive');
      expect(named.description).toMatch(/named one/);
      const plain = page.find((c) => c.name === n);
      expect(plain.inputSchema.properties).not.toHaveProperty('drive');
      expect(plain.description).not.toMatch(/named/);
    }
    // No names yet is still a personal turn.
    const empty = personal({ names: [] }).capabilities.find((c) => c.name === 'readDriveFile');
    expect(empty.inputSchema.properties).toHaveProperty('drive');
  });

  it('offers drive search and history only to the user\'s own AI, Jobs included', () => {
    for (const n of ['searchDrives', 'driveHistory']) {
      expect(catalog().capabilities.some((c) => c.name === n)).toBe(false);
      expect(personal().capabilities.some((c) => c.name === n)).toBe(true);
      const job = buildCatalog({ personal: true, remote: true, allowWrite: false, job: { extra: [] } });
      expect(job.capabilities.some((c) => c.name === n)).toBe(true);
    }
    // driveHistory takes a drive like the other drive tools; neither can restore.
    const hist = personal().capabilities.find((c) => c.name === 'driveHistory');
    expect(hist.inputSchema.properties).toHaveProperty('drive');
    expect(hist.description).toMatch(/can't restore/);
  });

  it('offers Notes and Reader only on a personal turn', () => {
    for (const n of VAULT_CAPS) {
      expect(catalog().capabilities.some((c) => c.name === n)).toBe(false);
      expect(() => assertCallAllowed(n, n, catalog())).toThrow(/not available/);
      expect(personal().capabilities.some((c) => c.name === n)).toBe(true);
      expect(() => assertCallAllowed(n, n, personal())).not.toThrow();
    }
    // A read-only Drive (allowWrite false) or a remote turn doesn't hide them.
    const remote = personal({ allowWrite: false, remote: true }).capabilities.map((c) => c.name);
    expect(remote).toEqual(expect.arrayContaining(VAULT_CAPS));
  });

  it('offers highlightText on a personal turn on this computer only', () => {
    expect(catalog().capabilities.some((c) => c.name === 'highlightText')).toBe(false);
    expect(personal().capabilities.some((c) => c.name === 'highlightText')).toBe(true);
    // It finds the text in the tab's page, which a remote turn (the phone) has no way to reach.
    const remote = personal({ remote: true });
    expect(remote.capabilities.some((c) => c.name === 'highlightText')).toBe(false);
    expect(() => assertCallAllowed('highlightText', 'highlightText', remote)).toThrow(/not available/);
  });

  it('offers page control to the AI Sidebar only (ADR-0028)', () => {
    const ACTIONS = ['snapshotPage', 'clickElement', 'typeText', 'pressKey', 'selectOption', 'scrollPage', 'planPageActions'];
    const names = (c) => c.capabilities.map((x) => x.name);
    // The sidebar: the user's own AI, with a tab, on this computer.
    const sidebar = personal({ tab: true });
    expect(names(sidebar)).toEqual(expect.arrayContaining([...ACTIONS, 'clickAt']));
    for (const n of ACTIONS) expect(() => assertCallAllowed(n, n, sidebar)).not.toThrow();
    // clickAt clicks a point in a screenshot, so it needs a model that sees images.
    expect(names(personal({ tab: true, allowVision: false }))).not.toContain('clickAt');
    expect(names(personal({ tab: true, allowVision: false }))).toContain('clickElement');
    // A page's own chat, another program over the loopback MCP (no tab), and the phone (remote).
    for (const other of [catalog(), personal(), personal({ tab: true, remote: true })]) {
      for (const n of [...ACTIONS, 'clickAt']) {
        expect(names(other)).not.toContain(n);
        expect(() => assertCallAllowed(n, n, other)).toThrow(/not available/);
      }
    }
  });

  it('finds the page actions and their guide by plain words', () => {
    const sidebar = personal({ tab: true });
    const top = (q) => search({ query: q, domain: 'capability' }, sidebar).hits.slice(0, 3).map((h) => h.entity);
    expect(top('click a button on the page')).toContain('capability:clickElement');
    expect(top('type into a text field')).toContain('capability:typeText');
    expect(search({ entity: 'guide:page-control' }, sidebar).details[0].markdown).toMatch(/snapshotPage/);
  });

  it('finds the Notes and Reader capabilities by plain words', () => {
    const top = (q) => search({ query: q, domain: 'capability' }, personal()).hits.slice(0, 3).map((h) => h.entity);
    expect(top('notes')).toContain('capability:listNotes');
    expect(top('edit a note')).toContain('capability:writeNote');
    expect(top('reader posts')).toContain('capability:listReaderPosts');
    expect(top('follow feed')).toContain('capability:followFeed');
    expect(top('highlight')).toContain('capability:highlightText');
  });
});
