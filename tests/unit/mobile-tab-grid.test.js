// Opening the phone's tab grid from the tab count (mobile/lib/tabGrid.ts): a grid the router still
// holds over the browser screen is dropped before a new one opens, and no wait can hold the button
// off for good.

import { describe, it, expect, vi, afterEach } from 'vitest'
import { routesOverBrowser, planGridTap, closeQueue, OPENING_MAX_MS, FADE_IN_MS, CLOSE_AFTER_MS } from '../../mobile/lib/tabGrid.ts'

const stack = (...names) => ({ routes: names.map((name) => ({ name })) })

describe('routesOverBrowser', () => {
  it('is 0 with only the browser screen', () => {
    expect(routesOverBrowser(stack('index'))).toBe(0)
  })
  it('counts grids the router holds over it', () => {
    expect(routesOverBrowser(stack('index', 'tabs'))).toBe(1)
    expect(routesOverBrowser(stack('index', 'tabs', 'tabs', 'tabs'))).toBe(3)
  })
  it('counts from the topmost browser screen', () => {
    expect(routesOverBrowser(stack('index', 'tabs', 'index'))).toBe(0)
    expect(routesOverBrowser(stack('index', 'tabs', 'index', 'tabs'))).toBe(1)
  })
  it('is 0 with no state or no browser screen', () => {
    expect(routesOverBrowser(undefined)).toBe(0)
    expect(routesOverBrowser(null)).toBe(0)
    expect(routesOverBrowser(stack('tabs'))).toBe(0)
  })
})

describe('planGridTap', () => {
  const now = 100_000
  it('opens the grid when nothing is over the browser screen', () => {
    expect(planGridTap({ now, openingSince: 0, pushedAt: 0, over: 0 })).toEqual({ action: 'open', drop: 0 })
  })
  it('drops a stuck grid before opening a new one', () => {
    expect(planGridTap({ now, openingSince: 0, pushedAt: now - 60_000, over: 2 })).toEqual({ action: 'open', drop: 2 })
    expect(planGridTap({ now, openingSince: 0, pushedAt: 0, over: 1 })).toEqual({ action: 'open', drop: 1 })
  })
  it('waits while the tap before is still opening it', () => {
    expect(planGridTap({ now, openingSince: now - 100, pushedAt: 0, over: 0 })).toEqual({ action: 'wait' })
  })
  it('never lets an opening that didn\'t finish block the button for good', () => {
    expect(planGridTap({ now, openingSince: now - OPENING_MAX_MS, pushedAt: 0, over: 0 })).toEqual({ action: 'open', drop: 0 })
  })
  it('takes a second tap while the grid fades in as a double tap', () => {
    expect(planGridTap({ now, openingSince: 0, pushedAt: now - 200, over: 1 })).toEqual({ action: 'wait' })
    expect(planGridTap({ now, openingSince: 0, pushedAt: now - FADE_IN_MS, over: 1 })).toEqual({ action: 'open', drop: 1 })
  })
  it('opens at once after the grid was closed, however soon', () => {
    expect(planGridTap({ now, openingSince: 0, pushedAt: now - 200, over: 0 })).toEqual({ action: 'open', drop: 0 })
  })
})

// A card closed in the grid closes its tab a moment later, after the grid's own LayoutAnimation
// commit, so the animation never reaches the browser screen's page panes (the closed tab's page
// stayed drawn over the tab you went back to).
describe('closeQueue', () => {
  afterEach(() => { vi.useRealTimers() })

  it('closes a tab only after the grid animation', () => {
    vi.useFakeTimers()
    const closed = []
    const q = closeQueue((id) => closed.push(id))
    q.add('b')
    expect(closed).toEqual([])
    expect(q.pending()).toEqual(['b'])
    vi.advanceTimersByTime(CLOSE_AFTER_MS - 1)
    expect(closed).toEqual([])
    vi.advanceTimersByTime(1)
    expect(closed).toEqual(['b'])
    expect(q.pending()).toEqual([])
  })

  it('outlasts the 300 ms LayoutAnimation preset', () => {
    expect(CLOSE_AFTER_MS).toBeGreaterThan(300)
  })

  it('closes what is waiting at once on flush, and never twice', () => {
    vi.useFakeTimers()
    const closed = []
    const q = closeQueue((id) => closed.push(id))
    q.add('b')
    q.add('c')
    q.add('b')
    q.flush()
    expect(closed).toEqual(['b', 'c'])
    vi.advanceTimersByTime(CLOSE_AFTER_MS * 2)
    q.flush()
    expect(closed).toEqual(['b', 'c'])
  })
})
