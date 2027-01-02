// The Android TV app's own parts (ADR-0065): what the TV's backend gives the TV mode page, a phone as
// the TV's remote, and what the built app needs to be one (the manifest, the page's files).

import { describe, it, expect, vi } from 'vitest'
import { createRequire } from 'module'
import fs from 'fs'
import os from 'os'
import path from 'path'
import vm from 'vm'
import { createTv } from '../../mobile/backend/lib/tv.mjs'
import { createRemoteScreen } from '../../mobile/backend/lib/remote-screen.mjs'
import { TV_PHONE_JS, tvPhoneScript, scriptJson } from '../../mobile/lib/tvPhone.ts'
import { TV_PAGE } from '../../mobile/lib/tvPage.ts'
import { makeProgress, progressPath, PROGRESS_PREFIX } from '../../shared/media.mjs'
import { REMOTE, padFrame } from '../../shared/remote-pad.mjs'

const require_ = createRequire(path.join(process.cwd(), 'mobile', 'package.json'))
const inline = (rec) => ({ value: { value: Buffer.from(JSON.stringify(rec)).toString('base64') } })
const json = (v) => Buffer.from(JSON.stringify(v))

describe('what the TV mode page gets', () => {
  const KEY = 'a'.repeat(64)
  const PERSON = 'b'.repeat(64)
  const GONE = 'c'.repeat(64)
  const files = {
    [KEY]: { '/index.json': json({ title: ' Moonbeam ', type: 'game', app: { kind: 'game', players: 2, cover: '/cover.svg' } }), '/cover.svg': Buffer.from('<svg/>') },
    [PERSON]: { '/index.json': json({ title: 'Sam', type: 'walled.garden/person' }) }
  }
  function tv ({ writable = true, records = new Map(), drives = [{ key: KEY, type: 'autobase' }], ...more } = {}) {
    const ops = []
    const base = {
      writable,
      append: async (op) => { ops.push(op) },
      update: async () => {},
      view: {
        get: async (p) => (records.has(p) ? inline(records.get(p)) : null),
        createReadStream: async function * ({ gte }) { for (const [k, v] of records) if (k.startsWith(gte)) yield inline(v) }
      }
    }
    const manager = {
      open: async (type, key) => {
        const have = files[key.toString('hex')]
        if (!have) return new Promise(() => {})
        return { reader: { read: async (p) => have[p] || null } }
      }
    }
    const it = createTv({ vaultOf: () => base, assets: { list: async () => ({ assets: [{ id: 'film' }], canAdd: true }) }, drivesOf: async () => drives, manager, ...more })
    return { it, ops }
  }

  it('the files, the drives that are apps, and where each file was left', async () => {
    const left = makeProgress({ id: 'film', at: 60, of: 600 })
    const { it: t } = tv({
      drives: [{ key: KEY, type: 'autobase' }, { key: PERSON, type: 'autobase' }],
      records: new Map([[progressPath('film'), left], [progressPath('elsewhere'), makeProgress({ id: 'elsewhere', at: 60, of: 600 })]])
    })
    const home = await t.home('space')
    expect(home.assets).toHaveLength(1)
    expect(home.apps.map((a) => [a.title, a.url])).toEqual([['Moonbeam', `hyper://${KEY}/`]])
    expect(Object.keys(home.progress)).toEqual(['film'])
    expect(Buffer.from(await t.cover(KEY), 'base64').toString()).toBe('<svg/>')
  })

  it('doesn’t wait long for a drive nobody has', async () => {
    vi.useFakeTimers()
    try {
      const onLate = vi.fn()
      const { it: t } = tv({ drives: [{ key: KEY, type: 'autobase' }, { key: GONE, type: 'autobase' }], onLate })
      const home = t.home('space')
      await vi.advanceTimersByTimeAsync(2600)
      expect((await home).apps).toHaveLength(1)
      expect(onLate).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(10_000)
      expect(onLate).toHaveBeenCalledTimes(1)
    } finally { vi.useRealTimers() }
  })

  it('keeps and forgets a place in the Vault, and says so when it can’t write one yet', async () => {
    const { it: t, ops } = tv()
    await t.saveProgress({ id: 'film', at: 30, of: 600 })
    await t.forgetProgress('film')
    expect(ops.map((o) => [o.op, o.path])).toEqual([['put', PROGRESS_PREFIX + 'film.json'], ['del', PROGRESS_PREFIX + 'film.json']])
    await expect(tv({ writable: false }).it.saveProgress({ id: 'film', at: 1, of: 2 })).rejects.toThrow('can’t write')
  })

  it('serves the page’s files and nothing beside them', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nomad-tv-page-'))
    const dir = path.join(root, 'tv')
    fs.mkdirSync(dir)
    fs.writeFileSync(path.join(dir, 'index.html'), '<p>tv</p>')
    fs.writeFileSync(path.join(root, 'secret.html'), 'no')
    let serve
    const { it: t } = tv({ streams: { addSite: async (fn) => { serve = fn; return 'http://127.0.0.1:1/s/x/' } }, fs, roots: [root] })
    expect(await t.page(dir)).toBe('http://127.0.0.1:1/s/x/')
    expect(serve('index.html')).toMatchObject({ size: 9, mime: 'text/html; charset=utf-8' })
    expect(serve('../secret.html')).toBe(null)
    expect(serve('nothing.js')).toBe(null)
    await expect(t.page('/etc')).rejects.toThrow()
  })
})

describe('a phone as the TV’s remote', () => {
  function screen () {
    const sent = []
    const events = []
    let hooks
    const s = createRemoteScreen({
      makeLink: (opts) => { hooks = opts; return { send: (key, f) => sent.push([key, f]), install () {}, reset () {} } },
      ownName: async () => 'Living room',
      emit: (e) => events.push(e)
    })
    return { s, sent, events, frame: (f, key = 'phone1') => hooks.onFrame(key, f), peer: (up) => hooks.onPeer('phone1', up) }
  }

  it('hears nothing from a phone until it is used as the remote', () => {
    const { frame, events } = screen()
    frame(padFrame({ buttons: ['ok'] }))
    frame({ t: REMOTE.TEXT, text: 'hi', done: false })
    expect(events).toEqual([])
  })

  it('gives the page each press once, and lets go when the phone goes', () => {
    const { frame, events, peer } = screen()
    frame({ t: REMOTE.USE, name: 'Pixel' })
    frame(padFrame({ buttons: ['ok'] }))
    frame(padFrame({ buttons: ['ok', 'up'] }))
    frame(padFrame({ buttons: ['home'] }))
    peer(false)
    expect(events[0]).toEqual({ kind: 'phone', name: 'Pixel' })
    expect(events.filter((e) => e.kind === 'pad').map((e) => e.pressed)).toEqual([['ok'], ['up'], ['home']])
    expect(events.filter((e) => e.kind === 'tv')).toHaveLength(1)
    expect(events.at(-1)).toEqual({ kind: 'gone', id: 'phone1' })
  })

  it('hands on what was said into the phone', () => {
    const { frame, events } = screen()
    frame({ t: REMOTE.USE, name: 'Pixel' })
    frame({ t: REMOTE.SAY, text: 'Show my music' })
    expect(events.at(-1)).toEqual({ kind: 'say', text: 'Show my music' })
  })

  it('tells the phone its name and what is on', async () => {
    const { s, frame, sent } = screen()
    frame({ t: REMOTE.USE, name: 'Pixel' })
    await s.handle({ action: 'screen', screen: 'tv', title: 'Music', field: null })
    expect(sent.at(-1)).toEqual(['phone1', expect.objectContaining({ name: 'Living room', screen: 'tv', title: 'Music' })])
    await expect(s.handle({ action: 'pad' })).rejects.toThrow('not a remote')
  })

  // The page's side, with just enough of a window.
  function page (active = null) {
    const posted = []
    const players = []
    const document = { title: 'Music', activeElement: active, body: {}, addEventListener () {}, querySelector: () => players[0] || null, querySelectorAll: () => players }
    const win = { document, ReactNativeWebView: { postMessage: (m) => posted.push(JSON.parse(m)) } }
    const box = vm.createContext({ ...win, window: win, setTimeout, clearTimeout, KeyboardEvent: class { constructor (type, o) { Object.assign(this, { type }, o) } } })
    vm.runInContext(TV_PHONE_JS, box)
    return { win, posted, players, run: (e) => vm.runInContext(tvPhoneScript(e), box) }
  }

  it('is one more controller to nomad.input, once', () => {
    const { win, run } = page()
    const wake = win.__nomadPads.wake = vi.fn()
    const pad = { id: 'p', buttons: [] }
    run({ kind: 'pad', id: 'p', pad, pressed: [] })
    run({ kind: 'pad', id: 'p', pad, pressed: [] })
    expect(win.__nomadPads.pads).toHaveLength(1)
    expect(wake).toHaveBeenCalledTimes(2)
    run({ kind: 'gone', id: 'p' })
    expect(win.__nomadPads.pads).toHaveLength(0)
  })

  it('works a page that takes no controllers with keys, and leaves one that does alone', () => {
    const el = { keys: [], dispatchEvent (e) { this.keys.push(e.type + ' ' + e.key); return true }, click () { this.keys.push('click') } }
    const { win, run } = page(el)
    run({ kind: 'pad', id: 'p', pad: { id: 'p' }, pressed: ['ok'] })
    expect(el.keys).toEqual(['keydown Enter', 'keyup Enter', 'click'])
    win.__nomadPads.used = true
    run({ kind: 'pad', id: 'p', pad: { id: 'p' }, pressed: ['up'] })
    expect(el.keys).toHaveLength(3)
  })

  it('makes the players louder and quieter, no further than they go', () => {
    const { players, run } = page()
    players.push({ volume: 0.95, muted: true })
    run({ kind: 'volume', by: 0.1 })
    expect(players[0]).toEqual({ volume: 1, muted: false })
  })

  it('never lets what is typed end the script it travels in', () => {
    expect(scriptJson('</script>\u2028')).toBe('"\\u003c/script>\\u2028"')
    expect(tvPhoneScript({ kind: 'phone', name: 'x' })).toBe('')
  })
})

describe('the app as Android sees it', () => {
  it('is on a TV’s home screen, and needs nothing a TV lacks', async () => {
    const plugin = require_('./plugins/withAndroidTv.js')
    const { AndroidConfig } = require_('@expo/config-plugins')
    const app = JSON.parse(fs.readFileSync('mobile/app.json', 'utf8')).expo
    expect(app.plugins).toContain('./plugins/withAndroidTv')
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nomad-tv-manifest-'))
    const config = plugin({ name: 'Nomad', slug: 'nomad', android: { package: 'x.y' } })
    const manifest = {
      'uses-feature': [{ $: { 'android:name': 'android.hardware.camera' } }],
      application: [{
        $: { 'android:name': '.MainApplication' },
        activity: [{ $: { 'android:name': '.MainActivity' }, 'intent-filter': [{ action: [{ $: { 'android:name': 'android.intent.action.MAIN' } }], category: [{ $: { 'android:name': 'android.intent.category.LAUNCHER' } }] }] }]
      }]
    }
    const request = { projectRoot: path.resolve('mobile'), platformProjectRoot: root, platform: 'android', modName: 'manifest', introspect: false }
    const out = await config.mods.android.manifest({ ...config, modResults: { manifest }, modRequest: { ...request, nextMod: async (c) => c } })
    const m = out.modResults.manifest
    expect(m['uses-feature'].length).toBeGreaterThan(5)
    expect(m['uses-feature'].every((f) => f.$['android:required'] === 'false')).toBe(true)
    expect(new Set(m['uses-feature'].map((f) => f.$['android:name'])).size).toBe(m['uses-feature'].length)
    expect(AndroidConfig.Manifest.getMainActivityOrThrow(out.modResults)['intent-filter'][0].category.map((c) => c.$['android:name'])).toContain('android.intent.category.LEANBACK_LAUNCHER')
    expect(m.application[0].$['android:banner']).toBe('@drawable/tv_banner')
    // Google TV's banner is 320x180: a PNG says its size at byte 16.
    const png = fs.readFileSync('mobile/assets/images/tv-banner.png')
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([320, 180])
  })

  // The film reader asks for exact pieces, in many places at once: more than it asked for breaks it.
  it('reads a file in the pieces its page asks for', async () => {
    const asked = []
    const ranges = []
    vi.stubGlobal('window', { ReactNativeWebView: { postMessage: (m) => { const { id, name } = JSON.parse(m); asked.push(name); queueMicrotask(() => window.__tvReply(id, true, { url: 'http://127.0.0.1:1/a/token' })) } } })
    vi.stubGlobal('fetch', async (_, { headers }) => { ranges.push(headers.Range); return new Response(new Uint8Array(3), { status: 206, headers: { 'Content-Range': 'bytes 0-2/900' } }) })
    await import('../../app/userland/tv/js/on-tv.ts')
    const { vault } = window.nomad
    const got = await Promise.all([vault.assetChunk('film', { start: 897, length: 3 }), vault.assetChunk('film', { start: 0, length: 3 }), vault.assetChunk('film')])
    vi.unstubAllGlobals()
    expect(ranges).toEqual(['bytes=897-899', 'bytes=0-2', 'bytes=0-4194303'])
    expect(got[0].size).toBe(900)
    expect(asked).toEqual(['assetStream'])
  })

  it('carries every file its TV mode page asks for', () => {
    const names = Object.keys(TV_PAGE)
    expect(names).toContain('index.html')
    const html = TV_PAGE['index.html']
    for (const [, src] of html.matchAll(/(?:src|href)="([^"#:]+)"/g)) expect(names).toContain(src.replace(/^\.?\//, ''))
  })
})
