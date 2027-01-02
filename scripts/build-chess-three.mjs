#!/usr/bin/env node
// Makes the chess template's /three.js: the few parts of three.js its 3D board uses, in one file, so the
// drive works with nothing loaded from elsewhere. It goes into a nomad.dev checkout, where the template is
// written. Run it after upgrading three or when board3d.js or pieces3d.js imports another name, then
// `npm run sync:drive-templates`.
//
//   node scripts/build-chess-three.mjs [path/to/nomad.dev]   (default: ../nomad.dev)

import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(
  path.resolve(process.argv[2] || path.join(root, '../nomad.dev')),
  'static/templates/chess',
);
const used = ['board3d.js', 'pieces3d.js'].map(
  (f) =>
    fs
      .readFileSync(path.join(dir, f), 'utf8')
      .match(/import \{([^}]+)\} from '\/three\.js'/)[1],
);
const names = [
  ...new Set(
    used
      .join(',')
      .split(',')
      .map((s) => s.trim()),
  ),
].filter((s) => s && s !== 'mergeGeometries');
const { version } = JSON.parse(
  fs.readFileSync(path.join(root, 'node_modules/three/package.json'), 'utf8'),
);
await build({
  stdin: {
    contents: `export { ${names.join(', ')} } from 'three'\nexport { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'`,
    resolveDir: root,
  },
  bundle: true,
  minify: true,
  format: 'esm',
  target: 'es2022',
  legalComments: 'none',
  banner: {
    js: `/* three.js ${version}, the parts this board uses. Copyright 2010-2026 Three.js Authors. MIT License: https://github.com/mrdoob/three.js/blob/dev/LICENSE */`,
  },
  outfile: path.join(dir, 'three.js'),
});
console.log(
  'three.js',
  Math.round(fs.statSync(path.join(dir, 'three.js')).size / 1024),
  'KB',
);
