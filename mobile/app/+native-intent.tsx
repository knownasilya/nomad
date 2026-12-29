// Links from outside the app (expo-router's native intent hook). A web page another app opens
// (Nomad as the default browser), an invite link (ADR-0040) and a tap on the home screen search
// widget (nomad-widget://, lib/widgetLinks.ts) are the browser screen's: it reads them with Linking.
// The router must not navigate for them (lib/systemLinks.ts): with the tab grid open, a navigation
// to `/` pushed a second browser screen over it.
import { routerPathFor } from '../lib/systemLinks'

export function redirectSystemPath ({ path, initial }: { path: string; initial: boolean }) {
  return routerPathFor(path, initial)
}
