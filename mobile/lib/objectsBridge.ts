// nomad.objects between a drive page and the backend (lib/types.ts OBJECTS_SHIM, backend
// lib/objects.mjs). The app takes the drive from the tab, never from the page: only a page of a
// collaborative drive (an Autobase) gets its objects. Pure, so it runs in tests.

export interface ObjectsTab { id: string; kind?: string; driveKey?: string; driveType?: string }
export interface PageObjectCall { id?: unknown; action?: unknown; name?: unknown; call?: unknown; args?: unknown }
export interface BackendObjectCall { op: 'read' | 'call' | 'info' | 'watch'; args: Record<string, unknown> }
export interface ObjectEventMsg { drive: string; name: string; version: number }

const KEY = /^[0-9a-f]{64}$/
const ID = /^o[0-9]{1,12}$/
const ACTIONS = ['read', 'call', 'info', 'watch']

export const NOT_A_DRIVE = 'nomad.objects is only available on a collaborative drive’s own pages'

// The page's call id, or null when there is none to answer.
export function callId (call: PageObjectCall | undefined): string | null {
  return call && typeof call.id === 'string' && ID.test(call.id) ? call.id : null
}

// What to ask the backend, or an error to answer the page with.
export function backendObjectCall (tab: ObjectsTab | undefined, call: PageObjectCall): BackendObjectCall | { error: string } {
  const driveKey = String(tab?.driveKey || '').toLowerCase()
  if (!tab || tab.kind !== 'hyper' || tab.driveType !== 'autobase' || !KEY.test(driveKey)) return { error: NOT_A_DRIVE }
  if (!call || !ACTIONS.includes(String(call.action))) return { error: 'Unknown nomad.objects call' }
  if (typeof call.name !== 'string' || !call.name) return { error: 'An object has a name' }
  const op = call.action as BackendObjectCall['op']
  const args: Record<string, unknown> = { driveKey, name: call.name }
  if (op === 'call') {
    if (typeof call.call !== 'string') return { error: 'An action has a name' }
    args.action = call.call
    args.args = call.args === undefined ? null : call.args
  }
  return { op, args }
}

// The script that answers the page's call.
export function resultScript (id: string, result: { ok: boolean; value?: unknown; message?: string }): string {
  const r = result.ok ? { ok: true, value: result.value ?? null } : { ok: false, message: result.message || 'The call failed' }
  return `window.__nomadObjectResult && window.__nomadObjectResult(${JSON.stringify(id)}, ${JSON.stringify(r)}); true;`
}

// The tabs an object's change goes to: the ones showing a page of its drive.
export function tabsForDrive<T extends ObjectsTab> (tabs: T[], drive: string): T[] {
  const key = String(drive || '').toLowerCase()
  if (!KEY.test(key)) return []
  return tabs.filter((t) => t.kind === 'hyper' && String(t.driveKey || '').toLowerCase() === key)
}

// The script that tells a page its object changed.
export function changeScript (event: ObjectEventMsg): string {
  const version = Number.isSafeInteger(event.version) ? event.version : 0
  return `window.__nomadObjectEvent && window.__nomadObjectEvent(${JSON.stringify(String(event.name))}, ${version}); true;`
}
