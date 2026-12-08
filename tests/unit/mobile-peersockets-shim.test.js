// nomad.peersockets in the phone's drive pages (mobile/lib/types.ts PEERSOCKETS_SHIM) and the app's
// routing (mobile/lib/peersocketBridge.ts): what the page posts, what the app asks the backend, and
// how events come back as desktop's.

import { describe, it, expect } from 'vitest'
import vm from 'vm'
import { PEERSOCKETS_SHIM, NOMAD_SHIM, SESSION_SHIM } from '../../mobile/lib/types.ts'
import { backendCall, connFor, createPageLoads, eventScript, parseConn, presentEvents } from '../../mobile/lib/peersocketBridge.ts'

function page (script) {
  const posted = []
  const listeners = {}
  const window = {
    ReactNativeWebView: { postMessage: (s) => posted.push(JSON.parse(s)) },
    addEventListener: (type, fn) => { listeners[type] = fn }
  }
  const ctx = vm.createContext({ window, location: { href: 'http://127.0.0.1:1/', pathname: '/', search: '' }, EventTarget, Event, Promise, JSON, Error, TypeError, String, Math, Uint8Array, ArrayBuffer, TextEncoder, btoa, atob })
  vm.runInContext(script, ctx)
  return { window, posted, listeners, run: (js) => vm.runInContext(js, ctx) }
}

const KEY = 'ab'.repeat(32)
const tab = { id: 'tab_1_42', kind: 'hyper', driveKey: KEY }

describe('PEERSOCKETS_SHIM', () => {
  it('is window.nomad.peersockets in a drive page', () => {
    const { window } = page(SESSION_SHIM + PEERSOCKETS_SHIM + NOMAD_SHIM)
    expect(typeof window.nomad.peersockets.join).toBe('function')
    expect(typeof window.nomad.peersockets.watch).toBe('function')
  })

  it('posts join, send and close, with the bytes as base64 and no drive', () => {
    const { window, posted } = page(PEERSOCKETS_SHIM)
    const t = window.__nomadPeersockets.join('chat')
    const pg = posted[0].payload.page
    expect(posted[0]).toEqual({ type: 'nomad-peersocket', payload: { id: 't1', action: 'join', topic: 'chat', page: pg } })
    t.send('peer1', new Uint8Array([104, 105]))
    expect(posted[1].payload).toEqual({ id: 't1', action: 'send', topic: 'chat', peerId: 'peer1', data: 'aGk=', page: pg })
    t.close()
    expect(posted[2].payload).toEqual({ id: 't1', action: 'leave', topic: 'chat', page: pg })
    t.send('peer1', new Uint8Array([1]))
    expect(posted).toHaveLength(3)
    expect(() => window.__nomadPeersockets.join('')).toThrow(TypeError)
  })

  it('hands events to the right topic as desktop’s, and ignores another page load’s', () => {
    const { window, posted, run } = page(PEERSOCKETS_SHIM)
    const t = window.__nomadPeersockets.join('chat')
    const w = window.__nomadPeersockets.watch()
    const pg = posted[0].payload.page
    const seen = []
    for (const k of ['join', 'writer', 'message', 'leave']) t.addEventListener(k, (e) => seen.push({ type: e.type, peerId: e.peerId, writerKey: e.writerKey, message: e.message && Array.from(e.message) }))
    const watched = []
    w.addEventListener('join', (e) => watched.push(e.peerId))

    run(eventScript(pg, 't1', { kind: 'join', peerId: 'p' }))
    run(eventScript(pg, 't1', { kind: 'writer', peerId: 'p', writerKey: 'k' }))
    run(eventScript(pg, 't1', { kind: 'message', peerId: 'p', writerKey: null, data: 'aGk=' }))
    run(eventScript('older', 't1', { kind: 'leave', peerId: 'p' }))
    run(eventScript(pg, 'w2', { kind: 'join', peerId: 'q' }))
    expect(seen).toEqual([
      { type: 'join', peerId: 'p', writerKey: undefined, message: undefined },
      { type: 'writer', peerId: 'p', writerKey: 'k', message: undefined },
      { type: 'message', peerId: 'p', writerKey: null, message: [104, 105] }
    ])
    expect(watched).toEqual(['q'])
  })

  it('says when the page goes', () => {
    const { posted, listeners } = page(PEERSOCKETS_SHIM)
    listeners.pagehide()
    expect(posted[0].payload).toMatchObject({ action: 'closePage' })
  })
})

describe('peersocketBridge', () => {
  it('takes the drive from the tab, never the page', () => {
    expect(backendCall(tab, { id: 't1', page: 'abc', action: 'join', topic: 'chat', driveKey: 'cd'.repeat(32) }))
      .toEqual({ action: 'join', args: { conn: 'tab_1_42:abc:t1', driveKey: KEY, topic: 'chat' } })
    expect(backendCall({ ...tab, kind: 'web' }, { id: 't1', page: 'abc', action: 'join', topic: 'chat' })).toBeNull()
    expect(backendCall({ ...tab, driveKey: undefined }, { id: 'w1', page: 'abc', action: 'watch' })).toBeNull()
    expect(backendCall(tab, { id: 'w1', page: 'abc', action: 'watch' })).toEqual({ action: 'watch', args: { conn: 'tab_1_42:abc:w1' } })
  })

  it('routes send, leave, close and a page that went', () => {
    expect(backendCall(tab, { id: 't1', page: 'abc', action: 'send', topic: 'chat', peerId: 'p', data: 'aGk=' }))
      .toEqual({ action: 'send', args: { conn: 'tab_1_42:abc:t1', topic: 'chat', peerId: 'p', data: 'aGk=' } })
    expect(backendCall(tab, { id: 't1', page: 'abc', action: 'leave', topic: 'chat' })).toEqual({ action: 'leave', args: { conn: 'tab_1_42:abc:t1', topic: 'chat' } })
    expect(backendCall(tab, { id: 'w1', page: 'abc', action: 'close' })).toEqual({ action: 'close', args: { conn: 'tab_1_42:abc:w1' } })
    expect(backendCall(tab, { page: 'abc', action: 'closePage' })).toEqual({ action: 'closeTab', args: { prefix: 'tab_1_42:abc:' } })
    expect(backendCall(tab, { id: 'a:b', page: 'abc', action: 'close' })).toBeNull()
    expect(backendCall(tab, { id: 't1', page: '../x', action: 'close' })).toBeNull()
    expect(backendCall(undefined, { id: 't1', page: 'abc', action: 'close' })).toBeNull()
  })

  it('reads a conn back, and gives the peers already there', () => {
    expect(parseConn(connFor('tab_1_42', 'abc', 't1'))).toEqual({ tabId: 'tab_1_42', page: 'abc', id: 't1' })
    expect(parseConn('nope')).toBeNull()
    expect(presentEvents('join', { peers: [{ peerId: 'p', writerKey: 'k' }, { peerId: 'q', writerKey: null }] }))
      .toEqual([{ kind: 'join', peerId: 'p' }, { kind: 'writer', peerId: 'p', writerKey: 'k' }, { kind: 'join', peerId: 'q' }])
    expect(presentEvents('watch', { peers: ['p'] })).toEqual([{ kind: 'join', peerId: 'p' }])
  })

  it('closes an older page load when a new one speaks', () => {
    const loads = createPageLoads()
    expect(loads.seen('tab_1', 'a')).toBeNull()
    expect(loads.seen('tab_1', 'a')).toBeNull()
    expect(loads.seen('tab_1', 'b')).toBe('tab_1:a:')
    loads.forget('tab_1')
    expect(loads.seen('tab_1', 'c')).toBeNull()
  })
})
