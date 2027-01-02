// What the router does with a link Android hands the app (app/+native-intent.tsx).
//
// A web page another app opens (Nomad as the default browser), an invite link (ADR-0040), the link in a
// TV's QR code (ADR-0065) and the
// home screen search widget's links (nomad-widget://, lib/widgetLinks.ts) belong to the browser
// screen, which reads them with Linking. The router only has to start on that screen.
//
// For a link that comes while the app runs, the router must do nothing at all (null). Asked to
// go to `/`, it navigates to the `index` route, and with the tab grid on screen that is not the
// current route, so the stack pushes a second browser screen over the grid. That one restores the
// tabs again, opens its own card for the widget, and fights the first over the tab grid's store
// (lib/tabSwitcher.ts): the card stayed up after Go, and every tab picked in the grid showed the
// same page. Tests: tests/unit/mobile-system-links.test.js.

const BROWSER_LINK = /^(https?:|nomad-invite:|nomad-tv:|nomad-widget:)|\/(invite|tv)\/?#/i

export function isBrowserLink (path: string | null | undefined): boolean {
  return BROWSER_LINK.test(path || '')
}

// The path the router should go to, or null to stay where it is.
export function routerPathFor (path: string, initial: boolean): string | null {
  if (!isBrowserLink(path)) return path
  return initial ? '/' : null
}
