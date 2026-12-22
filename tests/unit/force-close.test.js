import { describe, it, expect } from 'vitest'
import { runAll, forceDestroyPane } from '../../app/bg/ui/tabs/force-close.ts'

// Force Close Tab: every step runs even when one throws, and the page's view always comes off the
// window and its webContents is destroyed.

function fakePane ({ destroyThrows = false } = {}) {
  const calls = []
  const wc = {
    destroyed: false,
    isDestroyed: () => wc.destroyed,
    destroy () { wc.destroyed = true; calls.push('wc.destroy') }
  }
  const view = { webContents: wc }
  const win = {
    isDestroyed: () => false,
    removeBrowserView (v) { calls.push(v === view ? 'removeBrowserView' : 'removeBrowserView(other)') }
  }
  return {
    calls,
    wc,
    browserWindow: win,
    browserView: view,
    destroy () {
      calls.push('pane.destroy')
      if (destroyThrows) throw new Error('boom')
    }
  }
}

describe('force close', () => {
  it('runs every step and names the ones that threw', () => {
    const ran = []
    const warned = []
    const failed = runAll([
      ['a', () => ran.push('a')],
      ['b', () => { throw new Error('nope') }],
      ['c', () => ran.push('c')]
    ], (msg) => warned.push(msg))
    expect(ran).toEqual(['a', 'c'])
    expect(failed).toEqual(['b'])
    expect(warned).toEqual(['force close: b failed'])
  })

  it('ends the page after its own destroy()', () => {
    const pane = fakePane()
    expect(forceDestroyPane(pane, () => {})).toEqual([])
    expect(pane.calls).toEqual(['pane.destroy', 'removeBrowserView', 'wc.destroy'])
    expect(pane.wc.destroyed).toBe(true)
  })

  it('still ends the page when its destroy() throws', () => {
    const pane = fakePane({ destroyThrows: true })
    expect(forceDestroyPane(pane, () => {})).toEqual(['pane.destroy'])
    expect(pane.calls).toEqual(['pane.destroy', 'removeBrowserView', 'wc.destroy'])
  })

  it('does not destroy a webContents twice, and skips a closed window', () => {
    const pane = fakePane()
    pane.wc.destroyed = true
    pane.browserWindow = { isDestroyed: () => true, removeBrowserView () { throw new Error('closed') } }
    expect(forceDestroyPane(pane, () => {})).toEqual([])
    expect(pane.calls).toEqual(['pane.destroy'])
  })
})
