import { describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSyncYield, SLICE_MS } from '../../app/bg/hyper/sync-yield.ts'
import { createFsCore, AUTOBASE_OPTS } from '../../shared/fs-core.mjs'

const require = createRequire(new URL('../../app/package.json', import.meta.url))
const Autobase = require('autobase')
const Corestore = require('corestore')
const Hyperbee = require('hyperbee')
const b4a = require('b4a')
const { open, apply } = createFsCore({ Hyperbee, b4a })

function fake() {
  const t = { now: 0, turns: [] }
  t.y = createSyncYield({ sliceMs: 8, now: () => t.now, nextTurn: (fn) => t.turns.push(fn) })
  t.turn = async () => {
    t.turns.shift()()
    await Promise.resolve()
    await Promise.resolve()
  }
  return t
}

describe('sync yield', () => {
  it('asks for a pause only once the slice is used up', async () => {
    const t = fake()
    t.y.wait()
    await t.turn()
    expect(t.y.backoff()).toBe(false)
    t.now = 7.9
    expect(t.y.backoff()).toBe(false)
    t.now = 8
    expect(t.y.backoff()).toBe(true)
  })

  it('lets one drive go on per turn, in the order they asked', async () => {
    const t = fake()
    const went = []
    for (const name of ['a', 'b', 'c']) t.y.wait().then(() => went.push(name))
    expect(t.turns.length).toBe(1)
    await t.turn()
    expect(went).toEqual(['a'])
    expect(t.y.backoff()).toBe(true) // b and c still wait: a doesn't run ahead of them
    await t.turn()
    await t.turn()
    expect(went).toEqual(['a', 'b', 'c'])
    expect(t.turns.length).toBe(0)
    expect(t.y.backoff()).toBe(false)
  })

  it('every drive the app opens uses it', () => {
    const src = readFileSync(new URL('../../app/bg/hyper/autobases.ts', import.meta.url), 'utf8')
    expect(src.match(/new Autobase\(/g).length).toBe(2)
    expect(src.match(/backoff: syncYield/g).length).toBe(2)
  })

  // The option belongs to Autobase: an upgrade that drops it would bring the freezes back silently.
  it('Autobase pauses with it while it applies another Device’s changes, with the same result', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sync-yield-'))
    const stores = [new Corestore(join(dir, 'a')), new Corestore(join(dir, 'b'))]
    let waits = 0
    const y = createSyncYield({ sliceMs: 0 })
    const backoff = { backoff: y.backoff, wait: () => (waits++, y.wait()) }
    try {
      const a = new Autobase(stores[0], null, { open, apply, ...AUTOBASE_OPTS })
      await a.ready()
      for (let i = 0; i < 60; i++) {
        await a.append({ op: 'put', path: `/n/${i}.json`, metadata: { mtime: i, ctime: i }, value: b4a.toString(b4a.from(String(i)), 'base64') })
      }
      const b = new Autobase(stores[1], a.key, { open, apply, ...AUTOBASE_OPTS, backoff })
      await b.ready()
      const s1 = a.replicate(true)
      const s2 = b.replicate(false)
      s1.on('error', () => {})
      s2.on('error', () => {})
      s1.pipe(s2).pipe(s1)
      for (let i = 0; i < 100 && !(await b.view.get('/n/59.json')); i++) {
        await b.update()
        await new Promise((r) => setTimeout(r, 50))
      }
      const read = async (base) => {
        const out = []
        for await (const n of base.view.createReadStream()) out.push([b4a.toString(b4a.from(n.key)), n.value])
        return out
      }
      const got = await read(b)
      expect(got.length).toBeGreaterThanOrEqual(60)
      expect(got).toEqual(await read(a))
      expect(waits).toBeGreaterThan(0)
      s1.destroy()
      s2.destroy()
      await b.close()
      await a.close()
    } finally {
      await Promise.all(stores.map((s) => s.close().catch(() => {})))
      await rm(dir, { recursive: true, force: true })
    }
  }, 20000)

  it('keeps a slice well under a frame', () => expect(SLICE_MS).toBeLessThanOrEqual(8))
})
