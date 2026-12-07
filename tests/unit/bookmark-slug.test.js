import { describe, it, expect } from 'vitest'
import { bookmarkSlug } from '../../app/bg/filesystem/bookmark-slug'

// A bookmark's file name must be the phone's (hypercore-crypto 3 hash(): BLAKE2b-256), and must not
// need hypercore-crypto's hash(), which the app's 2.x lacks ("crypto$1.hash is not a function" on pin).
describe('bookmarkSlug', () => {
  it('is BLAKE2b-256 of the href, in hex', () => {
    expect(bookmarkSlug('')).toBe('0e5751c026e543b2e8ab2eb06099daa1d1e5df47778f7787faab45cdf12fe3a8')
    expect(bookmarkSlug('https://example.com/')).toMatch(/^[0-9a-f]{64}$/)
    expect(bookmarkSlug('https://example.com/')).not.toBe(bookmarkSlug('https://example.org/'))
  })
})
