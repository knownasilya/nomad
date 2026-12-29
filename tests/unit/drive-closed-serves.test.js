// drive-keep.ts closes idle drives and never opens some, counting on Corestore to serve them from
// disk. An upgrade that ends that would take the user's sites offline.
import { afterEach, describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createFsCore, AUTOBASE_OPTS } from '../../shared/fs-core.mjs'

const require = createRequire(new URL('../../app/package.json', import.meta.url))
const Autobase = require('autobase')
const Corestore = require('corestore')
const Hyperbee = require('hyperbee')
const b4a = require('b4a')
const { open, apply } = createFsCore({ Hyperbee, b4a })

const drive = async (store, key, ns) => {
  const b = new Autobase(store.namespace(b4a.from(ns)), key, { open, apply, ...AUTOBASE_OPTS })
  await b.ready()
  return b
}
const put = (b, path) => b.append({ op: 'put', path, metadata: { mtime: 1, ctime: 1 }, value: 'aGk=' })
const has = async (b, path) => {
  for (let i = 0; i < 100; i++) {
    await b.update()
    if (await b.view.get(path)) return true
    await new Promise((r) => setTimeout(r, 50))
  }
  return false
}

let clean = null
afterEach(() => clean?.())

describe('a closed drive', () => {
  it('is still read by a peer, and its edits flow once it opens again, over the same connection', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'closed-'))
    const mine = new Corestore(join(dir, 'a'))
    const theirs = new Corestore(join(dir, 'b'))
    let a = await drive(mine, null, 'n')
    for (let i = 0; i < 20; i++) await put(a, `/${i}`)
    await a.update()
    const key = a.key
    await a.close()

    const s1 = mine.replicate(true)
    const s2 = theirs.replicate(false)
    s1.on('error', () => {})
    s2.on('error', () => {})
    s1.pipe(s2).pipe(s1)
    const b = await drive(theirs, key, 'm')
    clean = async () => {
      s1.destroy()
      s2.destroy()
      await b.close()
      await a.close()
      await mine.close()
      await theirs.close()
      await rm(dir, { recursive: true, force: true })
    }
    expect(await has(b, '/19')).toBe(true)

    a = await drive(mine, key, 'n')
    expect(a.writable).toBe(true)
    await put(a, '/later')
    expect(await has(b, '/later')).toBe(true)

    // Closed and opened again without waiting for the close, as a click on an idle drive does.
    const closing = a.close()
    a = await drive(mine, key, 'n')
    await closing
    await put(a, '/again')
    expect(await has(b, '/again')).toBe(true)
  }, 20000)
})
