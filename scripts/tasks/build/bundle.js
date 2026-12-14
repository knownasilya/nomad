'use strict';

var pathUtil = require('path');
var fs = require('fs');

var nodeBuiltInModules = [
  'assert',
  'buffer',
  'child_process',
  'cluster',
  'console',
  'constants',
  'crypto',
  'dgram',
  'dns',
  'domain',
  'events',
  'fs',
  'http',
  'https',
  'module',
  'net',
  'os',
  'path',
  'process',
  'punycode',
  'querystring',
  'readline',
  'repl',
  'stream',
  'string_decoder',
  'timers',
  'tls',
  'tty',
  'url',
  'util',
  'v8',
  'vm',
  'zlib',
];

var electronBuiltInModules = ['electron'];

var npmModulesUsedInApp = function () {
  var appManifest = require('../../../app/package.json');
  return Object.keys(appManifest.dependencies);
};

// Main process: externalize everything (Node + Electron + npm deps).
// Node resolves them at runtime from app/node_modules.
var generateMainExternalsList = function () {
  return [].concat(nodeBuiltInModules, electronBuiltInModules, npmModulesUsedInApp());
};

// Frontend preloads: only externalize electron.
// Node built-ins must be bundled as browser polyfills because some windows
// run with sandbox:true where require('stream') etc. are not available.
// npm packages must also be bundled because Electron's sandboxed preload
// require() resolver does not find app/node_modules.
var generateFrontendExternalsList = function () {
  return electronBuiltInModules.slice();
};

// Resolves `import x from './foo.css'` → `./foo.css.js` and
// `import x from './img.jpg'` → `./img.jpg.js` when the .js file exists.
// This is needed because the codebase stores Lit css`` templates in *.css.js
// files and pre-encoded images in *.jpg.js files, but imports them without
// the .js suffix.
function cssJsPlugin() {
  return {
    name: 'css-js-asset-js',
    enforce: 'pre',
    resolveId: function (id, importer) {
      if (!importer) return null;
      if (!/^\.\.?\//.test(id)) return null;
      if (/\.(css|jpg|jpeg|png|gif|svg|webp)$/.test(id)) {
        var resolved = pathUtil.resolve(pathUtil.dirname(importer), id + '.js');
        if (fs.existsSync(resolved)) return resolved;
      }
      return null;
    },
  };
}

// Deduplicate lit: the vendor lit-element bundled in userland/app-stdlib and
// the npm 'lit' package must resolve to the same module instance. Without this,
// Rollup includes two copies of lit, and CSSResult objects created by the
// vendor css`` tag fail the identity check in the npm version's css`` tag,
// throwing "Value passed to 'css' function must be a 'css' function result".
function litDedupePlugin(appDir) {
  var litIndexPath = pathUtil.join(appDir, 'node_modules/lit/index.js');
  return {
    name: 'lit-dedupe',
    enforce: 'pre',
    resolveId: function (id) {
      if (id.endsWith('/vendor/lit-element/lit-element.js') || id.endsWith('/vendor/lit-element/lit-html/lit-html.js')) {
        return litIndexPath;
      }
      // The vendor lit-html 1.x directives (classMap, ifDefined, repeat, …) don't work in lit 3: one
      // renders as its own source text (app-stdlib's context menu drew its items unstyled and squeezed).
      // lit has each of them under the same name and file.
      var directive = /\/vendor\/lit-element\/lit-html\/directives\/([a-z-]+)\.js$/.exec(id);
      if (directive) {
        var litDirective = pathUtil.join(appDir, 'node_modules/lit/directives', directive[1] + '.js');
        if (fs.existsSync(litDirective)) return litDirective;
      }
      return null;
    },
  };
}

module.exports = function (src, dest, opts) {
  var appDir = pathUtil.resolve(__dirname, '../../../app');
  var destDir = pathUtil.dirname(dest);
  var destFile = pathUtil.basename(dest);

  return import('vite').then(function (vite) {
    var isMainProcess = !opts || !opts.browserify;

    if (isMainProcess) {
      // Main process bundle: CJS, all deps externalized, no browser polyfills.
      // Use build.ssr = true so Vite treats this as a Node.js build:
      //   - Keeps process.env as a live runtime reference (not inlined as {})
      //   - Does not inject browser polyfills for Node globals
      // Use the project root (parent of app/) so outDir = app/ is a subdir, avoiding
      // Vite's warning about outDir matching root.
      var projectRoot = pathUtil.resolve(appDir, '..');
      return vite.build({
        root: projectRoot,
        logLevel: 'warn',
        plugins: [cssJsPlugin()],
        build: {
          ssr: true,
          outDir: destDir,
          emptyOutDir: false,
          minify: false,
          rollupOptions: {
            input: src,
            external: generateMainExternalsList(),
            onwarn: function (warning, warn) {
              if (warning.code === 'CIRCULAR_DEPENDENCY') return;
              if (warning.code === 'UNRESOLVED_IMPORT') return;
              if (warning.code === 'UNUSED_EXTERNAL_IMPORT') return;
              warn(warning);
            },
            output: {
              format: 'cjs',
              entryFileNames: destFile,
              // Wrap in IIFE so top-level vars don't pollute the Node.js global scope
              banner: '(function () {',
              footer: '\n}());',
            },
          },
        },
      });
    }

    // Frontend bundles (fg/ preloads and userland/ scripts): add browser polyfills.
    return import('vite-plugin-node-polyfills').then(function (module) {
      var nodePolyfills = module.nodePolyfills;
      var external = generateFrontendExternalsList();

      // Resolve shim absolute paths now (in scripts/node_modules context) so
      // that Vite can find and bundle them even though root is app/.
      var processShim = require.resolve('vite-plugin-node-polyfills/shims/process');
      var bufferShim = require.resolve('vite-plugin-node-polyfills/shims/buffer');

      return vite.build({
        root: appDir,
        logLevel: 'warn',
        plugins: [
          litDedupePlugin(appDir),
          nodePolyfills({
            // Don't re-declare process/global — Electron's preload context already has them
            // and a top-level const re-declaration causes SyntaxError. Buffer is different:
            // since Electron 45 a sandboxed preload has no Buffer global, so bundled code that
            // uses it (pauls-electron-rpc, pretty-hash) gets the polyfill imported per module.
            globals: { Buffer: 'build', global: false, process: false },
          }),
          cssJsPlugin(),
        ],
        resolve: {
          // Point shim imports to absolute paths so Rollup bundles them
          // rather than leaving them as require() calls that can't resolve
          // from the preload's directory at runtime.
          alias: [
            { find: 'vite-plugin-node-polyfills/shims/process', replacement: processShim },
            { find: 'vite-plugin-node-polyfills/shims/buffer', replacement: bufferShim },
          ],
        },
        build: {
          outDir: destDir,
          emptyOutDir: false,
          // A script a page carries inline (the AI's component pages) is minified.
          minify: !!(opts && opts.minify),
          cssCodeSplit: false,
          rollupOptions: {
            input: src,
            external: external,
            // A module a page imports (`exports: true`) keeps its exports; Vite drops an app entry's.
            ...(opts && opts.exports ? { preserveEntrySignatures: 'strict' } : {}),
            onwarn: function (warning, warn) {
              if (warning.code === 'CIRCULAR_DEPENDENCY') return;
              if (warning.code === 'UNRESOLVED_IMPORT') return;
              if (warning.code === 'UNUSED_EXTERNAL_IMPORT') return;
              warn(warning);
            },
            output: {
              // `iife` for a script that runs in a plain page, not a preload.
              format: (opts && opts.format) || 'cjs',
              entryFileNames: destFile,
              dir: destDir,
              // One file per window: a dynamic import (lang-core's telemetry pulls in ci-info that
              // way) would otherwise become a chunk the nomad:// handler never serves.
              inlineDynamicImports: true,
              // Patch process.nextTick in sandboxed Electron contexts where the
              // minimal process object doesn't include it.
              banner:
                '(function(){if(typeof process!=="undefined"&&typeof process.nextTick!=="function"){process.nextTick=function(fn){var a=[].slice.call(arguments,1);setTimeout(function(){fn.apply(null,a);},0);};}})();',
            },
          },
          define: {
            'process.env.NODE_ENV': JSON.stringify(process.env.NODE_ENV || 'production'),
          },
        },
      });
    });
  });
};
