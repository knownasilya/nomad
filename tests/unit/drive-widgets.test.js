// A drive's widgets on the home page (ADR-0060): shared/drive-widgets.mjs, what an index.json may
// list and how each mode stays fresh; the card that shows one (shared/home-layout.mjs); and the home
// page's copy of the frame rules (app/userland/desktop/js/lib/widget-frame.js).

import { describe, it, expect } from 'vitest'
import * as dw from '../../shared/drive-widgets.mjs'
import * as hl from '../../shared/home-layout.mjs'
import * as page from '../../app/userland/desktop/js/lib/widget-frame.js'
import { dashboardGuide } from '../../app/bg/ai/search-execute.mjs'

const KEY = 'cd'.repeat(32)
const T0 = '2026-12-15T10:00:00.000Z'
const T1 = '2026-12-15T11:00:00.000Z'

describe('what an index.json lists', () => {
  it('cleans each widget, with defaults', () => {
    expect(dw.manifestWidgets({ widgets: [{ id: 'latest', src: '/widgets/latest.html' }] })).toEqual([
      { id: 'latest', title: 'latest', src: '/widgets/latest.html', refresh: 'static', height: 200 },
    ])
    expect(
      dw.manifestWidgets({
        widgets: [
          {
            id: 'scores',
            title: '  Today’s   scores ',
            description: 'The league table',
            src: '/w/scores.html?compact=1',
            refresh: 'polled',
            interval: 300,
            height: 320,
            wide: true,
          },
        ],
      })
    ).toEqual([
      {
        id: 'scores',
        title: 'Today’s scores',
        description: 'The league table',
        src: '/w/scores.html?compact=1',
        refresh: 'polled',
        interval: 300,
        height: 320,
        wide: true,
      },
    ])
  })

  it('keeps a polled interval and a height in bounds', () => {
    const one = (w) => dw.manifestWidgets({ widgets: [{ id: 'a', src: '/a.html', ...w }] })[0]
    expect(one({ refresh: 'polled', interval: 5 }).interval).toBe(dw.MIN_INTERVAL)
    expect(one({ refresh: 'polled', interval: 1e9 }).interval).toBe(dw.MAX_INTERVAL)
    expect(one({ refresh: 'polled', interval: 'soon' }).interval).toBe(dw.DEFAULT_INTERVAL)
    expect(one({ refresh: 'polled' }).interval).toBe(dw.DEFAULT_INTERVAL)
    // Only a polled widget has one.
    expect(one({ refresh: 'live', interval: 300 }).interval).toBeUndefined()
    expect(one({ height: 2 }).height).toBe(dw.MIN_HEIGHT)
    expect(one({ height: 5000 }).height).toBe(dw.MAX_HEIGHT)
    expect(one({ height: true }).height).toBe(dw.DEFAULT_HEIGHT)
  })

  it('takes an unknown mode as static, and reload: false only on a live widget', () => {
    const one = (w) => dw.manifestWidgets({ widgets: [{ id: 'a', src: '/a.html', ...w }] })[0]
    expect(one({ refresh: 'realtime' }).refresh).toBe('static')
    expect(one({ refresh: 'live', reload: false }).reload).toBe(false)
    expect(one({ refresh: 'live' }).reload).toBeUndefined()
    expect(one({ refresh: 'polled', reload: false }).reload).toBeUndefined()
  })

  it('leaves out what isn’t a widget, repeats, and more than twelve', () => {
    const widgets = [
      null,
      'latest',
      { id: 'Bad Id', src: '/a.html' },
      { id: 'nosrc' },
      { id: 'ok', src: '/a.html' },
      { id: 'ok', src: '/b.html' },
      ...Array.from({ length: 20 }, (_, i) => ({ id: `w${i}`, src: '/w.html' })),
    ]
    const got = dw.manifestWidgets({ widgets })
    expect(got).toHaveLength(dw.MAX_WIDGETS)
    expect(got[0]).toMatchObject({ id: 'ok', src: '/a.html' })
    expect(dw.manifestWidgets({})).toEqual([])
    expect(dw.manifestWidgets(null)).toEqual([])
    expect(dw.manifestWidgets({ widgets: 'yes' })).toEqual([])
  })

  it('takes a page only from inside the drive', () => {
    for (const bad of [
      'widget.html',
      '//evil.example/w.html',
      'https://evil.example/w.html',
      'hyper://' + KEY + '/w.html',
      '/../w.html',
      '/a/%2e%2e/w.html',
      '/a/./w.html',
      '/a\\b.html',
      '/a b.html',
      '/a/%zz',
      '/' + 'x'.repeat(400),
      '',
      42,
    ]) {
      expect(dw.cleanSrc(bad), String(bad)).toBeNull()
    }
    expect(dw.cleanSrc('/widgets/a.html')).toBe('/widgets/a.html')
    expect(dw.cleanSrc(' /a.html#top ')).toBe('/a.html#top')
    expect(dw.cleanSrc('/a.html?x=../y')).toBe('/a.html?x=../y')
  })
})

describe('the card that shows one', () => {
  const widget = { id: 'latest', title: 'Latest posts', src: '/w/latest.html', refresh: 'live', height: 240 }

  it('keeps the drive, the widget and its drive’s title, and no program', () => {
    const ref = dw.widgetRef(KEY, { ...widget, description: 'Not kept' }, 'Garden blog')
    expect(ref).toEqual({ drive: KEY, ...widget, driveTitle: 'Garden blog' })
    const card = hl.makeWidgetCard('mwcabc1234', ref, T0)
    expect(card).toMatchObject({ type: hl.CARD_TYPE, id: 'mwcabc1234', title: 'Latest posts', widget: ref })
    expect(card.source).toBeUndefined()
    expect(hl.isCard(card)).toBe(true)
    expect(hl.isWidgetCard(card)).toBe(true)
    expect(() => dw.widgetRef('nope', widget)).toThrow()
    expect(() => dw.widgetRef(KEY, { id: 'x' })).toThrow()
  })

  it('starts wide when the drive says so, and keeps the user’s changes', () => {
    const ref = dw.widgetRef(KEY, { ...widget, wide: true })
    const card = hl.makeWidgetCard('mwcabc1234', ref, T0)
    expect(card.wide).toBe(true)
    const narrow = hl.makeCard({ id: card.id, wide: false }, card, T1)
    expect(narrow.widget).toEqual(card.widget)
    expect(narrow.createdAt).toBe(T0)
    const renamed = hl.makeCard({ id: card.id, title: 'Blog' }, card, T1)
    expect(renamed.title).toBe('Blog')
  })

  it('never gets a program', () => {
    const card = hl.makeWidgetCard('mwcabc1234', dw.widgetRef(KEY, widget), T0)
    expect(() => hl.makeCard({ id: card.id, source: 'root = Stack([])' }, card, T1)).toThrow(/drive’s own widget|drive's own widget/)
  })

  it('isn’t a card when its widget is broken', () => {
    const card = hl.makeWidgetCard('mwcabc1234', dw.widgetRef(KEY, widget), T0)
    expect(hl.isCard({ ...card, widget: { ...card.widget, src: '../x' } })).toBe(false)
    expect(hl.isCard({ ...card, widget: { ...card.widget, drive: 'private' } })).toBe(false)
  })

  it('is found by its drive and id, so it isn’t added twice', () => {
    const card = hl.makeWidgetCard('mwcabc1234', dw.widgetRef(KEY, widget), T0)
    expect(dw.widgetCardOf([card], KEY, 'latest')).toBe(card)
    expect(dw.widgetCardOf([card], KEY, 'other')).toBeNull()
  })

  it('moves into a shared Space with the rest of the home page', () => {
    const card = hl.makeWidgetCard('mwcabc1234', dw.widgetRef(KEY, widget), T0)
    expect(hl.shareHomePaths({ home: { cards: [card] } })).toEqual([{ path: '/home/cards/mwcabc1234.json', value: card }])
  })

  it('shows the AI whose it is, with no program', () => {
    const card = hl.makeWidgetCard('mwcabc1234', dw.widgetRef(KEY, widget), T0)
    const seen = hl.homeForModel(null, [card])
    expect(seen.cards).toEqual([
      { id: 'mwcabc1234', title: 'Latest posts', widget: { drive: `hyper://${KEY}/`, id: 'latest', refresh: 'live' } },
    ])
    expect(dashboardGuide().markdown).toContain("### A drive's widget")
  })

  it('follows what the drive lists now', () => {
    const ref = dw.widgetRef(KEY, widget, 'Garden blog')
    // Couldn't read the drive: the card's own copy.
    expect(dw.currentWidget(ref, null)).toEqual(ref)
    // The drive changed it.
    expect(dw.currentWidget(ref, [{ ...widget, refresh: 'polled', interval: 600 }], 'Garden')).toMatchObject({
      refresh: 'polled',
      interval: 600,
      driveTitle: 'Garden',
    })
    // The drive no longer lists it.
    expect(dw.currentWidget(ref, [])).toEqual({ ...ref, gone: true })
  })
})

describe('how each mode stays fresh', () => {
  it('loads a polled widget again after its interval', () => {
    expect(dw.nextLoadAt({ refresh: 'polled', interval: 300 }, 1000)).toBe(301000)
    expect(dw.nextLoadAt({ refresh: 'static' }, 1000)).toBeNull()
    expect(dw.nextLoadAt({ refresh: 'live' }, 1000)).toBeNull()
  })

  it('loads a live widget again after a change, not more than every ten seconds', () => {
    const live = { refresh: 'live' }
    expect(dw.liveReloadAt(live, 0, 50000)).toBe(50000)
    expect(dw.liveReloadAt(live, 45000, 50000)).toBe(45000 + dw.LIVE_RELOAD_MS)
    expect(dw.liveReloadAt({ refresh: 'live', reload: false }, 0, 50000)).toBeNull()
    expect(dw.liveReloadAt({ refresh: 'polled' }, 0, 50000)).toBeNull()
  })

  it('says how in words', () => {
    expect(dw.refreshLabel({ refresh: 'live' })).toBe('Live')
    expect(dw.refreshLabel({ refresh: 'polled', interval: 900 })).toBe('Updates every 15 minutes')
    expect(dw.refreshLabel({ refresh: 'polled', interval: 3600 })).toBe('Updates every hour')
    expect(dw.refreshLabel({ refresh: 'polled', interval: 7200 })).toBe('Updates every 2 hours')
    expect(dw.refreshLabel({ refresh: 'polled', interval: 60 })).toBe('Updates every minute')
    expect(dw.refreshLabel({ refresh: 'static' })).toBe('Updates when you refresh it')
  })

  it('takes a height the widget asks for, in bounds', () => {
    expect(dw.heightRequest({ nomadWidget: { height: 333.4 } })).toBe(333)
    expect(dw.heightRequest({ nomadWidget: { height: 9999 } })).toBe(dw.MAX_HEIGHT)
    expect(dw.heightRequest({ nomadWidget: { height: 1 } })).toBe(dw.MIN_HEIGHT)
    expect(dw.heightRequest({ nomadWidget: { height: '300' } })).toBeNull()
    expect(dw.heightRequest('height=300')).toBeNull()
    expect(dw.heightRequest(null)).toBeNull()
  })

  it('loads the page from its drive only', () => {
    expect(dw.widgetUrl({ drive: KEY, src: '/w.html' })).toBe(`hyper://${KEY}/w.html`)
    expect(() => dw.widgetUrl({ drive: KEY, src: '//x/w.html' })).toThrow()
  })
})

describe('the frame', () => {
  it('runs the drive’s scripts in its own origin, with no dialogs, downloads or powerful features', () => {
    const flags = dw.FRAME_SANDBOX.split(' ')
    expect(flags).toContain('allow-scripts')
    expect(flags).not.toContain('allow-modals')
    expect(flags).not.toContain('allow-downloads')
    expect(flags).not.toContain('allow-top-navigation')
    expect(flags).toContain('allow-top-navigation-by-user-activation')
    for (const f of ['camera', 'microphone', 'geolocation', 'payment']) expect(dw.FRAME_ALLOW).toContain(`${f} 'none'`)
  })

  it('is the same in the home page’s copy', () => {
    for (const k of [
      'FRAME_SANDBOX',
      'FRAME_ALLOW',
      'MIN_INTERVAL',
      'MAX_INTERVAL',
      'DEFAULT_INTERVAL',
      'MIN_HEIGHT',
      'MAX_HEIGHT',
      'DEFAULT_HEIGHT',
      'LIVE_RELOAD_MS',
    ]) {
      expect(page[k], k).toEqual(dw[k])
    }
    const cases = [
      { refresh: 'live' },
      { refresh: 'live', reload: false },
      { refresh: 'polled', interval: 300 },
      { refresh: 'polled', interval: 5400 },
      { refresh: 'static' },
    ]
    for (const w of cases) {
      expect(page.refreshLabel(w)).toBe(dw.refreshLabel(w))
      expect(page.nextLoadAt(w, 1000)).toBe(dw.nextLoadAt(w, 1000))
      expect(page.liveReloadAt(w, 5000, 9000)).toBe(dw.liveReloadAt(w, 5000, 9000))
    }
    for (const data of [{ nomadWidget: { height: 250 } }, { nomadWidget: { height: 1e5 } }, null]) {
      expect(page.heightRequest(data)).toBe(dw.heightRequest(data))
    }
    expect(page.widgetUrl({ drive: KEY, src: '/w.html' })).toBe(dw.widgetUrl({ drive: KEY, src: '/w.html' }))
    expect(page.frameHeight({ height: 9999 })).toBe(dw.MAX_HEIGHT)
  })
})

describe("My Library's drives: where widgets are", () => {
  const A = 'a'.repeat(64);
  const B = 'b'.repeat(64);
  const S1 = '1'.repeat(64);
  const S2 = '2'.repeat(64);
  const ref = (drive, id, title) => ({ drive, id, title, src: `/w/${id}.html`, refresh: 'static', height: 200 });

  it('groups cards by drive, then Space, in order', () => {
    const places = dw.widgetPlaces([
      { space: S1, name: 'Personal', cards: [
        { id: 'c1', title: 'Latest posts', widget: ref(A, 'latest', 'Latest posts') },
        { id: 'c2', source: 'root = Card([])' },
        { id: 'c3', title: '', widget: ref(A, 'station', 'Weather station') },
      ] },
      { space: S2, name: 'Garden', cards: [
        { id: 'c4', title: 'Latest posts', widget: ref(A, 'latest', 'Latest posts') },
        { id: 'c5', title: 'Rota', widget: ref(B, 'rota', 'Rota') },
        { id: 'c6', widget: { drive: 'nope', id: 'x' } },
      ] },
    ]);
    expect(Object.keys(places).sort()).toEqual([A, B]);
    expect(places[A]).toEqual([
      { space: S1, name: 'Personal', widgets: ['Latest posts', 'Weather station'] },
      { space: S2, name: 'Garden', widgets: ['Latest posts'] },
    ]);
    expect(places[B]).toEqual([{ space: S2, name: 'Garden', widgets: ['Rota'] }]);
    expect(dw.widgetPlaces(null)).toEqual({});
  });

  it('says what a drive offers and where it shows', () => {
    const widgets = [{ title: 'Latest posts' }, { title: 'Weather station' }, { title: 'Rota' }];
    expect(dw.widgetBadges(widgets, [])).toEqual({
      has: { label: '3 widgets', detail: 'Widgets for the home page: Latest posts, Weather station and Rota' },
      on: null,
    });
    expect(dw.widgetBadges([{ title: 'Rota' }], null).has.label).toBe('1 widget');
    const one = dw.widgetBadges(widgets, [{ name: 'Personal', widgets: ['Latest posts', 'Rota'] }]);
    expect(one.on).toEqual({ label: 'On Personal’s home', detail: 'Latest posts and Rota on Personal’s home page.' });
    const two = dw.widgetBadges(null, [
      { name: 'Personal', widgets: ['Latest posts'] },
      { name: 'Garden', widgets: ['Rota'] },
    ]);
    expect(two.has).toBeNull();
    expect(two.on).toEqual({
      label: 'On 2 home pages',
      detail: 'Latest posts on Personal’s home page. Rota on Garden’s home page.',
    });
    expect(dw.widgetBadges([], [])).toEqual({ has: null, on: null });
  });
});

describe('what the AI is taught about widgets', async () => {
  const { splitGuides } = await import('../../app/bg/ai/search-execute.mjs')
  const { PERSONAL_PROMPT } = await import('../../app/bg/ai/api-reference.mjs')
  const guide = splitGuides().find((g) => g.id === 'drive-widgets')
  it('has a guide of its own, named from the home page guide and the personal prompt', () => {
    expect(guide).toBeTruthy()
    expect(dashboardGuide().markdown).toContain('guide:drive-widgets')
    expect(PERSONAL_PROMPT).toContain('guide:drive-widgets')
  })
  it('teaches the rules the drive is held to', () => {
    const md = guide.markdown
    for (const n of [dw.MIN_HEIGHT, dw.MAX_HEIGHT, dw.DEFAULT_HEIGHT, dw.MIN_INTERVAL, dw.MAX_INTERVAL, dw.DEFAULT_INTERVAL, dw.MAX_WIDGETS, dw.MAX_WIDGET_TITLE, dw.MAX_WIDGET_DESCRIPTION]) {
      expect(md).toContain(String(n))
    }
    for (const mode of dw.REFRESH_MODES) expect(md).toContain(`"${mode}"`)
    expect(md).toContain('nomadWidget')
  })
  it('its example is a valid manifest', () => {
    const json = /```json\n([\s\S]*?)```/.exec(guide.markdown)[1]
    const manifest = JSON.parse(json)
    expect(dw.manifestWidgets(manifest).map((w) => w.id)).toEqual(manifest.widgets.map((w) => w.id))
  })
  it('says which kind of card fits what', () => {
    const md = dashboardGuide().markdown
    expect(md).toContain('### Which kind of card')
    for (const k of ['pinDashboardCard', 'Query', 'setJobCard', 'guide:drive-widgets']) expect(md).toContain(k)
  })
})
