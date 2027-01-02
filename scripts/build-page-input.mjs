#!/usr/bin/env node
// Writes nomad.input for the phone's drive pages, mobile/lib/inputShim.ts, from shared/page-input.mjs.
// A page gets it as text, and Hermes keeps no function source, so the text is committed. Rerun this
// after changing shared/page-input.mjs (tests/unit/page-input.test.js fails until you do):
//
//   npm run build:page-input

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const OUT = path.join(root, 'mobile/lib/inputShim.ts');

export async function inputShim() {
  const { transform } = await import('esbuild');
  const src = fs.readFileSync(path.join(root, 'shared/page-input.mjs'), 'utf8').replace(/^export function/m, 'function');
  const { code } = await transform(src, { target: 'es2019', minifyWhitespace: true, minifySyntax: true, treeShaking: false });
  const js = `(function(){if(window.__nomadInput)return;${code.trim()}
window.__nomadInput=createInput(window,function(){window.ReactNativeWebView.postMessage(JSON.stringify({type:'input-used'}))},window.__nomadPads);})();true;`;
  return `// Generated from shared/page-input.mjs by scripts/build-page-input.mjs. Don't edit it.
// nomad.input for a drive page: injected before NOMAD_SHIM, which puts it on window.nomad. On a TV
// __nomadPads is there first, with the user's phones as controllers (lib/tvPhone.ts).
export const INPUT_SHIM = ${JSON.stringify(js)}
`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const text = await inputShim();
  fs.writeFileSync(OUT, text);
  console.log(`Wrote ${path.relative(root, OUT)} (${Math.round(text.length / 1024)} KB)`);
}
