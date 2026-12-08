// QuickJS for the phone's objects (lib/objects.mjs): quickjs-emscripten's release-sync build with its
// WebAssembly inlined (a bundle can't load a .wasm file), the same QuickJS release desktop loads from
// its .wasm file (app/bg/objects/sandbox.ts), so a step budget stops an object's code at the same
// point on both. Keep the version in mobile/package.json equal to app/package.json's.
//
// Emscripten's glue makes one TextDecoder when the module starts, and Bare has none. It only decodes
// UTF-8 from WebAssembly memory, so it gets a small one for that moment, then the global goes again
// (other code checks `typeof TextDecoder`).

import b4a from 'b4a'
import { newQuickJSWASMModuleFromVariant } from 'quickjs-emscripten-core'
import releaseSync from '@jitl/quickjs-singlefile-mjs-release-sync'

class Utf8Decoder {
  decode (bytes) {
    return bytes ? b4a.toString(b4a.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), 'utf8') : ''
  }
}

let modulePromise = null

export function quickjs () {
  if (!modulePromise) {
    modulePromise = (async () => {
      if (typeof WebAssembly === 'undefined') throw new Error('This phone can’t run objects (no WebAssembly)')
      const had = typeof globalThis.TextDecoder !== 'undefined'
      if (!had) globalThis.TextDecoder = Utf8Decoder
      try {
        return await newQuickJSWASMModuleFromVariant(releaseSync)
      } finally {
        if (!had) delete globalThis.TextDecoder
      }
    })()
    modulePromise.catch(() => { modulePromise = null })
  }
  return modulePromise
}
