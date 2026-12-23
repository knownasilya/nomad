import { describe, expect, it } from 'vitest'
import { UNLOCK_MS, needsUnlock, unlockReason } from '../../app/lib/passwords.ts'

const now = 1_000_000_000
const ask = (o) => needsUnlock({ action: 'fill', on: true, available: true, unlockedAt: 0, now, ...o })

describe('Touch ID before a saved password is used', () => {
  it('asks to fill, show or copy while the setting is on and the Mac can ask', () => {
    for (const action of ['fill', 'show', 'copy']) expect(ask({ action })).toBe(true)
  })

  it('one Touch ID lasts UNLOCK_MS', () => {
    expect(ask({ unlockedAt: now - 1000 })).toBe(false)
    expect(ask({ unlockedAt: now - UNLOCK_MS + 1 })).toBe(false)
    expect(ask({ unlockedAt: now - UNLOCK_MS })).toBe(true)
    // a clock set back doesn't keep it open
    expect(ask({ unlockedAt: now + 5000 })).toBe(true)
  })

  it('doesn’t ask when it’s off or the Mac can’t ask', () => {
    expect(ask({ on: false })).toBe(false)
    expect(ask({ available: false })).toBe(false)
  })

  it('turning it off always asks, even right after a Touch ID', () => {
    expect(ask({ action: 'turnOff', unlockedAt: now - 10 })).toBe(true)
    expect(ask({ action: 'turnOff', on: false })).toBe(true)
    expect(ask({ action: 'turnOff', available: false })).toBe(false)
  })

  it('says what Nomad is trying to do', () => {
    expect(unlockReason('fill', 'example.com')).toBe('fill your password for example.com')
    expect(unlockReason('copy', 'example.com')).toBe('copy your password for example.com')
    expect(unlockReason('show')).toBe('show your password')
    expect(unlockReason('turnOff')).toMatch(/^stop asking for Touch ID/)
  })
})
