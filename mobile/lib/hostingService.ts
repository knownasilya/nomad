import { PermissionsAndroid, Platform } from 'react-native'
import HostingService from '../modules/nomad-hosting-service'
import { hostingNotification } from './hosting'

// Android foreground service that keeps the app PROCESS alive while the app is backgrounded —
// Android otherwise freezes or kills it within minutes, which stops seeding and drops an in-flight
// AI turn's swarm connection to the Provider. No-op on iOS: there is no equivalent long-running
// primitive there, so hosting and backgrounded AI turns are only reliable while the app is open.
//
// The process surviving is necessary but NOT sufficient: react-native-bare-kit separately suspends
// the Bare worklet on every background transition, so whoever needs work to continue must also
// take a keep-awake hold in useBackend (AI turns do; hosting does not yet, so seeding still stops
// when the app is backgrounded even though this notification stays up).
//
// Two independent reasons keep it running, and the service stays up while EITHER holds:
//   • hosted drives  — syncHostingService(count), whenever the hosted-drive count may have changed
//   • an AI turn     — holdForAiTurn(), released by the function it returns
//   • the grace after leaving the screen — holdForBackground() (useBackend): the Inbox's mailbox and
//     the AI keep working for a few minutes after the user switches apps
// Keeping both here (rather than one caller each racing start/stop) is what stops a finished AI
// turn from tearing down the notification a hosting session still needs.

// The service is modules/nomad-hosting-service. Until it was there, NativeModules.HostingService
// was looked up but no such module was ever built, so none of this ran and Android froze the app
// soon after it left the screen, dropping the AI's connection to the computer (#313).
const native = Platform.OS === 'android' ? HostingService : null

let askedForNotifications = false
let hostedDrives = 0
let aiTurns = 0
let background = 0
let backgroundMs = 0

// The hosted count the service last heard of.
export function hostedCount (): number {
  return hostedDrives
}

export async function syncHostingService (count: number): Promise<void> {
  const changed = count !== hostedDrives
  hostedDrives = count
  if (changed) for (const l of countListeners) { try { l(count) } catch {} }
  return apply()
}

// Hold the service up for one AI turn. Returns the release — call it exactly once, on done/error/
// cancel alike, or the notification outlives the turn.
export function holdForAiTurn (): () => void {
  aiTurns++
  void apply()
  let released = false
  return () => {
    if (released) return
    released = true
    aiTurns = Math.max(0, aiTurns - 1)
    void apply()
  }
}

// Hold the service up for the few minutes after the app leaves the screen. Same contract as
// holdForAiTurn. `maxMs`: when only this holds it, the service stops itself after that long and
// calls the onServiceDeadline listeners (JavaScript timers don't run off screen on Android).
export function holdForBackground (maxMs = 0): () => void {
  background++
  backgroundMs = maxMs
  void apply()
  let released = false
  return () => {
    if (released) return
    released = true
    background = Math.max(0, background - 1)
    void apply()
  }
}

async function apply (): Promise<void> {
  if (!native) return
  if (hostedDrives <= 0 && aiTurns <= 0 && background <= 0) {
    native.stop()
    return
  }
  // Android 13+ gates the notification (not the service) behind a runtime permission. Ask once,
  // best-effort — if denied, the service still runs; the user just sees no notification. Only ask
  // for hosting: that is a deliberate, long-lived choice, whereas popping a system dialog over a
  // chat the moment someone sends their first AI message would be an ambush for a notification
  // that is gone again in seconds.
  if (!askedForNotifications && hostedDrives > 0 && Number(Platform.Version) >= 33) {
    askedForNotifications = true
    try { await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS) } catch {}
  }
  // Only the grace after leaving the screen holds it: it ends by itself (holdForBackground).
  const maxMs = hostedDrives <= 0 && aiTurns <= 0 ? backgroundMs : 0
  // Its tap opens the hosted drives (or the AI panel), and it offers Stop hosting while it hosts.
  const n = hostingNotification({ hostedDrives, aiTurns })
  native.start(n.text, maxMs, n.link, n.stopHosting)
}

// The service stopped itself at the grace's end, while the app was off screen. Returns the
// unsubscribe.
export function onServiceDeadline (listener: () => void): () => void {
  if (!native) return () => {}
  const sub = native.addListener('onDeadline', listener)
  return () => sub.remove()
}

// Stop hosting, from the notification's action (modules/nomad-hosting-service). The service keeps
// the request until it is taken, so one that came while nothing listened (the JavaScript was
// reloading) is taken when the app starts: call takeStopHosting() then. Returns the unsubscribe.
export function onStopHostingRequest (listener: () => void): () => void {
  if (!native) return () => {}
  const sub = native.addListener('onStopHosting', () => { if (native.takeStopHosting()) listener() })
  return () => sub.remove()
}

export function takeStopHosting (): boolean {
  return !!native && native.takeStopHosting()
}

// Called with the hosted count each time it changes, so an open Hosting screen can list the drives
// again after the notification's Stop hosting. Returns the unsubscribe.
const countListeners = new Set<(count: number) => void>()
export function onHostedCount (listener: (count: number) => void): () => void {
  countListeners.add(listener)
  return () => { countListeners.delete(listener) }
}

// Whether Android's Battery Saver is on. Hosting pauses while it is: the app tells the backend
// (hosting 'power', in app/index.tsx), which stops announcing and mirroring the hosted drives and
// starts again when it's off. false on iOS and on a build whose native module predates it.
export function batterySaverOn (): boolean {
  try { return !!native?.isPowerSaveMode?.() } catch { return false }
}

// Called with Battery Saver's state each time it turns on or off. Returns the unsubscribe.
export function onBatterySaver (listener: (on: boolean) => void): () => void {
  if (!native) return () => {}
  const sub = native.addListener('onPowerSaveMode', (e) => listener(!!e?.on))
  return () => sub.remove()
}
