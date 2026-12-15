'use strict';

// The drive editor as VS Code's workbench (app/userland/editor/vscode-src/, built into
// app/userland/editor/vscode/, which git leaves out). It has its own Vite build rather than
// ./bundle.js because @codingame/monaco-vscode-api must not see a `process` polyfill, loads its
// workers and assets with `new URL(…, import.meta.url)`, and imports its CSS as strings.

var pathUtil = require('path');

function dropSourceMaps(name) {
  return {
    // the packages ship source maps for their workers and assets (~50 MB); leave them out
    name: name,
    generateBundle: function (_options, bundle) {
      for (var file of Object.keys(bundle)) if (file.endsWith('.map')) delete bundle[file];
    },
  };
}

// The packages load vscode-textmate as `const { a, b } = await import(x).then((n) => n.main)`.
// Vite's dynamic-import tree shaking reads that destructuring as names of x itself and drops the
// `.main`, so `a` and `b` come out undefined (no syntax highlighting, errors on every edit).
// `(await import(x)).main` means the same and isn't rewritten.
function unwrapImportThen() {
  var pattern = /await import\(('[^']+')\)\.then\(function \(n\) \{ return n\.([\w$]+); \}\)/g;
  return {
    name: 'unwrap-import-then',
    transform: function (code, id) {
      if (!id.includes('@codingame') || !code.includes('.then(function (n)')) return null;
      var out = code.replace(pattern, '(await import($1)).$2');
      return out === code ? null : { code: out, map: null };
    },
  };
}

module.exports = function bundleVscodeEditor(appDir) {
  var root = pathUtil.join(appDir, 'userland/editor/vscode-src');
  var outDir = pathUtil.join(appDir, 'userland/editor/vscode');
  return import('vite').then(function (vite) {
    return vite.build({
      root: root,
      base: './',
      logLevel: 'warn',
      configFile: false,
      plugins: [
        {
          // VS Code's CSS is applied by the workbench itself, so it comes in as strings
          name: 'load-vscode-css-as-string',
          enforce: 'pre',
          resolveId: async function (source, importer, options) {
            var resolved = await this.resolve(source, importer, options);
            if (resolved == null) return null;
            if (/node_modules\/(@codingame\/monaco-vscode|vscode|monaco-editor).*\.css$/.test(resolved.id)) {
              return Object.assign({}, resolved, { id: resolved.id + '?inline' });
            }
            return undefined;
          },
        },
        unwrapImportThen(),
        dropSourceMaps('drop-source-maps'),
      ],
      worker: {
        format: 'es',
        plugins: function () {
          return [unwrapImportThen(), dropSourceMaps('drop-worker-source-maps')];
        },
      },
      esbuild: { minifySyntax: false },
      resolve: { dedupe: ['vscode', 'monaco-editor'] },
      build: {
        outDir: outDir,
        emptyOutDir: true,
        target: 'esnext',
        minify: true,
        sourcemap: false,
        assetsInlineLimit: 0,
        chunkSizeWarningLimit: 100000,
        rollupOptions: {
          onwarn: function (warning, warn) {
            if (warning.code === 'CIRCULAR_DEPENDENCY') return;
            if (warning.code === 'EVAL') return;
            if (warning.code === 'MODULE_LEVEL_DIRECTIVE') return;
            warn(warning);
          },
        },
      },
    });
  });
};
