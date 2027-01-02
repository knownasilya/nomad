#!/usr/bin/env node
'use strict';

var pathUtil = require('path');
var { execFileSync } = require('child_process');
var bundle = require('./tasks/build/bundle');
var bundleUnoci = require('./tasks/build/bundle-unoci');
var bundleVscodeEditor = require('./tasks/build/bundle-vscode-editor');

var appDir = pathUtil.resolve(__dirname, '../app');
var fgDir = pathUtil.join(appDir, 'fg');
var userlandDir = pathUtil.join(appDir, 'userland');
var p = (base, rel) => pathUtil.join(base, rel);

// Generate the editor's schema type declarations from the Zod schemas. Must run
// before the editor bundle is built so it can import the generated module.
function genSchemaTypes() {
  execFileSync(process.execPath, [pathUtil.join(__dirname, 'gen-schema-dts.mjs')], {
    stdio: 'inherit',
  });
}

// nomad://assets previews a PDF with pdf.js: its library and worker, as they ship, next to the page.
// Both are `*.build.js`, so git leaves them out.
function copyPdfJs() {
  var fs = require('fs');
  var dir = pathUtil.dirname(require.resolve('pdfjs-dist/package.json'));
  var js = pathUtil.join(userlandDir, 'assets/js');
  fs.copyFileSync(pathUtil.join(dir, 'build/pdf.min.mjs'), pathUtil.join(js, 'pdf.build.js'));
  fs.copyFileSync(pathUtil.join(dir, 'build/pdf.worker.min.mjs'), pathUtil.join(js, 'pdf.worker.build.js'));
}

function bundleApplication() {
  genSchemaTypes();
  copyPdfJs();
  return Promise.all([
    bundle(p(appDir, 'main.js'), p(appDir, 'main.build.js')),
    // The crawler's utility-process entry (bg/hyper/crawler-host.js). Bundled so it carries the
    // repo-root shared/ modules, which a packaged build does not ship.
    bundle(p(appDir, 'tools/crawler-process.mjs'), p(appDir, 'tools/crawler-process.build.js')),
    // The AI's execute worker (bg/ai/execute-host.mjs forks it in a utility process). Bundled for the
    // same reason: search-execute.mjs imports repo-root shared/ modules (home-live, home-layout), and
    // an unbundled worker in a packaged build exits (1) on load (1.50.0 to 1.50.4).
    bundle(p(appDir, 'bg/ai/execute-worker.mjs'), p(appDir, 'bg/ai/execute-worker.build.js')),
    // The Linux machine's process (bg/machines/index.ts forks it, ADR-0050). It imports the unkernel
    // runtime from <userData> when it boots, so the bundle carries only our own code.
    bundle(p(appDir, 'bg/machines/machine-worker.ts'), p(appDir, 'bg/machines/machine-worker.build.js')),
    // Dictation's process (bg/dictation/index.ts forks it): TinyASR's WebAssembly, downloaded on the
    // user's say-so into <userData>/dictation, so the bundle carries only our own code.
    bundle(p(appDir, 'bg/dictation/worker.ts'), p(appDir, 'bg/dictation/worker.build.js')),
    // Reading aloud's process (bg/speech/index.ts forks it): it loads sherpa-onnx's addon from
    // <userData>/speech, downloaded on the user's say-so.
    bundle(p(appDir, 'bg/speech/worker.ts'), p(appDir, 'bg/speech/worker.build.js')),
    // unoci's CLI, which the machine's `docker` command runs (ADR-0050 amendment 6).
    bundleUnoci(appDir),
    bundle(p(fgDir, 'webview-preload/index.js'), p(fgDir, 'webview-preload/index.build.js'), {
      browserify: true,
    }),
    bundle(p(fgDir, 'shell-window/index.js'), p(fgDir, 'shell-window/index.build.js'), {
      browserify: true,
    }),
    bundle(p(fgDir, 'shell-menus/index.js'), p(fgDir, 'shell-menus/index.build.js'), {
      browserify: true,
    }),
    bundle(p(fgDir, 'location-bar/index.js'), p(fgDir, 'location-bar/index.build.js'), {
      browserify: true,
    }),
    bundle(p(fgDir, 'prompts/index.js'), p(fgDir, 'prompts/index.build.js'), { browserify: true }),
    bundle(p(fgDir, 'perm-prompt/index.js'), p(fgDir, 'perm-prompt/index.build.js'), {
      browserify: true,
    }),
    bundle(p(fgDir, 'modals/index.js'), p(fgDir, 'modals/index.build.js'), { browserify: true }),
    // The list of saved logins under a sign-in field (bg/ui/subwindows/login-suggestions.ts).
    bundle(p(fgDir, 'login-suggestions/preload.ts'), p(fgDir, 'login-suggestions/preload.build.js'), {
      browserify: true,
    }),
    bundle(p(fgDir, 'json-renderer/index.js'), p(fgDir, 'json-renderer/index.build.js'), {
      browserify: true,
    }),
    // The script inside an HTML Asset the AI draws from components (app/lib/genui/page.mjs reads it
    // from disk when the AI saves one): the sidebar's <nomad-genui>, for a page of its own.
    bundle(p(fgDir, 'genui-page/index.js'), p(fgDir, 'genui-page/index.build.js'), {
      browserify: true,
      format: 'iife',
      minify: true,
    }),
    // <nomad-genui> for nomad:// pages that aren't bundled: the home page draws its layout and its
    // pinned cards with it (nomad://app-stdlib/js/genui.build.js, ADR-0048).
    bundle(p(fgDir, 'genui-page/element.js'), p(userlandDir, 'app-stdlib/js/genui.build.js'), {
      browserify: true,
      format: 'iife',
      minify: true,
    }),
    // The drive terminal is unbundled; its AI's "Allow … for this chat" matches `linux` lines with the
    // same rules as runLinux (app/lib/command-prefix.ts), which it imports as this module.
    bundle(p(appDir, 'lib/command-prefix.ts'), p(userlandDir, 'webterm/js/lib/command-prefix.build.js'), {
      browserify: true,
      format: 'es',
      exports: true,
    }),
    // The terminal's `wasm` and `http` commands: their rules (app/lib/terminal-tools.ts) as a module,
    // and the Worker that runs a WASI program, with @bjorn3/browser_wasi_shim.
    bundle(p(appDir, 'lib/terminal-tools.ts'), p(userlandDir, 'webterm/js/lib/terminal-tools.build.js'), {
      browserify: true,
      format: 'es',
      exports: true,
    }),
    bundle(p(userlandDir, 'webterm/js/wasm/worker.ts'), p(userlandDir, 'webterm/js/lib/wasm-worker.build.js'), {
      browserify: true,
      format: 'iife',
    }),
    bundle(p(userlandDir, 'site-info/js/main.js'), p(userlandDir, 'site-info/js/main.build.js'), {
      browserify: true,
    }),
    bundle(p(userlandDir, 'editor/js/main.js'), p(userlandDir, 'editor/js/main.build.js'), {
      browserify: true,
    }),
    // The drive editor as VS Code's workbench (nomad://editor/vscode/, Settings → Experimental).
    bundleVscodeEditor(appDir),
    bundle(p(userlandDir, 'explorer/js/main.js'), p(userlandDir, 'explorer/js/main.build.js'), {
      browserify: true,
    }),
    bundle(p(userlandDir, 'settings/js/main.js'), p(userlandDir, 'settings/js/main.build.js'), {
      browserify: true,
    }),
    // nomad://assets carries the repo-root shared/assets.mjs (pdf.js is copied, copyPdfJs).
    bundle(p(userlandDir, 'assets/js/main.js'), p(userlandDir, 'assets/js/main.build.js'), {
      browserify: true,
    }),
    // nomad://assets draws a 3D model with three.js (js/model/view.ts), loaded only when one is
    // opened or needs a thumbnail, so the page doesn't carry it.
    bundle(p(userlandDir, 'assets/js/model/view.ts'), p(userlandDir, 'assets/js/model.build.js'), {
      browserify: true,
      format: 'es',
      exports: true,
      minify: true,
    }),
    // Films Chromium can't read or hear by itself (js/formats/), loaded when a film is opened.
    bundle(p(userlandDir, 'assets/js/formats/index.ts'), p(userlandDir, 'assets/js/formats.build.js'), {
      browserify: true,
      format: 'es',
      exports: true,
      minify: true,
    }),
    // The worker its own reader runs in, for AVI, WMV and DTS (js/formats/engine/; js/film.wasm is committed).
    bundle(p(userlandDir, 'assets/js/formats/engine/worker.ts'), p(userlandDir, 'assets/js/film-engine.build.js'), {
      browserify: true,
      format: 'iife',
      minify: true,
    }),
    // nomad://tv, TV mode (ADR-0063).
    bundle(p(userlandDir, 'tv/js/main.ts'), p(userlandDir, 'tv/js/main.build.js'), {
      browserify: true,
    }),
    // The Read aloud bar Assets and Notes load on the first click (readAloud()).
    bundle(p(userlandDir, 'app-stdlib/read-aloud/bar.ts'), p(userlandDir, 'app-stdlib/js/read-aloud.build.js'), {
      browserify: true,
      format: 'es',
      exports: true,
      minify: true,
    }),
    // nomad://notes carries CodeMirror (its editor) and the repo-root shared/vault-apps.mjs.
    bundle(p(userlandDir, 'notes/js/main.js'), p(userlandDir, 'notes/js/main.build.js'), {
      browserify: true,
    }),
  ]);
}

module.exports = { bundleApplication };

if (require.main === module) {
  var start = Date.now();
  bundleApplication()
    .then(function () {
      console.log('Build complete (' + (Date.now() - start) + 'ms)');
    })
    .catch(function (err) {
      console.error('Build failed:', err);
      process.exit(1);
    });
}
