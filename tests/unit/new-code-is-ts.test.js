// New code in the main process is TypeScript (Ilya, 2026-12-07). Vite's main bundle compiles .ts and
// imports are extensionless, so a new module in app/bg or app/lib is a .ts file, and
// `npm run typecheck` checks it.
//
// The JavaScript that was there before the rule is listed in js-in-main-process.txt. A .js or .mjs
// file that isn't on the list fails here. Converting a listed file means deleting its line (a line
// for a file that is gone fails too, so the list only shrinks).
//
// Code that must run without Vite (the phone's Bare worklet, a plain Node script) goes in shared/
// as .mjs with JSDoc types: Bare can't read TypeScript.

import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const root = path.resolve(__dirname, '../..')
const DIRS = ['app/bg', 'app/lib']
const LIST = path.join(__dirname, 'js-in-main-process.txt')

function files (dir, out = []) {
  for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`
    if (e.isDirectory()) { if (e.name !== 'node_modules') files(rel, out) }
    else out.push(rel)
  }
  return out
}

const isJs = f => /\.(c?m?js|jsx)$/.test(f) && !/\.build\.m?js$/.test(f)

const listed = fs.readFileSync(LIST, 'utf8').split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#'))

describe('new main-process code is TypeScript', () => {
  const js = DIRS.flatMap(d => files(d)).filter(isJs)

  it('has no JavaScript file in app/bg or app/lib that predates the rule list', () => {
    const allowed = new Set(listed)
    const added = js.filter(f => !allowed.has(f))
    expect(added, `Write these as .ts (shared/*.mjs with JSDoc if Bare or plain Node must run them): ${added.join(', ')}`).toEqual([])
  })

  it('lists only files that are still JavaScript', () => {
    const present = new Set(js)
    const gone = listed.filter(f => !present.has(f))
    expect(gone, `Delete these lines from tests/unit/js-in-main-process.txt: ${gone.join(', ')}`).toEqual([])
  })

  it('keeps the list sorted with no repeats', () => {
    expect(listed).toEqual([...new Set(listed)].sort())
  })
})
