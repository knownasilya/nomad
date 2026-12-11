// The Linux machine's size (app/bg/machines/resources.ts, ADR-0050 amendment 4): what this computer
// can give it, the settings as sizes, when it restarts, what the user may change in Settings, what
// the AI may ask for, and how a run says it was too small.

import { describe, it, expect } from 'vitest'
import {
  DEFAULT_RESOURCES,
  GIB,
  bootResources,
  diskTarget,
  growRequest,
  limitsFor,
  needsRestart,
  resourcesOf,
  resourcesText,
  settingsChange,
  shortOf,
} from '../../app/bg/machines/resources'

const MB16 = 16 * GIB
const BIG = { maxMemoryMiB: 4096, maxCpus: 8, maxDiskGiB: 64 }

describe('what this computer can give the machine', () => {
  it('half its memory, up to the kernel’s 4 GB', () => {
    expect(limitsFor({ totalMemBytes: MB16, hostCpus: 8 }).maxMemoryMiB).toBe(4096)
    expect(limitsFor({ totalMemBytes: 8 * GIB, hostCpus: 8 }).maxMemoryMiB).toBe(4096)
    expect(limitsFor({ totalMemBytes: 6 * GIB, hostCpus: 8 }).maxMemoryMiB).toBe(3072)
    expect(limitsFor({ totalMemBytes: 2 * GIB, hostCpus: 8 }).maxMemoryMiB).toBe(1024)
    // A tiny computer still offers the smallest size.
    expect(limitsFor({ totalMemBytes: 256 * 1024 * 1024, hostCpus: 1 }).maxMemoryMiB).toBe(512)
  })

  it('its processors, up to 16', () => {
    expect(limitsFor({ totalMemBytes: MB16, hostCpus: 10 }).maxCpus).toBe(10)
    expect(limitsFor({ totalMemBytes: MB16, hostCpus: 64 }).maxCpus).toBe(16)
    expect(limitsFor({ totalMemBytes: MB16, hostCpus: 0 }).maxCpus).toBe(1)
  })

  it('the disk sizes that fit in the free space, keeping 2 GB for everything else', () => {
    expect(limitsFor({ totalMemBytes: MB16, hostCpus: 4, freeDiskBytes: 500 * GIB }).maxDiskGiB).toBe(128)
    expect(limitsFor({ totalMemBytes: MB16, hostCpus: 4, freeDiskBytes: 20 * GIB }).maxDiskGiB).toBe(16)
    // The disk it has now counts as its own: an 8 GB disk with 10 GB free can be 16.
    expect(limitsFor({ totalMemBytes: MB16, hostCpus: 4, freeDiskBytes: 10 * GIB, diskBytes: 8 * GIB }).maxDiskGiB).toBe(16)
    expect(limitsFor({ totalMemBytes: MB16, hostCpus: 4, freeDiskBytes: 1 * GIB }).maxDiskGiB).toBe(4)
  })
})

describe('the settings', () => {
  it('default to 1 GB, 1 processor, 4 GB', () => {
    expect(resourcesOf({})).toEqual(DEFAULT_RESOURCES)
    expect(resourcesOf({ memoryMiB: 'x', cpus: -1, diskGiB: null })).toEqual(DEFAULT_RESOURCES)
    expect(resourcesText(DEFAULT_RESOURCES)).toBe('1 GB memory, 1 processor, 4 GB disk')
  })

  it('read stored strings, and go up to the next size between two', () => {
    expect(resourcesOf({ memoryMiB: '2048', cpus: '3', diskGiB: '10' })).toEqual({ memoryMiB: 2048, cpus: 4, diskGiB: 16 })
    expect(resourcesOf({ memoryMiB: 99999, cpus: 99, diskGiB: 9999 })).toEqual({ memoryMiB: 4096, cpus: 16, diskGiB: 128 })
  })

  it('boot within what the computer can give now, but never with a smaller disk', () => {
    const set = { memoryMiB: 4096, cpus: 8, diskGiB: 64 }
    expect(bootResources(set, { maxMemoryMiB: 2048, maxCpus: 4, maxDiskGiB: 8 })).toEqual({ memoryMiB: 2048, cpus: 4, diskGiB: 64 })
    expect(diskTarget(4)).toBe(4 * GIB)
    expect(diskTarget(4, 8 * GIB)).toBe(8 * GIB)
  })
})

describe('when the machine restarts', () => {
  const on = { memoryMiB: 1024, cpus: 1, diskGiB: 4 }
  it('for other memory or processors, or a larger disk', () => {
    expect(needsRestart(null, on)).toBe(false)
    expect(needsRestart(on, on)).toBe(false)
    expect(needsRestart(on, { ...on, memoryMiB: 512 })).toBe(true)
    expect(needsRestart(on, { ...on, cpus: 2 })).toBe(true)
    expect(needsRestart(on, { ...on, diskGiB: 8 })).toBe(true)
    expect(needsRestart({ ...on, diskGiB: 8 }, on)).toBe(false)
  })
})

describe('a change in Settings', () => {
  const now = { memoryMiB: 1024, cpus: 1, diskGiB: 8 }
  it('takes a listed size within the computer’s limits, down as well as up', () => {
    expect(settingsChange({ memoryMiB: 512, cpus: 4 }, now, BIG)).toEqual({ memoryMiB: 512, cpus: 4, diskGiB: 8 })
    expect(() => settingsChange({ memoryMiB: 1500 }, now, BIG)).toThrow(/listed/)
    expect(() => settingsChange({ cpus: 12 }, now, BIG)).toThrow(/has 8 processors/)
    expect(() => settingsChange({ memoryMiB: 4096 }, now, { ...BIG, maxMemoryMiB: 2048 })).toThrow(/at most 2 GB/)
  })

  it('only grows the disk', () => {
    expect(settingsChange({ diskGiB: 32 }, now, BIG).diskGiB).toBe(32)
    expect(() => settingsChange({ diskGiB: 4 }, now, BIG)).toThrow(/can’t shrink/)
    // Nor below the file it has, which may be larger than set (an older build, or set by hand).
    expect(() => settingsChange({ diskGiB: 8 }, now, BIG, 16 * GIB)).toThrow(/can’t shrink/)
    expect(() => settingsChange({ diskGiB: 128 }, now, BIG)).toThrow(/at most 64 GB/)
    // The size it has passes even past what fits now.
    expect(settingsChange({ diskGiB: 8 }, now, { ...BIG, maxDiskGiB: 4 }).diskGiB).toBe(8)
  })
})

describe('what the AI may ask for', () => {
  const now = { memoryMiB: 1024, cpus: 1, diskGiB: 4 }
  it('a larger size with a reason, rounded up to the next offered', () => {
    const req = growRequest({ memoryGB: 1.5, diskGB: 10, reason: '  Building   LLVM ' }, now, BIG)
    expect(req.next).toEqual({ memoryMiB: 2048, cpus: 1, diskGiB: 16 })
    expect(req.reason).toBe('Building LLVM')
    expect(req.changes).toEqual([
      { what: 'memory', from: '1 GB', to: '2 GB' },
      { what: 'disk', from: '4 GB', to: '16 GB' },
    ])
    expect(growRequest({ cpus: 3, reason: 'make -j' }, now, BIG).next.cpus).toBe(4)
  })

  it('needs a reason and a size', () => {
    expect(() => growRequest({ memoryGB: 2 }, now, BIG)).toThrow(/reason/)
    expect(() => growRequest({ reason: 'x' }, now, BIG)).toThrow(/at least one/)
    expect(() => growRequest({ cpus: 'many', reason: 'x' }, now, BIG)).toThrow(/cpus/)
    expect(growRequest({ memoryGB: 2, reason: 'x'.repeat(500) }, now, BIG).reason).toHaveLength(300)
  })

  it('never shrinks it, and says when it has enough already', () => {
    expect(() => growRequest({ memoryGB: 0.5, reason: 'x' }, now, BIG)).toThrow(/already has that: 1 GB memory/)
    // A smaller ask beside a larger one changes only the larger.
    expect(growRequest({ memoryGB: 0.5, diskGB: 8, reason: 'x' }, now, BIG).changes).toEqual([{ what: 'disk', from: '4 GB', to: '8 GB' }])
  })

  it('says what the computer can give instead of more', () => {
    expect(() => growRequest({ memoryGB: 8, reason: 'x' }, now, BIG)).toThrow(/memory: at most 4 GB/)
    expect(() => growRequest({ cpus: 16, reason: 'x' }, now, BIG)).toThrow(/processors: at most 8/)
    expect(() => growRequest({ diskGB: 100, reason: 'x' }, now, BIG)).toThrow(/disk: at most 64 GB/)
  })
})

describe('a run that was too small', () => {
  const ok = { exitCode: 1, signal: null, killed: false }
  it('ran out of disk', () => {
    expect(shortOf("tar: write error: No space left on device", ok)).toBe('disk')
    expect(shortOf('ERROR: Could not install packages due to an OSError: [Errno 28] No space left on device', ok)).toBe('disk')
  })

  it('ran out of memory', () => {
    expect(shortOf('awk: out of memory', ok)).toBe('memory')
    expect(shortOf('MemoryError', ok)).toBe('memory')
    expect(shortOf('FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory', ok)).toBe('memory')
    expect(shortOf('Killed\n', { exitCode: 137, signal: null, killed: false })).toBe('memory')
    expect(shortOf('', { exitCode: null, signal: 9, killed: false })).toBe('memory')
  })

  it('not when Nomad stopped it, or it simply failed', () => {
    expect(shortOf('', { exitCode: null, signal: 9, killed: true })).toBeNull()
    expect(shortOf('Killed', { exitCode: 137, signal: null, killed: true })).toBeNull()
    expect(shortOf('ls: x: No such file or directory', ok)).toBeNull()
    expect(shortOf('Killed', { exitCode: 1, signal: null, killed: false })).toBeNull()
  })
})
