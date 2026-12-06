import { describe, it, expect } from 'vitest'
import { pagesToKeep, KEEP_PAGES } from '../../mobile/lib/keptPages.ts'

const web = (id, extra = {}) => ({ id, kind: 'web', ...extra })

describe('pages kept loaded behind the tab on screen', () => {
  it('keeps the tab on screen and the ones shown just before it, up to the limit', () => {
    const tabs = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => web(id))
    const kept = pagesToKeep(tabs, 'f', ['f', 'b', 'e', 'a', 'c', 'd'])
    expect(kept).toHaveLength(KEEP_PAGES)
    expect(kept).toEqual(['a', 'b', 'e', 'f'])
  })

  it('lists them in the tabs’ own order, so switching never moves a pane', () => {
    const tabs = [web('a'), web('b'), web('c')]
    expect(pagesToKeep(tabs, 'a', ['a', 'c', 'b'])).toEqual(['a', 'b', 'c'])
    expect(pagesToKeep(tabs, 'c', ['c', 'a', 'b'])).toEqual(['a', 'b', 'c'])
  })

  it('keeps no new tabs and no tabs still waiting to load behind it', () => {
    const tabs = [web('a'), { id: 'h', kind: 'home' }, web('w', { deferred: true }), { id: 'd', kind: 'hyper' }]
    expect(pagesToKeep(tabs, 'a', ['a', 'h', 'w', 'd'])).toEqual(['a', 'd'])
  })

  it('always keeps the tab on screen, even a new tab or one about to load', () => {
    const tabs = [{ id: 'h', kind: 'home' }, web('w', { deferred: true })]
    expect(pagesToKeep(tabs, 'h', [])).toEqual(['h'])
    expect(pagesToKeep(tabs, 'w', ['h'])).toEqual(['w'])
  })

  it('skips closed tabs in the recent list', () => {
    const tabs = [web('a'), web('b')]
    expect(pagesToKeep(tabs, 'a', ['a', 'gone', 'b'], 2)).toEqual(['a', 'b'])
  })
})
