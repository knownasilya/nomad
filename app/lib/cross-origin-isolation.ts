// A drive's pages can ask to be cross-origin isolated with `"crossOriginIsolated": true` in its
// index.json. The hyper:// protocol handler (app/bg/protocols/hyper.ts) then sends COOP and COEP
// on every file it serves from that drive, so its pages get `self.crossOriginIsolated === true`,
// and with it SharedArrayBuffer, shared WebAssembly.Memory (threaded wasm: Emscripten pthreads,
// ffmpeg.wasm, wasm-bindgen-rayon, SQLite's OPFS VFS) and precise timers.
//
// Plain WebAssembly needs none of this: a drive page can already fetch and instantiate a .wasm
// file (served as application/wasm). Only threads need isolation, and isolation has a cost a
// drive opts into:
// - COOP same-origin cuts `window.opener` between the page and a cross-origin popup (sign-in
//   popups that report back through the opener stop working).
// - COEP credentialless loads other origins' no-cors resources (images, classic scripts) without
//   cookies, and an <iframe> of another origin loads only if it sends COEP itself or carries the
//   `credentialless` attribute. Credentialless, not require-corp, so the drive can still show
//   images from sites that never send Cross-Origin-Resource-Policy.

export const ISOLATION_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'credentialless',
});

// Did this drive's index.json ask for isolation? Only a literal `true` counts: a malformed or
// absent manifest, or any other value, leaves the drive as it was.
export function wantsIsolation(manifest: unknown): boolean {
  return (
    !!manifest &&
    typeof manifest === 'object' &&
    (manifest as { crossOriginIsolated?: unknown }).crossOriginIsolated === true
  );
}

// The headers to add to every response the drive serves its pages from (files, the `fallback`
// shell, rendered Markdown), or none.
export function isolationHeaders(manifest: unknown): Record<string, string> {
  return wantsIsolation(manifest) ? { ...ISOLATION_HEADERS } : {};
}
