// "Desktop site" on the phone (mobile/lib/desktopSite.ts): the script lays the page out at a
// computer's width by rewriting its viewport tags, the ones it starts with and any it adds later.

import { describe, it, expect } from 'vitest'
import { DESKTOP_SITE_JS, DESKTOP_VIEWPORT, DESKTOP_WIDTH } from '../../mobile/lib/desktopSite.ts'

// A page small enough to run the script in: elements with attributes and children, and a
// MutationObserver whose records are delivered by hand.
function page ({ metas = [], head = true } = {}) {
  const all = []
  const el = (tagName, attrs = {}) => {
    const node = {
      nodeType: 1,
      tagName,
      attrs: { ...attrs },
      children: [],
      parent: null,
      getAttribute (k) { return k in this.attrs ? this.attrs[k] : null },
      setAttribute (k, v) { this.attrs[k] = String(v) },
      appendChild (c) { c.parent = this; this.children.push(c); return c },
      getElementsByTagName (tag) {
        const out = []
        const walk = (n) => n.children.forEach((c) => { if (c.tagName === tag.toUpperCase()) out.push(c); walk(c) })
        walk(this)
        return out
      },
      get isConnected () { let n = this; while (n.parent) n = n.parent; return n === root }
    }
    all.push(node)
    return node
  }
  const root = el('HTML')
  const headEl = head ? root.appendChild(el('HEAD')) : null
  for (const content of metas) headEl.appendChild(el('META', { name: 'viewport', content }))
  let observed = null
  const listeners = {}
  const doc = {
    documentElement: root,
    get head () { return headEl },
    createElement: (tag) => el(tag.toUpperCase()),
    getElementsByTagName: (tag) => root.getElementsByTagName(tag),
    addEventListener: (type, fn) => { listeners[type] = fn }
  }
  class MutationObserver {
    constructor (fn) { this.fn = fn }
    observe (target, opts) { observed = { fn: this.fn, target, opts } }
  }
  const win = {}
  new Function('window', 'document', 'MutationObserver', DESKTOP_SITE_JS)(win, doc, MutationObserver)
  const viewports = () => root.getElementsByTagName('meta').filter((m) => (m.getAttribute('name') || '').toLowerCase() === 'viewport').map((m) => m.getAttribute('content'))
  return { win, doc, root, head: headEl, el, observed: () => observed, listeners, viewports, run: () => new Function('window', 'document', 'MutationObserver', DESKTOP_SITE_JS)(win, doc, MutationObserver) }
}

describe('DESKTOP_SITE_JS', () => {
  it('lays the page out at Chrome\'s desktop width, with no scale limits', () => {
    expect(DESKTOP_WIDTH).toBe(980)
    expect(DESKTOP_VIEWPORT).toBe('width=980')
  })

  it('rewrites a responsive page\'s viewport tag, dropping zoom locks', () => {
    const p = page({ metas: ['width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no'] })
    expect(p.viewports()).toEqual(['width=980'])
  })

  it('rewrites every viewport tag, whatever the case of its name', () => {
    const p = page({ metas: ['width=device-width'] })
    p.head.appendChild(p.el('META', { name: ' ViewPort ', content: 'width=320' }))
    p.listeners.DOMContentLoaded()
    expect(p.root.getElementsByTagName('meta').map((m) => m.getAttribute('content'))).toEqual(['width=980', 'width=980'])
  })

  it('adds a viewport tag to a page that has none, once', () => {
    const p = page()
    expect(p.viewports()).toEqual(['width=980'])
    p.listeners.DOMContentLoaded()
    expect(p.viewports()).toEqual(['width=980'])
  })

  it('waits for the head before adding a tag', () => {
    const p = page({ head: false })
    expect(p.viewports()).toEqual([])
  })

  it('watches the whole document for tags added or changed later', () => {
    const p = page({ metas: ['width=device-width'] })
    const { fn, target, opts } = p.observed()
    expect(target).toBe(p.doc)
    expect(opts).toMatchObject({ subtree: true, childList: true, attributes: true })

    // A framework adds a tag, inside a wrapper.
    const wrap = p.el('DIV')
    const late = wrap.appendChild(p.el('META', { name: 'viewport', content: 'width=device-width,initial-scale=1' }))
    p.head.appendChild(wrap)
    fn([{ type: 'childList', addedNodes: [wrap] }])
    expect(late.getAttribute('content')).toBe('width=980')

    // A script changes a tag's content afterwards.
    late.setAttribute('content', 'width=device-width,user-scalable=no')
    fn([{ type: 'attributes', target: late }])
    expect(late.getAttribute('content')).toBe('width=980')

    // Other tags are left alone.
    const desc = p.el('META', { name: 'description', content: 'hello' })
    p.head.appendChild(desc)
    fn([{ type: 'childList', addedNodes: [desc] }, { type: 'attributes', target: desc }])
    expect(desc.getAttribute('content')).toBe('hello')
  })

  it('runs once per page', () => {
    const p = page({ metas: ['width=device-width'] })
    const first = p.observed()
    p.run()
    expect(p.observed()).toBe(first)
    expect(p.win.__nomadDesktopSite).toBe(true)
  })
})
