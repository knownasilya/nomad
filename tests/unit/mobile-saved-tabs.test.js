// The phone's open tabs survive the app closing (mobile/lib/savedTabs.ts): what is kept of each
// tab, and what is read back.

import { describe, it, expect } from 'vitest'
import { saveTab, saveSpaceTabs, parseSavedTabs, isBlank, MAX_STACK, MAX_TABS } from '../../mobile/lib/savedTabs.ts'

const web = (url) => ({ kind: 'web', url, session: 3, returnTo: [{ name: 'library' }] })
const tab = (id, stack, sp = stack.length - 1, extra = {}) => ({ id, title: `Tab ${id}`, stack, sp, ...extra })

describe('saveTab', () => {
  it('keeps the history and the entry on screen, without sessions or the screens it came from', () => {
    const kept = saveTab(tab('a', [{ kind: 'home', session: 0 }, web('https://a.example/'), web('https://a.example/2')], 1))
    expect(kept).toEqual({
      id: 'a',
      title: 'Tab a',
      stack: [{ kind: 'home' }, { kind: 'web', url: 'https://a.example/' }, { kind: 'web', url: 'https://a.example/2' }],
      sp: 1
    })
  })

  it("keeps a drive's type, and Desktop site", () => {
    const kept = saveTab(tab('d', [{ kind: 'hyper', url: 'hyper://abc/', driveType: 'autobase', ns: 'secret', detect: false }], 0, { desktop: true }))
    expect(kept).toEqual({ id: 'd', title: 'Tab d', stack: [{ kind: 'hyper', url: 'hyper://abc/', driveType: 'autobase' }], sp: 0, desktop: true })
  })

  it('keeps at most MAX_STACK entries, around the one on screen', () => {
    const stack = Array.from({ length: 60 }, (_, i) => web(`https://e.example/${i}`))
    const end = saveTab(tab('x', stack, 59))
    expect(end.stack).toHaveLength(MAX_STACK)
    expect(end.stack[end.sp].url).toBe('https://e.example/59')
    const middle = saveTab(tab('x', stack, 30))
    expect(middle.stack).toHaveLength(MAX_STACK)
    expect(middle.stack[middle.sp].url).toBe('https://e.example/30')
    expect(middle.stack.length - 1 - middle.sp).toBe(4) // a few forward entries stay
    const start = saveTab(tab('x', stack, 2))
    expect(start.stack[start.sp].url).toBe('https://e.example/2')
  })

  it('leaves out entries it cannot open again', () => {
    const kept = saveTab(tab('y', [{ kind: 'web' }, web('https://ok.example/')], 1))
    expect(kept.stack).toEqual([{ kind: 'web', url: 'https://ok.example/' }])
    expect(kept.sp).toBe(0)
    expect(saveTab(tab('z', [{ kind: 'web' }], 0))).toBeNull()
  })
})

describe('saveSpaceTabs', () => {
  it('keeps the tabs in order, with the active one', () => {
    const saved = saveSpaceTabs([tab('a', [web('https://a.example/')]), tab('b', [web('https://b.example/')])], 'b')
    expect(saved.tabs.map((t) => t.stack[0].url)).toEqual(['https://a.example/', 'https://b.example/'])
    expect(saved.active).toBe(1)
  })

  it('saves a Space with only one new tab as no tabs', () => {
    expect(saveSpaceTabs([tab('n', [{ kind: 'home', session: 0 }])], 'n')).toEqual({ tabs: [], active: 0 })
    expect(isBlank({ title: '', stack: [{ kind: 'home' }], sp: 0 })).toBe(true)
  })

  it('keeps the newest MAX_TABS, and the active tab with them', () => {
    const many = Array.from({ length: MAX_TABS + 10 }, (_, i) => tab(`t${i}`, [web(`https://t.example/${i}`)]))
    const saved = saveSpaceTabs(many, 't0')
    expect(saved.tabs).toHaveLength(MAX_TABS)
    expect(saved.tabs[saved.active].stack[0].url).toBe('https://t.example/0')
    expect(saved.tabs[saved.tabs.length - 1].stack[0].url).toBe(`https://t.example/${MAX_TABS + 9}`)
  })
})

describe('parseSavedTabs', () => {
  it('reads back what was saved', () => {
    const all = { space1: saveSpaceTabs([tab('a', [{ kind: 'home' }, web('https://a.example/')]), tab('b', [{ kind: 'hyper', url: 'hyper://k/', driveType: 'hyperdrive' }])], 'a') }
    expect(parseSavedTabs(JSON.stringify(all))).toEqual(all)
  })

  it('drops what this version cannot open, and survives junk', () => {
    expect(parseSavedTabs(null)).toEqual({})
    expect(parseSavedTabs('not json')).toEqual({})
    expect(parseSavedTabs('[]')).toEqual({})
    const raw = JSON.stringify({
      s: {
        tabs: [
          { title: 'js', stack: [{ kind: 'web', url: 'javascript:alert(1)' }], sp: 0 },
          { title: 'ok', stack: [{ kind: 'web', url: 'https://ok.example/' }, { kind: 'odd' }], sp: 9 },
          'nope'
        ],
        active: 5
      },
      empty: { tabs: [] }
    })
    expect(parseSavedTabs(raw)).toEqual({ s: { tabs: [{ title: 'ok', stack: [{ kind: 'web', url: 'https://ok.example/' }], sp: 0 }], active: 0 } })
  })

  it("keeps each tab's id once, so it comes back as the same tab with its thumbnail", () => {
    const page = (id) => ({ id, title: id, stack: [{ kind: 'web', url: 'https://a.example/' }], sp: 0 })
    const raw = JSON.stringify({
      s1: { tabs: [page('tab_1'), page('../escape'), page('tab_2')], active: 0 },
      s2: { tabs: [page('tab_2'), page('tab_3')], active: 0 }
    })
    const ids = (space) => parseSavedTabs(raw)[space].tabs.map((tb) => tb.id)
    expect(ids('s1')).toEqual(['tab_1', undefined, 'tab_2'])
    expect(ids('s2')).toEqual([undefined, 'tab_3'])
  })

  it('leaves out an id that is not a plain name', () => {
    expect(saveTab(tab('a/b', [web('https://a.example/')])).id).toBeUndefined()
  })
})
