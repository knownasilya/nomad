#!/usr/bin/env node
// Bundles the phone's viewer page for PDFs, e-books and 3D models in Assets (app/userland/assets/js/
// phone-viewer.js, with the e-book reader, the PDF view and the model viewer desktop's nomad://assets
// uses) into one HTML page, mobile/lib/docViewerHtml.ts, with pdf.js (its legacy build, for older
// WebViews), its worker and the model viewer (three.js, js/model/view.ts) inside as text, each
// imported only for its kind. mobile/components/Assets.tsx writes it next to the file and opens it
// in a WebView. The file is committed (the phone app doesn't build it), so rerun this after changing
// the reader, the PDF view, the model viewer, pdf.js or three.js:
//
//   npm run build:doc-viewer

import path from 'node:path';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const entry = path.join(root, 'app/userland/assets/js/phone-viewer.js');
const out = path.join(root, 'mobile/lib/docViewerHtml.ts');
const require = createRequire(import.meta.url);

const vite = await import('vite');
const result = await vite.build({
  root: path.join(root, 'app'),
  logLevel: 'warn',
  configFile: false,
  build: {
    write: false,
    minify: true,
    target: 'es2020',
    lib: { entry, formats: ['iife'], name: 'NomadDocViewer', fileName: () => 'viewer.js' },
  },
  define: { 'process.env.NODE_ENV': '"production"' },
});
const chunkOf = (result) => {
  const outputs = Array.isArray(result) ? result : [result];
  const chunk = outputs.flatMap((o) => o.output).find((o) => o.type === 'chunk');
  if (!chunk) throw new Error('no bundle produced');
  return chunk;
};
const chunk = chunkOf(result);
// The model viewer, as a module the page imports from a blob: URL when it opens a model.
const modelChunk = chunkOf(
  await vite.build({
    root: path.join(root, 'app'),
    logLevel: 'error',
    configFile: false,
    build: {
      write: false,
      minify: true,
      target: 'es2020',
      lib: {
        entry: path.join(root, 'app/userland/assets/js/model/view.ts'),
        formats: ['es'],
        fileName: () => 'model.js',
      },
    },
    define: { 'process.env.NODE_ENV': '"production"' },
  })
);
const noClose = (s) => s.replace(/<\/script/gi, '<\\/script');
const js = noClose(chunk.code);
// Vite leaves an ES library's whitespace in; the page carries it as text, so squeeze it.
const model = noClose(
  (
    await vite.transformWithEsbuild(modelChunk.code, 'model.js', {
      minify: true,
      format: 'esm',
      target: 'es2020',
      legalComments: 'inline',
    })
  ).code
);

const pdfDir = path.join(path.dirname(require.resolve('pdfjs-dist/package.json')), 'legacy/build');
const pdfjs = noClose(fs.readFileSync(path.join(pdfDir, 'pdf.min.mjs'), 'utf8'));
const worker = noClose(fs.readFileSync(path.join(pdfDir, 'pdf.worker.min.mjs'), 'utf8'));

const bookCss = fs.readFileSync(path.join(root, 'app/userland/assets/css/book.css'), 'utf8');
const css = `${bookCss}
html, body { margin: 0; height: 100%; background: var(--page-bg, #000); -webkit-text-size-adjust: 100%; }
body { font-family: -apple-system, BlinkMacSystemFont, system-ui, Roboto, 'Segoe UI', sans-serif; color: #fff; }
#app { height: 100%; }
.book-reader { border-radius: 0; }
.pdf { padding: 12px 8px 40px; }
.pdf-meta { margin: 0 0 10px; color: rgba(255, 255, 255, 0.6); font-size: 12px; text-align: center; }
.pages { display: flex; flex-direction: column; align-items: center; gap: 10px; }
.page { width: 100%; background: #fff; box-shadow: 0 2px 10px rgba(0, 0, 0, 0.4); }
.page canvas { display: block; width: 100% !important; height: auto; }
.failed { display: flex; align-items: center; justify-content: center; height: 100%; padding: 24px; box-sizing: border-box; color: rgba(255, 255, 255, 0.75); font-size: 15px; line-height: 1.5; text-align: center; }
html[data-scheme='light'][data-kind='book'] .failed { color: rgba(0, 0, 0, 0.65); }
`.replace(/<\/style/gi, '<\\/style');

// The book's pages are blob: documents in sandboxed frames, so every picture, style and font is a
// blob: URL; the page itself reads only the file next to it. A glTF compressed with meshopt decodes
// in WebAssembly ('wasm-unsafe-eval'); its own pictures are blob: or data: URLs.
const csp = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'wasm-unsafe-eval' blob:",
  'worker-src blob:',
  "style-src 'unsafe-inline' blob:",
  'img-src blob: data:',
  'font-src blob: data:',
  'media-src blob:',
  'frame-src blob:',
  'connect-src file: blob: data:',
].join('; ');

const html = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=5"><style>${css}</style></head><body><div id="app"></div><script type="text/plain" id="pdfjs">${pdfjs}</script><script type="text/plain" id="pdfjs-worker">${worker}</script><script type="text/plain" id="model-view">${model}</script><script>${js}</script></body></html>`;

fs.writeFileSync(
  out,
  `// Generated by scripts/build-doc-viewer.mjs from app/userland/assets/js/phone-viewer.js. Do not edit.\n` +
    `// The phone's viewer page for PDFs, e-books and 3D models in Assets (mobile/components/Assets.tsx opens it in a WebView).\n` +
    `/* eslint-disable */\n` +
    `const html: string = ${JSON.stringify(html)}\n` +
    `export default html\n`
);
console.log(`wrote ${path.relative(root, out)} (${Math.round(html.length / 1024)} KB)`);
