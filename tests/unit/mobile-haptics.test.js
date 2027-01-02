// What the phone's controller feels like: mobile/lib/haptics.ts.
import { describe, it, expect, beforeEach } from 'vitest'
import { createHaptics } from '../../mobile/lib/haptics'

let felt, clock, h
beforeEach(() => {
  felt = []
  clock = 0
  h = createHaptics({ feel: (k) => felt.push(k), rumble: (ms, s) => felt.push([ms, s]), stop: () => felt.push('stop') }, () => clock)
})

describe('the phone as a controller you can feel', () => {
  it('clicks as a button goes down and ticks as it comes up', () => {
    h.press()
    h.release()
    expect(felt).toEqual(['press', 'release'])
  })
  it('ticks once as the stick reaches its edge', () => {
    for (const x of [0.3, 0.95, 1, 0.93, 0.85, 0.95]) h.stick(x, 0)
    expect(felt).toEqual(['edge'])
    h.stick(0.1, 0)
    h.stick(0.7, 0.7)
    expect(felt).toEqual(['edge', 'edge'])
  })
  it('shakes as hard and as long as the game says, and a press doesn’t cut it short', () => {
    h.rumble(300, 0.9)
    h.press()
    clock = 300
    h.press()
    expect(felt).toEqual([[300, 0.9], 'press'])
    h.rumble(99999, 3)
    expect(felt.at(-1)).toEqual([2000, 1])
  })
  it('does nothing for an empty rumble, or turned off', () => {
    h.rumble(0, 1)
    h.rumble(100, 0)
    h.setOn(false)
    h.press()
    h.rumble(200, 1)
    expect(felt).toEqual(['stop'])
  })
})
