import { describe, it, expect, vi, beforeEach } from 'vitest'

// A link another app hands Nomad (it's the default browser) opens in a tab that is shown, in a
// window brought forward; a link that arrives while Nomad starts goes in after the session's tabs.

const state = { active: null, ensured: 0, created: [], focused: 0, pinned: [], pinTabs: {} }

vi.mock('electron', () => ({
  app: { focus: () => { state.focused++ } },
  BrowserWindow: class {}
}))
vi.mock('../../app/bg/ui/windows', () => ({
  getActiveWindow: () => state.active,
  ensureOneWindowExists: () => { state.ensured++ }
}))
vi.mock('../../app/bg/ui/tabs/manager', () => ({
  openPinnedLink: (win, url) => {
    if (!state.pinTabs[url]) return undefined
    state.pinned.push({ win, url })
    return { browserWindow: win }
  },
  create: (win, url, opts) => {
    state.created.push({ win, url, opts })
    return { browserWindow: win }
  }
}))
vi.mock('../../app/bg/hyper/invites', () => ({ acceptUrlFor: () => null }))

function fakeWindow () {
  const w = {
    minimized: true,
    calls: [],
    isDestroyed: () => false,
    isMinimized: () => w.minimized,
    restore () { w.minimized = false; w.calls.push('restore') },
    show () { w.calls.push('show') },
    focus () { w.calls.push('focus') }
  }
  return w
}

let openUrl
beforeEach(async () => {
  vi.resetModules()
  Object.assign(state, { active: null, ensured: 0, created: [], focused: 0, pinned: [], pinTabs: {} })
  openUrl = await import('../../app/bg/open-url.ts')
})

describe('open-url', () => {
  it('waits for the window to restore its tabs, then shows the link', () => {
    openUrl.openFromApp('https://example.com/')
    expect(state.created).toEqual([])
    expect(state.ensured).toBe(0) // the app's own startup makes the window

    const win = fakeWindow()
    openUrl.windowReady(win)
    expect(state.created).toHaveLength(1)
    expect(state.created[0].url).toBe('https://example.com/')
    expect(state.created[0].opts.setActive).toBe(true)
    expect(win.calls).toEqual(['restore', 'show', 'focus'])
  })

  it('shows a link from another app in a running window and brings it forward', () => {
    const win = fakeWindow()
    openUrl.windowReady(win)
    state.active = win
    openUrl.openFromApp('https://example.com/a')
    expect(state.created[0].opts).toEqual({ setActive: true })
    expect(win.calls).toEqual(['restore', 'show', 'focus'])
  })

  it('leaves the tab where the caller asked when a page opens it', () => {
    const win = fakeWindow()
    openUrl.windowReady(win)
    state.active = win
    openUrl.open('https://example.com/b', { setActive: false })
    expect(state.created[0].opts).toEqual({ setActive: false })
    expect(win.calls).toEqual(['show'])
    expect(state.focused).toBe(0)
  })

  it('brings a window back when every window was closed', () => {
    openUrl.windowReady(fakeWindow())
    state.active = null
    openUrl.openFromApp('https://example.com/c')
    expect(state.ensured).toBe(1)
    const win = fakeWindow()
    openUrl.windowReady(win)
    expect(state.created.map((c) => c.url)).toEqual(['https://example.com/c'])
    expect(state.created[0].opts.setActive).toBe(true)
  })

  it('shows the pinned tab for a link to a pinned page, not a second tab', () => {
    const win = fakeWindow()
    openUrl.windowReady(win)
    state.active = win
    state.pinTabs['https://mail.example.com/'] = true
    openUrl.openFromApp('https://mail.example.com/')
    expect(state.pinned.map((p) => p.url)).toEqual(['https://mail.example.com/'])
    expect(state.created).toEqual([])
    expect(win.calls).toEqual(['restore', 'show', 'focus'])
  })

  it('shows the pinned tab for a pinned page that started Nomad', () => {
    state.pinTabs['https://mail.example.com/'] = true
    openUrl.openFromApp('https://mail.example.com/')
    openUrl.openFromApp('https://example.com/d')
    const win = fakeWindow()
    openUrl.windowReady(win)
    expect(state.pinned.map((p) => p.url)).toEqual(['https://mail.example.com/'])
    expect(state.created.map((c) => c.url)).toEqual(['https://example.com/d'])
  })

  it('opens a page as before when a page asks, even a pinned one', () => {
    const win = fakeWindow()
    openUrl.windowReady(win)
    state.active = win
    state.pinTabs['https://mail.example.com/'] = true
    openUrl.open('https://mail.example.com/', { setActive: true })
    expect(state.pinned).toEqual([])
    expect(state.created).toHaveLength(1)
  })
})
