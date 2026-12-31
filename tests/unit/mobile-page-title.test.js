// The phone's tab title follows the page's document.title (mobile/lib/pageTitle.ts): the script in
// the page posts the title as it changes, and the app keeps it only for the page the tab is on.

import { describe, it, expect, vi, afterEach } from 'vitest'
import { PAGE_TITLE_JS, MAX_TITLE, parsePageTitle, titleFromPage } from '../../mobile/lib/pageTitle.ts'

describe('parsePageTitle', () => {
  it('takes a title message and tidies its title', () => {
    expect(parsePageTitle({ type: 'page-title', page: 'https://a.com/', title: '  Inbox \n (3)  ' }))
      .toEqual({ page: 'https://a.com/', title: 'Inbox (3)' })
  })

  it('cuts a long title', () => {
    expect(parsePageTitle({ type: 'page-title', page: 'https://a.com/', title: 'x'.repeat(1000) }).title).toHaveLength(MAX_TITLE)
  })

  it('refuses anything else', () => {
    expect(parsePageTitle(null)).toBe(null)
    expect(parsePageTitle('page-title')).toBe(null)
    expect(parsePageTitle({ type: 'page-bg', page: 'https://a.com/', title: 'A' })).toBe(null)
    expect(parsePageTitle({ type: 'page-title', page: 1, title: 'A' })).toBe(null)
    expect(parsePageTitle({ type: 'page-title', page: 'https://a.com/', title: {} })).toBe(null)
  })
})

describe('titleFromPage', () => {
  const web = { kind: 'web', url: 'https://mail.example.com/inbox', title: 'Mail' }
  const msg = (page, title) => ({ type: 'page-title', page, title })

  it('renames a web tab from the page it shows', () => {
    expect(titleFromPage(web, msg('https://mail.example.com/inbox', 'Inbox (3) - Mail'))).toBe('Inbox (3) - Mail')
  })

  it('ignores the hash', () => {
    expect(titleFromPage({ ...web, url: 'https://a.com/doc#top' }, msg('https://a.com/doc#part-2', 'Part 2'))).toBe('Part 2')
  })

  it('leaves the tab when the page it just left speaks', () => {
    expect(titleFromPage(web, msg('https://mail.example.com/sent', 'Sent'))).toBe(null)
  })

  it('leaves the tab for an empty title or the one it has', () => {
    expect(titleFromPage(web, msg('https://mail.example.com/inbox', ''))).toBe(null)
    expect(titleFromPage(web, msg('https://mail.example.com/inbox', 'Mail'))).toBe(null)
  })

  it('renames a drive tab from its page on the loopback gateway', () => {
    const tab = { kind: 'hyper', url: 'hyper://abc123/posts/hello/?x=1', title: 'My blog' }
    expect(titleFromPage(tab, msg('http://127.0.0.1:41234/posts/hello/?x=1', 'Hello'))).toBe('Hello')
    expect(titleFromPage({ ...tab, url: 'hyper://abc123' }, msg('http://127.0.0.1:41234/', 'Home'))).toBe('Home')
    expect(titleFromPage(tab, msg('http://127.0.0.1:41234/posts/other/', 'Other'))).toBe(null)
    // Only the gateway serves a drive page, and an address isn't a title.
    expect(titleFromPage(tab, msg('https://evil.example/posts/hello/?x=1', 'Hello'))).toBe(null)
    expect(titleFromPage(tab, msg('http://127.0.0.1:41234/posts/hello/?x=1', 'http://127.0.0.1:41234/posts/hello/'))).toBe(null)
  })

  it('never renames a new tab page', () => {
    expect(titleFromPage({ kind: 'home', url: '', title: 'New tab' }, msg('', 'Hi'))).toBe(null)
  })
})

describe('PAGE_TITLE_JS', () => {
  afterEach(() => { vi.useRealTimers() })

  // A page small enough to run the script in: a <head> with a <title>, a location, and a
  // MutationObserver the test triggers by hand.
  function page (title, href = 'https://a.com/') {
    const posted = []
    const listeners = {}
    const observers = []
    const head = { contains: () => true }
    const doc = { title, head, querySelector: (sel) => (sel === 'title' ? {} : head) }
    const win = {
      ReactNativeWebView: { postMessage: (s) => posted.push(JSON.parse(s)) },
      addEventListener: (type, fn) => { listeners[type] = fn },
      MutationObserver: class {
        constructor (fn) { this.fn = fn; observers.push(this) }
        observe (target, opts) { this.target = target; this.opts = opts }
      }
    }
    const location = { href }
    const run = new Function('window', 'document', 'location', 'MutationObserver', PAGE_TITLE_JS)
    run(win, doc, location, win.MutationObserver)
    return { posted, listeners, observers, doc, location, head }
  }

  it('sends the title as the page starts', () => {
    const p = page('Hello')
    expect(p.posted).toEqual([{ type: 'page-title', page: 'https://a.com/', title: 'Hello' }])
  })

  it('watches <head> and sends a title set from script', () => {
    vi.useFakeTimers()
    const p = page('Loading…')
    expect(p.observers).toHaveLength(1)
    expect(p.observers[0].target).toBe(p.head)
    expect(p.observers[0].opts).toEqual({ childList: true, subtree: true, characterData: true })
    p.doc.title = 'Inbox (3)'
    p.observers[0].fn([])
    p.observers[0].fn([])
    vi.advanceTimersByTime(200)
    expect(p.posted.map((m) => m.title)).toEqual(['Loading…', 'Inbox (3)'])
  })

  it('sends again when the page routes itself to another address', () => {
    vi.useFakeTimers()
    const p = page('Feed')
    p.location.href = 'https://a.com/post/1'
    p.listeners.popstate()
    vi.advanceTimersByTime(200)
    expect(p.posted.at(-1)).toEqual({ type: 'page-title', page: 'https://a.com/post/1', title: 'Feed' })
  })

  it('stays quiet when nothing changed', () => {
    vi.useFakeTimers()
    const p = page('Same')
    p.observers[0].fn([])
    p.listeners.load()
    vi.advanceTimersByTime(500)
    expect(p.posted).toHaveLength(1)
  })

  it('runs once per page', () => {
    const posted = []
    const win = { ReactNativeWebView: { postMessage: (s) => posted.push(s) }, addEventListener () {} }
    const doc = { title: 'A', head: null, querySelector: () => null }
    const run = new Function('window', 'document', 'location', PAGE_TITLE_JS)
    run(win, doc, { href: 'https://a.com/' })
    run(win, doc, { href: 'https://a.com/' })
    expect(posted).toHaveLength(1)
  })
})
