import { describe, it, expect, vi } from 'vitest'

vi.mock('electron', () => ({ BrowserWindow: class {} }))

const { raiseBrowserView } = await import('../../app/bg/lib/electron.ts')

// A window that orders its views the way Electron's BrowserWindow shim does: addBrowserView is a
// no-op for a view it already has, and setTopBrowserView moves one to the top.
function fakeWindow (...views) {
  const list = [...views]
  return {
    list,
    getBrowserViews: () => [...list],
    addBrowserView (v) { if (!list.includes(v)) list.push(v) },
    setTopBrowserView (v) {
      const i = list.indexOf(v)
      if (i < 0) throw new Error('Given BrowserView is not attached to the window')
      list.splice(i, 1)
      list.push(v)
    }
  }
}

describe('raiseBrowserView (#308)', () => {
  it('puts a prompt already in the window back above a pane raised over it', () => {
    const prompt = { name: 'prompt' }
    const pane = { name: 'pane' }
    const win = fakeWindow(pane, prompt)
    win.setTopBrowserView(pane) // a page went fullscreen
    raiseBrowserView(win, prompt)
    expect(win.list).toEqual([pane, prompt])
  })

  it('adds a view the window does not have yet', () => {
    const pane = { name: 'pane' }
    const prompt = { name: 'prompt' }
    const win = fakeWindow(pane)
    raiseBrowserView(win, prompt)
    expect(win.list).toEqual([pane, prompt])
  })
})
