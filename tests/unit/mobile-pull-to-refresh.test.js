// Pull down to reload on the phone (mobile/lib/pullToRefresh.ts): the script in the page decides
// when a pull down belongs to the browser, and the app's rules for the circle and the reload.

import { describe, it, expect } from 'vitest'
import {
  PULL_REFRESH_JS, PULL_TRIGGER, PULL_MAX_OFFSET, parsePullMessage, pullOffset, pullProgress, shouldRefresh, settleRefresh
} from '../../mobile/lib/pullToRefresh.ts'

// A page small enough to run the script in: elements with a computed style each, a page scroll,
// and the touch listeners the script adds. Touches are dispatched by hand.
function page ({ scrollY = 0, rootStyle = {}, bodyStyle = {} } = {}) {
  const posted = []
  const listeners = {}
  const styles = new Map()
  const el = (tag, style = {}, parent = null, box = {}) => {
    const node = { nodeType: 1, tagName: tag, parentElement: parent, isContentEditable: false, scrollTop: 0, scrollHeight: 100, clientHeight: 100, ...box }
    styles.set(node, { touchAction: 'auto', overflowY: 'visible', overscrollBehaviorY: 'auto', ...style })
    return node
  }
  const root = el('HTML', rootStyle)
  const body = el('BODY', bodyStyle, root)
  const win = {
    scrollY,
    visualViewport: { offsetTop: 0, scale: 1 },
    ReactNativeWebView: { postMessage: (s) => posted.push(JSON.parse(s)) },
    addEventListener: (type, fn) => { listeners[type] = fn },
    getSelection: () => ({ isCollapsed: true, toString: () => '' })
  }
  const doc = { documentElement: root, body, scrollingElement: root }
  const run = new Function('window', 'document', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', PULL_REFRESH_JS)
  run(win, doc, (n) => styles.get(n), (fn) => { fn(); return 0 }, () => {})
  const touch = (type, target, points, extra = {}) => listeners[type]({ target, touches: points.map(([x, y]) => ({ clientX: x, clientY: y })), defaultPrevented: false, ...extra })
  // One finger from (x, y) moving by (dx, dy) in steps, then lifted.
  const swipe = (target, { x = 200, y = 200, dx = 0, dy = 200, steps = 10, prevent = false } = {}) => {
    touch('touchstart', target, [[x, y]])
    for (let i = 1; i <= steps; i++) touch('touchmove', target, [[x + dx * i / steps, y + dy * i / steps]], { defaultPrevented: prevent })
    touch('touchend', target, [])
  }
  return { win, root, body, el, posted, touch, swipe, last: () => posted[posted.length - 1] }
}

describe('PULL_REFRESH_JS', () => {
  it('reports a pull down at the top of the page, and where the finger let go', () => {
    const p = page()
    p.swipe(p.el('DIV', {}, p.body))
    expect(p.posted.length).toBeGreaterThan(2)
    expect(p.posted.every((m) => m.type === 'pull')).toBe(true)
    expect(p.last()).toEqual({ type: 'pull', y: 200, end: true })
  })

  it('stays out of a page scrolled down, a pull up, and a sideways swipe', () => {
    const scrolled = page({ scrollY: 300 })
    scrolled.swipe(scrolled.body)
    expect(scrolled.posted).toEqual([])
    const up = page()
    up.swipe(up.body, { dy: -200 })
    expect(up.posted).toEqual([])
    const sideways = page()
    sideways.swipe(sideways.body, { dx: 200, dy: 60 })
    expect(sideways.posted).toEqual([])
  })

  it('leaves a box that scrolls to itself until it is at its top', () => {
    const p = page()
    const box = p.el('DIV', { overflowY: 'auto' }, p.body, { scrollHeight: 2000, clientHeight: 600, scrollTop: 250 })
    p.swipe(p.el('P', {}, box))
    expect(p.posted).toEqual([])
    box.scrollTop = 0
    p.swipe(p.el('P', {}, box))
    expect(p.last()).toMatchObject({ end: true, y: 200 })
  })

  it('stays out of a page or box that keeps its own overscroll (its own pull to refresh)', () => {
    const onBody = page({ bodyStyle: { overscrollBehaviorY: 'contain' } })
    onBody.swipe(onBody.body)
    expect(onBody.posted).toEqual([])
    const onRoot = page({ rootStyle: { overscrollBehaviorY: 'none' } })
    onRoot.swipe(onRoot.body)
    expect(onRoot.posted).toEqual([])
    const p = page()
    const box = p.el('DIV', { overflowY: 'scroll', overscrollBehaviorY: 'contain' }, p.body, { scrollHeight: 2000, clientHeight: 600 })
    p.swipe(box)
    expect(p.posted).toEqual([])
  })

  it('stays out of what takes touches itself: touch-action, preventDefault, text fields, two fingers', () => {
    const canvas = page()
    canvas.swipe(canvas.el('CANVAS', { touchAction: 'none' }, canvas.body))
    expect(canvas.posted).toEqual([])
    const map = page()
    map.swipe(map.el('DIV', {}, map.body), { prevent: true })
    expect(map.posted).toEqual([])
    const field = page()
    field.swipe(field.el('TEXTAREA', {}, field.body))
    expect(field.posted).toEqual([])
    const pinch = page()
    pinch.touch('touchstart', pinch.body, [[100, 100], [200, 200]])
    pinch.touch('touchmove', pinch.body, [[100, 300], [200, 400]])
    pinch.touch('touchend', pinch.body, [])
    expect(pinch.posted).toEqual([])
    const panY = page()
    panY.swipe(panY.el('DIV', { touchAction: 'pan-y' }, panY.body))
    expect(panY.last()).toMatchObject({ end: true })
  })

  it('lets go at 0 when the page takes the gesture part way', () => {
    const p = page()
    const target = p.el('DIV', {}, p.body)
    p.touch('touchstart', target, [[200, 200]])
    p.touch('touchmove', target, [[200, 300]])
    expect(p.last()).toEqual({ type: 'pull', y: 100, end: false })
    p.win.scrollY = 40
    p.touch('touchmove', target, [[200, 320]])
    expect(p.last()).toEqual({ type: 'pull', y: 0, end: true })
    p.touch('touchend', target, [])
    expect(p.posted.filter((m) => m.end)).toHaveLength(1)
  })

  it('measures the pull in screen points on a zoomed-out page', () => {
    const p = page()
    p.win.visualViewport.scale = 0.5
    p.swipe(p.body, { dy: 300 })
    expect(p.last()).toEqual({ type: 'pull', y: 150, end: true })
  })
})

describe('pull rules', () => {
  it('reads only a well-formed pull message', () => {
    expect(parsePullMessage({ type: 'pull', y: 50, end: true })).toEqual({ y: 50, end: true })
    expect(parsePullMessage({ type: 'pull', y: -5 })).toEqual({ y: 0, end: false })
    expect(parsePullMessage({ type: 'pull', y: 'x', end: 'yes' })).toEqual({ y: 0, end: false })
    expect(parsePullMessage({ type: 'pull', y: 1e9 }).y).toBe(4000)
    expect(parsePullMessage({ type: 'favicon' })).toBe(null)
    expect(parsePullMessage(null)).toBe(null)
  })

  it('reloads only past the line, and the circle follows the finger more slowly as it goes', () => {
    expect(shouldRefresh(PULL_TRIGGER - 1)).toBe(false)
    expect(shouldRefresh(PULL_TRIGGER)).toBe(true)
    expect(pullProgress(0)).toBe(0)
    expect(pullProgress(PULL_TRIGGER / 2)).toBe(0.5)
    expect(pullProgress(PULL_TRIGGER * 3)).toBe(1)
    expect(pullOffset(0)).toBe(0)
    expect(pullOffset(50)).toBeLessThan(50)
    expect(pullOffset(100)).toBeGreaterThan(pullOffset(50))
    expect(pullOffset(10000)).toBeLessThanOrEqual(PULL_MAX_OFFSET)
  })

  it('needs a long pull: a short drag down at the top of a page does not reload it', () => {
    expect(shouldRefresh(120)).toBe(false)
    expect(shouldRefresh(170)).toBe(true)
    // The circle still moves over the whole pull, so the user sees it coming.
    expect(pullOffset(PULL_TRIGGER)).toBeGreaterThan(pullOffset(PULL_TRIGGER - 40) + 5)
  })

  it('settles a list refresh after the work, but not before the minimum or after the cap', async () => {
    let t = Date.now()
    await settleRefresh(() => {}, 50, 1000)
    expect(Date.now() - t).toBeGreaterThanOrEqual(45)
    t = Date.now()
    await settleRefresh(() => new Promise(() => {}), 0, 60)
    expect(Date.now() - t).toBeLessThan(500)
    await expect(settleRefresh(() => { throw new Error('no') }, 0, 100)).resolves.toBeUndefined()
  })
})
