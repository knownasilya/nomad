// A drive's widget on the phone's home tab: the phone's copy of the frame rules
// (mobile/lib/widgetFrame.ts) answers like shared/drive-widgets.mjs, and a tap in a widget goes
// where it should.
import { describe, it, expect } from 'vitest'
import * as shared from '../../shared/drive-widgets.mjs'
import * as phone from '../../mobile/lib/widgetFrame.ts'

const KEY = 'ab'.repeat(32)

describe('phone widget frame rules', () => {
  it('keeps the same numbers', () => {
    for (const k of ['MIN_INTERVAL', 'MAX_INTERVAL', 'DEFAULT_INTERVAL', 'MIN_HEIGHT', 'MAX_HEIGHT', 'DEFAULT_HEIGHT', 'LIVE_RELOAD_MS']) {
      expect(phone[k]).toBe(shared[k])
    }
  })
  const widgets = [
    null,
    { refresh: 'static' },
    { refresh: 'live' },
    { refresh: 'live', reload: false },
    { refresh: 'polled' },
    { refresh: 'polled', interval: 60 },
    { refresh: 'polled', interval: 5400 },
    { refresh: 'polled', interval: 7200 },
    { refresh: 'polled', interval: 3600 },
    { refresh: 'polled', interval: 10 },
    { refresh: 'polled', interval: '300' },
  ]
  it.each(widgets)('labels and times %j the same', (w) => {
    expect(phone.refreshLabel(w)).toBe(shared.refreshLabel(w))
    expect(phone.nextLoadAt(w, 1000)).toBe(shared.nextLoadAt(w, 1000))
    expect(phone.liveReloadAt(w, 1000, 5000)).toBe(shared.liveReloadAt(w, 1000, 5000))
    expect(phone.liveReloadAt(w, 1000, 50000)).toBe(shared.liveReloadAt(w, 1000, 50000))
  })
  it('reads height asks the same way', () => {
    for (const d of [null, 'x', {}, { nomadWidget: {} }, { nomadWidget: { height: 10 } }, { nomadWidget: { height: 333.4 } }, { nomadWidget: { height: 9000 } }, { nomadWidget: { height: NaN } }, { nomadWidget: { height: '300' } }]) {
      expect(phone.heightRequest(d)).toBe(shared.heightRequest(d))
    }
  })
  it('sizes the frame like the desktop page', () => {
    for (const h of [undefined, 10, 250, 9000, '300', null]) {
      expect(phone.frameHeight({ height: h })).toBe(shared.manifestWidgets({ widgets: [{ id: 'a', src: '/a.html', height: h }] })[0]?.height ?? phone.DEFAULT_HEIGHT)
    }
  })
})

describe('a tap in a widget', () => {
  const page = 'http://127.0.0.1:4100/widgets/latest.html'
  it('loads its own page and its first redirect in place', () => {
    expect(phone.widgetNavigation({ url: page, isTopFrame: true }, page, KEY, true)).toBe('load')
    expect(phone.widgetNavigation({ url: 'http://127.0.0.1:4100/widgets/latest/', isTopFrame: true }, page, KEY, false)).toBe('load')
  })
  it('opens a later page of its drive as hyper:// in a tab', () => {
    expect(phone.widgetNavigation({ url: 'http://127.0.0.1:4100/posts/one/', isTopFrame: true }, page, KEY, true)).toEqual({ open: `hyper://${KEY}/posts/one/` })
  })
  it('opens web and hyper links in a tab, and nothing else', () => {
    expect(phone.widgetNavigation({ url: 'https://example.com/', isTopFrame: true }, page, KEY, true)).toEqual({ open: 'https://example.com/' })
    expect(phone.widgetNavigation({ url: 'http://127.0.0.1:4101/', isTopFrame: true }, page, KEY, true)).toBe('block')
    expect(phone.widgetNavigation({ url: 'http://localhost:8080/', isTopFrame: true }, page, KEY, true)).toBe('block')
    expect(phone.widgetNavigation({ url: 'intent://x#Intent;end', isTopFrame: true }, page, KEY, true)).toBe('block')
    expect(phone.widgetNavigation({ url: 'file:///sdcard/x', isTopFrame: true }, page, KEY, true)).toBe('block')
  })
  it('lets frames inside it load only from its drive', () => {
    expect(phone.widgetNavigation({ url: 'http://127.0.0.1:4100/chart.html', isTopFrame: false }, page, KEY, true)).toBe('load')
    expect(phone.widgetNavigation({ url: 'https://tracker.example/', isTopFrame: false }, page, KEY, true)).toBe('block')
    expect(phone.widgetNavigation({ url: 'http://127.0.0.1:41000/', isTopFrame: false }, page, KEY, true)).toBe('block')
  })
})
