// Several Linux machines (ADR-0050 amendment 7): what a machine is and may be called, where its files
// are, how the terminal and the AI pick one, which running machines stop to make room, and what the
// AI and the prompts say when there are several.

import { describe, it, expect } from 'vitest'
import {
  MAIN_ID,
  MAX_MACHINES,
  cleanName,
  defaultMachine,
  findMachine,
  machineArg,
  machineDir,
  machineDisk,
  machineId,
  machineRecords,
  makeRoom,
  memoryBudgetMiB,
  namesText,
  newMachine,
  pickMachine,
  storedRecords,
} from '../../app/bg/machines/machine-list'
import {
  linuxGrantScope,
  linuxPromptOpts,
  linuxPromptText,
  linuxRunArgs,
  pickLinuxMachine,
  growPromptOpts,
  shortHint,
  similarCommandsLabel,
} from '../../app/bg/ai/linux-run'
import { growRequest } from '../../app/bg/machines/resources'
import { aiLineKeys, classifyAiLine, linuxMachineArg } from '../../app/userland/webterm/js/lib/ai-run.js'
import { findMachine as termFind, machinesLine } from '../../app/userland/webterm/js/lib/linux-run.js'
import { commandPrefixes, readOnlyLine } from '../../app/lib/command-prefix'
import { renderPermDesc } from '../../app/lib/permissions'
import { aiPromptText } from '../../mobile/lib/aiPrompts'

const html = (strings, ...values) => strings.reduce((s, str, i) => s + str + (i < values.length ? flat(values[i]) : ''), '')
const flat = (v) => (Array.isArray(v) ? v.map(flat).join('') : v == null || v === false ? '' : String(v))
const text = (permId, permOpts) =>
  renderPermDesc({ html, bg: null, url: '', permId, permParam: '1', permOpts })
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

const main = { net: 1, memoryMiB: 2048, cpus: 2, diskGiB: 8 }
const two = () =>
  machineRecords(
    [
      { id: 'a1b2c3d4', name: 'build', net: true, memoryMiB: 4096, cpus: 4, diskGiB: 32 },
      { id: 'deadbeef', name: 'sandbox' },
    ],
    main
  )

describe('the machines', () => {
  it('starts with main, from the settings there always were', () => {
    expect(machineRecords([], main)).toEqual([
      { id: 'main', name: 'main', net: true, memoryMiB: 2048, cpus: 2, diskGiB: 8 },
    ])
    expect(machineRecords(undefined, {})[0]).toEqual({ id: 'main', name: 'main', net: false, memoryMiB: 1024, cpus: 1, diskGiB: 4 })
  })

  it('reads the others from their records, with no internet unless set', () => {
    const list = two()
    expect(list.map((m) => m.name)).toEqual(['main', 'build', 'sandbox'])
    expect(list[1]).toEqual({ id: 'a1b2c3d4', name: 'build', net: true, memoryMiB: 4096, cpus: 4, diskGiB: 32 })
    expect(list[2]).toMatchObject({ net: false, memoryMiB: 1024, cpus: 1, diskGiB: 4 })
  })

  it('leaves out records that repeat a name or id, have a bad one, or pass the limit', () => {
    const raw = [
      { id: 'a1b2c3d4', name: 'build' },
      { id: 'a1b2c3d4', name: 'other' },
      { id: '11111111', name: 'BUILD' },
      { id: 'xyz', name: 'bad-id' },
      { id: '22222222', name: 'has space' },
      ...Array.from({ length: 20 }, (_, i) => ({ id: (0x30000000 + i).toString(16), name: `m${i}` })),
    ]
    const list = machineRecords(raw, {})
    expect(list.length).toBe(MAX_MACHINES)
    expect(list.filter((m) => m.name.toLowerCase() === 'build').length).toBe(1)
    expect(list.some((m) => m.name === 'bad-id' || m.name === 'has space' || m.name === 'other')).toBe(false)
  })

  it('renames main with a record, and keeps only that for it', () => {
    const list = machineRecords([{ id: 'main', name: 'home' }], main)
    expect(list[0]).toMatchObject({ id: 'main', name: 'home', memoryMiB: 2048 })
    expect(storedRecords(list)).toEqual([{ id: 'main', name: 'home' }])
    expect(storedRecords(machineRecords([], main))).toEqual([])
    expect(storedRecords(two())).toEqual([
      { id: 'a1b2c3d4', name: 'build', net: true, memoryMiB: 4096, cpus: 4, diskGiB: 32 },
      { id: 'deadbeef', name: 'sandbox', net: false, memoryMiB: 1024, cpus: 1, diskGiB: 4 },
    ])
  })

  it('names a machine with one word, no two alike', () => {
    expect(cleanName(' build-2_x ')).toBe('build-2_x')
    expect(() => cleanName('')).toThrow(/name/)
    expect(() => cleanName('my box')).toThrow(/one word/)
    expect(() => cleanName('-x')).toThrow(/one word/)
    expect(() => cleanName('x'.repeat(25))).toThrow(/24/)
    expect(() => cleanName('Build', two())).toThrow(/already a machine called Build/)
    expect(cleanName('Build', two(), 'a1b2c3d4')).toBe('Build')
  })

  it('makes a new one, up to the limit', () => {
    const list = two()
    expect(newMachine({ name: 'web', net: true, memoryMiB: 2048 }, list, '0badf00d')).toEqual({
      id: '0badf00d',
      name: 'web',
      net: true,
      memoryMiB: 2048,
      cpus: 1,
      diskGiB: 4,
    })
    expect(newMachine({ name: 'web', net: 'yes' }, list, '0badf00d').net).toBe(false)
    expect(() => newMachine({ name: 'web' }, list, 'a1b2c3d4')).toThrow()
    expect(() => newMachine({ name: 'web' }, list, 'main')).toThrow()
    const full = machineRecords(
      Array.from({ length: 7 }, (_, i) => ({ id: (0x40000000 + i).toString(16), name: `m${i}` })),
      {}
    )
    expect(() => newMachine({ name: 'one-more' }, full, '0badf00d')).toThrow(/at most 8/)
  })

  it('makes an id of 8 hex characters', () => {
    expect(machineId(new Uint8Array([0, 15, 160, 255, 9]))).toBe('000fa0ff')
  })

  it('keeps main’s files where they were and each other machine’s in its own folder', () => {
    expect(machineDir('/u/machines/', MAIN_ID)).toBe('/u/machines')
    expect(machineDisk('/u/machines', MAIN_ID)).toBe('/u/machines/data.img')
    expect(machineDir('/u/machines', 'a1b2c3d4')).toBe('/u/machines/m/a1b2c3d4')
    expect(machineDisk('/u/machines', 'a1b2c3d4')).toBe('/u/machines/m/a1b2c3d4/data.img')
  })
})

describe('picking a machine', () => {
  it('finds one by name in any case, or by id', () => {
    const list = two()
    expect(findMachine(list, 'BUILD').id).toBe('a1b2c3d4')
    expect(findMachine(list, '@sandbox').id).toBe('deadbeef')
    expect(findMachine(list, 'deadbeef').name).toBe('sandbox')
    expect(findMachine(list, 'nope')).toBe(null)
    expect(findMachine(list, '')).toBe(null)
  })

  it('uses the default when a run names none, main when the default is gone', () => {
    const list = two()
    expect(defaultMachine(list, 'deadbeef').name).toBe('sandbox')
    expect(defaultMachine(list, 'gone').name).toBe('main')
    expect(pickMachine(list, 'a1b2c3d4').name).toBe('build')
    expect(pickMachine(list, 'a1b2c3d4', 'sandbox').name).toBe('sandbox')
    expect(() => pickMachine(list, 'main', 'web')).toThrow('There is no Linux machine called web. The machines are main, build and sandbox.')
  })

  it('reads the terminal’s @name', () => {
    expect(machineArg('@build make -j4')).toEqual({ machine: 'build', command: 'make -j4' })
    expect(machineArg('  @build  ')).toEqual({ machine: 'build', command: '' })
    expect(machineArg('@')).toEqual({ machine: '', command: '' })
    expect(machineArg('ls @build')).toEqual({ machine: null, command: 'ls @build' })
    expect(machineArg('echo a\n@b')).toEqual({ machine: null, command: 'echo a\n@b' })
    // The page's copy reads it the same way.
    for (const l of ['@build make -j4', '  @build  ', '@', 'ls @build']) {
      const a = machineArg(l)
      expect(linuxMachineArg(l)).toEqual({ machine: a.machine, shell: a.command })
    }
  })

  it('lists them in a sentence', () => {
    expect(namesText(two())).toBe('main, build and sandbox')
    expect(namesText([{ name: 'main' }])).toBe('main')
    expect(machinesLine([{ name: 'main', isDefault: true }, { name: 'build' }])).toBe('The machines are main (the default) and build.')
    expect(termFind(two(), 'Build').id).toBe('a1b2c3d4')
  })
})

describe('making room in memory', () => {
  const m = (id, memoryMiB, busy, lastUsed) => ({ id, name: id, memoryMiB, busy, lastUsed })

  it('budgets half of the computer’s memory for every running machine', () => {
    expect(memoryBudgetMiB(16 * 1024 ** 3)).toBe(8192)
    expect(memoryBudgetMiB(0)).toBe(512)
  })

  it('starts at once when it fits', () => {
    expect(makeRoom([m('a', 2048, false, 1)], 2048, 8192)).toEqual({ stop: [] })
  })

  it('stops idle machines, the longest idle first, until it fits', () => {
    const running = [m('a', 2048, false, 30), m('b', 2048, false, 10), m('c', 2048, false, 20)]
    expect(makeRoom(running, 4096, 8192)).toEqual({ stop: ['b'] })
    expect(makeRoom(running, 4096, 6144)).toEqual({ stop: ['b', 'c'] })
  })

  it('never stops a busy one, and says which hold the memory', () => {
    const out = makeRoom([m('build', 4096, true, 1), m('b', 2048, false, 2)], 4096, 6144)
    expect(out).toEqual({ error: expect.stringMatching(/while build is running a command/) })
  })
})

describe('the AI and several machines', () => {
  const info = (over) => ({
    isDefault: false,
    net: false,
    resources: { memoryMiB: 1024, cpus: 1, diskGiB: 4 },
    limits: { maxMemoryMiB: 4096, maxCpus: 8, maxDiskGiB: 64 },
    ...over,
  })
  const list = [
    info({ id: 'main', name: 'main', isDefault: true }),
    info({ id: 'a1b2c3d4', name: 'build', net: true, resources: { memoryMiB: 4096, cpus: 4, diskGiB: 32 } }),
  ]

  it('takes `machine`, and picks the default without it', () => {
    expect(linuxRunArgs({ command: 'ls', machine: ' build ' }).machine).toBe('build')
    expect(linuxRunArgs({ command: 'ls', machine: '' }).machine).toBe(null)
    expect(pickLinuxMachine(list, null).name).toBe('main')
    expect(pickLinuxMachine(list, 'Build').id).toBe('a1b2c3d4')
    expect(() => pickLinuxMachine(list, 'web')).toThrow(/no Linux machine called web\. The user's machines are main and build/)
    expect(() => pickLinuxMachine([], null)).toThrow(/off/)
  })

  it('tells the turn every machine, its size and internet, and how to pick one', () => {
    const t = linuxPromptText(list, true)
    expect(t).toMatch(/The user has 2 Linux machines/)
    expect(t).toMatch(/without it, runLinux uses main/)
    expect(t).toMatch(/main \(the default\): 1 GB of memory, 1 processor and a 4 GB disk, no internet/)
    expect(t).toMatch(/build: 4 GB of memory, 4 processors and a 32 GB disk, with internet/)
    expect(t).toMatch(/growLinuxMachine/)
    // One machine reads as it did.
    expect(linuxPromptText([list[0]])).not.toMatch(/machines/)
  })

  it('keeps a yes for commands like this one per machine', () => {
    const a = linuxGrantScope({ machine: 'main', drive: 'hyper://x/' })
    const b = linuxGrantScope({ machine: 'a1b2c3d4', drive: 'hyper://x/' })
    expect(a).not.toBe(b)
    expect(linuxGrantScope({ machine: 'main' })).toBe('main|none')
    expect(linuxGrantScope({ drive: 'hyper://x/' })).toBe('read:hyper://x/')
  })

  it('names the machine on the prompt, desktop and phone', () => {
    const opts = linuxPromptOpts({ command: 'make', machine: 'build', drive: 'Site', chat: 'c' })
    expect(opts.request.machine).toBe('build')
    expect(opts.similar).toBe(similarCommandsLabel(['make'], 'Site', 'build'))
    expect(opts.similar).toBe('Allow commands that start with `make` on build in Site for the rest of this chat')
    expect(text('aiLinuxRun', opts)).toBe('Run this in your Linux machine build , in Site (read-only): make')
    expect(text('aiLinuxRun', linuxPromptOpts({ command: 'ls' }))).toBe('Run this in your Linux machine: ls')
    const grow = growPromptOpts(growRequest({ cpus: 8, reason: 'make -j8' }, list[1].resources, list[1].limits), 'build')
    expect(grow.request.machine).toBe('build')
    expect(text('aiLinuxGrow', grow)).toMatch(/^Make your Linux machine build bigger:/)
    expect(aiPromptText('aiLinuxRun:2', null, opts.request).message).toMatch(/that computer’s Linux machine build\. It works in the drive Site, read-only\./)
    expect(aiPromptText('aiLinuxGrow:3', null, grow.request).message).toMatch(/Linux machine build\. It restarts/)
    expect(shortHint('memory', list[1].resources, true, 'build')).toMatch(/the machine build ran out of memory.*machine "build"/)
  })
})

describe('the drive terminal’s AI and @name', () => {
  const opts = { known: () => true, readOnlyShell: readOnlyLine }
  const keys = (l) => aiLineKeys(l, { shellPrefixes: commandPrefixes })

  it('reads a line that only reads on another machine as looking, and switching too', () => {
    expect(classifyAiLine('linux @build ls -la', opts).kind).toBe('look')
    expect(classifyAiLine('linux @build', opts).kind).toBe('look')
    expect(classifyAiLine('linux @build make', opts).kind).toBe('change')
  })

  it('keeps a yes per machine', () => {
    expect(keys('linux @build git status')).toEqual(['linux @build git status'])
    expect(keys('linux git status')).toEqual(['linux git status'])
  })
})
