import { describe, expect, it } from 'vitest'
import { makeFormWatchObserver } from '../../app/fg/webview-preload/webmcp-form-watch.ts'

// A page with just what the observer uses: a clock, timers and MutationObserver.
function page() {
  const p = { now: 5000, timers: [], live: new Set() }
  class Native {
    constructor(cb) { this.cb = cb }
    observe(target, opts) { this.target = target; this.opts = opts; p.live.add(this) }
    disconnect() { p.live.delete(this) }
    takeRecords() { return [] }
  }
  const win = {
    MutationObserver: Native,
    performance: { now: () => p.now },
    setTimeout: (fn, ms) => p.timers.push({ fn, at: p.now + ms })
  }
  // From its source, as the preload injects it: it may use nothing outside itself.
  p.Observer = new Function('win', `return (${makeFormWatchObserver.toString()})(win)`)(win)
  p.doc = (forms = 0) => ({ forms, querySelector() { return this.forms ? {} : null } })
  p.change = (doc, el = {}) => { for (const o of p.live) if (o.target === doc) o.cb([{ target: el }]) }
  p.run = (ms) => {
    p.now += ms
    const due = p.timers.filter((t) => t.at <= p.now)
    p.timers = p.timers.filter((t) => t.at > p.now)
    due.forEach((t) => t.fn())
  }
  return p
}
const ALL = { attributes: true, characterData: true, childList: true, subtree: true }

describe('the WebMCP polyfill’s view of a page', () => {
  it('walks a busy page with no tool form at most once a second', () => {
    const p = page()
    const doc = p.doc()
    let walks = 0
    new p.Observer(() => walks++).observe(doc, ALL)
    for (let i = 0; i < 300; i++) { p.change(doc); p.run(10) }
    expect(walks).toBeGreaterThanOrEqual(3)
    expect(walks).toBeLessThanOrEqual(4)
  })

  it('watches only added elements and the tool attributes until there is a tool form', () => {
    const p = page()
    const doc = p.doc()
    new p.Observer(() => {}).observe(doc, ALL)
    expect([...p.live][0].opts).toEqual({ childList: true, subtree: true, attributes: true, attributeFilter: ['toolname', 'tooldescription'] })
  })

  it('finds a form added later, soon, and then follows everything about it', () => {
    const p = page()
    const doc = p.doc()
    const calls = []
    new p.Observer((records) => calls.push(records)).observe(doc, ALL)
    p.change(doc)
    doc.forms = 1
    p.run(50)
    expect(calls.length).toBe(1)
    expect([...p.live].map((o) => o.opts)).toEqual([ALL])
    const field = { id: 'field' }
    p.change(doc, field)
    p.run(250)
    expect(calls[1]).toEqual([{ target: field }])
  })

  it('goes back to the light watch when the form is gone', () => {
    const p = page()
    const doc = p.doc(1)
    new p.Observer(() => {}).observe(doc, ALL)
    expect([...p.live][0].opts).toEqual(ALL)
    doc.forms = 0
    p.change(doc)
    p.run(300)
    expect([...p.live].map((o) => o.opts.attributeFilter)).toEqual([['toolname', 'tooldescription']])
  })

  it('shares one wait between the document and its shadow roots', () => {
    const p = page()
    const docs = [p.doc(), p.doc(), p.doc()]
    let walks = 0
    const cb = () => walks++
    for (const d of docs) new p.Observer(cb).observe(d, ALL)
    docs.forEach((d) => p.change(d))
    p.run(60)
    expect(walks).toBe(1)
  })

  it('stops watching a root that is disconnected', () => {
    const p = page()
    const o = new p.Observer(() => {})
    o.observe(p.doc(), ALL)
    o.disconnect()
    expect(p.live.size).toBe(0)
  })
})
