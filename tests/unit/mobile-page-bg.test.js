// The script that reports a page's bottom color to the phone's browser screen (mobile/lib/types.ts
// PAGE_BG_JS), for the strip under the navigation bar.

import { describe, it, expect } from 'vitest'
import { PAGE_BG_JS } from '../../mobile/lib/types.ts'

describe('PAGE_BG_JS', () => {
  it('is valid JavaScript', () => {
    expect(() => new Function(PAGE_BG_JS)).not.toThrow()
  })

  it('has no backslashes, which the template string would eat', () => {
    expect(PAGE_BG_JS.includes('\\')).toBe(false)
  })

  it('reports a page with no background of its own as the canvas', () => {
    const posted = []
    const el = { nodeType: 1, parentElement: null }
    const win = {
      innerWidth: 400,
      innerHeight: 800,
      addEventListener () {},
      matchMedia: () => ({ matches: false, addEventListener () {} }),
      ReactNativeWebView: { postMessage: (m) => posted.push(JSON.parse(m)) }
    }
    const doc = { documentElement: el, body: el, elementFromPoint: () => el, querySelector: () => null }
    const style = { backgroundColor: 'rgba(0, 0, 0, 0)', colorScheme: 'normal' }
    new Function('window', 'document', 'getComputedStyle', 'location', 'setTimeout', PAGE_BG_JS)(win, doc, () => style, { href: 'https://a.com/' }, setTimeout)
    expect(posted).toEqual([{ type: 'page-bg', page: 'https://a.com/', color: null }])
    style.backgroundColor = 'rgb(20, 20, 20)'
    posted.length = 0
    win.__nomadPageBg = false
    new Function('window', 'document', 'getComputedStyle', 'location', 'setTimeout', PAGE_BG_JS)(win, doc, () => style, { href: 'https://a.com/' }, setTimeout)
    expect(posted[0].color).toBe('rgb(20, 20, 20)')
  })
})
