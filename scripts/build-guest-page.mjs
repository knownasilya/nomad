#!/usr/bin/env node
// Writes the page a guest's phone gets (ADR-0066), shared/guest-page.mjs, from app/fg/guest-pad/. Desktop
// and a TV's backend both serve it, and the backend runs from a bundle, so it's committed as text.
// Rerun after changing that folder or mobile/lib/gamePad.ts (tests/unit/guest-page.test.js fails until you do):
//
//   npm run build:guest-page

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(root, 'app/fg/guest-pad');
export const OUT = path.join(root, 'shared/guest-page.mjs');

export async function guestPage() {
  const { build } = await import('esbuild');
  const out = await build({ entryPoints: [path.join(dir, 'page.ts')], bundle: true, write: false, minify: true, format: 'iife', target: ['safari14', 'chrome80'] });
  const js = out.outputFiles[0].text.trim().replace(/<\/script/gi, '<\\/script');
  const hash = createHash('sha256').update(js).digest('base64');
  const csp = `default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; img-src data:; connect-src ws:; base-uri 'none'; form-action 'none'`;
  const html = fs.readFileSync(path.join(dir, 'page.html'), 'utf8').replace('%CSP%', () => csp).replace('%SCRIPT%', () => js);
  return `// Generated from app/fg/guest-pad/ by scripts/build-guest-page.mjs. Don't edit it.
export const GUEST_PAGE = ${JSON.stringify(html)};
`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const text = await guestPage();
  fs.writeFileSync(OUT, text);
  console.log(`Wrote ${path.relative(root, OUT)} (${Math.round(text.length / 1024)} KB)`);
}
