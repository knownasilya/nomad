import { beforeEach, describe, expect, it } from 'vitest'
import { _resetToasts, dismissToast, joinToasts, toast, TOAST_LONG_MS, TOAST_SHORT_MS } from '../../mobile/lib/toast.ts'

describe('mobile toasts (#305)', () => {
  beforeEach(() => _resetToasts())

  it('shows on the newest host only, and moves back when a Modal closes', () => {
    const root = []
    const modal = []
    joinToasts((m) => root.push(m))
    toast('Link copied')
    expect(root.at(-1)).toMatchObject({ text: 'Link copied', ms: TOAST_SHORT_MS })
    const leave = joinToasts((m) => modal.push(m))
    expect(root.at(-1)).toBe(null)
    expect(modal.at(-1)).toMatchObject({ text: 'Link copied' })
    toast('Saved', true)
    expect(modal.at(-1)).toMatchObject({ text: 'Saved', ms: TOAST_LONG_MS })
    expect(root.at(-1)).toBe(null)
    leave()
    expect(root.at(-1)).toMatchObject({ text: 'Saved' })
  })

  it('a swipe takes away only the toast it was on', () => {
    const seen = []
    joinToasts((m) => seen.push(m))
    toast('One')
    const first = seen.at(-1)
    toast('Two')
    dismissToast(first.id)
    expect(seen.at(-1)).toMatchObject({ text: 'Two' })
    dismissToast(seen.at(-1).id)
    expect(seen.at(-1)).toBe(null)
  })

  it('ignores an empty toast', () => {
    const seen = []
    joinToasts((m) => seen.push(m))
    toast('')
    expect(seen).toEqual([null])
  })
})
