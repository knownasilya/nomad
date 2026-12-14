import { describe, expect, it } from 'vitest'
import { GESTURE_GAP_MS, SWIPE_TRIGGER, endSwipe, newSwipe, stepSwipe, swipeProgress } from '../../app/lib/swipe-nav.ts'

const wheel = (deltaX, extra = {}) => ({ deltaX, deltaY: 0, deltaMode: 0, shiftKey: false, ctrlKey: false, defaultPrevented: false, ...extra })
const ctx = (over = {}) => ({ scrolls: () => false, can: { back: true, forward: true }, ...over })

function run (deltas, c = ctx(), extra = {}) {
  let s = newSwipe()
  let t = 1000
  for (const d of deltas) { s = stepSwipe(s, wheel(d, extra), t, c); t += 16 }
  return s
}

describe('two-finger swipe to go back or forward', () => {
  it('fingers right past the line go back, left go forward', () => {
    expect(endSwipe(run([-60, -60, -70]))).toBe('back')
    expect(endSwipe(run([60, 60, 70]))).toBe('forward')
  })

  it('letting go before the line does nothing', () => {
    const s = run([-50, -50])
    expect(swipeProgress(s.total)).toBeLessThan(1)
    expect(endSwipe(s)).toBe(null)
  })

  it('a gesture can turn round', () => {
    expect(endSwipe(run([-100, -50, 100, 100, 100, 100]))).toBe('forward')
  })

  it('leaves the gesture to the page when something there scrolls that way', () => {
    expect(endSwipe(run([-100, -100], ctx({ scrolls: (dir) => dir === 'back' })))).toBe(null)
    expect(endSwipe(run([100, 100], ctx({ scrolls: (dir) => dir === 'back' })))).toBe('forward')
  })

  it('needs a page to go to', () => {
    expect(endSwipe(run([-100, -100], ctx({ can: { back: false, forward: true } })))).toBe(null)
  })

  it('ignores mouse wheels, Shift, pinches, vertical scrolls and pages that took the event', () => {
    expect(endSwipe(run([-100, -100], ctx(), { deltaMode: 1 }))).toBe(null)
    expect(endSwipe(run([-100, -100], ctx(), { shiftKey: true }))).toBe(null)
    expect(endSwipe(run([-100, -100], ctx(), { ctrlKey: true }))).toBe(null)
    expect(endSwipe(run([-100, -100], ctx(), { deltaY: 200 }))).toBe(null)
    expect(endSwipe(run([-100, -100], ctx(), { defaultPrevented: true }))).toBe(null)
  })

  it('a pause starts a new gesture', () => {
    let s = run([-100])
    s = stepSwipe(s, wheel(-100), s.last + GESTURE_GAP_MS + 1, ctx())
    expect(Math.abs(s.total)).toBeLessThan(SWIPE_TRIGGER)
    expect(endSwipe(s)).toBe(null)
  })
})
