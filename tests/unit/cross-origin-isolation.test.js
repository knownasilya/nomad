// A drive asks for cross-origin isolation (threaded WebAssembly) with `crossOriginIsolated: true`
// in its index.json (app/lib/cross-origin-isolation.ts, sent by app/bg/protocols/hyper.ts).
import { describe, it, expect } from 'vitest'
import {
  ISOLATION_HEADERS,
  isolationHeaders,
  wantsIsolation,
} from '../../app/lib/cross-origin-isolation.ts'

describe('cross-origin isolation for a drive', () => {
  it('sends COOP same-origin and COEP credentialless when the manifest asks', () => {
    expect(isolationHeaders({ title: 'Video editor', crossOriginIsolated: true })).toEqual({
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'credentialless',
    })
  })

  it('sends nothing for any other manifest', () => {
    for (const manifest of [
      null,
      undefined,
      'crossOriginIsolated',
      {},
      { crossOriginIsolated: false },
      { crossOriginIsolated: 'true' },
      { crossOriginIsolated: 1 },
      [true],
    ]) {
      expect(wantsIsolation(manifest)).toBe(false)
      expect(isolationHeaders(manifest)).toEqual({})
    }
  })

  it('hands out a copy, so a response cannot change the shared headers', () => {
    const headers = isolationHeaders({ crossOriginIsolated: true })
    headers['Cross-Origin-Embedder-Policy'] = 'require-corp'
    expect(ISOLATION_HEADERS['Cross-Origin-Embedder-Policy']).toBe('credentialless')
    expect(Object.isFrozen(ISOLATION_HEADERS)).toBe(true)
  })
})
