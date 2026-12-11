// "Allow commands that start with …" in the AI's command prompts (app/lib/command-prefix.ts): what
// counts as a command like one the user allowed, and which lines always ask.

import { describe, it, expect } from 'vitest'
import { commandPrefixes, prefixesAllowed, prefixList } from '../../app/lib/command-prefix.ts'

describe('commandPrefixes', () => {
  it('is the program, for most programs', () => {
    expect(commandPrefixes('ls -la /tmp')).toEqual(['ls'])
    expect(commandPrefixes('grep -rn "foo bar" src')).toEqual(['grep'])
    expect(commandPrefixes('./build.sh --fast')).toEqual(['./build.sh'])
    expect(commandPrefixes('/usr/bin/env')).toEqual(['/usr/bin/env'])
  })

  it('adds the subcommand of a tool that has them', () => {
    expect(commandPrefixes('git status --short')).toEqual(['git status'])
    expect(commandPrefixes('git push origin main')).toEqual(['git push'])
    expect(commandPrefixes('sudo apk add python3')).toEqual(['sudo apk add'])
    expect(commandPrefixes('make test')).toEqual(['make test'])
    expect(commandPrefixes('git')).toEqual(['git'])
  })

  it('adds what a subcommand runs, where it names it', () => {
    expect(commandPrefixes('npm run build -- --watch')).toEqual(['npm run build'])
    expect(commandPrefixes('npm test')).toEqual(['npm test'])
    expect(commandPrefixes('docker compose up -d')).toEqual(['docker compose up'])
    expect(commandPrefixes('gh pr list')).toEqual(['gh pr list'])
    expect(commandPrefixes('npx prettier --write .')).toEqual(['npx prettier'])
  })

  it('adds the script an interpreter runs', () => {
    expect(commandPrefixes('python3 gen.py --out x')).toEqual(['python3 gen.py'])
    expect(commandPrefixes('python3 -m pytest -q')).toEqual(['python3 -m pytest'])
    expect(commandPrefixes('node scripts/a.js')).toEqual(['node scripts/a.js'])
  })

  it('lists each command of a line once, in order', () => {
    expect(commandPrefixes('cd app && npm test; git status | head -5')).toEqual(['cd', 'npm test', 'git status', 'head'])
    expect(commandPrefixes('ls && ls -l')).toEqual(['ls'])
    expect(commandPrefixes('make 2>&1 | tail')).toEqual(['make', 'tail'])
    expect(commandPrefixes('ls > /dev/null 2>/dev/null')).toEqual(['ls'])
    expect(commandPrefixes('wc -l < input.txt')).toEqual(['wc'])
  })

  it('gives null for a line that could run or write anything else', () => {
    for (const line of [
      '',
      '   ',
      'echo $(cat secret)',
      'echo "`id`"',
      'echo "$(id)"',
      'ls > out.txt',
      'echo hi >> log',
      'cat <<EOF\nhi\nEOF',
      'diff <(ls a) <(ls b)',
      '(cd a && rm -rf b)',
      'FOO=1 npm test',
      'LD_PRELOAD=x.so ls',
      '$CMD --flag',
      '"git" status',
      'xargs rm < list',
      'env ls',
      'timeout 5 rm -rf /',
      'sh -c "rm -rf /"',
      'python3 -c "import os"',
      'node -e 1',
      'find . -exec rm {} ;',
      'find . -delete',
      'git -C /etc status',
      'sudo -u root ls',
      'npm run "$X"',
      'echo "unclosed',
      '# a comment',
    ]) {
      expect([line, commandPrefixes(line)]).toEqual([line, null])
    }
  })

  it('treats quoted arguments as arguments', () => {
    expect(commandPrefixes(`echo 'a; rm -rf /' "b && c"`)).toEqual(['echo'])
    expect(commandPrefixes('grep "a|b" file')).toEqual(['grep'])
  })
})

describe('prefixesAllowed', () => {
  it('needs every command of the line', () => {
    const allowed = new Set(['git status', 'npm test'])
    expect(prefixesAllowed(['git status'], allowed)).toBe(true)
    expect(prefixesAllowed(['git status', 'npm test'], allowed)).toBe(true)
    expect(prefixesAllowed(['git status', 'rm'], allowed)).toBe(false)
    expect(prefixesAllowed(null, allowed)).toBe(false)
    expect(prefixesAllowed([], allowed)).toBe(false)
  })
})

describe('prefixList', () => {
  it('names them for a prompt', () => {
    expect(prefixList(['git status'])).toBe('`git status`')
    expect(prefixList(['cd', 'npm test'])).toBe('`cd` or `npm test`')
    expect(prefixList(['a', 'b', 'c'])).toBe('`a`, `b` or `c`')
    expect(prefixList(['a', 'b', 'c', 'd', 'e', 'f'])).toBe('`a`, `b`, `c`, `d` and 2 more')
  })
})
