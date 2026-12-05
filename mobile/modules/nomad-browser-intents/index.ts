import { requireOptionalNativeModule, type NativeModule } from 'expo'

// What other apps hand Nomad as a browser (android/…/NomadBrowserIntentsModule.kt): text shared to
// it ("Share → Nomad") and text selected in another app ("Nomad" in the selection menu), plus the
// default browser role. A link another app opens comes in through Linking (app.json intentFilters).
// null on iOS and in Expo Go.

export interface SharedText {
  kind: 'share' | 'select' // Share → Nomad, or the text selection menu
  text: string
  subject?: string
}

type Events = {
  // Text shared or selected while Nomad was already running.
  onText: (e: SharedText) => void
}

declare class NomadBrowserIntentsModule extends NativeModule<Events> {
  // The text Nomad was started with, once: null after the first call, or when it was started otherwise.
  takeLaunchText (): SharedText | null
  // Nomad holds Android's browser role: links from other apps open here.
  isDefaultBrowser (): boolean
  // Asks Android to make Nomad the default browser (its own "Set as default" dialog). false when
  // Android won't ask (it is already, or the user said no twice): open the default apps settings.
  requestDefaultBrowser (): boolean
}

export default requireOptionalNativeModule<NomadBrowserIntentsModule>('NomadBrowserIntents')
