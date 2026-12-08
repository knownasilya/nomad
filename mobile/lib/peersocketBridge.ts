// nomad.peersockets between a drive page and the backend (lib/types.ts PEERSOCKETS_SHIM, backend
// lib/peersockets.mjs). The app routes each call: it names the page's topics `conn` ids that start
// with the tab, and takes the drive from the tab, never from the page. Pure, so it runs in tests.

export interface PeersocketTab { id: string; kind?: string; driveKey?: string }
export interface PagePeersocketCall { id?: unknown; page?: unknown; action?: unknown; topic?: unknown; peerId?: unknown; data?: unknown }
export interface BackendPeersocketCall { action: 'join' | 'send' | 'leave' | 'watch' | 'close' | 'closeTab'; args: Record<string, unknown> }
export interface PeersocketEventMsg { conn: string; kind: string; topic?: string; peerId: string; writerKey?: string | null; data?: string; watch?: boolean }

const PART = /^[A-Za-z0-9_-]{1,24}$/
const KEY = /^[0-9a-f]{64}$/

export function connFor (tabId: string, page: string, id: string): string {
  return `${tabId}:${page}:${id}`
}

export function tabPrefix (tabId: string): string {
  return `${tabId}:`
}

export function parseConn (conn: unknown): { tabId: string; page: string; id: string } | null {
  const parts = String(conn ?? '').split(':')
  if (parts.length !== 3 || !parts.every((p) => PART.test(p))) return null
  return { tabId: parts[0], page: parts[1], id: parts[2] }
}

// What to ask the backend for a page's call, or null to drop it. Only a drive page (a hyper tab
// with its drive's key) gets a topic.
export function backendCall (tab: PeersocketTab | undefined, call: PagePeersocketCall): BackendPeersocketCall | null {
  if (!tab || !PART.test(tab.id) || !call || !PART.test(String(call.page ?? ''))) return null
  const page = String(call.page)
  if (call.action === 'closePage') return { action: 'closeTab', args: { prefix: `${tab.id}:${page}:` } }
  if (!PART.test(String(call.id ?? ''))) return null
  const conn = connFor(tab.id, page, String(call.id))
  const topic = typeof call.topic === 'string' ? call.topic : undefined
  switch (call.action) {
    case 'join': {
      const driveKey = String(tab.driveKey || '').toLowerCase()
      if (tab.kind !== 'hyper' || !KEY.test(driveKey) || !topic) return null
      return { action: 'join', args: { conn, driveKey, topic } }
    }
    case 'watch':
      if (tab.kind !== 'hyper' || !KEY.test(String(tab.driveKey || '').toLowerCase())) return null
      return { action: 'watch', args: { conn } }
    case 'send':
      if (!topic || typeof call.data !== 'string') return null
      return { action: 'send', args: { conn, topic, peerId: String(call.peerId ?? ''), data: call.data } }
    case 'leave':
      if (!topic) return null
      return { action: 'leave', args: { conn, topic } }
    case 'close':
      return { action: 'close', args: { conn } }
  }
  return null
}

// The events a page gets right after join() or watch() answers: the peers already there.
export function presentEvents (action: string, value: unknown): Array<{ kind: string; peerId: string; writerKey?: string | null }> {
  const peers = value && typeof value === 'object' && Array.isArray((value as any).peers) ? (value as any).peers : []
  const out: Array<{ kind: string; peerId: string; writerKey?: string | null }> = []
  for (const p of peers) {
    if (action === 'watch') {
      if (typeof p === 'string') out.push({ kind: 'join', peerId: p })
      continue
    }
    if (!p || typeof p.peerId !== 'string') continue
    out.push({ kind: 'join', peerId: p.peerId })
    if (p.writerKey) out.push({ kind: 'writer', peerId: p.peerId, writerKey: p.writerKey })
  }
  return out
}

// The script that hands one event to the page it is for.
export function eventScript (page: string, id: string, event: { kind: string; peerId: string; writerKey?: string | null; data?: string }): string {
  const ev: Record<string, unknown> = { kind: event.kind, peerId: event.peerId }
  if (event.kind === 'writer' || event.kind === 'message') ev.writerKey = event.writerKey || null
  if (event.kind === 'message') ev.data = event.data || ''
  return `window.__nomadPeersocketEvent && window.__nomadPeersocketEvent(${JSON.stringify(page)}, ${JSON.stringify(id)}, ${JSON.stringify(ev)}); true;`
}

// Each tab's newest page load. When a new load speaks, the older one's topics are closed (it was
// reloaded or navigated away, and pagehide may not have reached the app).
export function createPageLoads () {
  const last = new Map<string, string>()
  return {
    // The prefix of the topics to close, or null.
    seen (tabId: string, page: string): string | null {
      const was = last.get(tabId)
      last.set(tabId, page)
      return was && was !== page ? `${tabId}:${was}:` : null
    },
    forget (tabId: string) { last.delete(tabId) }
  }
}
