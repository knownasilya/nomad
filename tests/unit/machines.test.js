// The experimental Linux machine (app/bg/machines, ADR-0050): where a drive goes in it, which paths
// and addresses it may reach, how a drive's files answer its file calls, and the terminal's side of
// `linux` (the whole line goes to the shell; the AI always waits for a yes).

import { describe, it, expect } from 'vitest'
import { gzipSync, gunzipSync } from 'node:zlib'
import {
  RUNTIME, DISTRO, driveMount, drivePath, hiddenInRoot, isPrivateAddress, netVerdict, cleanCommand, plainText, stateText, untar,
} from '../../app/bg/machines/rules'
import { createDriveOps, errnoOf } from '../../app/bg/machines/drive-fs'
import * as line from '../../app/userland/webterm/js/lib/line.js'
import { classifyAiLine } from '../../app/userland/webterm/js/lib/ai-run.js'
import { endLine } from '../../app/userland/webterm/js/lib/linux-run.js'

const KEY = 'ab12cd34'.repeat(8)

describe('where a drive goes in the machine', () => {
  it('mounts a drive under /drives by the start of its key, and keeps the folder', () => {
    expect(driveMount(`hyper://${KEY}/`)).toEqual({ key: KEY, mount: '/drives/ab12cd34', cwd: '/drives/ab12cd34' })
    expect(driveMount(`hyper://${KEY}/posts/my%20day/`).cwd).toBe('/drives/ab12cd34/posts/my day')
    expect(driveMount(`hyper://${KEY}/a/../../etc`).cwd).toBe('/drives/ab12cd34/etc')
  })

  it('never takes the private drive, a capability, a name or a web page', () => {
    for (const url of ['hyper://private/', `hyper://${'a'.repeat(32)}.cap/`, 'hyper://blog/', 'https://example.com/', 'nomad://webterm/', '', null]) {
      expect(driveMount(url)).toHaveProperty('error')
    }
  })

  it('keeps Nomad’s own records out of the machine', () => {
    expect(drivePath('/')).toBe('/')
    expect(drivePath('/a//b/')).toBe('/a/b')
    expect(drivePath('/.data/walled.garden/x.json')).toBe('/.data/walled.garden/x.json')
    for (const p of ['/.data/nomad/invites/x.json', '/.data/nomad', '/a/../b', 'a/b', '/a\0b', '']) expect(drivePath(p)).toBeNull()
    expect(hiddenInRoot('.data')).toBe(true)
    expect(hiddenInRoot('data')).toBe(false)
  })
})

describe('the network', () => {
  it('refuses this computer, home networks and reserved ranges', () => {
    for (const ip of ['127.0.0.1', '10.0.2.2', '192.168.1.10', '172.16.0.1', '172.31.255.255', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255', '198.18.0.1', '192.0.2.2', '::1', 'localhost', '', '999.1.1.1']) {
      expect(isPrivateAddress(ip), ip).toBe(true)
    }
    for (const ip of ['1.1.1.1', '93.184.216.34', '172.32.0.1', '100.63.0.1', '192.169.0.1']) expect(isPrivateAddress(ip), ip).toBe(false)
  })

  it('allows TCP to public addresses and a few UDP ports', () => {
    expect(netVerdict({ transport: 'tcp', host: '93.184.216.34', port: 443 })).toBe(true)
    expect(netVerdict({ transport: 'tcp', host: '192.168.1.1', port: 80 })).toBe(false)
    expect(netVerdict({ transport: 'udp', host: '1.1.1.1', port: 53 })).toBe(true)
    expect(netVerdict({ transport: 'udp', host: '1.1.1.1', port: 6881 })).toBe(false)
    expect(netVerdict({ transport: 'icmp', host: '1.1.1.1', port: 0 })).toBe(false)
  })
})

describe('commands and their output', () => {
  it('needs a command', () => {
    expect(cleanCommand('  ls -la ')).toBe('ls -la')
    expect(() => cleanCommand('')).toThrow(/Type a command/)
    expect(() => cleanCommand('a\0b')).toThrow()
    expect(() => cleanCommand('x'.repeat(20_001))).toThrow(/too long/)
  })

  it('draws colors and progress bars as plain text', () => {
    expect(plainText('\x1b[1;32mok\x1b[0m done')).toBe('ok done')
    expect(plainText('10%\r50%\r100%\n')).toBe('100%\n')
    expect(plainText('a\r\nb')).toBe('a\nb')
    expect(plainText('\x1b]0;title\x07x\x07')).toBe('x')
  })

  it('says how a run ended', () => {
    expect(endLine({ exitCode: 0, signal: null })).toBeNull()
    expect(endLine({ exitCode: 3, signal: null })).toBe('Exit code 3')
    expect(endLine({ exitCode: null, signal: 15 })).toBe('Ended by signal 15')
    expect(endLine({ killed: true, signal: 9 })).toBe('Stopped')
    expect(endLine({ timedOut: true, killed: true })).toMatch(/10 minutes/)
    expect(endLine({ exitCode: 0, truncated: true })).toMatch(/left out/)
  })

  it('names each state', () => {
    expect(stateText('downloading', { loaded: 5, total: 20 })).toBe('Downloading (25%)')
    for (const s of ['off', 'missing', 'stopped', 'starting', 'running', 'error']) expect(stateText(s)).toBeTruthy()
  })
})

describe('the runtime download', () => {
  it('pins one release by hash', () => {
    expect(RUNTIME.tarball).toContain(RUNTIME.version)
    expect(RUNTIME.integrity).toMatch(/^sha512-[A-Za-z0-9+/]{86}==$/)
    expect(DISTRO.url).toContain(RUNTIME.version)
    expect(DISTRO.sha256).toMatch(/^[0-9a-f]{64}$/)
  })

  it('keeps only the files a boot needs', () => {
    for (const f of ['package/dist/node.mjs', 'package/dist/unkernel.wasm', 'package/dist/_chunks/core.mjs', 'package/LICENSE', 'package/THIRD-PARTY.md', 'package/package.json']) {
      expect(RUNTIME.files.test(f), f).toBe(true)
    }
    for (const f of ['package/dist/cli.mjs', 'package/dist/virgl.wasm', 'package/dist/web.mjs', 'package/../x', 'dist/node.mjs', 'package/dist/_chunks/../../x.mjs']) {
      expect(RUNTIME.files.test(f), f).toBe(false)
    }
  })

  // One 512-byte tar header, then the body padded to 512.
  function entry (name, body, { type = '0', prefix = '' } = {}) {
    const h = Buffer.alloc(512)
    h.write(name, 0, 100)
    h.write(body.length.toString(8).padStart(11, '0') + '\0', 124)
    h.write(type, 156)
    h.write('ustar\0', 257)
    h.write(prefix, 345, 155)
    const pad = Buffer.alloc((512 - (body.length % 512)) % 512)
    return Buffer.concat([h, body, pad])
  }

  it('reads a tar with prefixes, pax long names and folders', () => {
    const long = 'package/' + 'd/'.repeat(80) + 'file.txt'
    const pax = Buffer.from(`${long.length + 9} path=${long}\n`.replace(/^\d+/, (n) => String(Number(n) + String(Number(n)).length)))
    const tar = Buffer.concat([
      entry('package/', Buffer.alloc(0), { type: '5' }),
      entry('a.txt', Buffer.from('hello'), { prefix: 'package/dist' }),
      entry('PaxHeader', pax, { type: 'x' }),
      entry('short', Buffer.from('x'.repeat(600))),
      Buffer.alloc(1024),
    ])
    const files = untar(gunzipSync(gzipSync(tar)))
    expect(files.map((f) => f.name)).toEqual(['package/dist/a.txt', long])
    expect(Buffer.from(files[0].data).toString()).toBe('hello')
    expect(files[1].data.length).toBe(600)
    expect(() => untar(tar.subarray(0, 1026))).toThrow(/cut short/)
  })
})

describe('a drive’s files for the machine', () => {
  // A drive as nomad.fs shows it to the main process: stat is null for a missing path.
  function fakeDrive (initial) {
    const files = new Map(Object.entries(initial))
    const pathOf = (url) => decodeURIComponent(new URL(url).pathname)
    const isDirPath = (p) => [...files.keys()].some((k) => k.startsWith(p.replace(/\/$/, '') + '/'))
    const log = []
    const api = {
      async stat (url) {
        const p = pathOf(url)
        if (files.has(p)) return { mode: 32768, size: files.get(p).length, mtime: 5, ctime: 4 }
        return isDirPath(p) ? { mode: 16384, size: 0, mtime: 0, ctime: 0 } : null
      },
      async readdir (url) {
        const pre = pathOf(url).replace(/\/$/, '') + '/'
        const out = new Map()
        for (const k of files.keys()) {
          if (!k.startsWith(pre)) continue
          const rest = k.slice(pre.length)
          const name = rest.split('/')[0]
          out.set(name, rest.includes('/') ? { mode: 16384 } : { mode: 32768 })
        }
        return [...out].map(([name, stat]) => ({ name, stat }))
      },
      async readFile (url) { return files.get(pathOf(url)) ?? null },
      async writeFile (url, data) { log.push(['write', pathOf(url)]); files.set(pathOf(url), Buffer.from(data)) },
      async unlink (url) { log.push(['unlink', pathOf(url)]); files.delete(pathOf(url)) },
      async rmdir () {},
      async rename (a, b) { log.push(['rename', pathOf(a), pathOf(b)]); files.set(pathOf(b), files.get(pathOf(a))); files.delete(pathOf(a)) },
    }
    return { api, files, log }
  }
  const seed = () => fakeDrive({ '/index.md': Buffer.from('# hi'), '/posts/a b.md': Buffer.from('post'), '/.data/nomad/writers/w.json': Buffer.from('{}') })
  const value = async (p) => { const r = await p; if (!r.ok) throw Object.assign(new Error(r.message), { code: r.code }); return r.value }

  it('stats and lists, with the root always a folder', async () => {
    const { api } = seed()
    const call = createDriveOps(api, KEY)
    expect(await value(call('stat', ['/']))).toMatchObject({ dir: true })
    expect(await value(call('stat', ['/index.md']))).toEqual({ dir: false, size: 4, mtime: 5, ctime: 4 })
    expect(await value(call('stat', ['/posts']))).toMatchObject({ dir: true, size: 0 })
    expect((await value(call('readdir', ['/']))).sort((a, b) => a.name.localeCompare(b.name))).toEqual([
      { name: '.data', dir: true }, { name: 'index.md', dir: false }, { name: 'posts', dir: true },
    ])
    expect(Buffer.from(await value(call('read', ['/posts/a b.md']))).toString()).toBe('post')
  })

  it('answers with the errno a program expects', async () => {
    const { api } = seed()
    const call = createDriveOps(api, KEY)
    expect(await call('stat', ['/nope'])).toMatchObject({ ok: false, code: 'ENOENT' })
    expect(await call('read', ['/posts'])).toMatchObject({ ok: false, code: 'EISDIR' })
    expect(await call('readdir', ['/index.md'])).toMatchObject({ ok: false, code: 'ENOTDIR' })
    expect(await call('create', ['/index.md'])).toMatchObject({ ok: false, code: 'EEXIST' })
    expect(await call('remove', ['/posts', true])).toMatchObject({ ok: false, code: 'ENOTEMPTY' })
    expect(await call('remove', ['/posts', false])).toMatchObject({ ok: false, code: 'EISDIR' })
    expect(await call('stat', ['/.data/nomad/writers/w.json'])).toMatchObject({ ok: false, code: 'ENOENT' })
    expect(await call('chmod', ['/index.md'])).toMatchObject({ ok: false, code: 'ENOSYS' })
    expect(await call('constructor', [])).toMatchObject({ ok: false, code: 'ENOSYS' })
  })

  it('remembers an empty folder until a file lands in it', async () => {
    const { api, files } = seed()
    const call = createDriveOps(api, KEY)
    await value(call('mkdir', ['/out']))
    await value(call('mkdir', ['/out/deep']))
    expect(await value(call('stat', ['/out/deep']))).toMatchObject({ dir: true })
    expect(await value(call('readdir', ['/out']))).toEqual([{ name: 'deep', dir: true }])
    expect((await value(call('readdir', ['/']))).map((e) => e.name)).toContain('out')
    await value(call('create', ['/out/deep/x.txt']))
    await value(call('write', ['/out/deep/x.txt', new Uint8Array([104, 105])]))
    expect(files.get('/out/deep/x.txt').toString()).toBe('hi')
    await value(call('rename', ['/out/deep/x.txt', '/out/y.txt']))
    await value(call('remove', ['/out/y.txt', false]))
    expect(await call('stat', ['/out'])).toMatchObject({ ok: false, code: 'ENOENT' })
  })

  it('changes nothing when the mount is read-only', async () => {
    const { api, log } = seed()
    const call = createDriveOps(api, KEY, { readOnly: true })
    for (const [op, args] of [['write', ['/index.md', new Uint8Array(1)]], ['create', ['/n.txt']], ['mkdir', ['/d']], ['remove', ['/index.md', false]], ['rename', ['/index.md', '/b.md']]]) {
      expect(await call(op, args), op).toMatchObject({ ok: false, code: 'EROFS' })
    }
    expect(log).toEqual([])
    expect(Buffer.from(await value(call('read', ['/index.md']))).toString()).toBe('# hi')
  })

  it('reads and stages in the drive\'s Draft, and hears each change once with its bytes before', async () => {
    const { api, files, log } = seed()
    const opts = []
    const track = (name) => async (...a) => { opts.push([name, a[a.length - 1]]); return api[name](...a) }
    const draftApi = { ...api, stat: track('stat'), readdir: track('readdir'), readFile: track('readFile'), writeFile: track('writeFile'), unlink: track('unlink'), rename: track('rename') }
    const changes = []
    const call = createDriveOps(draftApi, KEY, { draft: true, onChange: (p, prior) => changes.push([p, prior && Buffer.from(prior).toString()]) })
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0])
    await value(call('create', ['/gear.png']))
    await value(call('write', ['/gear.png', png]))
    await value(call('write', ['/index.md', new Uint8Array([104, 105])]))
    await value(call('rename', ['/posts', '/archive']))
    await value(call('remove', ['/index.md', false]))
    expect(Array.from(files.get('/gear.png'))).toEqual(Array.from(png))
    expect(files.get('/archive/a b.md').toString()).toBe('post')
    // Every call went to the Draft.
    for (const [name, o] of opts) expect(o, name).toMatchObject({ draft: true })
    expect(log.filter(([op]) => op === 'rename')).toEqual([['rename', '/posts/a b.md', '/archive/a b.md']])
    // Each path once, with what was there before its first change.
    expect(changes).toEqual([
      ['/gear.png', null],
      ['/index.md', '# hi'],
      ['/posts/a b.md', 'post'],
      ['/archive/a b.md', null],
    ])
  })

  it('keeps reading the published drive when the mount isn\'t a Draft', async () => {
    const { api } = seed()
    const seen = []
    const call = createDriveOps({ ...api, readFile: async (u, o) => { seen.push(o); return api.readFile(u) } }, KEY)
    await value(call('read', ['/index.md']))
    expect(seen).toEqual([{ encoding: 'binary', draft: false }])
  })

  it('maps nomad.fs errors to errnos', () => {
    expect(errnoOf({ code: 'ENOSPC' })).toBe('ENOSPC')
    expect(errnoOf(new Error('File not found'))).toBe('ENOENT')
    expect(errnoOf(new Error('This drive is read-only'))).toBe('EACCES')
    expect(errnoOf(new Error('boom'))).toBe('EIO')
  })
})

describe('linux in the drive terminal', () => {
  it('hands the whole line to the shell', () => {
    expect(line.takesWholeLine('linux ls')).toBe(true)
    expect(line.takesWholeLine('  linux')).toBe(true)
    expect(line.takesWholeLine('linuxx ls')).toBe(false)
    expect(line.takesWholeLine('ls; linux ls')).toBe(false)
    expect(line.splitCommands('linux a && b; c > d.txt')).toEqual([{ line: 'linux a && b; c > d.txt', and: false }])
    expect(line.splitRedirect('linux sort a > b')).toEqual({ line: 'linux sort a > b', redirect: null })
    // The terminal's own commands still split.
    expect(line.splitCommands('ls; pwd').length).toBe(2)
    expect(line.splitRedirect('ls > files.txt').redirect).toEqual({ path: 'files.txt', append: false })
  })

  it('always waits for the user’s yes when the AI runs it', () => {
    const on = { known: () => true }
    expect(classifyAiLine('linux ls', on)).toEqual({ kind: 'change' })
    expect(classifyAiLine('linux cat a | wc -l; rm -rf out', on)).toEqual({ kind: 'change' })
    expect(classifyAiLine('linux ls', { known: (n) => n !== 'linux' })).toMatchObject({ kind: 'refuse' })
  })
})
