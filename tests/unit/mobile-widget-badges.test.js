// My Library's widget chips: the phone's copy (mobile/lib/widgetBadges.ts) answers like the shared
// rules (shared/drive-widgets.mjs), and the kept drive titles keep each drive's widgets.
import { describe, it, expect } from 'vitest'
import * as shared from '../../shared/drive-widgets.mjs'
import * as phone from '../../mobile/lib/widgetBadges.ts'
import { parseTitleCache, mergeTitles, MAX_KEPT_WIDGETS } from '../../mobile/lib/driveTitles.ts'

const KEY = 'c'.repeat(64)

describe('phone widget chips', () => {
  const cases = [
    [null, null],
    [[], []],
    [[{ title: 'Latest posts' }], null],
    [[{ title: 'A' }, { title: 'B' }, { title: 'C' }], [{ space: null, name: 'Personal', widgets: ['A', 'C'] }]],
    [null, [{ space: 'x', name: 'Personal', widgets: ['A'] }, { space: 'y', name: 'Garden', widgets: ['B'] }, { space: 'z', name: 'Empty', widgets: [] }]],
  ]
  it.each(cases)('answers like the shared rules (%#)', (widgets, places) => {
    expect(phone.widgetBadges(widgets, places)).toEqual(shared.widgetBadges(widgets, places))
  })
  it('lists names the same way', () => {
    for (const names of [[], ['A'], ['A', 'B'], ['A', 'B', 'C'], [' ', 'B'], null]) {
      expect(phone.listNames(names)).toBe(shared.listNames(names))
    }
  })
})

describe('kept drive titles keep their widgets', () => {
  it('merges and parses the widget titles', () => {
    const merged = mergeTitles({}, [{ key: KEY, title: 'Club', widgets: ['Latest posts', '', 5, 'Rota'] }], 1000)
    expect(merged[KEY]).toEqual({ title: 'Club', at: 1000, widgets: ['Latest posts', 'Rota'] })
    expect(parseTitleCache(JSON.stringify(merged))[KEY].widgets).toEqual(['Latest posts', 'Rota'])
    const many = mergeTitles({}, [{ key: KEY, title: 'Club', widgets: Array.from({ length: 20 }, (_, i) => 'W' + i) }], 1)
    expect(many[KEY].widgets).toHaveLength(MAX_KEPT_WIDGETS)
    expect(mergeTitles({}, [{ key: KEY, title: 'Club', widgets: [] }], 1)[KEY].widgets).toBeUndefined()
    expect(mergeTitles({}, [{ key: KEY, title: 'Club' }], 1)[KEY]).toEqual({ title: 'Club', at: 1 })
  })
})
