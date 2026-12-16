import { describe, expect, it } from 'vitest'

const { CLAIM_SLOP, claimsDrag, handleClaims, closesOnRelease, listFlickCloses, closeDuration } = await import('../../mobile/lib/sheetDrag.ts')

describe('phone bottom sheet drag', () => {
  it('a move down anywhere takes the sheet once its lists are at their top', () => {
    expect(claimsDrag(0, CLAIM_SLOP + 1, true)).toBe(true)
    expect(claimsDrag(0, CLAIM_SLOP, true)).toBe(false)
    // a list scrolled down keeps the drag: it scrolls back up first
    expect(claimsDrag(0, 40, false)).toBe(false)
    // up is the list's scroll, sideways is a row's swipe to delete
    expect(claimsDrag(0, -20, true)).toBe(false)
    expect(claimsDrag(30, 10, true)).toBe(false)
    expect(claimsDrag(-6, 10, true)).toBe(true)
  })

  it('the handle takes any mostly vertical move', () => {
    expect(handleClaims(0, 3)).toBe(true)
    expect(handleClaims(0, -3)).toBe(true)
    expect(handleClaims(10, 3)).toBe(false)
    expect(handleClaims(0, 1)).toBe(false)
  })

  it('closes when let go far enough or moving down fast', () => {
    const tall = 700
    expect(closesOnRelease(120, 0, tall)).toBe(true)
    expect(closesOnRelease(60, 0, tall)).toBe(false)
    // a quick short flick
    expect(closesOnRelease(20, 0.5, tall)).toBe(true)
    expect(closesOnRelease(5, 0.5, tall)).toBe(false)
    // moving back up when let go keeps it open
    expect(closesOnRelease(200, -0.5, tall)).toBe(false)
    expect(closesOnRelease(0, 1, tall)).toBe(false)
    // a short sheet needs a quarter of its height
    expect(closesOnRelease(45, 0, 160)).toBe(true)
    expect(closesOnRelease(35, 0, 160)).toBe(false)
  })

  it('a flick down on a list at its top closes it, on Android finger speeds', () => {
    expect(listFlickCloses(true, 0, 1.2)).toBe(true)
    expect(listFlickCloses(true, 0, 0.3)).toBe(false)
    expect(listFlickCloses(false, 0, 2)).toBe(false)
    expect(listFlickCloses(true, 80, 2)).toBe(false)
    expect(listFlickCloses(true, 0, -2)).toBe(false)
  })

  it('slides out at about the finger speed, within bounds', () => {
    expect(closeDuration(100, 6, 600)).toBe(250)
    expect(closeDuration(500, 4, 600)).toBe(120)
    expect(closeDuration(100, 0, 600)).toBe(260)
    for (const ms of [closeDuration(0, 0.1, 0), closeDuration(900, 9, 300)]) {
      expect(ms).toBeGreaterThanOrEqual(120)
      expect(ms).toBeLessThanOrEqual(260)
    }
  })
})
