import { describe, expect, it } from 'vitest'
import crypto from 'node:crypto'
import { generatePassword, lengthFor, loginsFor, originOf, rulesFor, saveKind } from '../../app/lib/passwords.ts'

const rand = (n) => crypto.randomInt(n)
const site = (host) => host.split('.').slice(-2).join('.')

describe('saved passwords', () => {
  it('keeps them per origin, for web pages only', () => {
    expect(originOf('https://Example.com/login?x=1')).toBe('https://example.com')
    expect(originOf('http://localhost:3000/')).toBe('http://localhost:3000')
    expect(originOf(`hyper://${'a'.repeat(64)}/app/`)).toBe(`hyper://${'a'.repeat(64)}`)
    expect(originOf('nomad://library/')).toBe(null)
    expect(originOf('file:///etc/passwd')).toBe(null)
    expect(originOf('not a url')).toBe(null)
  })

  it('offers the page’s own logins first, then its site’s other subdomains, never another site', () => {
    const at = (id, origin, used) => ({ id, origin, username: id, createdAt: '2026-01-01', updatedAt: used, lastUsedAt: used })
    const all = [
      at('old', 'https://example.com', '2026-01-02'),
      at('new', 'https://example.com', '2026-03-01'),
      at('sub', 'https://accounts.example.com', '2026-04-01'),
      at('http', 'http://accounts.example.com', '2026-04-01'),
      at('evil', 'https://example.com.evil.io', '2026-04-01'),
    ]
    const got = loginsFor(all, 'https://example.com', site)
    expect(got.map((l) => [l.id, l.other])).toEqual([['new', false], ['old', false], ['sub', true]])
  })

  it('asks to save a new login, to update a changed password, and nothing for the same one', () => {
    expect(saveKind([], 'me')).toBe('save')
    expect(saveKind([{ username: 'me', matches: true }], 'me')).toBe(null)
    expect(saveKind([{ username: 'me', matches: false }], 'me')).toBe('update')
    expect(saveKind([{ username: 'me', matches: true }], 'you')).toBe('save')
  })

  it('makes strong passwords with upper, lower and digits by default', () => {
    for (let i = 0; i < 50; i++) {
      const pw = generatePassword(rulesFor({}), rand)
      expect(pw).toHaveLength(20)
      expect(pw).toMatch(/[A-Z]/)
      expect(pw).toMatch(/[a-z]/)
      expect(pw).toMatch(/[0-9]/)
      expect(pw).toMatch(/^[A-Za-z0-9]+$/)
    }
  })

  it('follows the field’s passwordrules, minlength, maxlength and pattern', () => {
    const r = rulesFor({ passwordrules: 'minlength: 8; maxlength: 12; required: lower; required: upper; required: digit; required: [!#]; max-consecutive: 2' })
    expect(lengthFor(r)).toBe(12)
    for (let i = 0; i < 50; i++) {
      const pw = generatePassword(r, rand)
      expect(pw).toHaveLength(12)
      expect(pw).toMatch(/[!#]/)
      expect(pw).toMatch(/[A-Z]/)
      expect(pw).not.toMatch(/(.)\1\1/)
    }
    expect(lengthFor(rulesFor({ maxlength: '10' }))).toBe(10)
    expect(lengthFor(rulesFor({ minlength: 30 }))).toBe(30)
    const digits = rulesFor({ passwordrules: 'required: digit; minlength: 6; maxlength: 6' })
    expect(generatePassword(digits, rand)).toMatch(/^[0-9]{6}$/)
    const pat = rulesFor({ pattern: '(?=.*[0-9])[a-z0-9]{8,}', passwordrules: 'allowed: lower, digit' })
    for (let i = 0; i < 10; i++) expect(generatePassword(pat, rand)).toMatch(/^(?=.*[0-9])[a-z0-9]{8,}$/)
  })

  it('reads a required group as one-of, and allowed as extra', () => {
    const r = rulesFor({ passwordrules: 'required: upper, lower; allowed: digit' })
    expect(r.required).toHaveLength(1)
    expect(r.allowed).toMatch(/2/)
  })
})
