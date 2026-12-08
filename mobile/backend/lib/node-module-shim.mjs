// `module` for the Bare worklet, which has none. QuickJS's Emscripten glue (objects-quickjs.mjs)
// imports it only when it runs under Node (`process.versions.node`), which Bare never is, but
// bare-pack follows the import anyway; tools/bare-imports.cjs points the bundle here.
export function createRequire () {
  throw new Error('require() is not available in the phone backend')
}
export default { createRequire }
