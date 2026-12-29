// What the phone's router does with a link Android hands the app (mobile/lib/systemLinks.ts,
// app/+native-intent.tsx). The browser screen reads web pages, invites and the search widget's links
// with Linking; the router only starts on it, and does nothing for one that comes while the app
// runs (going to `/` with the tab grid open pushed a second browser screen over it).

import { describe, it, expect } from 'vitest'
import { routerPathFor, isBrowserLink } from '../../mobile/lib/systemLinks.ts'

const LINKS = [
  'https://example.com/page',
  'http://example.com/',
  'nomad-widget://search',
  'nomad-widget://search?space=abc',
  'nomad-widget://spaces',
  'nomad-widget://ai',
  'nomad-widget://hosting',
  'nomad-invite:abc123',
  'https://nomad.pages.dev/invite/#abc'
]

describe('routerPathFor', () => {
  it('starts on the browser screen for a link that opened the app', () => {
    for (const link of LINKS) expect(routerPathFor(link, true)).toBe('/')
  })
  it('leaves the router where it is for a link that comes while the app runs', () => {
    for (const link of LINKS) expect(routerPathFor(link, false)).toBe(null)
  })
  it('passes the app’s own paths through', () => {
    expect(routerPathFor('/tabs', false)).toBe('/tabs')
    expect(routerPathFor('/', true)).toBe('/')
  })
  it('knows which links are the browser screen’s', () => {
    for (const link of LINKS) expect(isBrowserLink(link)).toBe(true)
    expect(isBrowserLink('/tabs')).toBe(false)
    expect(isBrowserLink('')).toBe(false)
    expect(isBrowserLink(null)).toBe(false)
  })
})
