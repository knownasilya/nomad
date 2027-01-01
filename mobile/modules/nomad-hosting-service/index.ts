import { requireOptionalNativeModule, type NativeModule } from 'expo'

// The Android foreground service that keeps the app running off screen
// (android/…/NomadHostingServiceModule.kt). null on iOS and in Expo Go.

type Events = {
  // The service stopped itself at the deadline `start` gave it.
  onDeadline: () => void
  // The notification's Stop hosting was tapped. Take the request with takeStopHosting().
  onStopHosting: () => void
  // Battery Saver turned on or off.
  onPowerSaveMode: (e: { on: boolean }) => void
}

declare class NomadHostingServiceModule extends NativeModule<Events> {
  // maxMs: stop by itself after this long (0: run until stop()). link: the nomad-widget:// link a
  // tap on the notification opens ('' opens the app as it is). stopHosting: offer Stop hosting.
  start (text: string, maxMs: number, link: string, stopHosting: boolean): boolean
  stop (): void
  // Whether Stop hosting was tapped since the last call (and forget it).
  takeStopHosting (): boolean
  // Whether Battery Saver is on now. Builds from before it was added lack it.
  isPowerSaveMode? (): boolean
}

export default requireOptionalNativeModule<NomadHostingServiceModule>('NomadHostingService')
