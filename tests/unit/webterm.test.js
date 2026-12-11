// The drive terminal's pure rules (app/userland/webterm/js/lib/): readline's editing keys, splitting
// a line into commands, the word under the caret, history (`!!`, suggestions, Ctrl+R, Up/Down),
// the line diff, and the matching and error wording its commands use.

import { describe, it, expect } from 'vitest'
import * as line from '../../app/userland/webterm/js/lib/line.js'
import * as hist from '../../app/userland/webterm/js/lib/history.js'
import { diffLines, hunks, stats, unified } from '../../app/userland/webterm/js/lib/diff.js'
import * as fmt from '../../app/userland/webterm/js/lib/format.js'
import { friendlyError, cleanMessage } from '../../app/userland/webterm/js/lib/errors.js'
import { aiLineAllowed, aiLineKeys, classifyAiLine, wasmLine } from '../../app/userland/webterm/js/lib/ai-run.js'
import { commandPrefixes } from '../../app/lib/command-prefix.ts'
import { parser } from '../../app/userland/webterm/js/lib/parser.js'

const at = (value, start, end = start) => ({ value, start, end })

describe('editing keys', () => {
  it('Ctrl+W deletes the word before the caret, a slash at a time in a path', () => {
    expect(line.deleteWordBack(at('cat posts/hello.md', 18))).toEqual(at('cat posts/', 10))
    expect(line.deleteWordBack(at('cat posts/', 10))).toEqual(at('cat posts', 9))
    expect(line.deleteWordBack(at('ls  ', 4))).toEqual(at('', 0))
    expect(line.deleteWordBack(at('abc', 1, 3))).toEqual(at('a', 1))
  })

  it('Ctrl+U and Ctrl+K cut before and after the caret', () => {
    expect(line.deleteToStart(at('rm -r old', 6))).toEqual(at('old', 0))
    expect(line.deleteToEnd(at('rm -r old', 5))).toEqual(at('rm -r', 5))
  })

  it('Ctrl+U and Ctrl+K cut within the line the caret is on', () => {
    expect(line.deleteToStart(at('ls\ncat a.md', 7))).toEqual(at('ls\na.md', 3))
    expect(line.deleteToEnd(at('ls -l\ncat', 2))).toEqual(at('ls\ncat', 2))
    // At the end of a line, Ctrl+K joins the next one (as Emacs does).
    expect(line.deleteToEnd(at('ls\ncat', 2))).toEqual(at('lscat', 2))
  })

  it('knows the line the caret is on, for Ctrl+A, Ctrl+E, Up and Down', () => {
    expect(line.lineAt('ls\ncat a\npwd', 5)).toEqual({ start: 3, end: 8 })
    expect(line.lineAt('ls', 1)).toEqual({ start: 0, end: 2 })
    expect(line.onFirstLine('ls\ncat', 2)).toBe(true)
    expect(line.onFirstLine('ls\ncat', 3)).toBe(false)
    expect(line.onLastLine('ls\ncat', 2)).toBe(false)
    expect(line.onLastLine('ls\ncat', 3)).toBe(true)
  })

  it('keeps the lines of a paste, without Windows line ends or the newline at its end', () => {
    expect(line.cleanPaste('ls\r\ncat a.md\r\n')).toBe('ls\ncat a.md')
    expect(line.cleanPaste('one\n\ntwo\n  \n')).toBe('one\n\ntwo')
    expect(line.cleanPaste('ls')).toBe('ls')
  })

  it('Alt+D, Alt+B and Alt+F work by words', () => {
    expect(line.deleteWordForward(at('mv a b', 2))).toEqual(at('mv b', 2))
    expect(line.wordLeft('mv alpha beta', 13)).toBe(9)
    expect(line.wordRight('mv alpha beta', 0)).toBe(2)
  })
})

describe('splitting a line', () => {
  it('splits on ; and && outside quotes', () => {
    expect(line.splitCommands('mkdir a && cd a; ls')).toEqual([
      { line: 'mkdir a', and: false },
      { line: 'cd a', and: true },
      { line: 'ls', and: false },
    ])
    expect(line.splitCommands('echo "a; b && c"')).toEqual([{ line: 'echo "a; b && c"', and: false }])
    expect(line.splitCommands('echo a\\;b')).toEqual([{ line: 'echo a\\;b', and: false }])
    expect(line.splitCommands(' ; ')).toEqual([])
  })

  it('runs text of several lines a command a line, as a script', () => {
    expect(line.splitCommands('mkdir a &&\ncd a\n\nls -l \\\n  posts/')).toEqual([
      { line: 'mkdir a', and: false },
      { line: 'cd a', and: true },
      { line: 'ls -l   posts/', and: false },
    ])
    // A newline inside quotes stays in the word.
    expect(line.splitCommands('write a.md "one\ntwo"\nls')).toEqual([
      { line: 'write a.md "one\ntwo"', and: false },
      { line: 'ls', and: false },
    ])
    expect(line.splitCommands('ls\r\npwd')).toEqual([
      { line: 'ls', and: false },
      { line: 'pwd', and: false },
    ])
  })

  it('gives all of the text to the AI and to linux', () => {
    const q = '? why does this fail;\nfoo && bar > out.txt'
    expect(line.splitCommands(q)).toEqual([{ line: q, and: false }])
    expect(line.splitRedirect(q)).toEqual({ line: q, redirect: null })
    expect(line.splitCommands('ai -n\nsummarize posts/')).toHaveLength(1)
    expect(line.splitCommands('linux cd src\nmake')).toEqual([{ line: 'linux cd src\nmake', and: false }])
  })

  it('reads quoted words with their spaces and newlines', () => {
    const words = (l) => parser.parse(l).map((t) => t.value)
    expect(words('write a.md "one\ntwo"')).toEqual(['write', 'a.md', 'one\ntwo'])
    expect(words("echo 'a  b'")).toEqual(['echo', 'a  b'])
  })

  it('takes > and >> at the end as where the output goes', () => {
    expect(line.splitRedirect('ls -l > files.txt')).toEqual({ line: 'ls -l', redirect: { path: 'files.txt', append: false } })
    expect(line.splitRedirect('echo hi >> "my notes.md"')).toEqual({ line: 'echo hi', redirect: { path: 'my notes.md', append: true } })
    expect(line.splitRedirect('echo "a > b"')).toEqual({ line: 'echo "a > b"', redirect: null })
    expect(() => line.splitRedirect('ls >')).toThrow(/Write the output where/)
  })

  it('finds the word at the caret', () => {
    expect(line.wordAt('cat pos', 7)).toMatchObject({ start: 4, end: 7, word: 'pos', index: 1 })
    expect(line.wordAt('cat ', 4)).toMatchObject({ start: 4, end: 4, word: '', index: 1 })
    expect(line.wordAt('cat my\\ fi', 10)).toMatchObject({ start: 4, word: 'my\\ fi', index: 1 })
    expect(line.wordAt('l', 1)).toMatchObject({ word: 'l', index: 0 })
    expect(line.wordAt('', 0)).toMatchObject({ word: '', index: 0 })
    // Only the caret's line counts: its first word is a command.
    expect(line.wordAt('ls posts\nca', 11)).toMatchObject({ start: 9, end: 11, word: 'ca', index: 0 })
    expect(line.wordAt('ls\ncat po', 9)).toMatchObject({ start: 7, end: 9, word: 'po', index: 1 })
  })

  it('agrees on a common prefix, escapes words and finds near names', () => {
    expect(line.commonPrefix(['posts', 'post.md', 'poster'])).toBe('post')
    expect(line.commonPrefix([])).toBe('')
    expect(line.escapeWord("my file's")).toBe("my\\ file\\'s")
    expect(line.closest('lss', ['ls', 'cd', 'less', 'rm'])).toEqual(['ls', 'less'])
    expect(line.closest('grpe', ['grep', 'go', 'cat'])).toEqual(['grep'])
    expect(line.closest('zzzzzz', ['ls'])).toEqual([])
  })
})

describe('history', () => {
  it('keeps each line once, newest last, and skips blank and space-led lines', () => {
    let list = []
    for (const l of ['ls', 'cd posts', 'ls', '   ', ' secret', 'cat a']) list = hist.addEntry(list, l)
    expect(list).toEqual(['cd posts', 'ls', 'cat a'])
  })

  it('caps how many it keeps', () => {
    let list = []
    for (let i = 0; i < hist.HISTORY_MAX + 5; i++) list = hist.addEntry(list, `echo ${i}`)
    expect(list.length).toBe(hist.HISTORY_MAX)
    expect(list[0]).toBe('echo 5')
  })

  it('expands !!, !$, !n, !-n and !word', () => {
    const list = ['ls posts', 'cat posts/a.md', 'cd posts']
    expect(hist.expandBang('sudo !!', list).line).toBe('sudo cd posts')
    expect(hist.expandBang('ls !$', list).line).toBe('ls posts')
    expect(hist.expandBang('!2', list).line).toBe('cat posts/a.md')
    expect(hist.expandBang('!-3', list).line).toBe('ls posts')
    expect(hist.expandBang('!cat', list).line).toBe('cat posts/a.md')
    expect(hist.expandBang('echo hi!', list)).toEqual({ line: 'echo hi!', expanded: false })
    expect(() => hist.expandBang('!nope', list)).toThrow(/no such command/)
  })

  it('suggests the newest longer line that starts with what is typed', () => {
    const list = ['cat index.html', 'cat about.md', 'cd posts']
    expect(hist.suggest(list, 'cat')).toBe('cat about.md')
    expect(hist.suggest(list, 'cat i')).toBe('cat index.html')
    expect(hist.suggest(list, 'cd posts')).toBe('')
    expect(hist.suggest(list, '')).toBe('')
  })

  it('searches back with Ctrl+R', () => {
    const list = ['grep TODO', 'ls', 'grep FIXME']
    expect(hist.searchBack(list, 'grep')).toBe(2)
    expect(hist.searchBack(list, 'grep', 2)).toBe(0)
    expect(hist.searchBack(list, 'nothing')).toBe(-1)
  })

  it('steps with Up and Down, only through lines that start with what was typed', () => {
    const list = ['ls', 'cat a', 'cd b', 'cat c']
    let nav = { index: list.length, prefix: 'cat' }
    let s = hist.step(list, nav, -1)
    expect(s).toEqual({ index: 3, value: 'cat c' })
    s = hist.step(list, { ...nav, index: s.index }, -1)
    expect(s).toEqual({ index: 1, value: 'cat a' })
    expect(hist.step(list, { ...nav, index: 1 }, -1)).toBe(null)
    expect(hist.step(list, { ...nav, index: 3 }, 1)).toEqual({ index: 4, value: 'cat' })
  })
})

describe('diff', () => {
  it('finds added, removed and kept lines with their numbers', () => {
    const ops = diffLines('a\nb\nc\n', 'a\nB\nc\nd\n')
    expect(ops.map((o) => o.op + o.text)).toEqual([' a', '-b', '+B', ' c', '+d'])
    expect(stats(ops)).toEqual({ added: 2, removed: 1 })
    expect(ops[1]).toMatchObject({ a: 2 })
    expect(ops[4]).toMatchObject({ b: 4 })
  })

  it('makes unified hunks with context, and none for the same text', () => {
    const a = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join('\n')
    const b = a.replace('line 10', 'line ten')
    const hs = hunks(diffLines(a, b), 3)
    expect(hs.length).toBe(1)
    expect(hs[0].header).toBe('@@ -7,7 +7,7 @@')
    expect(hunks(diffLines(a, a))).toEqual([])
    expect(unified(diffLines('x\n', 'y\n'), { from: 'old', to: 'new' })).toBe('--- old\n+++ new\n@@ -1,1 +1,1 @@\n-x\n+y\n')
  })

  it('handles empty sides', () => {
    expect(diffLines('', 'a\nb').map((o) => o.op)).toEqual(['+', '+'])
    expect(diffLines('a', '').map((o) => o.op)).toEqual(['-'])
    expect(unified(diffLines('', ''))).toBe('')
  })
})

describe('commands the AI runs', () => {
  const opts = { expand: (l) => l.replace(/^ll\b/, 'ls -l').replace(/^\?/, 'ai'), known: (n) => n !== 'nope' && !n.endsWith('.wasm') }
  const kind = (l) => classifyAiLine(l, opts).kind

  it('runs commands that only look at once', () => {
    expect(kind('ls -l')).toBe('look')
    expect(kind('ll')).toBe('look')
    expect(kind('cd posts; grep -i todo && diff a.md b.md')).toBe('look')
    expect(kind('versions -n 5 /index.html')).toBe('look')
  })

  it('asks before a command that changes the drive, or writes output to a file', () => {
    expect(kind('rm -r drafts')).toBe('change')
    expect(kind('restore /a.md 4')).toBe('change')
    expect(kind('ls && mv a b')).toBe('change')
    expect(kind('grep TODO > todo.txt')).toBe('change')
    expect(kind('cat "a > b"')).toBe('look')
  })

  it('asks before running a WebAssembly program or sending a request', () => {
    expect(kind('wasm tool.wasm a.txt')).toBe('change')
    expect(kind('./bin/tool.wasm --help')).toBe('change')
    expect(kind('http api.github.com/user --secret GITHUB_TOKEN')).toBe('change')
  })

  it("refuses the user's own commands and what isn't there", () => {
    expect(kind('edit /a.md')).toBe('refuse')
    expect(kind('? hello')).toBe('refuse')
    expect(kind('? hello; rm -r drafts')).toBe('refuse')
    expect(kind('ls\nrm a')).toBe('refuse')
    expect(kind('go https://example.com')).toBe('refuse')
    expect(kind('@deploy')).toBe('refuse')
    expect(kind('versions --open')).toBe('refuse')
    expect(kind('ls; exit')).toBe('refuse')
    expect(classifyAiLine('nope', opts)).toEqual({ kind: 'refuse', reason: 'Command not found: nope' })
    expect(kind('ls\nrm -r /')).toBe('refuse')
    expect(kind('  ')).toBe('refuse')
  })
})

describe('allowing commands like this one for the AI chat', () => {
  const keys = (l) => aiLineKeys(l, { shellPrefixes: commandPrefixes })

  it('keeps each changing command, a write with >, and a linux line\'s prefixes', () => {
    expect(keys('rm a.txt')).toEqual(['rm'])
    expect(keys('mkdir x && mv a x/')).toEqual(['mkdir', 'mv'])
    expect(keys('cat a > b')).toEqual(['>'])
    expect(keys('linux git status && npm test')).toEqual(['linux git status', 'linux npm test'])
    expect(keys('linux echo $(id)')).toBe(null)
    expect(keys('ls')).toBe(null)
  })

  it('keeps a WebAssembly program by its file, and always asks before a request', () => {
    expect(keys('wasm ./tool.wasm a b')).toEqual(['wasm ./tool.wasm'])
    expect(keys('./tool.wasm c')).toEqual(['wasm ./tool.wasm'])
    expect(keys('http x.org')).toBe(null)
    expect(keys('rm a && http x.org')).toBe(null)
  })

  it('reads ./tool.wasm as wasm ./tool.wasm', () => {
    expect(wasmLine('./tool.wasm a b')).toBe('wasm ./tool.wasm a b')
    expect(wasmLine('  bin/x.WASM')).toBe('  wasm bin/x.WASM')
    expect(wasmLine('ls x.wasm')).toBe('ls x.wasm')
    expect(wasmLine('x.wasmy')).toBe('x.wasmy')
    expect(wasmLine('mine.wasm', (n) => n === 'mine.wasm')).toBe('mine.wasm')
  })

  it('runs a line without asking only when every key was allowed', () => {
    const allowed = new Set(['rm', 'linux git status'])
    expect(aiLineAllowed(keys('rm b.txt'), allowed)).toBe(true)
    expect(aiLineAllowed(keys('linux git status -s'), allowed)).toBe(true)
    expect(aiLineAllowed(keys('rm a && mv b c'), allowed)).toBe(false)
    expect(aiLineAllowed(keys('linux git push'), allowed)).toBe(false)
    expect(aiLineAllowed(null, allowed)).toBe(false)
    expect(aiLineAllowed(['rm'], null)).toBe(false)
  })
})

describe('formatting and matching', () => {
  it('formats sizes', () => {
    expect(fmt.formatBytes(0)).toBe('0 B')
    expect(fmt.formatBytes(1536)).toBe('1.5 KB')
    expect(fmt.formatBytes(25 * 1024 * 1024)).toBe('25 MB')
  })

  it('says when, relative to now', () => {
    const now = new Date(2026, 10, 14, 12, 0).getTime()
    expect(fmt.formatWhen(now - 10_000, now)).toBe('just now')
    expect(fmt.formatWhen(now - 5 * 60_000, now)).toBe('5 min ago')
    expect(fmt.formatWhen(now - 2 * 3_600_000, now)).toBe('2 h ago')
    expect(fmt.formatWhen(0, now)).toBe('')
    expect(fmt.formatWhen(new Date(2026, 10, 13, 9, 0).getTime(), now)).toMatch(/^Yesterday /)
  })

  it('matches globs on names, and plain words anywhere in them', () => {
    expect(fmt.globToRegExp('*.md').test('hello.md')).toBe(true)
    expect(fmt.globToRegExp('*.md').test('hello.mdx')).toBe(false)
    expect(fmt.globToRegExp('post-?.html').test('post-1.html')).toBe(true)
    expect(fmt.globToRegExp('*.{js,css}').test('app.css')).toBe(true)
    expect(fmt.globToRegExp('[ab]*').test('beta')).toBe(true)
    expect(fmt.globToRegExp('index').test('my-INDEX.html')).toBe(true)
  })

  it('greps lines and marks the matches', () => {
    const hits = fmt.grepLines('one TODO\ntwo\nTODO and todo', fmt.grepPattern('todo', { ignoreCase: true }))
    expect(hits.map((h) => h.n)).toEqual([1, 3])
    expect(hits[1].parts).toEqual(['', 'TODO', ' and ', 'todo', ''])
    expect(fmt.grepPattern('/h[12]>/').test('<h1>')).toBe(true)
    expect(fmt.grepPattern('a.b').test('axb')).toBe(false)
  })

  it('tells text files and binary apart', () => {
    expect(fmt.isTextPath('/posts/a.md')).toBe(true)
    expect(fmt.isTextPath('/README')).toBe(true)
    expect(fmt.isTextPath('/photo.jpg')).toBe(false)
    expect(fmt.looksBinary('abc\u0000def')).toBe(true)
    expect(fmt.looksBinary('plain')).toBe(false)
  })
})

describe('errors', () => {
  it('cleans up remote error messages', () => {
    expect(cleanMessage("Error invoking remote method 'fs': Error: NotFoundError: File not found")).toBe('NotFoundError: File not found')
  })

  it('says what to do next', () => {
    expect(friendlyError(new Error('NotFoundError: File not found: /a.md'))).toMatchObject({ message: 'File not found: /a.md', tip: expect.stringMatching(/Tab/) })
    expect(friendlyError(new Error('PermissionsError: Cannot write to this drive')).message).toBe("You can't change this drive")
    expect(friendlyError(new Error('No AI Device is online')).tip).toMatch(/nomad:\/\/ai\/setup/)
    const err = new Error('Command not found: lss')
    err.tip = 'Did you mean ls?'
    expect(friendlyError(err)).toEqual({ message: 'Command not found: lss', tip: 'Did you mean ls?' })
  })
})
