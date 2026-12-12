// nomad.fs reads in the phone's drive pages answer as desktop's do (shared/fs-read.mjs, the
// backend's dispatchNomad, mobile/lib/types.ts NOMAD_SHIM): get(path, 'json') is the parsed value
// (a page that did `accounts = await nomad.fs.get('/accounts.json', 'json')` got a string and
// failed on accounts.filter), readdir is the folder's own names, and a bare path is the page's drive.

import { describe, it, expect } from 'vitest'
import vm from 'vm'
import { readOptions, decodeRead as decode, childNames, plainStat } from '../../shared/fs-read.mjs'

// The phone passes its own b4a; Buffer does the same here.
const b4a = { from: (s) => Buffer.from(s), toString: (buf, enc) => Buffer.from(buf).toString(enc) }
const decodeRead = (buf, enc) => decode(buf, enc, b4a)
import { NOMAD_SHIM } from '../../mobile/lib/types.ts'

const KEY = 'ab'.repeat(32)

describe('shared/fs-read.mjs', () => {
  it('takes the encoding as a string or in options', () => {
    expect(readOptions('json')).toEqual({ encoding: 'json' })
    expect(readOptions({ encoding: 'base64', draft: true })).toEqual({ encoding: 'base64', draft: true })
    expect(readOptions(undefined)).toEqual({})
    expect(readOptions(null)).toEqual({})
  })

  it('decodes a file as desktop does', () => {
    const buf = b4a.from(JSON.stringify([{ id: 1 }, { id: 2 }]))
    const accounts = decodeRead(buf, 'json')
    expect(Array.isArray(accounts)).toBe(true)
    expect(accounts.filter((a) => a.id > 1)).toEqual([{ id: 2 }])
    expect(decodeRead(b4a.from('not json'), 'json')).toBe(null)
    expect(decodeRead(b4a.from('hi'), 'utf8')).toBe('hi')
    expect(decodeRead(b4a.from('hi'))).toBe('hi')
    expect(decodeRead(b4a.from('hi'), 'base64')).toBe('aGk=')
    expect(decodeRead(b4a.from('hi'), 'binary')).toBe('aGk=')
    expect(decodeRead(b4a.from('hi'), 'hex')).toBe('6869')
    expect(decodeRead(null, 'json')).toBe(null)
  })

  it('lists a folder’s own names, each folder once', () => {
    const keys = ['/data/a.json', '/data/b.json', '/data/sub/c.json', '/data/sub/d.json', '/datax/e.json']
    expect(childNames(keys, '/data')).toEqual([
      { name: 'a.json', isDir: false }, { name: 'b.json', isDir: false }, { name: 'sub', isDir: true }
    ])
    expect(childNames(keys, '/data/').map((c) => c.name)).toEqual(['a.json', 'b.json', 'sub'])
    expect(childNames(['/index.html', '/data/a.json'], '/')).toEqual([
      { name: 'index.html', isDir: false }, { name: 'data', isDir: true }
    ])
  })

  it('gives a stat with a file or folder mode', () => {
    expect(plainStat(true).mode).toBe(16384)
    expect(plainStat(false).mode).toBe(32768)
  })
})

function page () {
  const posted = []
  const window = {
    ReactNativeWebView: { postMessage: (s) => posted.push(JSON.parse(s)) },
    __nomadPage: { key: KEY }
  }
  const location = { href: 'http://127.0.0.1:1/', pathname: '/categorize', search: '' }
  const ctx = vm.createContext({ window, location, EventTarget, Event, Promise, JSON, Error, TypeError, String, Math, Uint8Array, ArrayBuffer, Symbol, Array, Date, atob, btoa })
  vm.runInContext(NOMAD_SHIM, ctx)
  // Answers the next call the page made, as the app does with the backend's reply.
  const answer = (value) => {
    const last = posted[posted.length - 1].payload
    window.__nomadResolve(last.id, { ok: true, value })
    return last
  }
  return { nomad: window.nomad, posted, answer }
}

describe('NOMAD_SHIM reads', () => {
  it('sends the encoding along and resolves a bare path against the page’s drive', async () => {
    const { nomad, answer } = page()
    const p = nomad.fs.get('/accounts.json', 'json')
    const sent = answer([{ id: 1 }])
    expect(sent).toMatchObject({ api: 'fs', method: 'get', url: `hyper://${KEY}/accounts.json`, args: ['json'] })
    expect(await p).toEqual([{ id: 1 }])

    const q = nomad.fs.drive(nomad.page.origin).readFile('/a.json', { encoding: 'json' })
    expect(answer({ a: 1 })).toMatchObject({ method: 'readFile', url: `hyper://${KEY}/a.json`, args: [{ encoding: 'json' }] })
    expect(await q).toEqual({ a: 1 })
  })

  it('leaves a full hyper:// URL as it is', () => {
    const { nomad, answer } = page()
    nomad.fs.get(`hyper://${'cd'.repeat(32)}/x.txt`)
    expect(answer('x').url).toBe(`hyper://${'cd'.repeat(32)}/x.txt`)
  })

  it('turns a binary read into bytes', async () => {
    const { nomad, answer } = page()
    const p = nomad.fs.readFile('/logo.png', 'binary')
    answer('aGk=')
    const bytes = await p
    expect(bytes).toBeInstanceOf(Uint8Array)
    expect(Array.from(bytes)).toEqual([104, 105])
  })

  it('wraps readdir stats like desktop’s', async () => {
    const { nomad, answer } = page()
    const p = nomad.fs.readdir('/data', { includeStats: true })
    answer([{ name: 'sub', stat: plainStat(true) }, { name: 'a.json', stat: plainStat(false) }])
    const [dir, file] = await p
    expect(dir.stat.isDirectory()).toBe(true)
    expect(file.stat.isFile()).toBe(true)
    expect(file.stat.mtime).toBeInstanceOf(Date)
  })
})
