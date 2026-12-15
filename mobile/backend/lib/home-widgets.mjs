// A drive's widgets on the phone (ADR-0060 amendment): the home tab draws the widget cards of the
// Space's home page, each the drive's page from the loopback gateway in its own WebView, and My
// Library says which drives' widgets are on which home pages. The rules are
// shared/drive-widgets.mjs; the cards are the Space's home page records (vault-apps.mjs homeCards),
// the ones desktop keeps.
//
// The phone never adds or removes a widget: that is desktop's home page, site info and the AI.

import b4a from 'b4a'
import * as dw from '../../../shared/drive-widgets.mjs'
import { DRIVE_AUTOBASE, DRIVE_HYPERDRIVE } from '../../rpc-commands.mjs'

const OPEN_TIMEOUT = 8000
const READ_TIMEOUT = 3000
const UPDATE_TIMEOUT = 1500

/**
 * @param {{ manager: any, gateway: any, homeCards: (space: string) => Promise<any[]>, allHomes: () => Promise<any[]> }} deps
 */
export function createHomeWidgets ({ manager, gateway, homeCards, allHomes }) {
  const types = new Map() // drive key → the type its index.json was found in

  // The drive's manifest and type: { type, manifest } or null when neither type gives one in time.
  async function manifestOf (key) {
    const kb = b4a.from(key, 'hex')
    const known = types.get(key)
    const order = known ? [known] : [DRIVE_AUTOBASE, DRIVE_HYPERDRIVE]
    for (const type of order) {
      const ck = manager.cacheKey(type, key)
      const wasOpen = manager.drives.has(ck)
      const entry = await withTimeout(manager.open(type, kb, () => {}, null).catch(() => null), OPEN_TIMEOUT)
      const buf = entry?.reader ? await withTimeout(entry.reader.read('/index.json').catch(() => null), READ_TIMEOUT) : null
      let manifest = null
      try { manifest = buf ? JSON.parse(b4a.toString(buf)) : null } catch {}
      if (manifest && typeof manifest === 'object') {
        types.set(key, type)
        return { type, manifest }
      }
      // A wrong guess at the type: don't keep it in the swarm.
      if (!known && !wasOpen) { try { manager.release(type, key) } catch {} }
    }
    return null
  }

  return {
    /**
     * The widget cards of the Space's home page, for the home tab: [{ id, title, widget, url,
     * drive, type }]. `widget` is the drive's widget as it lists it now (currentWidget, `gone` when
     * it no longer does); `url` is its page on the loopback gateway, or null when the drive
     * couldn't be read or dropped the widget.
     */
    async widgets (space) {
      const cards = (await homeCards(space)).filter((c) => dw.cleanWidgetRef(c.widget))
      const reads = new Map()
      for (const c of cards) {
        if (!reads.has(c.widget.drive)) reads.set(c.widget.drive, manifestOf(c.widget.drive).catch(() => null))
      }
      return Promise.all(cards.map(async (c) => {
        const got = await reads.get(c.widget.drive)
        const title = typeof got?.manifest?.title === 'string' ? got.manifest.title.trim().slice(0, 80) : ''
        const widget = dw.currentWidget(c.widget, got ? dw.manifestWidgets(got.manifest) : null, title)
        let url = null
        if (got && widget && !widget.gone) {
          url = await gateway.urlFor(got.type, widget.drive, dw.cleanSrc(widget.src) || '/').catch(() => null)
        }
        return { id: c.id, title: c.title || widget?.title || '', wide: !!c.wide, widget, url, drive: c.widget.drive, type: got?.type || null }
      }))
    },

    /**
     * How far each drive has got, so the home tab can load a live widget again when its drive
     * changes: { [key]: number | null }. `drives` is [{ key, type }] from widgets().
     */
    async versions (drives) {
      const out = {}
      await Promise.all((Array.isArray(drives) ? drives : []).map(async (d) => {
        const key = String(d?.key || '').toLowerCase()
        if (!dw.isDriveKey(key) || (d.type !== DRIVE_AUTOBASE && d.type !== DRIVE_HYPERDRIVE)) return
        const entry = manager.drives.get(manager.cacheKey(d.type, key))
        if (!entry?.drive) { out[key] = null; return }
        await withTimeout(Promise.resolve(entry.drive.update?.()).catch(() => {}), UPDATE_TIMEOUT)
        const v = d.type === DRIVE_AUTOBASE ? entry.drive.view?.version : entry.drive.version
        out[key] = typeof v === 'number' ? v : null
      }))
      return out
    },

    // Where each drive's widgets are on a home page (shared/drive-widgets.mjs widgetPlaces).
    async places () {
      return dw.widgetPlaces(await allHomes())
    }
  }
}

// What a drive's index.json lists, as My Library keeps it: the widgets' titles.
export function widgetTitles (buf) {
  let manifest = null
  try { manifest = buf ? JSON.parse(b4a.toString(buf)) : null } catch {}
  return dw.manifestWidgets(manifest).map((w) => w.title)
}

// Resolves null on timeout.
function withTimeout (p, ms) {
  let t
  return Promise.race([
    Promise.resolve(p).finally(() => clearTimeout(t)),
    new Promise((resolve) => { t = setTimeout(() => resolve(null), ms) })
  ])
}
