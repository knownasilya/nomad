// `docker` and `docker compose` in the Linux machine (ADR-0050 amendment 6): what a docker line asks
// unoci for, which folder is copied out of the machine and where it goes, how paths and output are
// translated, which published ports the machine may reach, and the tar copy's safety.

import { describe, it, expect } from 'vitest'
import {
  HOST_ADDRESS, HOST_NAME, COMPOSE_FILES, dockerPlan, composeSub, workDir, guestPath, copyableRoot, inWork,
  mapVolumeArgs, guestEnv, hostEnv, publishedPorts, portList, cacheDirFor, SOCKET_ROOM, findProjectLine, tarEntries, tarPath,
  syncPlan, guestOutput,
} from '../../app/bg/machines/docker-rules'

describe('what a docker line asks for', () => {
  it('copies the Compose project for compose commands, and passes the guest’s stdin to exec and run', () => {
    expect(dockerPlan('docker', ['compose', 'up', '-d'])).toEqual({ args: ['compose', 'up', '-d'], files: 'project', stdin: false })
    expect(dockerPlan('docker', ['compose', 'exec', 'db', 'psql']).stdin).toBe(true)
    expect(dockerPlan('docker', ['compose', '-p', 'shop', 'run', 'web', 'sh']).stdin).toBe(true)
    // An explicit -f names files from the guest's folder.
    expect(dockerPlan('docker', ['compose', '-f', 'dev.yml', 'up']).files).toBe('cwd')
    expect(dockerPlan('docker', ['compose', '--file=dev.yml', 'ps']).files).toBe('cwd')
  })

  it('takes docker-compose as docker compose', () => {
    expect(dockerPlan('docker-compose', ['up', '-d']).args).toEqual(['compose', 'up', '-d'])
  })

  it('copies the folder for run and cp, and nothing for the rest', () => {
    expect(dockerPlan('docker', ['run', '--rm', '-v', './site:/s', 'nginx']).files).toBe('cwd')
    expect(dockerPlan('docker', ['run', '-it', 'alpine', 'sh']).stdin).toBe(true)
    expect(dockerPlan('docker', ['run', '--rm', 'alpine', 'echo']).stdin).toBe(false)
    expect(dockerPlan('docker', ['cp', 'web:/etc/hosts', '.']).files).toBe('cwd')
    expect(dockerPlan('docker', ['exec', '-i', 'web', 'cat'])).toEqual({ args: ['exec', '-i', 'web', 'cat'], files: 'none', stdin: true })
    for (const cmd of ['ps', 'images', 'pull', 'logs', 'stop', 'rm', 'volume', 'inspect']) {
      expect(dockerPlan('docker', [cmd, 'x']).files).toBe('none')
    }
  })

  it('answers version itself and says what isn’t here instead of a usage dump', () => {
    expect(dockerPlan('docker', ['version'], '0.1.1').answer).toEqual({ text: expect.stringMatching(/^unoci 0\.1\.1 .*Linux machine\n$/), code: 0 })
    expect(dockerPlan('docker', ['--version']).answer.code).toBe(0)
    expect(dockerPlan('docker', ['compose', 'version']).answer.code).toBe(0)
    expect(dockerPlan('docker', ['build', '.']).answer).toEqual({ text: expect.stringMatching(/doesn’t build them/), code: 1 })
    expect(dockerPlan('docker', ['login']).answer.code).toBe(1)
    expect(dockerPlan('docker', ['frobnicate']).answer.text).toMatch(/docker help/)
    expect(dockerPlan('docker', [])).toEqual({ args: ['--help'], files: 'none', stdin: false })
  })

  it('finds the compose subcommand past options that take a value', () => {
    expect(composeSub(['-f', 'a.yml', '--profile', 'dev', 'up', '-d'])).toBe('up')
    expect(composeSub(['--project-name', 'x', 'exec', 'web'])).toBe('exec')
    expect(composeSub(['-d'])).toBe('')
  })
})

describe('the copy of a guest folder', () => {
  it('keeps one folder per guest path, named like it, so the project keeps Docker’s name', () => {
    const a = workDir('/c/docker', '/drives/ab12cd34/shop')
    expect(a).toMatch(/^\/c\/docker\/work\/[0-9a-f]{12}\/shop$/)
    expect(workDir('/c/docker/', '/drives/ab12cd34/shop/')).toBe(a)
    expect(workDir('/c/docker', '/home/user/shop')).not.toBe(a)
    expect(workDir('/c/docker', '/home/user/my app')).toMatch(/\/my_app$/)
  })

  it('normalizes guest paths', () => {
    expect(guestPath('/a/./b/../c/')).toBe('/a/c')
    expect(guestPath('')).toBe('/')
    expect(guestPath('/../..')).toBe('/')
  })

  it('won’t copy the whole machine or a system folder', () => {
    for (const p of ['/', '/usr', '/etc', '/drives', '/tmp']) expect(copyableRoot(p)).toMatch(/project’s folder/)
    for (const p of ['/drives/ab12cd34', '/home/user/app', '/root/app', '/tmp/x']) expect(copyableRoot(p)).toBeNull()
  })

  it('maps a guest folder inside the project into the copy', () => {
    expect(inWork('/drives/ab', '/w/ab', '/drives/ab')).toBe('/w/ab')
    expect(inWork('/drives/ab', '/w/ab', '/drives/ab/api/src')).toBe('/w/ab/api/src')
    expect(inWork('/drives/ab', '/w/ab', '/drives/abc')).toBeNull()
    expect(inWork('/drives/ab', '/w/ab', '/etc')).toBeNull()
  })

  it('points an absolute bind mount inside the project at its copy, and leaves the rest', () => {
    expect(mapVolumeArgs(['run', '-v', '/drives/ab/site:/s:ro', 'nginx'], '/drives/ab', '/w/ab'))
      .toEqual(['run', '-v', '/w/ab/site:/s:ro', 'nginx'])
    expect(mapVolumeArgs(['run', '--volume=/drives/ab:/app', 'node'], '/drives/ab', '/w/ab')).toEqual(['run', '--volume=/w/ab:/app', 'node'])
    expect(mapVolumeArgs(['run', '-v', './site:/s', '-v', 'data:/d', '-v', '/etc:/e', 'x'], '/drives/ab', '/w/ab'))
      .toEqual(['run', '-v', './site:/s', '-v', 'data:/d', '-v', '/etc:/e', 'x'])
  })

  it('finds the project upwards with the guest’s own shell, quoting the folder', () => {
    const line = findProjectLine("/drives/ab/it's here/../x")
    expect(line).toContain(`d='/drives/ab/x'`)
    for (const f of COMPOSE_FILES) expect(line).toContain(f)
    expect(findProjectLine("/a/it's")).toContain(`'/a/it'\\''s'`)
  })
})

describe('environments', () => {
  it('passes the guest’s variables for ${VAR}, never its shell’s own or ones that change how unoci runs', () => {
    expect(guestEnv({ POSTGRES_PASSWORD: 'pw', TAG: '1.2', PATH: '/usr/bin', HOME: '/home/user', PWD: '/x', NODE_OPTIONS: '--x', UNOCI_CACHE_DIR: '/x', ELECTRON_RUN_AS_NODE: '1', LD_PRELOAD: 'x', 'bad-name': 'x' }))
      .toEqual({ POSTGRES_PASSWORD: 'pw', TAG: '1.2' })
  })

  it('keeps this computer’s proxy so image downloads work where Nomad’s do', () => {
    expect(hostEnv({ HTTPS_PROXY: 'http://p:3128', NO_PROXY: 'localhost', SECRET: 'x', NODE_EXTRA_CA_CERTS: '/ca.pem' }))
      .toEqual({ HTTPS_PROXY: 'http://p:3128', NO_PROXY: 'localhost', NODE_EXTRA_CA_CERTS: '/ca.pem', NODE_USE_ENV_PROXY: '1' })
    expect(hostEnv({ PATH: '/bin' })).toEqual({})
    expect(hostEnv({ NODE_EXTRA_CA_CERTS: '/root/ca.pem', SSL_CERT_FILE: '/ok.pem' }, (f) => f === '/ok.pem')).toEqual({ SSL_CERT_FILE: '/ok.pem' })
  })
})

describe('reaching published ports from the machine', () => {
  const alive = (pid) => pid !== 99
  it('counts the published ports of running projects and containers only', () => {
    const states = [
      { pid: 1, project: 'shop', services: [{ name: 'web', ports: { 80: 8080 }, status: 'running' }, { name: 'old', ports: { 81: 8081 }, status: 'exited' }] },
      { pid: 99, project: 'gone', services: [{ name: 'web', ports: { 80: 9090 }, status: 'running' }] },
      { pid: 2, name: 'redis', status: 'running', ports: { 6379: 16379 } },
      { pid: 3, name: 'pg', status: 'running', portBindings: { 5432: { host: 15432, bind: '127.0.0.1' } } },
      { pid: 4, name: 'done', status: 'exited', ports: { 1: 1111 } },
      null, 'x',
    ]
    expect([...publishedPorts(states, alive).keys()].sort()).toEqual([15432, 16379, 8080])
  })

  it('reaches a port at the number the command asked for, while it listens on a free one', () => {
    const states = [
      { pid: 1, project: 'shop', services: [
        { name: 'web', status: 'running', ports: { 80: 54321 }, portBindings: { 80: { host: 54321, bind: '127.0.0.1', asked: 8080 } } },
        { name: 'any', status: 'running', ports: { 3000: 54400 }, portBindings: { 3000: { host: 54400, bind: '127.0.0.1', asked: 0 } } },
      ] },
      { pid: 2, name: 'pg', status: 'running', portBindings: { 5432: { host: 54500, asked: 5432 } } },
    ]
    const map = publishedPorts(states, alive)
    expect(map.get(8080)).toBe(54321)
    expect(map.get(54321)).toBe(54321)
    expect(map.get(5432)).toBe(54500)
    expect(map.get(54400)).toBe(54400)
    expect(map.has(80)).toBe(false)
    expect(map.has(0)).toBe(false)
    expect(portList(states[0].services[0])).toEqual([{ asked: 8080, port: 54321, container: 80 }])
    expect(portList({ ports: { '6379/tcp': 16379 } })).toEqual([{ asked: 16379, port: 16379, container: 6379 }])
  })

  it('names the host the way Docker Desktop does', () => {
    expect(HOST_NAME).toBe('host.docker.internal')
    // Not in the machine's own 10.0.2.0/24, whose gateway the network stack answers itself.
    expect(HOST_ADDRESS.startsWith('10.0.2.')).toBe(false)
  })
})

describe('where unoci keeps its files', () => {
  it('keeps them with the machine’s files when its sockets fit, else under the home folder', () => {
    expect(cacheDirFor('/home/ilya/.config/Nomad/machines', '/home/ilya', '/home/ilya/.config/Nomad')).toBe('/home/ilya/.config/Nomad/machines/docker')
    const mac = cacheDirFor('/Users/ilya/Library/Application Support/Nomad/machines', '/Users/ilya', '/Users/ilya/Library/Application Support/Nomad')
    expect(mac).toMatch(/^\/Users\/ilya\/\.nomad-docker\/[0-9a-f]{8}$/)
    expect(mac.length + SOCKET_ROOM).toBeLessThanOrEqual(100)
    // One per profile.
    expect(cacheDirFor('/Users/ilya/Library/Application Support/Nomad Dev/machines', '/Users/ilya', '/Users/ilya/Library/Application Support/Nomad Dev')).not.toBe(mac)
  })
})

// A tar archive as busybox writes one (ustar), for the copy's tests.
function tar (entries) {
  const blocks = []
  for (const e of entries) {
    const h = Buffer.alloc(512)
    h.write(e.name, 0, 100)
    h.write((e.mode ?? 0o644).toString(8).padStart(7, '0'), 100)
    const body = Buffer.from(e.body || '')
    h.write(body.length.toString(8).padStart(11, '0'), 124)
    h.write(e.type || '0', 156)
    h.write('ustar', 257)
    blocks.push(h, body, Buffer.alloc((512 - (body.length % 512)) % 512))
  }
  blocks.push(Buffer.alloc(1024))
  return Buffer.concat(blocks)
}

describe('copying the folder out of the machine', () => {
  it('reads folders, files with their mode, and names links without following them', () => {
    const entries = tarEntries(tar([
      { name: './', type: '5', mode: 0o755 },
      { name: './compose.yaml', body: 'services: {}\n' },
      { name: './site/', type: '5', mode: 0o755 },
      { name: './site/run.sh', body: '#!/bin/sh', mode: 0o755 },
      { name: './site/link', type: '2' },
    ]))
    expect(entries.map(e => [e.path, e.type, e.mode])).toEqual([
      ['compose.yaml', 'file', 0o644], ['site', 'dir', 0o755], ['site/run.sh', 'file', 0o755], ['site/link', 'symlink', 0o644],
    ])
    expect(Buffer.from(entries[0].data).toString()).toBe('services: {}\n')
  })

  it('refuses a name that climbs out of the folder', () => {
    expect(() => tarEntries(tar([{ name: '../evil' }]))).toThrow(/refuses/)
    expect(() => tarEntries(tar([{ name: '/etc/passwd' }]))).toThrow(/refuses/)
    expect(tarPath('./a//b/')).toBe('a/b')
    expect(tarPath('a/../../b')).toBeNull()
  })

  it('writes only what changed, makes what is missing, removes what is gone, and leaves links out', () => {
    const file = (body) => ({ type: 'file', data: () => Buffer.from(body) })
    const have = new Map([
      ['compose.yaml', file('services: {}\n')],
      ['site', { type: 'dir' }],
      ['site/index.html', file('old')],
      ['site/gone.css', file('x')],
      ['old', { type: 'dir' }],
      ['old/a', file('a')],
    ])
    const entries = tarEntries(tar([
      { name: './compose.yaml', body: 'services: {}\n' },
      { name: './site/index.html', body: 'new' },
      { name: './data/', type: '5' },
      { name: './site/l', type: '2' },
    ]))
    const plan = syncPlan(entries, have)
    expect(plan.write.map(e => e.path)).toEqual(['site/index.html'])
    expect(plan.mkdir).toEqual(['data'])
    expect(plan.remove).toEqual(['site/gone.css', 'old/a', 'old'])
    expect(plan.skipped).toEqual(['site/l'])
  })

  it('shows the guest’s folder where unoci names the copy', () => {
    expect(guestOutput('file: /c/work/abc/shop/compose.yaml', '/c/work/abc/shop', '/drives/ab/shop'))
      .toBe('file: /drives/ab/shop/compose.yaml')
    expect(guestOutput('nothing here', '/c/work/abc/shop', '/drives/ab/shop')).toBe('nothing here')
  })
})
