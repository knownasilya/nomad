import { describe, expect, it } from 'vitest'
import crypto from 'node:crypto'
import {
  generatePassword,
  lengthFor,
  loginsFor,
  originOf,
  rulesFor,
  saveKind,
  suggestionsFor,
  suggestionBounds,
  MAX_SUGGESTIONS,
  offerAfterSignIn,
  PENDING_MS,
  SUGGESTION_MARGIN,
} from '../../app/lib/passwords.ts'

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

  it('lists the site’s logins under a field, narrowed by what is typed in the username', () => {
    const at = (id, username, origin = 'https://example.com', used = '2026-01-01') => ({ id, origin, username, createdAt: used, updatedAt: used, lastUsedAt: used })
    const all = [
      at('a', 'alice@example.com', 'https://example.com', '2026-03-01'),
      at('b', 'Bob', 'https://example.com', '2026-02-01'),
      at('c', 'alex', 'https://accounts.example.com'),
      at('x', 'alice@example.com', 'https://other.io'),
    ]
    expect(suggestionsFor(all, 'https://example.com', site).map((l) => l.id)).toEqual(['a', 'b', 'c'])
    expect(suggestionsFor(all, 'https://example.com', site, ' AL').map((l) => l.id)).toEqual(['a', 'c'])
    expect(suggestionsFor(all, 'https://example.com', site, 'bo').map((l) => l.id)).toEqual(['b'])
    // nothing left to offer once the field holds one exactly, or nothing matches
    expect(suggestionsFor(all, 'https://example.com', site, 'bob')).toEqual([])
    expect(suggestionsFor(all, 'https://example.com', site, 'zed')).toEqual([])
    expect(suggestionsFor(all, 'https://other.io', site, '').map((l) => l.id)).toEqual(['x'])
  })

  it('puts the list under the field, above it when it doesn’t fit, inside the page', () => {
    const pane = { x: 200, y: 80, width: 1000, height: 700 }
    const m = SUGGESTION_MARGIN
    const below = suggestionBounds({ field: { left: 100, top: 50, bottom: 80, width: 300 }, zoom: 1, pane, rows: 2 })
    expect(below.x + m).toBe(300)
    expect(below.y + m).toBe(80 + 80 + 2)
    expect(below.width - 2 * m).toBe(300)
    // zoomed pages: the field's CSS pixels times the zoom
    const zoomed = suggestionBounds({ field: { left: 100, top: 50, bottom: 80, width: 300 }, zoom: 1.5, pane, rows: 2 })
    expect(zoomed.x + m).toBe(350)
    expect(zoomed.y + m).toBe(80 + 120 + 2)
    expect(zoomed.width - 2 * m).toBe(380) // the widest it gets
    // a narrow field still gets a readable list
    expect(suggestionBounds({ field: { left: 0, top: 0, bottom: 20, width: 90 }, zoom: 1, pane, rows: 1 }).width - 2 * m).toBe(260)
    // near the bottom: above the field
    const above = suggestionBounds({ field: { left: 100, top: 650, bottom: 680, width: 300 }, zoom: 1, pane, rows: 3 })
    expect(above.y + above.height - m).toBe(80 + 650 - 2)
    // near the right edge: pulled back inside the page
    const right = suggestionBounds({ field: { left: 900, top: 50, bottom: 80, width: 300 }, zoom: 1, pane, rows: 1 })
    expect(right.x + right.width - m).toBeLessThanOrEqual(pane.x + pane.width)
    // many logins: the list stops growing and scrolls
    const many = suggestionBounds({ field: { left: 0, top: 0, bottom: 20, width: 300 }, zoom: 1, pane, rows: 40 })
    const most = suggestionBounds({ field: { left: 0, top: 0, bottom: 20, width: 300 }, zoom: 1, pane, rows: MAX_SUGGESTIONS })
    expect(many.height).toBe(most.height)
  })
})

describe('offerAfterSignIn', () => {
  const sent = { origin: 'https://example.com', at: 1000 }
  const at = (ms) => sent.at + ms

  it('asks once the page lands somewhere that is not the sign-in form again', () => {
    expect(offerAfterSignIn(sent, { origin: 'https://example.com', loginForm: false, now: at(500), how: 'navigated' })).toBe(true)
    // a sign-in that ends on another site (an SSO hop, an app domain) still asks, for the first site
    expect(offerAfterSignIn(sent, { origin: 'https://app.example.net', loginForm: true, now: at(500), how: 'navigated' })).toBe(true)
  })

  it('does not ask when the same site shows its sign-in form again', () => {
    expect(offerAfterSignIn(sent, { origin: 'https://example.com', loginForm: true, now: at(500), how: 'navigated' })).toBe(false)
  })

  it('asks when the form went away on the same page, never for another site', () => {
    expect(offerAfterSignIn(sent, { origin: 'https://example.com', loginForm: false, now: at(500), how: 'form-gone' })).toBe(true)
    expect(offerAfterSignIn(sent, { origin: 'https://evil.test', loginForm: false, now: at(500), how: 'form-gone' })).toBe(false)
  })

  it('forgets a sign-in held too long', () => {
    expect(offerAfterSignIn(sent, { origin: 'https://example.com', loginForm: false, now: at(PENDING_MS + 1), how: 'navigated' })).toBe(false)
  })
})
