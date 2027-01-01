// What the phone shows about the drives it hosts (seeds): the Android notification that keeps the
// app running off screen (lib/hostingService.ts), and the Hosting screen its tap opens
// (components/HostingSettings.tsx), which lists the drives and stops hosting them.
// Tests: tests/unit/mobile-hosting.test.js.

import type { DriveType } from './hyperUrl'

// One hosted drive, as the backend's hosting 'list' answers (backend/backend.mjs handleHosting).
export interface HostedDrive {
  key: string
  type: DriveType
  title?: string
  // The mirror holds every file and block the drive's peers have (drive-manager hostingState).
  synced?: boolean
  // Peers connected to the drive right now.
  peers?: number
}

export interface NotificationState {
  hostedDrives: number
  aiTurns: number
}

export interface HostingNotification {
  text: string
  // The nomad-widget:// link its tap opens (lib/widgetLinks.ts), or '' to just bring the app up.
  link: string
  // Offer "Stop hosting" on the notification.
  stopHosting: boolean
}

// The notification's text, what a tap on it opens, and whether it offers "Stop hosting". A tap
// opens the hosted drives while any are hosted (the user can see which they are and stop them),
// else the AI panel while only an answer keeps the app running.
export function hostingNotification ({ hostedDrives, aiTurns }: NotificationState): HostingNotification {
  const hosting = hostedDrives > 0
  const drives = hostedDrives === 1 ? '1 drive' : `${hostedDrives} drives`
  let text: string
  if (aiTurns > 0) text = hosting ? `Answering with AI · hosting ${drives}` : 'Answering with AI'
  else if (!hosting) text = 'Staying connected for a few minutes'
  else text = `Hosting ${drives} for peers`
  const link = hosting ? 'nomad-widget://hosting' : aiTurns > 0 ? 'nomad-widget://ai' : ''
  return { text, link, stopHosting: hosting }
}

const KEY_RE = /^[0-9a-f]{64}$/

// The hosting 'list' answer, cleaned: only drives with a key and a type, each once, by title (a
// drive with no title yet after them, by key).
export function hostedDrives (raw: unknown): HostedDrive[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: HostedDrive[] = []
  for (const d of raw) {
    if (!d || typeof d !== 'object') continue
    const { key, type, title, synced, peers } = d as Record<string, unknown>
    if (typeof key !== 'string' || !KEY_RE.test(key)) continue
    if (type !== 'hyperdrive' && type !== 'autobase') continue
    if (seen.has(`${type}:${key}`)) continue
    seen.add(`${type}:${key}`)
    const drive: HostedDrive = { key, type }
    const name = typeof title === 'string' ? title.replace(/\s+/g, ' ').trim().slice(0, 200) : ''
    if (name) drive.title = name
    if (typeof synced === 'boolean') drive.synced = synced
    if (typeof peers === 'number' && Number.isFinite(peers) && peers >= 0) drive.peers = Math.floor(peers)
    out.push(drive)
  }
  return out.sort((a, b) => {
    if (!!a.title !== !!b.title) return a.title ? -1 : 1
    const byTitle = (a.title || '').localeCompare(b.title || '', undefined, { sensitivity: 'base' })
    return byTitle || a.key.localeCompare(b.key)
  })
}

// A row's name: the drive's title, else its short key.
export function hostedName (d: HostedDrive): string {
  return d.title || `${d.key.slice(0, 6)}…${d.key.slice(-4)}`
}

// Why hosting is paused (the backend's hosting `pausedFor`): Battery Saver is on, or today's limit
// is used up.
export type HostingPause = 'battery-saver' | 'budget'

// The pause from a hosting reply: its `pausedFor`, or the budget for a backend from before
// Battery Saver paused it (it says only `paused`).
export function pauseOf (msg: { paused?: boolean; pausedFor?: unknown } | null | undefined): HostingPause | null {
  if (!msg?.paused) return null
  return msg.pausedFor === 'battery-saver' ? 'battery-saver' : 'budget'
}

// The Hosting screen's notice while hosting is paused.
export function pauseNotice (pause: HostingPause): string {
  return pause === 'battery-saver'
    ? 'Paused while Battery Saver is on. Hosting starts again when you turn it off.'
    : 'Paused: today’s limit is used up. Hosting starts again tomorrow, or now if you raise the limit.'
}

// A row's second line: how far its copy has got, and who it reaches. Paused hosting says so
// instead, since nothing is shared then.
export function hostedStatus (d: HostedDrive, pause: HostingPause | null = null): string {
  if (pause === 'battery-saver') return 'Paused while Battery Saver is on'
  if (pause) return 'Paused until tomorrow'
  const copy = d.synced ? 'Fully copied' : 'Copying…'
  if (typeof d.peers !== 'number') return copy
  const peers = d.peers === 0 ? 'no peers connected' : d.peers === 1 ? '1 peer connected' : `${d.peers} peers connected`
  return `${copy} · ${peers}`
}

export function hostedUrl (d: HostedDrive): string {
  return `hyper://${d.key}/`
}
