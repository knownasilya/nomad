// The AI changing and removing Assets (ADR-0044 amendment, Dec 2026): assets.ts updateForAi and
// deleteForAi over an in-memory Space, with the Vault and Space Library replaced by a map of paths.

import { describe, it, expect, vi, beforeEach } from 'vitest'
const b4a = { from: (x) => Buffer.from(x), toString: (b) => Buffer.from(b).toString() }

const store = new Map() // path -> { value } | { bytes }
let lib = null // a shared Space's Library, or null for the user's own Space
const sess = {
  writable: true,
  base: {
    append: async (op) => {
      if (op.op === 'del') store.delete(op.path)
      else store.set(op.path, op)
    },
    update: async () => {},
  },
}

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp' },
  nativeImage: { createFromBuffer: () => ({ isEmpty: () => true }) },
}))
vi.mock('../../app/bg/logger', () => ({ get: () => ({ child: () => ({ info() {}, warn() {}, error() {} }) }) }))
vi.mock('../../app/bg/hyper/vault', () => ({ getVault: async () => sess, ensureVault: async () => sess }))
vi.mock('../../app/bg/hyper/space-library', () => ({
  forSpace: async () => lib,
  members: async () => [],
}))
vi.mock('../../app/bg/web-apis/bg/vault-apps', () => ({ spaceKey: async () => SPACE, spaceNameOf: () => 'Home' }))
vi.mock('../../app/bg/hyper/autobases', () => ({
  readJson: async (_s, path) => store.get(path)?.value ?? null,
  putInline: async (_s, path, value) => store.set(path, { op: 'put', path, value }),
  buildPutInlineOp: async (_s, path, value) => ({ op: 'put', path, value }),
  buildPutBlobOp: async (_s, path, bytes) => ({ op: 'put', path, bytes: b4a.from(bytes) }),
  listRecords: async (_s, prefix) =>
    [...store.entries()].filter(([p, r]) => p.startsWith(prefix) && r.value).map(([path, r]) => ({ path, record: r })),
  resolveRecordContent: async (r) => b4a.from(JSON.stringify(r.value)),
  readRecord: async (_s, path) => store.get(path) || null,
  recordByteLength: (node) => node.bytes?.length || 0,
  readContent: async (_s, path) => store.get(path)?.bytes || null,
}))

const SPACE = 'a'.repeat(64)
const assetsBg = await import('../../app/bg/web-apis/bg/assets.ts')
const as = await import('../../shared/assets.mjs')
const { editRequest } = await import('../../app/bg/ai/asset-tools.ts')

const ME = 'm-me'
let root
let paths

function put(fields, bytes) {
  const rec = as.makeAsset({ id: as.newAssetId(), ...fields, bytes: bytes.length }, null, '2026-12-01T00:00:00.000Z')
  store.set(paths.item(rec.id), { op: 'put', path: paths.item(rec.id), value: rec })
  store.set(paths.file(rec.id), { op: 'put', path: paths.file(rec.id), bytes: b4a.from(bytes) })
  return rec
}

beforeEach(() => {
  store.clear()
  lib = null
  root = as.vaultRoot(SPACE)
  paths = as.pathsOf(root)
})

describe('updateForAi', () => {
  it('replaces a file’s text in place, keeping its id, name, folder and tags', async () => {
    const rec = put({ name: 'budget.json', mime: 'application/json', folder: 'Finance', tags: ['money'] }, '{"food":100}')
    const origin = { stage: 'sidebar', chat: 'c1' }
    const { before, rec: after } = await assetsBg.updateForAi(SPACE, rec.id, editRequest({ text: '{"food":150}' }), { origin })
    expect(before.bytes).toBe(12)
    expect(after).toMatchObject({ id: rec.id, name: 'budget.json', folder: 'Finance', tags: ['money'], bytes: 12, mime: 'application/json' })
    expect(b4a.toString(store.get(paths.file(rec.id)).bytes)).toBe('{"food":150}')
    expect(store.get(paths.item(rec.id)).value.ai?.[0]).toMatchObject({ chat: 'c1' })
  })

  it('renames, moves and tags without touching the bytes', async () => {
    const rec = put({ name: 'scan.pdf', mime: 'application/pdf', tags: ['inbox'] }, '%PDF-1')
    const edit = editRequest({ rename: 'lease-2026.pdf', folder: 'Home/Lease', addTags: ['lease'], removeTags: ['inbox'] })
    const { rec: after } = await assetsBg.updateForAi(SPACE, rec.id, edit)
    expect(after).toMatchObject({ name: 'lease-2026.pdf', folder: 'Home/Lease', tags: ['lease'], kind: 'pdf' })
    expect(b4a.toString(store.get(paths.file(rec.id)).bytes)).toBe('%PDF-1')
    expect((await assetsBg.listForAi(SPACE)).folders).toContain('Home/Lease')
  })

  it('drops a thumbnail of the old bytes', async () => {
    const rec = put({ name: 'chart.svg', mime: 'image/svg+xml', thumb: true }, '<svg/>')
    store.set(paths.thumb(rec.id), { op: 'put', path: paths.thumb(rec.id), bytes: b4a.from('jpg') })
    const { rec: after } = await assetsBg.updateForAi(SPACE, rec.id, editRequest({ text: '<svg><rect/></svg>' }))
    expect(after.thumb).toBeUndefined()
    expect(store.has(paths.thumb(rec.id))).toBe(false)
  })

  it('says when the file is gone', async () => {
    await expect(assetsBg.updateForAi(SPACE, as.newAssetId(), editRequest({ caption: 'x' }))).rejects.toThrow(/isn’t in Assets any more/)
  })
})

describe('in a shared Space', () => {
  beforeEach(() => {
    lib = { sess, role: 'editor', memberId: ME }
    root = as.LIB_ASSETS
    paths = as.pathsOf(root)
  })

  it('lets an editor rename someone else’s file, but not change what is in it', async () => {
    const theirs = put({ name: 'plan.md', mime: 'text/markdown', memberId: 'm-them' }, '# Plan')
    const { rec } = await assetsBg.updateForAi(SPACE, theirs.id, editRequest({ rename: 'trip-plan.md' }))
    expect(rec.name).toBe('trip-plan.md')
    expect(rec.canDelete).toBe(false)
    await expect(assetsBg.updateForAi(SPACE, theirs.id, editRequest({ text: '# Mine' }))).rejects.toThrow(/only they or the Space’s owner/)
    expect(b4a.toString(store.get(paths.file(theirs.id)).bytes)).toBe('# Plan')
  })

  it('removes only the files this user added', async () => {
    const mine = put({ name: 'a.md', memberId: ME }, 'a')
    const theirs = put({ name: 'b.md', memberId: 'm-them' }, 'b')
    const res = await assetsBg.deleteForAi(SPACE, [mine.id, theirs.id, as.newAssetId()])
    expect(res.removed).toEqual([mine.id])
    expect(res.refused).toEqual([theirs.id])
    expect(res.gone).toHaveLength(1)
    expect(store.has(paths.item(mine.id))).toBe(false)
    expect(store.has(paths.file(mine.id))).toBe(false)
    expect(store.has(paths.item(theirs.id))).toBe(true)
  })

  it('changes nothing for a viewer', async () => {
    lib = { sess: { ...sess, writable: false }, role: 'viewer', memberId: ME }
    const mine = put({ name: 'a.md', memberId: ME }, 'a')
    await expect(assetsBg.updateForAi(SPACE, mine.id, editRequest({ caption: 'x' }))).rejects.toThrow(/can only view this Space/)
    await expect(assetsBg.deleteForAi(SPACE, [mine.id])).rejects.toThrow(/can only view this Space/)
  })
})
