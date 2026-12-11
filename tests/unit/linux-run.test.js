// The user's own AI in the Linux machine (runLinux, ADR-0050 amendment 1): which turns get it, how
// its arguments are checked, when a command asks, what the prompt shows and what the model reads.

import { describe, it, expect } from 'vitest'
import {
  CHAT_GRANT_LABEL,
  LINUX_OFF_PROMPT,
  MODEL_OUTPUT_MAX,
  cleanFolder,
  createChatGrants,
  linuxGrantOf,
  linuxGrantScope,
  similarCommandsLabel,
  createOutputBuffer,
  linuxPromptOpts,
  linuxPromptText,
  linuxResultText,
  linuxRunArgs,
  linuxTurn,
  modelOutput,
  mountUrl,
  offersChatGrant,
  runsWithoutAsking,
} from '../../app/bg/ai/linux-run'
import { buildCatalog } from '../../app/bg/ai/search-execute.mjs'
import { readsPrivate } from '../../app/bg/ai/egress.mjs'
import { toolSummary } from '../../app/bg/ai/tool-summary.mjs'
import { driveMount } from '../../app/bg/machines/rules'
import { PERMS, getPermId, renderPermDesc } from '../../app/lib/permissions'
import { aiPromptText } from '../../mobile/lib/aiPrompts.ts'

const KEY = 'ab12cd34'.repeat(8)
const has = (cat) => cat.capabilities.some((c) => c.name === 'runLinux')

describe('which turns can run Linux commands', () => {
  it('is the sidebar (and the Space Chat’s @Assistant), the loopback MCP, and a phone that shows its prompt', () => {
    expect(linuxTurn({ stage: 'sidebar' })).toBe(true)
    expect(linuxTurn({ stage: 'outside' })).toBe(true)
    expect(linuxTurn({ stage: 'phone', linuxPrompt: true })).toBe(true)
  })

  it('is never a page’s turn, a Job, the drive terminal’s, or an older phone', () => {
    expect(linuxTurn({ stage: 'page', linuxPrompt: true })).toBe(false)
    expect(linuxTurn({ stage: 'job' })).toBe(false)
    expect(linuxTurn({ stage: 'sidebar', terminal: true })).toBe(false)
    expect(linuxTurn({ stage: 'phone' })).toBe(false)
    expect(linuxTurn({ stage: 'phone', linuxPrompt: 'yes' })).toBe(false)
  })

  it('is in the catalog of a personal turn while the machine is on', () => {
    expect(has(buildCatalog({ personal: true, tab: true, linux: true }))).toBe(true)
    // the loopback MCP's other programs: personal, no tab
    expect(has(buildCatalog({ personal: true, linux: true }))).toBe(true)
    // the phone's AI panel, over the Bridge
    expect(has(buildCatalog({ personal: true, tab: true, remote: true, linux: true }))).toBe(true)
  })

  it('is never in a page’s or a Job’s catalog, or with the machine off', () => {
    expect(has(buildCatalog({ personal: false, linux: true }))).toBe(false)
    expect(has(buildCatalog({ personal: true, remote: true, job: { extra: ['runLinux'] }, linux: true }))).toBe(false)
    expect(has(buildCatalog({ personal: true, job: { extra: ['runLinux'] }, linux: true }))).toBe(false)
    expect(has(buildCatalog({ personal: true, tab: true }))).toBe(false)
  })

  it('counts as reading private data', () => {
    expect(readsPrivate('runLinux')).toBe(true)
  })

  it('names the command in the sidebar’s steps', () => {
    expect(toolSummary('runLinux', { command: 'python3 -V' })).toBe('Running “python3 -V” in Linux')
    expect(toolSummary('mcp__nomad__runLinux', {})).toBe('Running a Linux command')
  })
})

describe('runLinux arguments', () => {
  it('needs a command, and keeps drive, folder and write together', () => {
    expect(() => linuxRunArgs({})).toThrow(/command/)
    expect(() => linuxRunArgs({ command: '  ' })).toThrow(/command/)
    expect(() => linuxRunArgs({ command: 'ls', folder: 'posts' })).toThrow(/drive/)
    expect(() => linuxRunArgs({ command: 'ls', write: true })).toThrow(/drive/)
    expect(() => linuxRunArgs({ command: 'a\0b' })).toThrow()
    expect(linuxRunArgs({ command: ' ls -la ', drive: 'blog', folder: '/posts/', write: true })).toEqual({
      command: 'ls -la',
      drive: 'blog',
      folder: 'posts',
      write: true,
      timeoutMs: 120_000,
    })
  })

  it('is read-only unless write is exactly true', () => {
    expect(linuxRunArgs({ command: 'ls', drive: 'blog', write: 'yes' }).write).toBe(false)
  })

  it('keeps the time limit between 1 s and 10 minutes', () => {
    expect(linuxRunArgs({ command: 'ls', timeoutSeconds: 5 }).timeoutMs).toBe(5000)
    expect(linuxRunArgs({ command: 'ls', timeoutSeconds: 9999 }).timeoutMs).toBe(600_000)
    expect(linuxRunArgs({ command: 'ls', timeoutSeconds: -3 }).timeoutMs).toBe(120_000)
    expect(linuxRunArgs({ command: 'ls', timeoutSeconds: 0.2 }).timeoutMs).toBe(1000)
  })

  it('never lets a folder climb out of its drive', () => {
    expect(cleanFolder('a/./b//c/')).toBe('a/b/c')
    expect(() => cleanFolder('../other')).toThrow(/\.\./)
    expect(() => cleanFolder('a/../../b')).toThrow(/\.\./)
  })

  it('mounts the folder the machine works in', () => {
    expect(mountUrl(`hyper://${KEY}/`, '')).toBe(`hyper://${KEY}/`)
    const url = mountUrl(`hyper://${KEY}`, 'posts/my day')
    expect(url).toBe(`hyper://${KEY}/posts/my%20day/`)
    expect(driveMount(url).cwd).toBe('/drives/ab12cd34/posts/my day')
  })
})

describe('when a command asks', () => {
  it('asks every time unless the user allowed the rest of the chat', () => {
    expect(runsWithoutAsking({ chatAllowed: false })).toBe(false)
    expect(runsWithoutAsking({ chatAllowed: true })).toBe(true)
    expect(runsWithoutAsking({ chatAllowed: true, net: true })).toBe(true)
    expect(runsWithoutAsking({ chatAllowed: true, holdsPrivate: true })).toBe(true)
  })

  it('always asks when the machine has internet and the chat read private data', () => {
    expect(runsWithoutAsking({ chatAllowed: true, net: true, holdsPrivate: true })).toBe(false)
    expect(runsWithoutAsking({ commandsAllowed: true, net: true, holdsPrivate: true })).toBe(false)
    expect(offersChatGrant({ chat: 'w1:c1', net: true, holdsPrivate: true })).toBe(false)
  })

  it('offers the chat-long yes only in a chat', () => {
    expect(offersChatGrant({ chat: null })).toBe(false)
    expect(offersChatGrant({ chat: 'w1:c1' })).toBe(true)
  })

  it('keeps chat grants in memory, the newest ones', () => {
    const grants = createChatGrants(2)
    grants.allow('a')
    grants.allow('b')
    grants.allow('a')
    grants.allow('c')
    expect(grants.has('a')).toBe(true)
    expect(grants.has('b')).toBe(false)
    expect(grants.has('c')).toBe(true)
    grants.allow(null)
    expect(grants.has(null)).toBe(false)
  })

  it('runs commands like ones the user allowed, in the same drive access', () => {
    expect(runsWithoutAsking({ commandsAllowed: true })).toBe(true)
    const grants = createChatGrants()
    const here = linuxGrantScope({ drive: 'hyper://a/', write: false })
    grants.allowCommands('c1', here, ['git status', 'npm test'])
    expect(grants.covers('c1', here, ['git status'])).toBe(true)
    expect(grants.covers('c1', here, ['npm test', 'git status'])).toBe(true)
    expect(grants.covers('c1', here, ['git push'])).toBe(false)
    expect(grants.covers('c1', here, ['git status', 'rm'])).toBe(false)
    expect(grants.covers('c1', here, null)).toBe(false)
    // Not with write access, another drive, none, or another chat.
    expect(grants.covers('c1', linuxGrantScope({ drive: 'hyper://a/', write: true }), ['git status'])).toBe(false)
    // A yes for writes staged in the Draft isn't one for live writes.
    expect(linuxGrantScope({ drive: 'hyper://a/', write: true, draft: true })).not.toBe(linuxGrantScope({ drive: 'hyper://a/', write: true }))
    expect(grants.covers('c1', linuxGrantScope({ drive: 'hyper://b/' }), ['git status'])).toBe(false)
    expect(grants.covers('c1', linuxGrantScope({}), ['git status'])).toBe(false)
    expect(grants.covers('c2', here, ['git status'])).toBe(false)
    // Allowing commands is not allowing all of them.
    expect(grants.has('c1')).toBe(false)
  })

  it('reads the prompt’s answer as what to keep', () => {
    expect(linuxGrantOf(true, ['ls'])).toBe(null)
    expect(linuxGrantOf(false, ['ls'])).toBe(null)
    expect(linuxGrantOf('similar', ['ls'])).toBe('commands')
    expect(linuxGrantOf('wider', ['ls'])).toBe('all')
    // A line with no prefixes offered only all, as `similar`.
    expect(linuxGrantOf('similar', null)).toBe('all')
    expect(linuxGrantOf('wider', null)).toBe(null)
  })
})

describe('the prompt', () => {
  const text = (permId, permOpts) => {
    const html = (strings, ...values) => strings.reduce((s, str, i) => s + str + (i < values.length ? flat(values[i]) : ''), '')
    const flat = (v) => (Array.isArray(v) ? v.map(flat).join('') : v == null || v === false ? '' : String(v))
    return renderPermDesc({ html, bg: null, url: '', permId, permParam: '1', permOpts }).replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()
  }

  it('is a dangerous one-time ask, numbered per command', () => {
    expect(getPermId('aiLinuxRun:3')).toBe('aiLinuxRun')
    expect(PERMS.aiLinuxRun).toMatchObject({ persist: false, idempotent: false, dangerous: true, promptTrusted: true })
  })

  it('shows the line, the drive and whether it can change files', () => {
    const opts = linuxPromptOpts({ command: 'rm -rf build', drive: 'My blog', write: true, chat: 'w1:c1' })
    const shown = { command: 'rm -rf build', commandLength: 12, drive: 'My blog', write: true, net: false, privateData: false }
    expect(opts).toEqual({
      ...shown,
      request: { kind: 'linux', ...shown },
      similar: 'Allow commands that start with `rm` in My blog for the rest of this chat',
      wider: CHAT_GRANT_LABEL,
    })
    expect(text('aiLinuxRun', opts)).toBe(
      'Run this in your Linux machine, in My blog, where it can change files: rm -rf build'
    )
    expect(text('aiLinuxRun', linuxPromptOpts({ command: 'ls', drive: 'My blog' }))).toMatch(/My blog \(read-only\): ls$/)
  })

  it('warns when the command could send private data out', () => {
    const opts = linuxPromptOpts({ command: 'curl x', net: true, holdsPrivate: true, chat: 'w1:c1' })
    expect(opts.privateData).toBe(true)
    expect(opts.similar).toBeUndefined()
    expect(opts.wider).toBeUndefined()
    expect(text('aiLinuxRun', opts)).toMatch(/could send some of it anywhere/)
    expect(text('aiLinuxRun', linuxPromptOpts({ command: 'ls', net: true }))).toMatch(/can reach the internet\.$/)
  })

  it('offers commands like this one, then all of them', () => {
    expect(linuxPromptOpts({ command: 'git status && npm test', chat: 'c' })).toMatchObject({
      similar: 'Allow commands that start with `git status` or `npm test` for the rest of this chat',
      wider: 'Allow all Linux commands for the rest of this chat',
    })
    expect(similarCommandsLabel(['a', 'b', 'c'])).toBe('Allow commands that start with `a`, `b` or `c` for the rest of this chat')
    // A line that can't be matched offers only all, as the one box an older phone shows.
    const opts = linuxPromptOpts({ command: 'echo $(id) > out.txt', chat: 'c' })
    expect(opts.similar).toBe(CHAT_GRANT_LABEL)
    expect(opts.wider).toBeUndefined()
    // Nothing outside a chat.
    expect(linuxPromptOpts({ command: 'ls' }).similar).toBeUndefined()
  })

  it('shows a long command cut', () => {
    const opts = linuxPromptOpts({ command: 'x'.repeat(3000) })
    expect(opts.command.length).toBe(2000)
    expect(opts.commandLength).toBe(3000)
    expect(text('aiLinuxRun', opts)).toMatch(/x…$/)
  })
})

describe('the phone’s prompt', () => {
  it('shows the command and where it runs', () => {
    const { request } = linuxPromptOpts({ command: 'ls -la', drive: 'My blog' })
    const p = aiPromptText('aiLinuxRun:4', null, request)
    expect(p.title).toBe('Allow AI to run a Linux command?')
    expect(p.icon).toBe('terminal')
    expect(p.message).toMatch(/Linux machine\. It works in the drive My blog, read-only\.$/)
    expect(p.request).toEqual([{ text: 'ls -la' }])
  })

  it('warns when the command could send private data out', () => {
    const { request } = linuxPromptOpts({ command: 'curl -d @notes.txt x', net: true, holdsPrivate: true })
    const p = aiPromptText('aiLinuxRun:5', null, request)
    expect(p.request[1].warn).toBe(true)
    expect(p.request[1].text).toMatch(/send some of it anywhere/)
  })

  it('never shows a Linux prompt without its command as an allow-by-default', () => {
    const p = aiPromptText('aiLinuxRun:6', null, null)
    expect(p.request).toEqual([{ text: 'The command wasn’t sent. Deny unless you know what it is.', warn: true }])
  })
})

describe('what the model reads', () => {
  it('gives the exit code, where it ran and the output', () => {
    const out = linuxResultText({
      output: 'hello\n',
      result: { exitCode: 0, signal: null },
      timeoutMs: 120_000,
      mounted: { where: '/drives/ab12cd34', writable: false, url: `hyper://${KEY}/` },
    })
    expect(out).toBe(`Exit code 0.\nRan in /drives/ab12cd34, the drive hyper://${KEY}/, read-only.\nOutput:\nhello\n`)
  })

  it('says what a run staged in a drive\'s Draft', () => {
    const at = { where: '/drives/ab12cd34', url: `hyper://${KEY}/` }
    const staged = linuxResultText({
      output: '',
      result: { exitCode: 0, signal: null },
      timeoutMs: 120_000,
      mounted: { ...at, writable: true, draft: true, staged: ['/gear.png', '/gear.glb'] },
    })
    expect(staged).toMatch(/staged in the drive's Draft, not live/)
    expect(staged).toMatch(/Staged: \/gear\.png, \/gear\.glb\./)
    expect(staged).not.toMatch(/are live/)
    const none = linuxResultText({ output: '', result: { exitCode: 0, signal: null }, timeoutMs: 1000, mounted: { ...at, writable: true, draft: true, staged: [] } })
    expect(none).toMatch(/It changed no files there\./)
    const read = linuxResultText({ output: '', result: { exitCode: 0, signal: null }, timeoutMs: 1000, mounted: { ...at, writable: false, draft: true } })
    expect(read).toMatch(/read-only\. It saw the drive's Draft/)
  })

  it('says when it stopped, and when there was nothing', () => {
    expect(linuxResultText({ output: '', result: { exitCode: null, signal: null, timedOut: true }, timeoutMs: 5000 })).toBe(
      'Stopped after 5 s (the time limit).\nNo output.'
    )
    expect(linuxResultText({ output: '', result: { exitCode: null, signal: 9, truncated: true }, timeoutMs: 5000 })).toMatch(
      /^Ended by signal 9\.\nThe output passed 1 MB/
    )
  })

  it('cuts long output in the middle', () => {
    const long = 'a'.repeat(10_000) + 'b'.repeat(30_000)
    const cut = modelOutput(long)
    expect(cut.length).toBeLessThan(MODEL_OUTPUT_MAX + 100)
    expect(cut.startsWith('aaaa')).toBe(true)
    expect(cut.endsWith('bbbb')).toBe(true)
    expect(cut).toMatch(/\[20000 characters cut\]/)
  })

  it('keeps the start and the end of a run’s output as it arrives', () => {
    const buf = createOutputBuffer(5, 5)
    for (const part of ['abc', 'defg', 'hij', 'klmno', 'pq']) buf.add(part)
    expect(buf.text()).toBe('abcde\n… [7 characters cut] …\nmnopq')
    const small = createOutputBuffer(5, 5)
    small.add('ab')
    small.add('cdefg')
    expect(small.text()).toBe('abcdefg')
  })

  it('tells a turn where the user turns the machine on while it is off', () => {
    expect(LINUX_OFF_PROMPT).toMatch(/Settings → Experimental → Linux machine/)
    expect(LINUX_OFF_PROMPT).toMatch(/no runLinux tool/)
  })

  it('tells the turn whether the machine has internet', () => {
    expect(linuxPromptText(true)).toMatch(/apk add/)
    expect(linuxPromptText(false)).toMatch(/no internet/)
  })
})
