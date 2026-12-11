// What the running Linux machine uses (app/bg/machines/usage.ts, ADR-0050 amendment 5): reading the
// guest's /proc and df, a graph point from two reads, and the 3 minutes of history kept.

import { describe, it, expect } from 'vitest'
import {
  HISTORY_MS,
  HISTORY_POINTS,
  SAMPLE_MS,
  addPoint,
  parseSample,
  usagePoint,
} from '../../app/bg/machines/usage.ts'

// SAMPLE_COMMAND's output from a real 2-processor machine (unkernel 0.3.0, Alpine), trimmed.
const read = (cpu, cpu0, cpu1, available, used) => `cpu  ${cpu}
cpu0 ${cpu0}
cpu1 ${cpu1}
intr 85 77 0 0 0
ctxt 748
procs_running 1
MemTotal:        1009628 kB
MemFree:          990088 kB
MemAvailable:     ${available} kB
Buffers:             200 kB
Active(anon):       1260 kB
Filesystem           1024-blocks    Used Available Capacity Mounted on
/dev/wdb               4103904    ${used}   4087440   0% /data
`

describe('parseSample', () => {
  it('reads processors, memory and the /data disk', () => {
    const s = parseSample(read('15 0 9 49 0 0 0 0 0 0', '15 0 9 41 0 0 0 0', '0 0 0 7 0 0 0 0', 985684, 80), 1000)
    expect(s.at).toBe(1000)
    expect(s.cpu).toEqual({ busy: 24, total: 73 })
    expect(s.cpus).toEqual([{ busy: 24, total: 65 }, { busy: 0, total: 7 }])
    expect(s.memory).toEqual({ totalKiB: 1009628, availableKiB: 985684 })
    expect(s.disk).toEqual({ totalKiB: 4103904, usedKiB: 80 })
  })

  it('counts iowait as idle', () => {
    expect(parseSample('cpu 10 0 10 70 10 0 0 0', 0).cpu).toEqual({ busy: 20, total: 100 })
  })

  it('leaves out what it cannot read', () => {
    const s = parseSample('garbage\ncpu x y z\n', 0)
    expect(s).toEqual({ at: 0, cpu: null, cpus: [], memory: null, disk: null })
    expect(parseSample('', 0).memory).toBe(null)
  })

  it('reads only the /data line of df', () => {
    const s = parseSample('Filesystem 1024-blocks Used Available Capacity Mounted on\noverlay 100 50 50 50% /\n', 0)
    expect(s.disk).toBe(null)
  })

  it('falls back to MemFree without MemAvailable', () => {
    expect(parseSample('MemTotal: 1000 kB\nMemFree: 400 kB\n', 0).memory).toEqual({ totalKiB: 1000, availableKiB: 400 })
  })
})

describe('usagePoint', () => {
  const a = parseSample(read('100 0 0 100 0 0 0 0', '50 0 0 50 0 0 0 0', '50 0 0 50 0 0 0 0', 985684, 80), 0)
  const b = parseSample(read('250 0 0 150 0 0 0 0', '150 0 0 50 0 0 0 0', '100 0 0 100 0 0 0 0', 485684, 1024 * 300), 2000)

  it('has no processor use on the first read', () => {
    const p = usagePoint(null, a)
    expect(p.cpu).toBe(null)
    expect(p.cpus).toEqual([])
    expect(p.memoryTotalMiB).toBe(986)
    expect(p.memoryUsedMiB).toBe(23.4)
  })

  it('gives processor use since the read before, of all and of each', () => {
    const p = usagePoint(a, b)
    expect(p.at).toBe(2000)
    expect(p.cpu).toBe(75)
    expect(p.cpus).toEqual([100, 50])
    expect(p.memoryUsedMiB).toBe(511.7)
    expect(p.diskUsedMiB).toBe(300)
    expect(p.diskTotalMiB).toBe(4007.7)
  })

  it('has no processor use when the counters went back (a restart)', () => {
    expect(usagePoint(b, a).cpu).toBe(null)
  })
})

describe('addPoint', () => {
  const point = (at) => ({ at, cpu: 1, cpus: [], memoryUsedMiB: 1, memoryTotalMiB: 2, diskUsedMiB: 1, diskTotalMiB: 2 })

  it('keeps the last 3 minutes', () => {
    let h = []
    for (let t = 0; t <= HISTORY_MS * 2; t += SAMPLE_MS) h = addPoint(h, point(t))
    expect(h.length).toBeLessThanOrEqual(HISTORY_POINTS)
    expect(h[0].at).toBeGreaterThanOrEqual(HISTORY_MS)
    expect(h[h.length - 1].at).toBe(HISTORY_MS * 2)
  })

  it('drops points from after the new one (a clock change)', () => {
    expect(addPoint([point(5000)], point(1000)).map((p) => p.at)).toEqual([1000])
  })
})
