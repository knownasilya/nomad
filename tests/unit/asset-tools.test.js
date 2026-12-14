// The AI reading the user's Assets (ADR-0044 amendment, Dec 2026): a Qwen model was told only "you
// can't read Assets" and went looking for budget.json in a drive named "budget".

import { describe, it, expect } from 'vitest';
import {
  assetForModel,
  findAsset,
  listForModel,
  MAX_READ_BYTES,
  NOT_A_DRIVE_HINT,
  readsAsText,
  tooBig,
  withAssetsHint,
} from '../../app/bg/ai/asset-tools.ts';
import { CAPABILITIES, JOB_CAPS } from '../../app/bg/ai/search-execute.mjs';
import { VAULT_TOOL_PERMS, JOB_GRANTS } from '../../app/bg/ai/vault-tools.mjs';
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
