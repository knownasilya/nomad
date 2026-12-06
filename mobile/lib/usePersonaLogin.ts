import { useCallback, useEffect, useRef, useState } from 'react'
import type { Backend } from './useBackend'

// nomad.session for the pages in the phone's tabs (ADR-0031 §7–10): what the page's SESSION_SHIM
// (lib/types.ts) posts, answered from the Vault's records (backend/lib/sessions.mjs over RPC_APPS
// `personas`), with the login sheet (components/PersonaLogin.tsx) as the only way a Session is made.
//
// The rules desktop keeps (app/bg/web-apis/bg/session.ts), kept here too:
//   - The site is the tab's own address (`tabUrl`), never one the page sends.
//   - No silent path: only the sheet makes a Session; getCurrent() reads one.
//   - A cancel, a "no", and having no Persona (or no linked Vault) all reject with UserDeniedError,
//     after the user acts. After a "no", the same page load's next requestLogin() rejects without
//     the sheet, after as long as the "no" took.
//   - One sheet at a time, and a tab that isn't on screen waits until it is.
//   - A page listening for 'change' hears it when its Session changes, here or on another Device.

export interface LoginPersona {
  id: string
  label: string
  email: string
  title: string
  thumb: string | null // a data: URL
  state: 'usable' | 'foreign-writers' | 'not-ready'
  reason: string
}

export interface LoginVouch { id: string; host: string; hostTitle?: string; note?: string; issuedAt?: string }

export interface LoginSite { kind: 'drive' | 'web'; origin: string; key?: string; title?: string; host?: string; secure?: boolean }

export interface LoginChoices {
  site: LoginSite
  personas: LoginPersona[]
  pickedId: string | null
  perms: string[]
  vouches: Record<string, LoginVouch[]>
  vaultReady: boolean
}

export interface LoginAnswer {
  allow: boolean
  personaId?: string
  create?: { title: string; label: string }
  perms?: string[]
  vouches?: string[]
  email?: string
}

export interface LoginPrompt {
  choices: LoginChoices | null // null: this phone isn't linked to a Vault yet
  message?: string // why there's nothing to pick, when choices is null
  space: { name: string; color: string }
}

interface Opts {
  apps: Backend['apps']
  onVaultChange: Backend['onVaultChange']
  space: { rootDriveKey?: string | null; name: string; color: string }
  // The tab's own address (hyper:// or http(s)://), or null for a tab that isn't in the Space shown.
  tabUrl: (tabId: string) => string | null
  activeId: string
  inject: (tabId: string, js: string) => void
}

type Reply = { ok: true; value: unknown } | { ok: false; error: string; name?: string }

// The part of an address a Session belongs to: a drive's key or a web site's origin. A page that
// moves within its site (a drive app's routes) keeps listening.
function siteKey (url: string | null): string | null {
  if (!url) return null
  // A regex, not URL: React Native's URL has no `origin`.
  const m = /^(hyper|https?):\/\/([^/?#]+)/i.exec(url)
  return m ? `${m[1]}://${m[2]}`.toLowerCase() : null
}

const denied = (): Reply => ({ ok: false, error: 'The user denied the request', name: 'UserDeniedError' })
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export function usePersonaLogin ({ apps, onVaultChange, space, tabUrl, activeId, inject }: Opts) {
  const [prompt, setPrompt] = useState<LoginPrompt | null>(null)
  const ref = useRef({ apps, space, tabUrl, inject })
  ref.current = { apps, space, tabUrl, inject }
  // The sheet's answer, and the logins waiting their turn.
  const answerRef = useRef<((a: LoginAnswer) => void) | null>(null)
  const queue = useRef(Promise.resolve())
  // A tab waiting to come on screen before its sheet shows.
  const activeRef = useRef(activeId)
  activeRef.current = activeId
  const waiters = useRef(new Set<() => void>())
  useEffect(() => { for (const w of [...waiters.current]) w() }, [activeId])
  // "tabId page" -> how long the "no" took. A page load's first call is numbered 's1' (SESSION_SHIM's
  // count starts again on each load), which moves the tab to a new page, so a reload asks again.
  const deniedFor = useRef(new Map<string, number>())
  const pageIds = useRef(new Map<string, number>())
  // Tabs whose page listens for 'change': tabId -> the Session it last saw (JSON) and its address.
  // A tab that closed or went to another address stops listening at its next check.
  const watching = useRef(new Map<string, { last: string; url: string }>())

  const reply = useCallback((tabId: string, id: string, r: Reply) => {
    ref.current.inject(tabId, `window.__nomadSessionResolve && window.__nomadSessionResolve(${JSON.stringify(id)}, ${JSON.stringify(r)}); true;`)
  }, [])

  const args = (url: string, extra: Record<string, unknown> = {}) => ({ space: ref.current.space.rootDriveKey || null, url, ...extra })

  const current = useCallback(async (url: string) => {
    const res = await ref.current.apps<unknown>('personas', 'session', args(url))
    return res.ok ? res.value ?? null : null
  }, [])

  // Tell a listening page its Session changed. Only when it did.
  const notify = useCallback(async (tabId: string) => {
    const w = watching.current.get(tabId)
    const url = ref.current.tabUrl(tabId)
    if (!w) return
    if (!url || siteKey(url) !== siteKey(w.url)) { watching.current.delete(tabId); return } // another site: its page listens anew
    const view = await current(url).catch(() => undefined)
    if (view === undefined) return
    const next = JSON.stringify(view)
    if (next === w.last) return
    w.last = next
    ref.current.inject(tabId, `window.__nomadSessionChange && window.__nomadSessionChange(${next}); true;`)
  }, [current])

  useEffect(() => onVaultChange(() => {
    for (const tabId of [...watching.current.keys()]) notify(tabId).catch(() => {})
  }), [onVaultChange, notify])
  // Switching Spaces changes which Session a page sees.
  useEffect(() => {
    for (const tabId of [...watching.current.keys()]) notify(tabId).catch(() => {})
  }, [space.rootDriveKey, notify])

  const waitOnScreen = useCallback((tabId: string) => new Promise<boolean>((resolve) => {
    if (activeRef.current === tabId) return resolve(true)
    const check = () => {
      if (!ref.current.tabUrl(tabId)) { waiters.current.delete(check); resolve(false) }
      else if (activeRef.current === tabId) { waiters.current.delete(check); resolve(true) }
    }
    waiters.current.add(check)
  }), [])

  const ask = useCallback((p: LoginPrompt) => new Promise<LoginAnswer>((resolve) => {
    answerRef.current = (a) => { answerRef.current = null; setPrompt(null); resolve(a) }
    setPrompt(p)
  }), [])

  const answer = useCallback((a: LoginAnswer) => { answerRef.current?.(a) }, [])

  const requestLogin = useCallback(async (tabId: string, url: string, page: string, opts: any): Promise<Reply> => {
    const perms = opts?.perms
    const maxAge = opts?.maxAge
    const key = `${tabId} ${page}`
    const took = deniedFor.current.get(key)
    if (took != null) { await sleep(took); return denied() }

    const start = await ref.current.apps<any>('personas', 'loginStart', args(url, { perms, maxAge }))
    if (start.ok && start.value?.invalid) return { ok: false, error: String(start.value.invalid.message), name: 'TypeError' }
    if (start.ok && start.value?.session) return { ok: true, value: start.value.session }
    if (!start.ok && !start.noVault) return { ok: false, error: start.message || 'Couldn’t log in' }

    // The sheet, once it's this tab's turn and the tab is on screen.
    const run = queue.current.then(async (): Promise<Reply> => {
      if (!(await waitOnScreen(tabId)) || siteKey(ref.current.tabUrl(tabId)) !== siteKey(url)) return denied()
      const { name, color } = ref.current.space
      const shownAt = Date.now()
      const a = await ask({
        choices: start.ok ? start.value.choices : null,
        message: start.ok ? undefined : start.message,
        space: { name, color }
      })
      if (!a.allow) {
        deniedFor.current.set(key, Math.min(4000, Math.max(800, Date.now() - shownAt)))
        return denied()
      }
      const res = await ref.current.apps<unknown>('personas', 'login', args(url, {
        perms,
        maxAge,
        answer: { personaId: a.personaId, create: a.create, perms: a.perms, vouches: a.vouches, email: a.email }
      }))
      if (!res.ok) return { ok: false, error: res.message || 'Couldn’t log in' }
      return { ok: true, value: res.value ?? null }
    })
    queue.current = run.then(() => {}, () => {})
    return run
  }, [waitOnScreen, ask])

  // A message from a page's SESSION_SHIM. `payload.id` is the shim's call id ('s1', 's2', …).
  const handle = useCallback((tabId: string, payload: any) => {
    const id = String(payload?.id || '')
    if (!id) return
    const method = String(payload?.method || '')
    const url = ref.current.tabUrl(tabId)
    if (id === 's1') pageIds.current.set(tabId, (pageIds.current.get(tabId) || 0) + 1)
    const page = String(pageIds.current.get(tabId) || 0)
    ;(async (): Promise<Reply> => {
      if (!url) return method === 'requestLogin' ? denied() : { ok: true, value: null }
      if (method === 'getCurrent') return { ok: true, value: await current(url) }
      if (method === 'watch') {
        watching.current.set(tabId, { last: JSON.stringify(await current(url)), url })
        return { ok: true, value: null }
      }
      if (method === 'revoke') {
        const res = await ref.current.apps('personas', 'logout', args(url))
        return res.ok || res.noVault ? { ok: true, value: null } : { ok: false, error: res.message || 'Couldn’t log out' }
      }
      if (method === 'requestLogin') return requestLogin(tabId, url, page, payload?.opts || {})
      return { ok: false, error: `nomad.session has no ${method}` }
    })()
      .then((r) => {
        reply(tabId, id, r)
        if (method === 'requestLogin' || method === 'revoke') notify(tabId).catch(() => {})
      })
      .catch((e) => reply(tabId, id, { ok: false, error: e?.message || String(e) }))
  }, [current, requestLogin, reply, notify])

  return { prompt, answer, handle }
}
