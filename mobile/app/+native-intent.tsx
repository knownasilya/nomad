// Links from outside the app (expo-router's native intent hook). A web page another app opens
// (Nomad as the default browser), an invite link (ADR-0040) and a tap on the home screen search
// widget (nomad-widget://, lib/widgetLinks.ts) open the browser screen, which reads them with
// Linking, so the router never tries to treat them as routes.
export function redirectSystemPath ({ path }: { path: string; initial: boolean }) {
  if (/^(https?:|nomad-invite:|nomad-widget:)|\/invite\/?#/i.test(path || '')) return '/'
  return path
}
