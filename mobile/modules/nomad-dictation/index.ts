import { requireOptionalNativeModule, type NativeModule } from 'expo'

// Dictation on the phone with TinyASR (android/…/NomadDictationModule.kt over ../rust). The rules
// (which model holds a language, its file and checksum, words to text) are lib/dictation.ts, the
// hook the UI uses lib/useDictation.ts. null on iOS and in Expo Go.

type Events = {
  onDictationStart: (e: { id: string; threads: number; lang: string }) => void
  // `events`: the recognizer's events as JSON (lib/dictation.ts applyEvents); `level` 0..1.
  onDictationWords: (e: { id: string; events: string; level: number }) => void
  // reason: 'stopped' | 'cancelled' | 'limit' | 'error'
  onDictationEnd: (e: { id: string; reason: string }) => void
  onDictationError: (e: { id: string; message: string }) => void
  onModelDownload: (e: { name: string; received: number; total: number }) => void
}

declare class NomadDictationModule extends NativeModule<Events> {
  // Why the native library didn't load, or null when it did.
  unavailable (): string | null
  // The phone's languages, most preferred first ("en-US").
  locales (): string[]
  // The model files on the phone, by name ("en-es-it-pt.tzf", "silero_vad.onnx").
  installed (): string[]
  // Downloads a gzipped model to `name`, checked against `sha256` (of the gzipped bytes).
  // Rejects with code ERR_CANCELLED after stopDownload(name).
  download (name: string, url: string, sha256: string, bytes: number): Promise<void>
  stopDownload (name: string): void
  remove (name: string): boolean
  // Starts session `id` (ending any other). Throws ERR_PERMISSION without the microphone
  // permission and ERR_NO_MODEL when a file isn't there.
  start (id: string, model: string, vad: string, lang: string): void
  // Ends session `id` (any, for null); cancel drops the words not final yet.
  stop (id: string | null, cancel: boolean): void
}

export default requireOptionalNativeModule<NomadDictationModule>('NomadDictation')
