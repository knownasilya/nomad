import { describe, expect, it, vi, beforeAll } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  chromiumTime,
  decryptMac,
  fromChromiumRows,
  fromCsv,
  macKey,
  openAll,
  parseCsv,
  summarize,
} from '../../app/lib/password-import.ts'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nomad-pw-import-'))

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

// Chromium on macOS: "v10" + AES-128-CBC with an IV of 16 spaces, under PBKDF2(secret, saltysalt, 1003).
function chromeEncrypt(text, secret) {
  const key = crypto.pbkdf2Sync(secret, 'saltysalt', 1003, 16, 'sha1')
  const c = crypto.createCipheriv('aes-128-cbc', key, Buffer.alloc(16, 0x20))
  return Buffer.concat([Buffer.from('v10'), c.update(text, 'utf8'), c.final()])
}

// Seconds since 1601 for a date, as arc.ts selects them.
const s1601 = (iso) => Date.parse(iso) / 1000 + 11644473600

describe('Chromium logins', () => {
  it('reads its times', () => {
    expect(chromiumTime(s1601('2024-05-01T10:00:00Z'))).toBe('2024-05-01T10:00:00.000Z')
    expect(chromiumTime(0)).toBe(null)
    expect(chromiumTime(null)).toBe(null)
  })

  it('opens a macOS Chromium password with the keychain secret', () => {
    const key = macKey('arc-secret')
    expect(decryptMac(chromeEncrypt('hunter2 ✓', 'arc-secret'), key)).toBe('hunter2 ✓')
    // A wrong key fails its padding check (or, rarely, gives other bytes).
    let wrong
    try {
      wrong = decryptMac(chromeEncrypt('x', 'wrong'), key)
    } catch {}
    expect(wrong).not.toBe('x')
    expect(() => decryptMac(Buffer.from('v11abc'), key)).toThrow(/can open/)
  })

  it('keeps web logins, the Never sites, and leaves out app and federated ones', () => {
    const pw = (t) => chromeEncrypt(t, 's')
    const rows = [
      { origin_url: 'https://accounts.example.com/login?next=/', username_value: 'ann', password_value: pw('a1'), created_s: s1601('2024-01-01T00:00:00Z'), modified_s: s1601('2024-02-01T00:00:00Z') },
      // The same login in another profile, older: the newer one wins.
      { origin_url: 'https://accounts.example.com/', username_value: 'ann', password_value: pw('old'), created_s: s1601('2023-01-01T00:00:00Z') },
      { origin_url: '', signon_realm: 'https://realm.example.org/', username_value: '', password_value: pw('r') },
      { origin_url: 'android://hash@com.example.app/', username_value: 'x', password_value: pw('x') },
      { origin_url: 'https://g.example.net/', username_value: 'y', password_value: Buffer.alloc(0), federation_url: 'https://accounts.google.com' },
      { origin_url: 'https://never.example.com/', blacklisted_by_user: 1, password_value: Buffer.alloc(0) },
      // A Never row from one profile for a site another profile has a login for.
      { origin_url: 'https://accounts.example.com/', blacklisted_by_user: 1 },
      { origin_url: 'chrome://settings', username_value: 'z', password_value: pw('z') },
    ]
    const set = fromChromiumRows(rows)
    expect(set.logins.map((l) => [l.origin, l.username])).toEqual([
      ['https://accounts.example.com', 'ann'],
      ['https://realm.example.org', ''],
    ])
    expect(set.logins[0].updatedAt).toBe('2024-02-01T00:00:00.000Z')
    expect(set.never).toEqual(['https://never.example.com'])
    expect(set.skipped).toMatchObject({ apps: 1, noPassword: 1, notWeb: 1 })

    const open = openAll(set, (v) => decryptMac(v, macKey('s')))
    expect(open.logins.map((l) => l.password)).toEqual(['a1', 'r'])
    const wrongKey = openAll(set, (v) => decryptMac(v, macKey('nope')))
    expect(wrongKey.logins).toEqual([])
    expect(wrongKey.skipped.unreadable).toBe(2)
  })
})

describe('passwords CSV', () => {
  it('reads quoted fields, commas, quotes and line breaks', () => {
    expect(parseCsv('\ufeffa,b\r\n"x, y","say ""hi""\nthere"\n\n')).toEqual([
      ['a', 'b'],
      ['x, y', 'say "hi"\nthere'],
    ])
  })

  it('reads Chrome’s and Arc’s export', () => {
    const set = fromCsv(
      'name,url,username,password,note\n' +
        'example.com,https://example.com/login,ann,"p,w",\n' +
        'app,android://abc@com.app/,x,y,\n' +
        'empty,https://empty.example.com/,bob,,\n' +
        'bare,example.org/signin,cat,c1,\n' +
        'example.com,https://example.com/other,ann,newer,\n'
    )
    expect(set.logins.map((l) => [l.origin, l.username, l.password])).toEqual([
      ['https://example.com', 'ann', 'newer'],
      ['https://example.org', 'cat', 'c1'],
    ])
    expect(set.skipped).toMatchObject({ apps: 1, noPassword: 1 })
  })

  it('reads Firefox’s, with its dates, and Bitwarden’s', () => {
    const ff = fromCsv(
      '"url","username","password","httpRealm","formActionOrigin","guid","timeCreated","timeLastUsed","timePasswordChanged"\n' +
        '"https://site.example","me","pw",,"https://site.example","{1}","1700000000000","1710000000000","1705000000000"\n'
    )
    expect(ff.logins[0]).toMatchObject({
      origin: 'https://site.example',
      createdAt: new Date(1700000000000).toISOString(),
      updatedAt: new Date(1705000000000).toISOString(),
      lastUsedAt: new Date(1710000000000).toISOString(),
    })
    const bw = fromCsv('folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp\n,,login,X,,,0,https://bw.example/,u,p,\n')
    expect(bw.logins.map((l) => [l.origin, l.username, l.password])).toEqual([['https://bw.example', 'u', 'p']])
  })

  it('refuses a file with no url and password columns', () => {
    expect(() => fromCsv('title,notes\na,b\n')).toThrow(/passwords file/)
  })
})

describe('what an import brings in', () => {
  it('counts sites, what Nomad has, and new Never sites', () => {
    const set = {
      logins: [
        { origin: 'https://a.example', username: 'x' },
        { origin: 'https://a.example', username: 'y' },
        { origin: 'https://b.example', username: 'x' },
      ],
      never: ['https://n.example', 'https://m.example'],
      skipped: { apps: 2, noPassword: 0, notWeb: 0, tooLong: 0, unreadable: 0 },
    }
    const have = [{ id: 'aaaaaaaa', origin: 'https://a.example', username: 'y', createdAt: '', updatedAt: '' }]
    expect(summarize(set, have, ['https://m.example'])).toEqual({ logins: 3, sites: 2, already: 1, never: 1, skipped: 2, apps: 2 })
  })

  let store
  beforeAll(async () => {
    store = await import('../../app/bg/passwords/store.ts')
  })

  it('adds new logins, leaves the same ones, keeps or replaces a different one', async () => {
    await store.save({ origin: 'https://a.example', username: 'x', password: 'mine' })
    await store.save({ origin: 'https://b.example', username: 'x', password: 'same' })
    const incoming = [
      { origin: 'https://a.example', username: 'x', password: 'theirs', createdAt: null, updatedAt: null, lastUsedAt: null },
      { origin: 'https://b.example', username: 'x', password: 'same', createdAt: null, updatedAt: null, lastUsedAt: null },
      { origin: 'https://c.example', username: 'z', password: 'new', createdAt: '2020-01-01T00:00:00.000Z', updatedAt: null, lastUsedAt: null },
    ]
    const never = ['https://n.example', 'https://c.example']
    expect(await store.importLogins(incoming, never)).toEqual({ added: 1, updated: 0, same: 1, kept: 1, never: 1, failed: 0 })
    const all = await store.list()
    const c = all.find((l) => l.origin === 'https://c.example')
    expect(c.createdAt).toBe('2020-01-01T00:00:00.000Z')
    expect(await store.reveal(c.id)).toBe('new')
    expect(await store.neverList()).toEqual(['https://n.example'])
    const a = all.find((l) => l.origin === 'https://a.example')
    expect(await store.reveal(a.id)).toBe('mine')

    // Again, replacing: only the different one changes.
    expect(await store.importLogins(incoming, never, { replace: true })).toEqual({ added: 0, updated: 1, same: 2, kept: 0, never: 0, failed: 0 })
    expect(await store.reveal(a.id)).toBe('theirs')
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'passwords.json'), 'utf8'))
    expect(saved.logins).toHaveLength(3)
    expect(JSON.stringify(saved)).not.toContain('"theirs"')
  })
})
