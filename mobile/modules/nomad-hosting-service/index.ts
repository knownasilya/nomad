import { requireOptionalNativeModule, type NativeModule } from 'expo'

// The Android foreground service that keeps the app running off screen
// (android/…/NomadHostingServiceModule.kt). null on iOS and in Expo Go.

type Events = {
  // The service stopped itself at the deadline `start` gave it.
  onDeadline: () => void
}

declare class NomadHostingServiceModule extends NativeModule<Events> {
  // maxMs: stop by itself after this long (0: run until stop()).
  start (text: string, maxMs: number): boolean
  stop (): void
}

export default requireOptionalNativeModule<NomadHostingServiceModule>('NomadHostingService')
