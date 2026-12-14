'use strict';

// unoci's CLI (github.com/taeold/unoci, MIT) for the Linux machine's `docker` (ADR-0050 amendment 6).
// docker-command.ts runs it with Nomad's own binary as Node (ELECTRON_RUN_AS_NODE), so it is one ES
// module with its dependencies inside, except the unkernel SDK: `unkernel/node` is
// app/bg/machines/docker-unkernel.ts, which loads the runtime the machine downloaded (its kernel is
// GPL-2.0 and never ships in Nomad). unoci reads ../wasm/unoci.wasm and ../package.json from its bin
// folder, so both go beside it. The whole folder is a build output (.gitignore).

var pathUtil = require('path');
var fs = require('fs');

module.exports = function bundleUnoci(appDir) {
  var pkgDir = pathUtil.dirname(require.resolve('@unoci/cli/package.json'));
  var pkg = JSON.parse(fs.readFileSync(pathUtil.join(pkgDir, 'package.json'), 'utf8'));
  var out = pathUtil.join(appDir, 'bg/machines/unoci');
  fs.mkdirSync(pathUtil.join(out, 'wasm'), { recursive: true });
  fs.copyFileSync(pathUtil.join(pkgDir, 'wasm/unoci.wasm'), pathUtil.join(out, 'wasm/unoci.wasm'));
  fs.writeFileSync(
    pathUtil.join(out, 'package.json'),
    JSON.stringify({ name: pkg.name, version: pkg.version, license: pkg.license, type: 'module', private: true }, null, 2) + '\n'
  );
  return import('vite').then(function (vite) {
    return vite.build({
      root: pathUtil.resolve(appDir, '..'),
      logLevel: 'warn',
      configFile: false,
      resolve: {
        alias: [{ find: /^unkernel\/node$/, replacement: pathUtil.join(appDir, 'bg/machines/docker-unkernel.ts') }],
      },
      ssr: { noExternal: true, target: 'node' },
      build: {
        ssr: true,
        target: 'node22',
        outDir: pathUtil.join(out, 'bin'),
        emptyOutDir: false,
        minify: false,
        rollupOptions: {
          input: pathUtil.join(pkgDir, 'bin/unoci.mjs'),
          onwarn: function (warning, warn) {
            if (warning.code === 'CIRCULAR_DEPENDENCY') return;
            warn(warning);
          },
          output: { format: 'es', entryFileNames: 'unoci.build.mjs', inlineDynamicImports: true },
        },
      },
    });
  });
};
