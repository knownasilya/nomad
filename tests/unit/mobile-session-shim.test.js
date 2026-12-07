// nomad.session in the phone's pages (mobile/lib/types.ts SESSION_SHIM, WEB_NOMAD_SHIM): what the page
// posts to the app, and how the app's answers come back as desktop's results and errors.

import { describe, it, expect } from 'vitest'
import vm from 'vm'
import { SESSION_SHIM, WEB_NOMAD_SHIM } from '../../mobile/lib/types.ts'

function page (script) {
  const posted = []
  const window = { ReactNativeWebView: { postMessage: (s) => posted.push(JSON.parse(s)) } }
  const ctx = vm.createContext({ window, EventTarget, Event, Promise, JSON, Error, TypeError, String })
  vm.runInContext(script, ctx)
  return { window, posted }
}

describe('SESSION_SHIM', () => {
  it('posts each call and resolves it from the app’s answer', async () => {
    const { window, posted } = page(SESSION_SHIM)
    const s = window.__nomadSession
    const login = s.requestLogin({ perms: ['profile'], maxAge: 60, extra: 'dropped' })
    expect(posted[0]).toEqual({ type: 'nomad-session', payload: { id: 's1', method: 'requestLogin', opts: { perms: ['profile'], maxAge: 60 } } })
    window.__nomadSessionResolve('s1', { ok: true, value: { id: 'abc', perms: ['profile'] } })
    await expect(login).resolves.toEqual({ id: 'abc', perms: ['profile'] })

    const cur = s.getCurrent()
    window.__nomadSessionResolve('s2', { ok: true, value: null })
    await expect(cur).resolves.toBeNull()
    const out = s.revoke()
    window.__nomadSessionResolve('s3', { ok: true, value: null })
    await expect(out).resolves.toBeUndefined()
  })

  it('rejects with desktop’s error names', async () => {
    const { window } = page(SESSION_SHIM)
    const no = window.__nomadSession.requestLogin()
    window.__nomadSessionResolve('s1', { ok: false, error: 'The user denied the request', name: 'UserDeniedError' })
    await expect(no).rejects.toMatchObject({ name: 'UserDeniedError' })
    const bad = window.__nomadSession.requestLogin({ perms: ['nope'] })
    window.__nomadSessionResolve('s2', { ok: false, error: 'nomad.session can’t grant “nope”.', name: 'TypeError' })
    await expect(bad).rejects.toBeInstanceOf(TypeError)
  })

  it('asks the app to watch once a page listens, and fires change with the Session', () => {
    const { window, posted } = page(SESSION_SHIM)
    const seen = []
    window.__nomadSession.addEventListener('change', (e) => seen.push(e.session))
    window.__nomadSession.addEventListener('change', () => {})
    expect(posted.filter((m) => m.payload.method === 'watch')).toHaveLength(1)
    window.__nomadSessionChange({ id: 'abc', perms: [] })
    window.__nomadSessionChange(null)
    expect(seen).toEqual([{ id: 'abc', perms: [] }, null])
  })
})

describe('WEB_NOMAD_SHIM', () => {
  it('gives a web page nomad.session and nothing else, and leaves a page’s own nomad alone', () => {
    const { window } = page(WEB_NOMAD_SHIM)
    expect(Object.keys(window.nomad)).toEqual(['session'])
    expect(typeof window.nomad.session.requestLogin).toBe('function')

    const own = { mine: true }
    const posted = []
    const w2 = { nomad: own, ReactNativeWebView: { postMessage: (s) => posted.push(s) } }
    vm.runInContext(WEB_NOMAD_SHIM, vm.createContext({ window: w2, EventTarget, Event, Promise, JSON, Error, TypeError, String }))
    expect(w2.nomad).toBe(own)
  })
})
