import { describe, expect, it, vi } from 'vitest'

vi.mock('@react-native-async-storage/async-storage', () => ({ default: { getItem: async () => null, setItem: async () => {} } }))
vi.mock('react', () => ({ useCallback: (f) => f, useEffect: () => {}, useState: (v) => [v, () => {}] }))

const { SWIPE_TRIGGER, parseSwipeMessage, swipeDir, swipeOffset, swipeProgress, swipeTarget, SWIPE_NAV_JS } = await import('../../mobile/lib/swipeNav.ts')

describe('phone swipe to go back or forward', () => {
  it('checks what the page posts', () => {
    expect(parseSwipeMessage({ type: 'swipe', x: 40, end: false })).toEqual({ x: 40, end: false })
    expect(parseSwipeMessage({ type: 'swipe', x: 'far', end: 1 })).toEqual({ x: 0, end: false })
    expect(parseSwipeMessage({ type: 'swipe', x: 1e9, end: true })).toEqual({ x: 4000, end: true })
    expect(parseSwipeMessage({ type: 'pull', y: 3 })).toBe(null)
    expect(parseSwipeMessage(null)).toBe(null)
  })

  it('finger right is back, left is forward', () => {
    expect(swipeDir(10)).toBe('back')
    expect(swipeDir(-10)).toBe('forward')
    expect(swipeDir(0)).toBe(null)
  })

  it('goes only past the line, and only where the tab can go', () => {
    const both = { back: true, forward: true }
    expect(swipeTarget(SWIPE_TRIGGER, both)).toBe('back')
    expect(swipeTarget(-SWIPE_TRIGGER - 5, both)).toBe('forward')
    expect(swipeTarget(SWIPE_TRIGGER - 1, both)).toBe(null)
    expect(swipeTarget(SWIPE_TRIGGER * 2, { back: false, forward: true })).toBe(null)
  })

  it('the arrow follows the finger and fills at the line', () => {
    expect(swipeOffset(0)).toBe(0)
    expect(swipeOffset(-60)).toBe(swipeOffset(60))
    expect(swipeOffset(400)).toBeGreaterThan(swipeOffset(100))
    expect(swipeProgress(SWIPE_TRIGGER / 2)).toBe(0.5)
    expect(swipeProgress(-SWIPE_TRIGGER * 3)).toBe(1)
  })

  it('the page script is a plain string with no regex escapes', () => {
    expect(typeof SWIPE_NAV_JS).toBe('string')
    expect(SWIPE_NAV_JS).not.toMatch(/\\\\[dswbDSWB]/)
    expect(() => new Function(SWIPE_NAV_JS)).not.toThrow()
  })
})
