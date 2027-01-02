import { requireOptionalNativeModule, type NativeModule } from 'expo'

// What the app needs of Android on a TV (ADR-0065): the screen sideways, and the TV's own voice for
// reading aloud (android/…/NomadTvModule.kt, NomadTvPackage.kt). null on iOS and in Expo Go.

export interface TvVoice { id: string; lang: string }

declare class NomadTvModule extends NativeModule {
  // This TV's voices that work without the internet, or none when it has no speech engine.
  voices (): Promise<TvVoice[]>
  // `text` as speech: a WAV file in base64. An empty `voice` is the engine's own for `lang`.
  say (text: string, lang: string, voice: string, speed: number): Promise<string>
  // Drop what was asked for and isn't made yet: those calls reject.
  hush (): void
}

export default requireOptionalNativeModule<NomadTvModule>('NomadTv')
