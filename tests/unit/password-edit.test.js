import { describe, expect, it, vi, beforeAll } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { editPlan, siteOrigin } from '../../app/lib/password-edit.ts'
import * as S from '../../shared/sealed-sync.mjs'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nomad-pw-edit-'))

// The store encrypts with safeStorage: a stand-in that keeps the text reversible.
vi.mock('electron', () => ({
  app: { getPath: () => dir },
  safeStorage: {
    isAsyncEncryptionAvailable: async () => true,
    getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptStringAsync: async (s) => Buffer.from('enc:' + s),
    decryptStringAsync: async (b) => ({ result: Buffer.from(b).toString().slice(4) }),
  },
}))

const login = (id, origin, username) => ({ id, origin, username, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', lastUsedAt: null })

describe('the site typed in Edit', () => {
  it('takes a bare host, an address or a hyper:// drive', () => {
    expect(siteOrigin('Example.com')).toBe('https://example.com')
    expect(siteOrigin('  accounts.example.com/login?x=1 ')).toBe('https://accounts.example.com')
    expect(siteOrigin('http://intranet.example.com/')).toBe('http://intranet.example.com')
    expect(siteOrigin('localhost:3000')).toBe('http://localhost:3000')
    expect(siteOrigin('127.0.0.1:8080/app')).toBe('http://127.0.0.1:8080')
    expect(siteOrigin(`hyper://${'a'.repeat(64)}/`)).toBe(`hyper://${'a'.repeat(64)}`)
  })

  it('refuses what a password can’t be kept for', () => {
    for (const bad of ['', '   ', 'example', 'not a site', 'nomad://library/', 'file:///etc/passwd', 'ftp://example.com']) {
      expect(siteOrigin(bad)).toBe(null)
    }
  })
})

describe('editPlan', () => {
  const a = login('aaaaaaaa', 'https://example.com', 'ann')
  const b = login('bbbbbbbb', 'https://example.com', 'bob')
  const all = [a, b]

  it('keeps the password when none is typed, and changes nothing when nothing changed', () => {
    expect(editPlan(a, all, { site: 'example.com', username: 'ann', password: '' })).toEqual({
      origin: 'https://example.com',
      username: 'ann',
      password: null,
      moved: false,
      changed: false,
    })
    expect(editPlan(a, all, { site: 'https://example.com', username: 'ann', password: 'new pw' })).toMatchObject({ password: 'new pw', moved: false, changed: true })
  })

  it('moves a login to another site or username', () => {
    expect(editPlan(a, all, { site: 'accounts.example.com', username: 'ann' })).toMatchObject({ origin: 'https://accounts.example.com', moved: true, changed: true })
    expect(editPlan(a, all, { site: 'example.com', username: 'ann@example.com' })).toMatchObject({ username: 'ann@example.com', moved: true })
    // An empty username is a login too (a site that asks for the password only).
    expect(editPlan(a, all, { site: 'example.com', username: '' })).toMatchObject({ username: '', moved: true })
  })

  it('won’t make two logins with the same site and username', () => {
    expect(editPlan(a, all, { site: 'example.com', username: 'bob' })).toEqual({ error: 'There’s already a password for bob on example.com' })
    expect(editPlan(a, [a, login('cccccccc', 'https://x.example', '')], { site: 'x.example', username: '' })).toEqual({
      error: 'There’s already a password with no username on x.example',
    })
  })

  it('says what is wrong with the rest', () => {
    expect(editPlan(a, all, { site: 'nope', username: 'ann' })).toEqual({ error: 'Type the site’s address, like example.com' })
    expect(editPlan(a, all, { site: 'example.com', username: 'x'.repeat(257) }).error).toMatch(/username/)
    expect(editPlan(a, all, { site: 'example.com', username: 'ann', password: 'x'.repeat(513) }).error).toMatch(/password/)
  })
})

describe('store.update', () => {
  let store
  beforeAll(async () => {
    store = await import('../../app/bg/passwords/store.ts')
  })

  it('changes the password, the username and the site, keeping the id and when it was saved', async () => {
    const saved = await store.save({ origin: 'https://example.com', username: 'ann', password: 'first' })
    await store.save({ origin: 'https://example.com', username: 'bob', password: 'bobs' })
    await store.setNever('https://new.example', true)

    // Nothing changed: the same record, not even a new time.
    expect(await store.update(saved.id, { site: 'example.com', username: 'ann', password: 'first' })).toEqual(saved)
    expect(await store.update(saved.id, { site: 'example.com', username: 'ann' })).toEqual(saved)

    const pw = await store.update(saved.id, { site: 'example.com', username: 'ann', password: 'second' })
    expect(pw.id).toBe(saved.id)
    expect(pw.createdAt).toBe(saved.createdAt)
    expect(await store.reveal(saved.id)).toBe('second')

    const moved = await store.update(saved.id, { site: 'new.example', username: 'ann@new.example' })
    expect(moved).toMatchObject({ id: saved.id, origin: 'https://new.example', username: 'ann@new.example', createdAt: saved.createdAt })
    expect(await store.reveal(saved.id)).toBe('second')
    // A password kept for a site takes it off the Never list, as saving one does.
    expect(await store.neverList()).toEqual([])
    expect(await store.passwordOf('https://example.com', 'ann')).toBe(null)
    expect(await store.passwordOf('https://new.example', 'ann@new.example')).toBe('second')

    await expect(store.update(saved.id, { site: 'example.com', username: 'bob' })).rejects.toThrow(/already a password for bob/)
    await expect(store.update('gone-gone-gone', { site: 'example.com', username: 'x' })).rejects.toThrow(/gone/)

    const file = JSON.parse(fs.readFileSync(path.join(dir, 'passwords.json'), 'utf8'))
    expect(file.logins.map((l) => [l.origin, l.username]).sort()).toEqual([
      ['https://example.com', 'bob'],
      ['https://new.example', 'ann@new.example'],
    ])
    expect(JSON.stringify(file)).not.toContain('"second"')
  })

  it('reaches the other computers as the old login deleted and the new one saved', () => {
    // What this computer and the Vault agreed on before the edit, and what it has after.
    const at = '2026-12-01T00:00:00.000Z'
    const before = { kind: 'login', origin: 'https://example.com', username: 'ann', password: 'pw', createdAt: at, updatedAt: at, lastUsedAt: null }
    const base = { logins: { 'https://example.com\nann': { updatedAt: at } }, never: [] }
    const local = [{ origin: 'https://example.com', username: 'ann@example.com', createdAt: at, updatedAt: '2026-12-29T00:00:00.000Z', lastUsedAt: null }]
    const now = '2026-12-29T00:00:01.000Z'
    const m = S.mergePlan({ local, localNever: [], remote: [before], base, now })
    expect(m.push).toEqual([
      { origin: 'https://example.com', username: 'ann@example.com' },
      { kind: 'login', origin: 'https://example.com', username: 'ann', deleted: true, updatedAt: now },
    ])
    expect(m.pull).toEqual([])
    expect(m.remove).toEqual([])
  })
})
