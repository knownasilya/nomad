// TV mode on an Android TV (ADR-0065): what desktop's nomad.tv gives nomad://tv
// (app/bg/web-apis/bg/tv.ts), from the same records, and the page itself, served on the loopback
// server the films stream from so both are one origin. The page is desktop's own
// (app/userland/tv/), bundled into lib/tvPage.ts; components/TvMode.tsx shows it.

import b4a from 'b4a'
import * as media from '../../../shared/media.mjs'
import { decodeInlineJson } from '../../../shared/fs-core.mjs'
import { DRIVE_AUTOBASE, DRIVE_HYPERDRIVE } from '../../rpc-commands.mjs'
import { inlineOp } from './vault.mjs'
import { localPathIn } from './assets.mjs'

const OPEN_MS = 8000
const READ_MS = 3000
const WAIT_MS = 2500 // the first home page waits this long for drives' titles; the rest come after
const AGAIN_MS = 60_000 // a drive nobody had is looked for again after this long
const MAX_COVER = 2 * 1024 * 1024
// Drives that are records about something, not an app to open on a TV (as desktop's).
const NOT_APPS = /^walled\.garden\/(person|calendar)$/
const TYPES = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', svg: 'image/svg+xml', b64: 'text/plain; charset=utf-8' }

/**
 * vaultOf()                 the Vault's Autobase, or null
 * drivesOf(space, ns)       the Space's drives: [{ key, type }]
 * onLate()                  drives' titles came after the home page was sent
 */
export function createTv ({ vaultOf, assets, drivesOf, manager, streams, fs, roots, onLate = () => {} }) {
  const manifests = new Map() // drive key -> { type, manifest, at }
  const reading = new Map()
  let site = null // { dir, url }

  async function readDrive (key, type, path) {
    const entry = await within(manager.open(type, b4a.from(key, 'hex'), () => {}, null), OPEN_MS)
    return entry?.reader ? within(entry.reader.read(path), READ_MS) : null
  }

  // A drive's index.json. A registry entry with no type may be either (lib/drive-titles.mjs).
  function manifestOf ({ key, type }) {
    const had = manifests.get(key)
    if (had && (had.manifest || Date.now() - had.at < AGAIN_MS)) return Promise.resolve(had)
    let job = reading.get(key)
    if (!job) {
      job = (async () => {
        let got = { type: type || DRIVE_HYPERDRIVE, manifest: null, at: 0 }
        for (const t of type ? [type] : [DRIVE_HYPERDRIVE, DRIVE_AUTOBASE]) {
          const buf = await readDrive(key, t, '/index.json')
          try {
            const m = buf && JSON.parse(b4a.toString(buf))
            if (m && typeof m === 'object') { got = { type: t, manifest: m, at: 0 }; break }
          } catch {}
        }
        got.at = Date.now()
        manifests.set(key, got)
        reading.delete(key)
        return got
      })()
      reading.set(key, job)
    }
    return job
  }

  async function appsOf (space, ns) {
    const drives = await drivesOf(space, ns).catch(() => [])
    const all = Promise.all(drives.map(manifestOf))
    const done = await within(all.then(() => true), WAIT_MS)
    if (!done) all.then(() => onLate(), () => {})
    return drives
      .map((d) => ({ key: d.key, got: manifests.get(d.key) }))
      .filter(({ got }) => got?.manifest && !NOT_APPS.test(got.manifest.type || ''))
      .map(({ key, got: { manifest: m } }) => ({
        key,
        url: `hyper://${key}/`,
        title: text(m.title) || 'Untitled',
        description: text(m.description),
        app: media.driveApp(m),
        type: text(m.type)
      }))
  }

  async function progressOf (ids) {
    const out = {}
    const base = vaultOf()
    for await (const node of base.view.createReadStream({ gte: media.PROGRESS_PREFIX, lt: media.PROGRESS_PREFIX + '\xff' })) {
      const p = decodeInlineJson(node.value, b4a)
      if (media.isProgress(p) && (ids.has(p.id) || p.kind === 'read')) out[p.id] = p
    }
    return out
  }

  function writable () {
    const base = vaultOf()
    if (!base.writable) throw new Error('This TV can’t write to your Vault yet')
    return base
  }

  return {
    // What the home page shows, as desktop's nomad.tv.home().
    async home (space, ns) {
      const [list, apps] = await Promise.all([assets.list(space), appsOf(space, ns)])
      return { assets: list.assets, canAdd: list.canAdd, apps, progress: await progressOf(new Set(list.assets.map((a) => a.id))) }
    },

    async progress (id) {
      const node = await vaultOf().view.get(media.progressPath(String(id)))
      const p = node && decodeInlineJson(node.value, b4a)
      return media.isProgress(p) ? p : null
    },

    async saveProgress (p) {
      const rec = media.makeProgress(p || {})
      const base = writable()
      await base.append(inlineOp(media.progressPath(rec.id), rec))
      await base.update()
      return rec
    },

    async forgetProgress (id) {
      const base = writable()
      await base.append({ op: 'del', path: media.progressPath(String(id)) })
      await base.update()
      return true
    },

    // A game's own picture: its manifest's app.cover. Base64, or null.
    async cover (key) {
      const got = manifests.get(String(key))
      const path = got?.manifest && media.driveApp(got.manifest)?.cover
      const buf = path ? await readDrive(String(key), got.type, path) : null
      return buf && buf.length <= MAX_COVER ? b4a.toString(buf, 'base64') : null
    },

    // The page's files, which the app wrote in `dir` (one of its own folders). -> its URL.
    async page (dir) {
      const root = localPathIn(roots, fs, String(dir || '')).replace(/\/+$/, '')
      if (site?.dir !== root) {
        const url = await streams.addSite((path) => {
          const type = TYPES[path.split('.').pop()]
          if (!type || path.split('/').includes('..')) return null
          const file = `${root}/${path}`
          try {
            const size = fs.statSync(file).size
            return { size, mime: type, stream: (start, end) => fs.createReadStream(file, { start, end }) }
          } catch {
            return null
          }
        })
        site = { dir: root, url }
      }
      return site.url
    }
  }
}

const text = (v) => (typeof v === 'string' ? v.trim().slice(0, 200) : '')

// null on a timeout or an error.
function within (job, ms) {
  let timer = null
  return Promise.race([
    Promise.resolve(job).catch(() => null),
    new Promise((resolve) => { timer = setTimeout(() => resolve(null), ms) })
  ]).finally(() => clearTimeout(timer))
}
