// The drive terminal's `wasm` and `http` commands (app/lib/terminal-tools.ts): words, the WASI
// program's folder changes, and HTTPie's request syntax.

import { describe, it, expect } from 'vitest'
import {
  splitWords,
  wasmCommand,
  programArgv,
  skipEntry,
  moduleProblem,
  treeChanges,
  wasmEndLine,
  parseItem,
  httpUrl,
  httpCommand,
  requestLines,
  responseLines,
  responseBody,
  linesText,
  jsonTokens,
} from '../../app/lib/terminal-tools.ts'

const b = (s) => new TextEncoder().encode(s)

describe('splitWords', () => {
  it('splits like a shell', () => {
    expect(splitWords(`a "b c" 'd "e"' f\\ g`)).toEqual(['a', 'b c', 'd "e"', 'f g'])
    expect(splitWords(`tags:='["a","b"]'`)).toEqual(['tags:=["a","b"]'])
    expect(splitWords('  ')).toEqual([])
    expect(() => splitWords('"open')).toThrow(/quote/)
  })
})

describe('wasm', () => {
  it('takes the program and passes its arguments as they are', () => {
    expect(wasmCommand('./bin/tool.wasm -v --out "a b"')).toEqual({ file: './bin/tool.wasm', args: ['-v', '--out', 'a b'] })
    expect(() => wasmCommand('')).toThrow(/Which program/)
    expect(() => wasmCommand('tool.js')).toThrow(/isn't a .wasm/)
    expect(programArgv('./bin/tool.wasm', ['x'])).toEqual(['tool.wasm', 'x'])
  })

  it("leaves Nomad's own records out of the program's folder", () => {
    expect(skipEntry('/.data')).toBe(true)
    expect(skipEntry('/.data/nomad/x.json')).toBe(true)
    expect(skipEntry('/.datafile')).toBe(false)
    expect(skipEntry('/posts/a.md')).toBe(false)
  })

  it('runs WASI commands only', () => {
    expect(moduleProblem({ command: true, wasi: true, other: [] })).toBe(null)
    expect(moduleProblem({ command: true, wasi: false, other: [] })).toBe(null)
    expect(moduleProblem({ command: false, wasi: true, other: [] })).toMatch(/_start/)
    expect(moduleProblem({ command: true, wasi: true, other: ['env'] })).toMatch(/env/)
  })

  it('finds what the program wrote, removed and made', () => {
    const before = new Map([
      ['/a.txt', b('a')],
      ['/keep.txt', b('k')],
      ['/old.txt', b('o')],
    ])
    const after = new Map([
      ['/a.txt', b('A')],
      ['/keep.txt', b('k')],
      ['/out/new.txt', b('n')],
    ])
    expect(treeChanges(before, after, ['/docs'], ['/docs', '/out', '/empty', '/empty/inner'])).toEqual({
      written: ['/a.txt', '/out/new.txt'],
      removed: ['/old.txt'],
      madeDirs: ['/empty', '/empty/inner'],
    })
  })

  it('says how a program ended', () => {
    expect(wasmEndLine({ exitCode: 0 })).toBe(null)
    expect(wasmEndLine({ exitCode: 3 })).toBe('Exit code 3')
    expect(wasmEndLine({ killed: true })).toBe('Stopped')
    expect(wasmEndLine({ exitCode: 0, truncated: true })).toMatch(/left out/)
  })
})

describe('http items (HTTPie)', () => {
  it('reads an item by its first separator', () => {
    expect(parseItem('Accept:application/json')).toEqual({ kind: 'header', name: 'Accept', value: 'application/json' })
    expect(parseItem('X-Id:a=b')).toEqual({ kind: 'header', name: 'X-Id', value: 'a=b' })
    expect(parseItem('name=Ada')).toEqual({ kind: 'field', name: 'name', value: 'Ada' })
    expect(parseItem('url=https://x.org')).toEqual({ kind: 'field', name: 'url', value: 'https://x.org' })
    expect(parseItem('age:=36')).toEqual({ kind: 'json', name: 'age', value: 36 })
    expect(parseItem('tags:=["a"]')).toEqual({ kind: 'json', name: 'tags', value: ['a'] })
    expect(parseItem('q==nomad')).toEqual({ kind: 'query', name: 'q', value: 'nomad' })
    expect(parseItem('plain')).toBe(null)
    expect(() => parseItem('a:=nope')).toThrow(/JSON/)
    expect(() => parseItem('file@./a.txt')).toThrow(/file/)
  })

  it('fills in the address like HTTPie, but https by default', () => {
    expect(httpUrl('example.org/x')).toBe('https://example.org/x')
    expect(httpUrl('http://example.org')).toBe('http://example.org')
    expect(httpUrl(':3000/api')).toBe('https://localhost:3000/api')
    expect(() => httpUrl('ftp://x.org')).toThrow(/http/)
  })

  it('builds the request', () => {
    expect(httpCommand('api.github.com/user --secret GITHUB_TOKEN')).toEqual({
      request: { method: 'GET', url: 'https://api.github.com/user', headers: {}, secrets: ['GITHUB_TOKEN'] },
      print: 'hb',
      offline: false,
    })
    const post = httpCommand('httpbin.org/post name=Ada age:=36 Accept:text/plain q==1 -s A,B -s A')
    expect(post.request).toEqual({
      method: 'POST',
      url: 'https://httpbin.org/post?q=1',
      headers: { Accept: 'text/plain' },
      secrets: ['A', 'B'],
      json: { name: 'Ada', age: 36 },
    })
    expect(httpCommand('put x.org a=1').request.method).toBe('PUT')
    expect(httpCommand('-f POST x.org a=1').request).toMatchObject({ method: 'POST', form: { a: '1' } })
    expect(httpCommand('x.org --raw hello').request).toMatchObject({ method: 'POST', body: 'hello' })
  })

  it('picks what to show', () => {
    expect(httpCommand('x.org -h').print).toBe('h')
    expect(httpCommand('x.org -b').print).toBe('b')
    expect(httpCommand('x.org -v').print).toBe('HBhb')
    expect(httpCommand('x.org --print=Hh').print).toBe('Hh')
    expect(httpCommand('x.org --offline')).toMatchObject({ print: 'HB', offline: true })
  })

  it('a URL secret stands in for the address', () => {
    expect(httpCommand('--secret HOOK text=hi').request).toMatchObject({ url: null, method: 'POST', json: { text: 'hi' } })
  })

  it('refuses what it can’t send', () => {
    expect(() => httpCommand('')).toThrow(/Which address/)
    expect(() => httpCommand('GET x.org a=1')).toThrow(/no body/)
    expect(() => httpCommand('FETCH x.org')).toThrow(/method/)
    expect(() => httpCommand('x.org --nope')).toThrow(/Unknown option/)
    expect(() => httpCommand('x.org -a me:pw')).toThrow(/secret/)
    expect(() => httpCommand('x.org nonsense')).toThrow(/request item/)
    expect(() => httpCommand('-f x.org n:=1')).toThrow(/form/)
  })
})

describe('http output', () => {
  const res = {
    status: 404,
    statusText: 'Not Found',
    headers: { 'content-type': 'application/json' },
    body: '{"message":"Not Found","n":1}',
  }

  it('shows the response as HTTPie does', () => {
    expect(linesText(responseLines(res, 'hb'))).toBe(
      'HTTP/1.1 404 Not Found\ncontent-type: application/json\n\n{\n    "message": "Not Found",\n    "n": 1\n}'
    )
    expect(responseLines(res, 'h')[0]).toMatchObject({ kind: 'status', ok: false })
    expect(linesText(responseLines(res, 'b'))).toBe(responseBody(res))
  })

  it('shows the request with each secret by name only', () => {
    const { request } = httpCommand('POST x.org/a?b=1 n:=1 --secret TOKEN')
    expect(linesText(requestLines(request, 'HB'))).toBe(
      'POST /a?b=1 HTTP/1.1\nHost: x.org\nContent-Type: application/json\n(secret TOKEN added where you set it to go)\n\n{\n    "n": 1\n}'
    )
  })

  it('colors JSON in pieces', () => {
    expect(jsonTokens('    "a": [1, true, "x"],')).toEqual([
      { t: 'space', v: '    ' },
      { t: 'key', v: '"a"' },
      { t: 'punct', v: ':' },
      { t: 'space', v: ' ' },
      { t: 'punct', v: '[' },
      { t: 'number', v: '1' },
      { t: 'punct', v: ',' },
      { t: 'space', v: ' ' },
      { t: 'literal', v: 'true' },
      { t: 'punct', v: ',' },
      { t: 'space', v: ' ' },
      { t: 'string', v: '"x"' },
      { t: 'punct', v: ']' },
      { t: 'punct', v: ',' },
    ])
  })
})
