// The AI reading the user's Assets (ADR-0044 amendment, Dec 2026): a Qwen model was told only "you
// can't read Assets" and went looking for budget.json in a drive named "budget". And changing,
// moving and removing them (the next amendment): before, an edit came back as a second file.

import { describe, it, expect } from 'vitest';
import {
  ASSETS_DELETE,
  ASSETS_EDIT,
  assetForModel,
  contentMime,
  deletePromptOpts,
  deleteResult,
  deleteTargets,
  editedTags,
  editRequest,
  editResult,
  findAsset,
  listForModel,
  MAX_READ_BYTES,
  NOT_A_DRIVE_HINT,
  readsAsText,
  tooBig,
  withAssetsHint,
} from '../../app/bg/ai/asset-tools.ts';
import { CAPABILITIES, JOB_CAPS, visibleCapabilities } from '../../app/bg/ai/search-execute.mjs';
import { VAULT_TOOL_PERMS, VAULT_PERMS, JOB_GRANTS, askOncePerTurn, jobPermitFor } from '../../app/bg/ai/vault-tools.mjs';
import { autoAllows } from '../../app/bg/ai/auto-mode.ts';
import { normalizeWrites, writeCaps, describeWrites, addedWrites } from '../../shared/jobs.mjs';
import { makeAsset, withContent } from '../../shared/assets.mjs';
import { toolSummary } from '../../app/bg/ai/tool-summary.mjs';
import { PRIVATE_READS } from '../../app/bg/ai/egress.mjs';
import { PERSONAL_PROMPT } from '../../app/bg/ai/api-reference.mjs';

const assets = [
  { id: 'a1', name: 'budget.json', mime: 'application/json', folder: 'Finance', tags: ['money'], bytes: 40, addedAt: '2026-12-01' },
  { id: 'a2', name: 'Budget.json', mime: 'application/json', folder: 'Old', bytes: 30, addedAt: '2026-11-01' },
  { id: 'a3', name: 'beach.jpg', mime: 'image/jpeg', folder: 'Photos/2026', caption: 'Summer trip', bytes: 900, addedAt: '2026-08-01' },
  { id: 'a4', name: 'notes.md', mime: 'text/markdown', bytes: 12, addedAt: '2026-12-10' },
  { id: 'a5', name: 'lease.pdf', mime: 'application/pdf', bytes: 5000, addedAt: '2026-10-01' },
];

const enc = (s) => new TextEncoder().encode(s);

describe('findAsset', () => {
  it('finds by id', () => {
    expect(findAsset(assets, { id: 'a3' }).name).toBe('beach.jpg');
  });
  it('finds by name in any case when only one has it', () => {
    expect(findAsset(assets, { name: 'NOTES.md' }).id).toBe('a4');
  });
  it('finds by Folder/name', () => {
    expect(findAsset(assets, { name: 'Finance/budget.json' }).id).toBe('a1');
    expect(findAsset(assets, { name: 'old/budget.json' }).id).toBe('a2');
  });
  it('says which ids when a name is in two folders', () => {
    expect(() => findAsset(assets, { name: 'budget.json' })).toThrow(/2 Assets are named "budget.json": Finance\/budget.json \(a1\), Old\/Budget.json \(a2\)/);
  });
  it('suggests close names and listAssets when none fits', () => {
    expect(() => findAsset(assets, { name: 'budget-2026.json' })).toThrow(/Close ones: budget.json \(a1\).*listAssets\(\{ query \}\)/);
    expect(() => findAsset(assets, { name: 'zzz.txt' })).toThrow(/^No Asset is named "zzz.txt". listAssets/);
  });
  it('shows the call when nothing is named', () => {
    expect(() => findAsset(assets, {})).toThrow(/readAsset\(\{ name: "budget.json" \}\)/);
    expect(() => findAsset(assets, {}, 'updateAsset')).toThrow(/^updateAsset needs .*updateAsset\(\{ name: "budget.json" \}\)/);
  });
  it('says where ids come from for an unknown id', () => {
    expect(() => findAsset(assets, { id: 'nope' })).toThrow(/listAssets gives each one's id/);
  });
});

describe('listForModel', () => {
  it('lists every Asset with what readAsset needs', () => {
    const out = listForModel(assets, {}, ['Finance', 'Old']);
    expect(out.total).toBe(5);
    expect(out.folders).toEqual(['Finance', 'Old']);
    expect(out.url).toBe('nomad://assets/');
    const beach = out.assets.find((a) => a.id === 'a3');
    expect(beach).toMatchObject({ kind: 'image', folder: 'Photos/2026', readable: false, url: 'nomad://assets/?id=a3' });
    expect(out.assets.find((a) => a.id === 'a1').readable).toBe(true);
    expect(out.next).toMatch(/readAsset\(\{ id \}\)/);
  });
  it('filters by query, folder, tag and kind', () => {
    expect(listForModel(assets, { query: 'budget' }).assets.map((a) => a.id).sort()).toEqual(['a1', 'a2']);
    expect(listForModel(assets, { query: 'summer' }).assets.map((a) => a.id)).toEqual(['a3']);
    expect(listForModel(assets, { folder: 'Photos' }).assets.map((a) => a.id)).toEqual(['a3']);
    expect(listForModel(assets, { tag: 'Money' }).assets.map((a) => a.id)).toEqual(['a1']);
    expect(listForModel(assets, { kind: 'pdf' }).assets.map((a) => a.id)).toEqual(['a5']);
  });
  it('refuses an unknown kind with the list', () => {
    expect(() => listForModel(assets, { kind: 'json' })).toThrow(/`kind` is one of image, video/);
  });
  it('limits and says how many more', () => {
    const out = listForModel(assets, { limit: 2 });
    expect(out.assets).toHaveLength(2);
    expect(out.more).toMatch(/^3 more/);
  });
});

describe('assetForModel', () => {
  it('reads text, so JSON can be parsed', () => {
    const out = assetForModel(assets[0], enc('{"rent":1200}'), {});
    expect(JSON.parse(out.text)).toEqual({ rent: 1200 });
    expect(out).toMatchObject({ id: 'a1', name: 'budget.json', kind: 'data', url: 'nomad://assets/?id=a1' });
    expect(out.nextOffset).toBeUndefined();
  });
  it('reads a long text in parts', () => {
    const long = 'x'.repeat(50_000);
    const first = assetForModel(assets[3], enc(long), {}, 0);
    expect(first.text.length).toBeLessThan(50_000);
    expect(first.nextOffset).toBe(first.text.length);
    const second = assetForModel(assets[3], enc(long), {}, first.nextOffset);
    expect(second.text).toBe(long.slice(first.nextOffset, first.nextOffset + second.text.length));
  });
  it('says a picture or PDF has no text and how to get its bytes', () => {
    expect(() => assetForModel(assets[4], enc('%PDF'), {})).toThrow(/lease.pdf is a pdf file, which has no text to read. Pass base64: true/);
    expect(() => assetForModel(assets[2], enc('jpg'), {})).toThrow(/an image file/);
  });
  it('gives the bytes with base64', () => {
    const out = assetForModel(assets[2], new Uint8Array([1, 2, 3]), { base64: true });
    expect(out.base64).toBe('AQID');
    expect(out.text).toBeUndefined();
  });
  it('reads HTML and SVG as text', () => {
    expect(readsAsText({ name: 'a.html', mime: 'text/html' })).toBe(true);
    expect(readsAsText({ name: 'a.svg', mime: 'image/svg+xml' })).toBe(true);
    expect(readsAsText({ name: 'a.png', mime: 'image/png' })).toBe(false);
  });
  it('says when a file is too big', () => {
    expect(tooBig(assets[4], MAX_READ_BYTES * 2).message).toMatch(/lease.pdf is 16 MB; readAsset reads files up to 8 MB/);
  });
});

describe('a drive name that is an Asset', () => {
  it('adds the Assets hint to "No drive is named"', () => {
    const resolve = withAssetsHint(() => {
      throw new Error('No drive is named “budget”');
    });
    expect(() => resolve('budget')).toThrow(NOT_A_DRIVE_HINT);
  });
  it('leaves other errors and good names alone', () => {
    expect(withAssetsHint(() => 'hyper://x/')('x')).toBe('hyper://x/');
    expect(() => withAssetsHint(() => { throw new Error('boom'); })('x')).toThrow(/^boom$/);
  });
});

describe('wiring', () => {
  it('offers updateAsset and deleteAsset on personal turns, but not to a phone that can’t show their prompts', () => {
    const names = (opts) => visibleCapabilities({ personal: true, ...opts }).map((c) => c.name);
    expect(names({})).toEqual(expect.arrayContaining(['updateAsset', 'deleteAsset']));
    expect(names({ assetsChange: false })).not.toContain('updateAsset');
    expect(names({ assetsChange: false })).not.toContain('deleteAsset');
    expect(visibleCapabilities({ personal: false }).map((c) => c.name)).not.toContain('updateAsset');
    expect(VAULT_TOOL_PERMS.updateAsset).toBe('assetsEdit');
    expect(PRIVATE_READS).toContain('updateAsset');
    expect(PRIVATE_READS).toContain('deleteAsset');
  });
  it('tells the model to change a file in place, with an example, and how removing asks', () => {
    expect(PERSONAL_PROMPT).toMatch(/nomad\.updateAsset\(\{ name: "budget\.json", text: JSON\.stringify/);
    expect(PERSONAL_PROMPT).toMatch(/deleteAsset removes files/);
    expect(PERSONAL_PROMPT).not.toMatch(/You can't change or remove Assets/);
  });
  it('says what each step does', () => {
    expect(toolSummary('updateAsset', { name: 'scan.pdf', folder: 'Home' })).toBe('Moving “scan.pdf” to “Home”');
    expect(toolSummary('updateAsset', { name: 'a.md', text: 'x', rename: 'b.md' })).toBe('Changing “a.md” in Assets');
    expect(toolSummary('updateAsset', { name: 'a.md', rename: 'b.md' })).toBe('Renaming “a.md” to “b.md”');
    expect(toolSummary('deleteAsset', { name: 'old.md' })).toBe('Removing “old.md” from Assets');
    expect(toolSummary('deleteAsset', { ids: ['a', 'b'] })).toBe('Removing 2 files from Assets');
  });

  it('offers listAssets and readAsset on personal turns and in Jobs', () => {
    for (const name of ['listAssets', 'readAsset']) {
      const cap = CAPABILITIES.find((c) => c.name === name);
      expect(cap?.gates).toEqual({ personal: true });
      expect(JOB_CAPS).toContain(name);
      expect(VAULT_TOOL_PERMS[name]).toBe('assetsRead');
      expect(PRIVATE_READS).toContain(name);
    }
    expect(JOB_GRANTS).toContain('assetsRead');
  });
  it('tells the model Assets are not a drive, with an example', () => {
    expect(PERSONAL_PROMPT).toMatch(/Assets aren't a drive/);
    expect(PERSONAL_PROMPT).toMatch(/nomad\.readAsset\(\{ name: "budget\.json" \}\)/);
    expect(CAPABILITIES.find((c) => c.name === 'readAsset').description).toMatch(/budget\.json/);
  });
});

describe('editRequest', () => {
  it('takes new text, a new name, folder, tags and caption', () => {
    const e = editRequest({ name: 'notes.md', text: '# Hi', rename: 'hello.md', folder: '/Home//Lists/', tags: ['Lists', 'lists', ' home '], caption: 'mine' });
    expect(new TextDecoder().decode(e.content.bytes)).toBe('# Hi');
    expect(e.change).toEqual({ name: 'hello.md', folder: 'Home/Lists', tags: ['lists', 'home'], caption: 'mine' });
  });
  it('never takes `name` as the new name: that is `rename`', () => {
    expect(() => editRequest({ name: 'notes.md' })).toThrow(/needs something to change/);
  });
  it('moves to the top with folder ""', () => {
    expect(editRequest({ id: 'a1', folder: '' }).change).toEqual({ folder: '' });
  });
  it('takes base64 bytes, and refuses both kinds of content or empty content', () => {
    expect([...editRequest({ id: 'a3', base64: 'data:image/png;base64,AQID' }).content.bytes]).toEqual([1, 2, 3]);
    expect(() => editRequest({ id: 'a1', text: 'x', base64: 'AQID' })).toThrow(/not both/);
    expect(() => editRequest({ id: 'a1', text: '' })).toThrow(/empty.*deleteAsset/);
    expect(() => editRequest({ id: 'a1', base64: '%%%' })).toThrow(/isn’t base64/);
  });
  it('takes addTags/removeTags, but not with tags', () => {
    const e = editRequest({ id: 'a1', addTags: 'tax', removeTags: ['money'] });
    expect(editedTags(['money', 'home'], e)).toEqual(['home', 'tax']);
    expect(editedTags(['money'], editRequest({ id: 'a1', caption: 'x' }))).toBeUndefined();
    expect(() => editRequest({ id: 'a1', tags: ['a'], addTags: ['b'] })).toThrow(/not both/);
    expect(() => editRequest({ id: 'a1', tags: [1] })).toThrow(/list of words/);
  });
});

describe('content in place', () => {
  const prev = makeAsset(
    { id: 'amb2k3x1-abcdef', name: 'chart.png', mime: 'image/png', bytes: 900, width: 40, height: 20, thumb: true, tags: ['work'], folder: 'Charts', caption: 'Q3' },
    null,
    '2026-12-01T00:00:00.000Z'
  );
  it('keeps the id, name, folder, tags and caption, with the new size, type and picture', () => {
    const rec = withContent(prev, { bytes: 1200, mime: 'image/png', width: 80, height: 60, thumb: true }, '2026-12-14T00:00:00.000Z');
    expect(rec).toMatchObject({ id: prev.id, name: 'chart.png', folder: 'Charts', tags: ['work'], caption: 'Q3', bytes: 1200, width: 80, height: 60, thumb: true, addedAt: prev.addedAt, updatedAt: '2026-12-14T00:00:00.000Z' });
  });
  it('drops the old thumbnail and picture size when the new bytes have none', () => {
    const rec = withContent({ ...prev, name: 'chart.svg' }, { bytes: 300, mime: 'image/svg+xml' });
    expect(rec.thumb).toBeUndefined();
    expect(rec.width).toBeUndefined();
    expect(rec).toMatchObject({ mime: 'image/svg+xml', kind: 'image' });
  });
  it('types the content from its name, then what was given, then what it was', () => {
    expect(contentMime('a.md', 'text/plain', 'text/markdown')).toBe('text/markdown');
    expect(contentMime('a.json', '', 'text/plain')).toBe('application/json');
    expect(contentMime('README', '', 'text/plain')).toBe('text/plain');
    expect(contentMime('README', 'text/x-log', 'text/plain')).toBe('text/x-log');
  });
});

describe('editResult', () => {
  it('says what changed', () => {
    const before = assets[0];
    const out = editResult({ ...before, name: 'budget-2027.json', folder: '' , tags: ['money', 'tax'] }, before, { content: true });
    expect(out.changed).toEqual(['renamed from budget.json', 'moved to the top of Assets', 'tags', 'content']);
    expect(out).toMatchObject({ id: 'a1', name: 'budget-2027.json', url: 'nomad://assets/?id=a1' });
  });
});

describe('deleteTargets', () => {
  it('finds files by id, ids, name and names, each once', () => {
    const got = deleteTargets(assets, { id: 'a4', ids: ['a4', 'a5'], name: 'beach.jpg', names: ['Finance/budget.json'] });
    expect(got.map((a) => a.id)).toEqual(['a4', 'a5', 'a3', 'a1']);
  });
  it('refuses an ambiguous name, nothing named, or too many', () => {
    expect(() => deleteTargets(assets, { name: 'budget.json' })).toThrow(/Pass the one you want as `id`/);
    expect(() => deleteTargets(assets, {})).toThrow(/^deleteAsset needs the files/);
    expect(() => deleteTargets(assets, { ids: Array.from({ length: 31 }, (_, i) => 'x' + i) })).toThrow(/at most 30/);
  });
  it('shows the files in the prompt, and the phone gets them as its request', () => {
    const opts = deletePromptOpts([assets[0], assets[3]], { shared: true, space: 'Home' });
    expect(opts.files).toEqual(['Finance/budget.json', 'notes.md']);
    expect(opts.request).toEqual({ kind: 'assetsDelete', files: ['Finance/budget.json', 'notes.md'], shared: true, space: 'Home' });
  });
  it('says which stayed and why', () => {
    const out = deleteResult([assets[3]], [assets[0]], [assets[4]]);
    expect(out).toMatchObject({ removed: ['notes.md'], refused: ['Finance/budget.json'], alreadyGone: ['lease.pdf'] });
    expect(out.why).toMatch(/Only the person who added a file/);
    expect(deleteResult([assets[3]], [])).not.toHaveProperty('refused');
  });
  it('marks files the user can’t remove in a list', () => {
    const out = listForModel([{ ...assets[0], canDelete: false }, { ...assets[3], canDelete: true }]);
    expect(out.assets[0].canDelete).toBe(false);
    expect(out.assets[1]).not.toHaveProperty('canDelete');
  });
});

describe('asking', () => {
  const sender = { getURL: () => 'nomad://ai/' };
  it('asks to change once a turn, and to remove on every call', async () => {
    const asked = [];
    const ask = askOncePerTurn(async (p) => (asked.push(p), true));
    await ask(ASSETS_EDIT, sender);
    await ask(ASSETS_EDIT, sender);
    await ask(`${ASSETS_DELETE}:1`, sender);
    await ask(`${ASSETS_DELETE}:2`, sender);
    expect(asked).toEqual(['assetsEdit', 'assetsDelete:1', 'assetsDelete:2']);
    expect(VAULT_PERMS).toContain('assetsEdit');
    expect(VAULT_PERMS).not.toContain('assetsDelete');
  });
  it('lets auto mode change files but never remove them', () => {
    expect(autoAllows('assetsEdit')).toBe(true);
    expect(autoAllows('assetsDelete:3')).toBe(false);
  });
});

describe('Jobs and Assets', () => {
  it('saves and changes files with the assets grant, and never removes one', async () => {
    const w = normalizeWrites({ assets: true });
    expect(w).toEqual({ drives: [], notes: false, reader: false, assets: true });
    expect(writeCaps(w)).toEqual(['saveAsset', 'updateAsset']);
    const permit = jobPermitFor(w);
    expect(await permit('assetsWrite')).toBe(true);
    expect(await permit('assetsEdit')).toBe(true);
    expect(await permit('assetsDelete:1')).toBe(false);
    expect(await jobPermitFor(normalizeWrites({ notes: true }))('assetsEdit')).toBe(false);
    expect(describeWrites(w)[0]).toMatch(/your Assets .*never remove/);
    expect(addedWrites(normalizeWrites({ notes: true }), normalizeWrites({ notes: true, assets: true }))).toMatchObject({ assets: true, notes: false });
    // A Job saved before this grant keeps the same record.
    expect(normalizeWrites({ notes: true })).not.toHaveProperty('assets');
  });
  it('offers updateAsset to a Job only with the grant, and deleteAsset never', () => {
    const names = (job) => visibleCapabilities({ personal: true, job }).map((c) => c.name);
    expect(names({ extra: [] })).not.toContain('updateAsset');
    expect(names({ extra: writeCaps({ assets: true }) })).toEqual(expect.arrayContaining(['saveAsset', 'updateAsset']));
    expect(names({ extra: writeCaps({ assets: true }) })).not.toContain('deleteAsset');
    expect(JOB_CAPS).not.toContain('deleteAsset');
  });
});
