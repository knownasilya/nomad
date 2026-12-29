// A copied password leaves the clipboard after a minute, unless something else was copied since
// (app/bg/passwords/clipboard.ts).
import { describe, it, expect, vi, afterEach } from 'vitest'

vi.mock('electron', () => ({ clipboard: {} }))
const { copyForAMinute, CLEAR_AFTER_MS } = await import('../../app/bg/passwords/clipboard.ts')

function fakeClipboard () {
  let text = ''
  return { writeText: (t) => { text = t }, readText: () => text, clear: () => { text = '' }, get text () { return text } }
}

afterEach(() => vi.useRealTimers())

describe('copyForAMinute', () => {
  it('clears the password after a minute', async () => {
    vi.useFakeTimers()
    const clip = fakeClipboard()
    await copyForAMinute('hunter2', clip)
    expect(clip.text).toBe('hunter2')
    await vi.advanceTimersByTimeAsync(CLEAR_AFTER_MS - 1)
    expect(clip.text).toBe('hunter2')
    await vi.advanceTimersByTimeAsync(1)
    expect(clip.text).toBe('')
  })

  it('leaves something copied since alone', async () => {
    vi.useFakeTimers()
    const clip = fakeClipboard()
    await copyForAMinute('hunter2', clip)
    clip.writeText('a link')
    await vi.advanceTimersByTimeAsync(CLEAR_AFTER_MS)
    expect(clip.text).toBe('a link')
  })
})
