import { requireOptionalNativeModule, type NativeModule } from 'expo'

// Keeps a web page's new windows, downloaded feeds and app links inside Nomad
// (android/…/NomadWebViewWindowsModule.kt, with mobile/patches/react-native-webview+*.patch).
// null on iOS and in Expo Go.

type Events = {
  // A target="_blank" link, or a download a popup started: open it in a new tab.
  onOpenTab: (e: { url: string }) => void
  // An RSS or Atom feed the page tried to download: offer it to Reader.
  onFeed: (e: { url: string }) => void
  // Touch and hold on a link or an image in the tab: the link (its address and text) and/or the
  // image's address ("data:" for an inline one). The app shows its link menu.
  onLinkMenu: (e: { url?: string; title?: string; image?: string }) => void
}

declare class NomadWebViewWindowsModule extends NativeModule<Events> {
  // The WebView's user agent, made Chrome's: no "; wv", no "Version/4.0", no build id.
  browserUserAgent (): string
  // Hands a link to the app that handles it (mailto:, tel:, market:, an intent:// link). Never a web
  // page. false when no app took it.
  openExternal (url: string): Promise<boolean>
  // Saves an image to Pictures/Nomad (ImageSaver.kt): a web or loopback address, fetched with the
  // WebView's cookies, `userAgent` and `page` as the referrer; a data: URL; or "data:" for the
  // data: image last touched and held. Rejects with a reason to show (lib/download.ts).
  saveImage (src: string, page: string | null, userAgent: string | null): Promise<{ name: string; folder: string; uri: string }>
  // Downloads a web or loopback address to the Download folder (LinkDownloader.kt), fetched the same
  // way. done: false while Android goes on downloading it, with its own notification.
  downloadLink (url: string, page: string | null, userAgent: string | null): Promise<{ name: string; folder: string; done: boolean }>
}

export default requireOptionalNativeModule<NomadWebViewWindowsModule>('NomadWebViewWindows')
