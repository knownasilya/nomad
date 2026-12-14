'use strict';

// unoci's CLI (github.com/taeold/unoci, MIT) for the Linux machine's `docker` (ADR-0050 amendment 6).
// docker-command.ts runs it with Nomad's own binary as Node (ELECTRON_RUN_AS_NODE), so it is one ES
// module with its dependencies inside, except the unkernel SDK: `unkernel/node` is
// app/bg/machines/docker-unkernel.ts, which loads the runtime the machine downloaded (its kernel is
// GPL-2.0 and never ships in Nomad). unoci reads ../wasm/unoci.wasm and ../package.json from its bin
// folder, so both go beside it. The whole folder is a build output (.gitignore).

var pathUtil = require('path');
var fs = require('fs');

// A published port never takes one of the computer's own ports (ADR-0050 amendment 6): each one
// listens on a port the OS picks, on loopback only, and records the port the command asked for, so
// the machine still reaches it as host.docker.internal:<that port> (docker-rules.ts publishedPorts).
// Each edit must match unoci's source exactly, or the build stops.
var PORT_EDITS = [
  {
    file: 'src/container.mjs',
    from: 'this.server.listen(this.requestedHost, this.bind, () => resolve());',
    to: 'this.server.listen(0, "127.0.0.1", () => resolve());',
  },
  {
    file: 'src/container.mjs',
    from: 'out[gp] = { host: bridge.port, bind: bridge.bind };',
    to: 'out[gp] = { host: bridge.port, bind: "127.0.0.1", asked: bridge.requestedHost };',
  },
  {
    file: 'src/compose.mjs',
    from: 'ports: c.ports,\n        status:',
    to: 'ports: c.ports,\n        portBindings: c.portBindings,\n        status:',
  },
];

function portEdits() {
  return {
    name: 'nomad-unoci-ports',
    transform: function (code, id) {
      var edits = PORT_EDITS.filter(function (e) {
        return id.split('?')[0].endsWith('/' + e.file);
      });
      for (var e of edits) {
        if (code.split(e.from).length !== 2) throw new Error('bundle-unoci: unoci changed, no single match for ' + JSON.stringify(e.from) + ' in ' + e.file);
        code = code.replace(e.from, e.to);
      }
      return edits.length ? code : null;
    },
  };
}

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
      plugins: [portEdits()],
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
