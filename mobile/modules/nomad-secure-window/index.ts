import { requireOptionalNativeModule, type NativeModule } from 'expo'

// Keeps saved passwords off the screen and the clipboard where they don't belong
// (android/…/NomadSecureWindowModule.kt): the Passwords screen hidden from screenshots, screen
// recording and the recent apps preview, and a copied password marked sensitive and cleared after
// a minute. null on iOS and in Expo Go: use lib/sensitive.ts, which falls back to expo-clipboard.

declare class NomadSecureWindowModule extends NativeModule {
  // On: the app's window can't be captured, and a Modal opened after this (a screen, a sheet)
  // copies that from the window as it is made. Resolves once the window has it.
  setSecure (on: boolean): Promise<boolean>
  // Copies text marked sensitive (the keyboard's clipboard strip and Android's copy preview don't
  // show it), and clears it after clearAfterMs if it is still there, or can't be read to tell.
  copySensitive (text: string, clearAfterMs: number): Promise<boolean>
}

export default requireOptionalNativeModule<NomadSecureWindowModule>('NomadSecureWindow')
