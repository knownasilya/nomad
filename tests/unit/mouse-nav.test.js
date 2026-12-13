import { describe, it, expect } from 'vitest'
import { pageOwnsNavButton, BACK_BUTTON, FORWARD_BUTTON } from '../../app/lib/mouse-nav.ts'

const free = { pointerLocked: false, fullscreen: false }

describe('pageOwnsNavButton (#307)', () => {
  it('leaves back and forward alone on an ordinary page', () => {
    expect(pageOwnsNavButton(BACK_BUTTON, free)).toBe(false)
    expect(pageOwnsNavButton(FORWARD_BUTTON, free)).toBe(false)
  })

  it('gives back and forward to a page that holds the pointer or is fullscreen', () => {
    expect(pageOwnsNavButton(BACK_BUTTON, { ...free, pointerLocked: true })).toBe(true)
    expect(pageOwnsNavButton(FORWARD_BUTTON, { ...free, fullscreen: true })).toBe(true)
  })

  it('never touches the other buttons', () => {
    for (const button of [0, 1, 2]) {
      expect(pageOwnsNavButton(button, { pointerLocked: true, fullscreen: true })).toBe(false)
    }
  })
})
