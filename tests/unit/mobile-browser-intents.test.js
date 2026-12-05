// What other apps hand the phone's browser, and the rules of its link menu
// (mobile/lib/browserIntents.ts).

import { describe, it, expect } from 'vitest'
import { sharedAddress, isWebLink, isUnusedTab, desktopUserAgent, menuLink, MAX_SEARCH } from '../../mobile/lib/browserIntents.ts'

describe('sharedAddress', () => {
  it('opens the first address in shared text', () => {
    expect(sharedAddress('Look at this https://example.com/a?b=1 so good')).toBe('https://example.com/a?b=1')
    expect(sharedAddress('Two: http://one.example/ and https://two.example/')).toBe('http://one.example/')
    expect(sharedAddress('A drive hyper://abc123/posts/ for you')).toBe('hyper://abc123/posts/')
  })

  it('leaves off the punctuation around an address', () => {
    expect(sharedAddress('See https://example.com/a.')).toBe('https://example.com/a')
    expect(sharedAddress('(see https://example.com/a)')).toBe('https://example.com/a')
    expect(sharedAddress('https://en.wikipedia.org/wiki/Foo_(bar), nice')).toBe('https://en.wikipedia.org/wiki/Foo_(bar)')
  })

  it('searches text with no address, on one line and cut to MAX_SEARCH', () => {
    expect(sharedAddress('  best  pizza\nnear me ')).toBe('best pizza near me')
    expect(sharedAddress('x'.repeat(MAX_SEARCH + 50))).toHaveLength(MAX_SEARCH)
    expect(sharedAddress('example.org')).toBe('example.org')
  })

  it('falls back to the subject, and is null for nothing', () => {
    expect(sharedAddress('', 'A title')).toBe('A title')
    expect(sharedAddress('   ')).toBeNull()
    expect(sharedAddress(undefined)).toBeNull()
  })
})

describe('isWebLink', () => {
  it('takes http and https links only', () => {
    expect(isWebLink('https://example.com/')).toBe(true)
    expect(isWebLink('http://example.com')).toBe(true)
    for (const url of ['nomad-invite:abc', 'nomad-widget://search', 'hyper://abc/', 'javascript:x', '', null, 'https://a b']) {
      expect(isWebLink(url)).toBe(false)
    }
  })
})

describe('isUnusedTab', () => {
  it('is a new tab that never went anywhere', () => {
    expect(isUnusedTab({ kind: 'home', stack: [{}] })).toBe(true)
    expect(isUnusedTab({ kind: 'home', stack: [{}, {}] })).toBe(false)
    expect(isUnusedTab({ kind: 'web', stack: [{}] })).toBe(false)
  })
})

describe('desktopUserAgent', () => {
  it("is the same Chrome as a computer's", () => {
    const phone = 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.39 Mobile Safari/537.36'
    expect(desktopUserAgent(phone)).toBe('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.39 Safari/537.36')
    expect(desktopUserAgent(undefined)).toMatch(/^Mozilla\/5\.0 \(X11; Linux x86_64\).* Chrome\/[\d.]+ Safari\/537\.36$/)
    expect(desktopUserAgent(undefined)).not.toMatch(/Mobile|Android/)
  })
})

describe('menuLink', () => {
  const drive = { port: 41234, keyHex: 'abcdef' }
  it("shows a drive page's links as hyper:// addresses", () => {
    expect(menuLink('http://127.0.0.1:41234/posts/one/', drive)).toBe('hyper://abcdef/posts/one/')
    expect(menuLink('http://127.0.0.1:41234', drive)).toBe('hyper://abcdef/')
    expect(menuLink('http://localhost:41234/a?b#c', drive)).toBe('hyper://abcdef/a?b#c')
  })

  it("leaves out another drive's loopback address and links it can't open", () => {
    expect(menuLink('http://127.0.0.1:5555/x', drive)).toBeNull()
    expect(menuLink('http://127.0.0.1:41234/x', null)).toBeNull()
    expect(menuLink('javascript:void(0)', drive)).toBeNull()
    expect(menuLink('mailto:a@b.c')).toBeNull()
    expect(menuLink(undefined)).toBeNull()
  })

  it('keeps web and hyper:// links as they are', () => {
    expect(menuLink('https://example.com/a', drive)).toBe('https://example.com/a')
    expect(menuLink('hyper://other/', drive)).toBe('hyper://other/')
  })
})
