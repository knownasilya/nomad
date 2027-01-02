// A Device removed from a drive while it still had an ack to write looped for ever in Autobase, and the
// whole app with it: a TV or phone taken off in Settings → Devices froze (ADR-0065). Both apps patch
// Autobase (app/patches, mobile/patches); this fails by hanging if a patch stops applying.

import { describe, it, expect, afterEach } from 'vitest'
import { createRequire } from 'module'
import fs from 'fs'
import os from 'os'
import path from 'path'

const open = []
afterEach(async () => { for (const fn of open.splice(0)) await fn() })

describe.each(['app', 'mobile'])('Autobase in %s/', (where) => {
  it('gives up writing for a writer that was removed', async () => {
    const rq = createRequire(path.join(process.cwd(), where, 'package.json'))
    const Corestore = rq('corestore')
    const Autobase = rq('autobase')
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nomad-removed-'))
    const base = new Autobase(new Corestore(dir), null, { ackInterval: 0, open: (store) => store.get('view'), apply: async () => {} })
    await base.ready()
    await base.append('first')
    open.push(() => base.close())
    const writer = base.localWriter
    const idle = writer.idle
    writer.isRemoved = true
    writer.idle = () => false // what it had left was never written
    await base.append(null)
    expect(base._appending).toEqual([null])
    Object.assign(writer, { isRemoved: false, idle })
  })
})
