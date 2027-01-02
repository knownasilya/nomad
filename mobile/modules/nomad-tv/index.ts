import { requireOptionalNativeModule, type NativeModule } from 'expo'

// What the app needs of Android on a TV (ADR-0065): the screen sideways, and the TV's own voice for
// reading aloud (android/…/NomadTvModule.kt, NomadTvPackage.kt). null on iOS and in Expo Go.

export interface TvVoice { id: string; lang: string }

// 'ready': talk now. 'words': everything heard so far. 'end' comes once, last, with why it ended when it
// wasn't asked to: 'nothing' heard, or what went wrong.
export type Heard =
  | { kind: 'ready' }
  | { kind: 'level'; level: number } // 0..1
  | { kind: 'words'; text: string }
  | { kind: 'end'; why?: 'nothing' | 'network' | 'busy' | 'permission' | 'failed' }

type Events = { onHeard: (e: Heard) => void }

declare class NomadTvModule extends NativeModule<Events> {
  // This TV's voices that work without the internet, or none when it has no speech engine.
  voices (): Promise<TvVoice[]>
  // `text` as speech: a WAV file in base64. An empty `voice` is the engine's own for `lang`.
  say (text: string, lang: string, voice: string, speed: number): Promise<string>
  // Drop what was asked for and isn't made yet: those calls reject.
  hush (): void
  // The TV's own speech recognizer (Google's, on most), which hears through the remote's microphone.
  canListen (): boolean
  listen (lang: string): void
  stopListening (): void // what was said so far still comes
  cancelListening (): void
}

export default requireOptionalNativeModule<NomadTvModule>('NomadTv')
