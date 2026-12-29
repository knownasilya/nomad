import * as Clipboard from 'expo-clipboard'
import SecureWindow from '../modules/nomad-secure-window'

// Saved passwords on the phone stay off screenshots and out of the clipboard's memory
// (modules/nomad-secure-window). Where the native module isn't there (iOS, Expo Go) a copy is a
// plain one and the window is left as it is.

// A copied password is cleared from the clipboard after this, as desktop's My Library does.
export const CLEAR_AFTER_MS = 60 * 1000

// Copies a password: marked sensitive, and cleared after CLEAR_AFTER_MS. Resolves true once it is
// on the clipboard.
export async function copySecret (text: string): Promise<boolean> {
  if (SecureWindow) {
    try {
      if (await SecureWindow.copySensitive(text, CLEAR_AFTER_MS)) return true
    } catch {}
  }
  try {
    await Clipboard.setStringAsync(text)
    return true
  } catch {
    return false
  }
}

// On: no screenshots, screen recording or recent apps preview of the app's window, nor of a Modal
// opened after this. Resolves once the window has it (at once where there is no module).
export async function setSecureWindow (on: boolean): Promise<void> {
  try {
    await SecureWindow?.setSecure(on)
  } catch {}
}
