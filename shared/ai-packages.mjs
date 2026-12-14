// nomad/shared/ai-packages.mjs
//
// AI packages (ADR-0058, issue #40): modules the user's own AI saved to use again. An execute
// module (or a Job's job.js) imports one by name instead of writing it out each time:
//
//   import { nomad } from 'nomad:runtime'
//   import { publishPost } from 'nomad:@me/blog/publish'
//   export default async function main(params) { return publishPost(params) }
//
// One set per user, kept in the Vault like skills and memories, so every Space and linked Device has
// them:
//
//   /.vault/ai-packages/<name>.json
//     { type, name, description, files: { <file>: source }, by: 'user' | 'ai', createdAt, updatedAt }
//
// `nomad:@me/<name>/<file>` is one file of a package; `nomad:@me/<name>` is its `index` file. A file
// is a module like execute's, with named exports instead of a default one: it may start with the
// nomad:runtime import, may import other package files, and has nothing else to reach. Its code runs
// in the same sandbox as the module that imports it, with the same nomad object, so every call it
// makes passes the turn's own capability gates and prompts. A package can't do more than the turn.
//
// Pure: no imports. Used by app/bg/ai/packages.ts (the Vault cache), search-execute.mjs (the
// compiler, run inside the execute utility process), ai.ts (which collects the sources a module
// needs), the AI page and the tests.

export const PACKAGE_PREFIX = '/.vault/ai-packages/';
export const PACKAGE_TYPE = 'nomad/ai-package';
export const SPECIFIER_PREFIX = 'nomad:@me/';

export const MAX_PACKAGE_NAME = 48;
export const MAX_PACKAGE_DESCRIPTION = 500;
export const MAX_PACKAGE_FILES = 20;
export const MAX_FILE_SOURCE = 32_000;
export const MAX_PACKAGES = 200;
// The files one execute may pull in, its imports' imports included.
export const MAX_IMPORTED_FILES = 20;

const NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const FILE_RE = /^[A-Za-z0-9]+(?:[-_][A-Za-z0-9]+)*$/;

export function isPackageName(name) {
  return typeof name === 'string' && name.length <= MAX_PACKAGE_NAME && NAME_RE.test(name);
}

export function isFileName(file) {
  return typeof file === 'string' && file.length <= 64 && FILE_RE.test(file);
}

// A name as stored: lowercase words joined by hyphens ("Blog Tools" -> "blog-tools").
export function cleanPackageName(name) {
  const s = String(name ?? '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!s) throw new Error('A package needs a name, like blog-tools');
  if (s.length > MAX_PACKAGE_NAME) throw new Error(`A package name is at most ${MAX_PACKAGE_NAME} characters`);
  return s;
}

// A file name as stored: "publish.js" and "publish" are the same file.
export function cleanFileName(file) {
  const s = String(file ?? 'index').trim().replace(/\.m?js$/i, '') || 'index';
  if (!isFileName(s)) throw new Error(`"${s}" can't be a package file name: use letters, digits, - and _`);
  return s;
}

export function cleanDescription(text) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!s) throw new Error('A package needs a description that says what it does');
  if (s.length > MAX_PACKAGE_DESCRIPTION) {
    throw new Error(`A package description is at most ${MAX_PACKAGE_DESCRIPTION} characters`);
  }
  return s;
}

export function packagePath(name) {
  if (!isPackageName(name)) throw new Error('Not a package name: ' + name);
  return PACKAGE_PREFIX + name + '.json';
}

export function specifierFor(name, file = 'index') {
  return SPECIFIER_PREFIX + name + (file === 'index' ? '' : '/' + file);
}

// 'nomad:@me/blog/publish' -> { name: 'blog', file: 'publish', specifier } (the specifier written
// the one way), or null for anything else.
export function parseSpecifier(spec) {
  if (typeof spec !== 'string' || !spec.startsWith(SPECIFIER_PREFIX)) return null;
  const parts = spec.slice(SPECIFIER_PREFIX.length).split('/');
  if (parts.length < 1 || parts.length > 2) return null;
  const [name, file = 'index'] = parts;
  if (!isPackageName(name) || !isFileName(file)) return null;
  return { name, file, specifier: specifierFor(name, file) };
}

// Parsing a module's head
// =

const RUNTIME_IMPORT = /^import\s+\{\s*nomad\s*\}\s+from\s+['"]nomad:runtime['"]\s*;?/;
const PACKAGE_IMPORT = /^import\s*\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]\s*;?/;

function importedNames(list, spec) {
  const out = [];
  for (const part of list.split(',').map((s) => s.trim()).filter(Boolean)) {
    const m = part.match(/^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/);
    if (!m) throw new Error(`can't read "${part}" in the import of ${spec}`);
    out.push({ imported: m[1], local: m[2] || m[1] });
  }
  if (!out.length) throw new Error(`the import of ${spec} names nothing`);
  return out;
}

/**
 * Split a module's head: the nomad:runtime import (required for an execute module, optional for a
 * package file), then `import { a, b as c } from 'nomad:@me/…'` lines, then the body.
 * @param {string} code
 * @param {{ requireRuntime?: boolean }} [opts]
 * @returns {{ imports: { specifier: string, names: { imported: string, local: string }[] }[], body: string }}
 */
export function splitImports(code, { requireRuntime = false } = {}) {
  let rest = String(code ?? '').trim();
  const runtime = rest.match(RUNTIME_IMPORT);
  if (runtime) rest = rest.slice(runtime[0].length).trim();
  else if (requireRuntime) throw new Error("module must start with import { nomad } from 'nomad:runtime'");
  const imports = [];
  for (;;) {
    const m = rest.match(PACKAGE_IMPORT);
    if (!m) break;
    const parsed = parseSpecifier(m[2]);
    if (!parsed) {
      if (m[2] === 'nomad:runtime') throw new Error('import nomad:runtime once, as the first line');
      throw new Error(`only nomad:runtime and the user's packages (nomad:@me/<package>/<file>) can be imported, not "${m[2]}"`);
    }
    imports.push({ specifier: parsed.specifier, names: importedNames(m[1], parsed.specifier) });
    rest = rest.slice(m[0].length).trim();
  }
  if (/\bimport\s*\(|(?:^|\n)\s*import\s+/.test(rest)) {
    throw new Error("only nomad:runtime and the user's packages (nomad:@me/<package>/<file>) can be imported, at the top of the module");
  }
  if (/\brequire\s*\(/.test(rest)) throw new Error('require is not available');
  return { imports, body: rest };
}

// The specifiers a module imports, or [] when it doesn't parse (the compiler says why later).
export function importsOf(code) {
  try {
    return splitImports(stripLeadingComments(code)).imports.map((i) => i.specifier);
  } catch {
    return [];
  }
}

const NAMED_EXPORT = /(^|\n)([ \t]*)export\s+((?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)|(?:const|let|var|class)\s+([A-Za-z_$][\w$]*))/g;

// The names a package file exports, in order, and its body with `export` taken off them.
export function fileExports(body) {
  if (/(^|\n)\s*export\s+default\b/.test(body)) {
    throw new Error('a package file uses named exports (export function name …), not export default');
  }
  const names = [];
  const stripped = body.replace(NAMED_EXPORT, (_all, lead, indent, decl, fn, other) => {
    names.push(fn || other);
    return `${lead}${indent}${decl}`;
  });
  if (/(^|\n)\s*export\s+/.test(stripped)) {
    throw new Error('export each function or constant where it is declared (export function name …, export const name = …)');
  }
  if (!names.length) throw new Error('a package file must export something (export async function name(params) { … })');
  return { names: [...new Set(names)], body: stripped };
}

/**
 * What a package file offers, for search and the AI page: its exports and their first lines, and the
 * comment it starts with as a summary. Never throws: a file that doesn't parse says so in `error`.
 */
export function describeFile(source) {
  const text = String(source ?? '');
  let summary = '';
  const comment = text.trim().match(/^(?:\/\/[^\n]*\n?)+|^\/\*[\s\S]*?\*\//);
  if (comment) {
    summary = comment[0]
      .replace(/^\/\*+|\*+\/$/g, '')
      .split('\n')
      .map((l) => l.replace(/^\s*(\/\/+|\*)\s?/, '').trim())
      .filter(Boolean)
      .join(' ')
      .slice(0, 300);
  }
  try {
    const head = splitImports(text.replace(/^\s*(?:\/\/[^\n]*\n|\/\*[\s\S]*?\*\/\s*)+/, ''));
    const { names } = fileExports(head.body);
    const signatures = names.map((n) => {
      const m = text.match(new RegExp(`export\\s+((?:async\\s+)?function\\s*\\*?\\s*${n.replace(/\$/g, '\\$')}\\s*\\([^)]*\\))`));
      return m ? m[1].replace(/\s+/g, ' ') : `const ${n}`;
    });
    return { summary, exports: names, signatures, imports: head.imports.map((i) => i.specifier), secrets: secretsIn(text), error: '' };
  } catch (err) {
    return { summary, exports: [], signatures: [], imports: [], secrets: secretsIn(text), error: err.message };
  }
}

const SECRET_NAME = /^[A-Z][A-Z0-9_]{1,63}$/;

/**
 * The secrets a file's code names for httpRequest, as written: `secrets: ['GITHUB_TOKEN']` and
 * `secret: 'GITHUB_TOKEN'`. A name built at run time isn't seen; this only says what to allow.
 * @param {string} source
 * @returns {string[]}
 */
export function secretsIn(source) {
  const text = String(source ?? '');
  const found = new Set();
  const quoted = /(['"`])([A-Z][A-Z0-9_]{1,63})\1/g;
  for (const m of text.matchAll(/\bsecrets\s*:\s*\[([^\]]*)\]/g)) {
    for (const q of m[1].matchAll(quoted)) found.add(q[2]);
  }
  for (const m of text.matchAll(/\bsecret\s*:\s*(['"`])([A-Z][A-Z0-9_]{1,63})\1/g)) found.add(m[2]);
  return [...found].filter((n) => SECRET_NAME.test(n)).sort();
}

/**
 * Every secret a package's files name, A to Z.
 * @param {{ files: Record<string, string> }} p
 * @returns {string[]}
 */
export function packageSecrets(p) {
  const all = new Set();
  for (const source of Object.values(p?.files || {})) for (const n of secretsIn(source)) all.add(n);
  return [...all].sort();
}

// Leading comments (and blank lines between them) are allowed above the imports, in a package file
// and in an execute module.
export function stripLeadingComments(code) {
  return String(code ?? '').replace(/^(?:\s*(?:\/\/[^\n]*|\/\*[\s\S]*?\*\/))+/, '').trim();
}

// Compiling (the sandbox side lives in search-execute.mjs)
// =

/**
 * The JavaScript source of a package file as a factory:
 * `(function (nomad, __import) { … return { a, b } })`.
 */
export function packageFactorySource(source, specifier) {
  const code = String(source ?? '');
  if (code.length > MAX_FILE_SOURCE) throw new Error(`${specifier} is too long`);
  let parsed;
  try {
    parsed = splitImports(stripLeadingComments(code));
  } catch (err) {
    throw new Error(`${specifier}: ${err.message}`);
  }
  let exp;
  try {
    exp = fileExports(parsed.body);
  } catch (err) {
    throw new Error(`${specifier}: ${err.message}`);
  }
  return `(function (nomad, __import) {\n"use strict";\n${importLines(parsed.imports)}${exp.body}\n;return { ${exp.names.join(', ')} };\n})`;
}

// `const { a, b: c } = __import("nomad:@me/x");` for each import.
export function importLines(imports) {
  return imports
    .map((i) => {
      const fields = i.names.map((n) => (n.imported === n.local ? n.local : `${n.imported}: ${n.local}`));
      return `const { ${fields.join(', ')} } = __import(${JSON.stringify(i.specifier)});\n`;
    })
    .join('');
}

/**
 * The sources a module needs, its imports' imports included, from `lookup(name, file)` (the source,
 * or null). Throws for a package or file that isn't there, or for too many files.
 * @param {string} code
 * @param {(name: string, file: string) => string | null} lookup
 * @returns {Record<string, string>} specifier -> source
 */
export function collectSources(code, lookup) {
  /** @type {Record<string, string>} */
  const out = {};
  const queue = [...importsOf(code)];
  while (queue.length) {
    const spec = queue.shift();
    if (spec in out) continue;
    const p = parseSpecifier(spec);
    if (!p) throw new Error(`not a package: ${spec}`);
    const source = lookup(p.name, p.file);
    if (source == null) {
      throw new Error(
        lookup(p.name, null) == null
          ? `there is no package named "${p.name}" (search domain package lists the user's packages)`
          : `the package "${p.name}" has no file "${p.file}"`
      );
    }
    out[spec] = source;
    if (Object.keys(out).length > MAX_IMPORTED_FILES) {
      throw new Error(`one module can import at most ${MAX_IMPORTED_FILES} package files`);
    }
    queue.push(...importsOf(stripLeadingComments(source)));
  }
  return out;
}

// Records
// =

/**
 * A new package (prev null) or changes to one. `files` replaces the files given; `remove` takes
 * files away. Every file's head and exports are checked here; app/bg/ai/packages.ts also parses its
 * JavaScript (this module can't: the phone's Bare has no vm), so a broken one is never saved.
 */
export function makePackage({ name, description, files = {}, remove = [], by = 'user' }, prev = null, now = new Date().toISOString()) {
  const clean = cleanPackageName(name ?? prev?.name);
  const merged = { ...(prev?.files || {}) };
  for (const f of remove || []) delete merged[cleanFileName(f)];
  for (const [file, source] of Object.entries(files || {})) {
    const f = cleanFileName(file);
    const text = String(source ?? '').replace(/\r\n?/g, '\n').trim();
    if (!text) throw new Error(`${f} is empty`);
    packageFactorySource(text, specifierFor(clean, f));
    merged[f] = text + '\n';
  }
  const names = Object.keys(merged);
  if (!names.length) throw new Error('A package needs at least one file');
  if (names.length > MAX_PACKAGE_FILES) throw new Error(`A package has at most ${MAX_PACKAGE_FILES} files`);
  return {
    type: PACKAGE_TYPE,
    name: clean,
    description: cleanDescription(description ?? prev?.description),
    files: Object.fromEntries(names.sort().map((f) => [f, merged[f]])),
    by: by === 'ai' ? 'ai' : 'user',
    createdAt: prev?.createdAt || now,
    updatedAt: now,
  };
}

export function isPackage(rec) {
  return (
    !!rec &&
    rec.type === PACKAGE_TYPE &&
    isPackageName(rec.name) &&
    typeof rec.description === 'string' &&
    !!rec.files &&
    typeof rec.files === 'object' &&
    Object.keys(rec.files).length > 0 &&
    Object.entries(rec.files).every(([f, s]) => isFileName(f) && typeof s === 'string')
  );
}

export function sortPackages(list) {
  return [...list].sort((a, b) => a.name.localeCompare(b.name));
}

// Every word, in any order, ignoring case: the AI page's search box.
export function searchPackages(list, query = '') {
  const words = String(query).toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return sortPackages(list);
  return sortPackages(list).filter((p) => {
    const hay = [p.name, p.description, ...Object.keys(p.files), ...Object.values(p.files)].join('\n').toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

// What search shows of a package: its files, with what each exports.
export function packageView(p) {
  return {
    name: p.name,
    description: p.description,
    files: Object.entries(p.files).map(([file, source]) => {
      const d = describeFile(source);
      return { file, specifier: specifierFor(p.name, file), summary: d.summary, exports: d.signatures, imports: d.imports, error: d.error || undefined };
    }),
    // What its code sends with httpRequest; a Job runs it only once the user lets the package use them.
    ...(packageSecrets(p).length ? { secrets: packageSecrets(p) } : {}),
  };
}
