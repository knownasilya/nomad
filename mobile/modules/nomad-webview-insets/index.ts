import { requireOptionalNativeModule, type NativeModule } from 'expo'

// Keeps the system bars' insets away from the page WebViews, and sets the navigation bar's buttons
// for the color under them (android/…/NomadWebViewInsetsModule.kt).
// null on iOS and in Expo Go.

declare class NomadWebViewInsetsModule extends NativeModule {
  install (): boolean
  // light: the color under the navigation bar is light, so its buttons are drawn dark.
  setNavigationBar (light: boolean): boolean
}

export default requireOptionalNativeModule<NomadWebViewInsetsModule>('NomadWebViewInsets')
