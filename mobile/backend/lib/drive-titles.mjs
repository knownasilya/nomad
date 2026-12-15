// The names My Library shows for the drives it lists: each drive's own title (index.json `title`,
// else index.html's <title>, else index.md's first heading; readDriveTitle in drive-manager.mjs),
// read when the Library opens, so a drive shows its name before anyone opens it here. A Space's
// registry (/drives.json) lists drives by key only, and a drive added on another Device was never
// opened on this phone, so without this it showed its key.
//
// The UI sends [{ key, type?, ns? }] and keeps the answers (mobile/lib/driveTitles.ts). A drive that
// is on this phone answers at once; one that isn't waits on the swarm, up to the time limit, and is
// asked again the next time. A registry entry with no type is a Hyperdrive (desktop's rule), but an
// older one may be an Autobase, so the other type is tried when the first gives no title.

import b4a from 'b4a'
import { readDriveTitle } from './drive-manager.mjs'
import { widgetTitles } from './home-widgets.mjs'
import { DRIVE_AUTOBASE, DRIVE_HYPERDRIVE } from '../../rpc-commands.mjs'

const OPEN_TIMEOUT = 12000
const READ_TIMEOUT = 3000
const BUDGET = 20000
const PARALLEL = 4
const MAX_DRIVES = 100

const isKey = (k) => typeof k === 'string' && /^[0-9a-f]{64}$/i.test(k)
const isType = (t) => t === DRIVE_AUTOBASE || t === DRIVE_HYPERDRIVE

export function createDriveTitles (manager, { openTimeout = OPEN_TIMEOUT, budget = BUDGET } = {}) {
  // One drive's title with the given type, or null. A structure this call opened for a type that
  // turns out wrong is closed again; one that was already open (a tab shows it) is left alone.
  async function titleAs (type, key, ns, deadline) {
    const ck = manager.cacheKey(type, key)
    const wasOpen = manager.drives.has(ck)
    const left = Math.min(openTimeout, deadline - Date.now())
    if (left <= 0) return null
    const entry = await withTimeout(manager.open(type, b4a.from(key, 'hex'), () => {}, ns || null), left)
    if (!entry || !entry.reader) return null
    const title = await withTimeout(readDriveTitle(entry.reader), READ_TIMEOUT)
    // The widgets it offers for the home page (ADR-0060), for the row's "3 widgets".
    const widgets = widgetTitles(await withTimeout(entry.reader.read('/index.json').catch(() => null), READ_TIMEOUT))
    return typeof title === 'string' && title ? { title, widgets, wasOpen } : { title: null, wasOpen }
  }

  async function one ({ key, type, ns }, deadline) {
    const order = isType(type) ? [type] : [DRIVE_HYPERDRIVE, DRIVE_AUTOBASE]
    for (let i = 0; i < order.length; i++) {
      const t = order[i]
      const got = await titleAs(t, key, ns, deadline).catch(() => null)
      if (got && got.title) return got.widgets?.length ? { key, title: got.title, type: t, widgets: got.widgets } : { key, title: got.title, type: t }
      // Only an unknown type is tried both ways: free the wrong one so it doesn't stay in the swarm.
      if (i < order.length - 1 && got && !got.wasOpen) {
        try { manager.release(t, key) } catch {}
      }
    }
    return null
  }

  return {
    /** Titles of `drives` ([{ key, type?, ns? }]): { titles: [{ key, title, type, widgets }], missing }. */
    async titles (drives) {
      const seen = new Set()
      const list = (Array.isArray(drives) ? drives : [])
        .filter((d) => d && isKey(d.key) && !seen.has(d.key.toLowerCase()) && seen.add(d.key.toLowerCase()))
        .map((d) => ({ key: d.key.toLowerCase(), type: d.type, ns: typeof d.ns === 'string' && d.ns ? d.ns : null }))
        .slice(0, MAX_DRIVES)
      const deadline = Date.now() + budget
      const titles = []
      let next = 0
      const worker = async () => {
        while (next < list.length && Date.now() < deadline) {
          const d = list[next++]
          const got = await one(d, deadline)
          if (got) titles.push(got)
        }
      }
      await Promise.all(Array.from({ length: Math.min(PARALLEL, list.length) }, worker))
      return { titles, missing: list.length - titles.length }
    }
  }
}

// Resolves null on timeout or error.
function withTimeout (p, ms) {
  let t
  return Promise.race([
    Promise.resolve(p).catch(() => null),
    new Promise((resolve) => { t = setTimeout(() => resolve(null), ms) })
  ]).finally(() => clearTimeout(t))
}
