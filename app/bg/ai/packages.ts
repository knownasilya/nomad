// AI packages (ADR-0058): modules the user's own AI saved to import again. Records live in the Vault
// (shared/ai-packages.mjs), so every Space and the user's other Devices have them; this module keeps
// them in memory, as skills.js does, so every personal turn lists them without a Vault read.
//
// Writers: the AI's savePackage / deletePackage (ai-vault.ts, behind packagesWrite) and the AI page,
// nomad://ai/packages (nomad.vault.listPackages / savePackage / deletePackage). Readers: ai.ts, which
// puts them in search's `package` domain and hands an execute module the sources it imports.

import { EventEmitter } from 'events';
import { createHash } from 'node:crypto';
import vm from 'node:vm';
import * as secretStore from './secret-store';
import * as vault from '../hyper/vault';
import * as pk from '../../../shared/ai-packages.mjs';

// Emits 'changed' when any package changes, here or on another Device.
export const events = new EventEmitter();

let cache = new Map<string, any>(); // name -> record
let watchedBase: any = null;
let timer: any = null;
let writes: Promise<any> = Promise.resolve(); // one write at a time

export function setup() {
  refresh();
  vault.events.on('changed', () => refresh());
}

function scheduleRefresh() {
  clearTimeout(timer);
  timer = setTimeout(refresh, 300);
}

export async function refresh() {
  let sess: any = null;
  try {
    sess = await vault.getVault();
  } catch {
    return;
  }
  if (sess && sess.base !== watchedBase) {
    if (watchedBase) watchedBase.removeListener('update', scheduleRefresh);
    watchedBase = sess.base;
    watchedBase.on('update', scheduleRefresh);
  }
  const records = sess ? (await vault.listAppRecords(pk.PACKAGE_PREFIX)).filter(pk.isPackage) : [];
  const next = new Map(records.map((r) => [r.name, r]));
  const same = next.size === cache.size && [...next].every(([k, r]) => cache.get(k)?.updatedAt === r.updatedAt);
  if (same) return;
  cache = next;
  events.emit('changed');
}

export function list(): any[] {
  return pk.sortPackages([...cache.values()]);
}

export function get(name: string) {
  return cache.get(name) || null;
}

// One file's source, or null; with file null, any file of the package (null when there's no
// package). collectSources asks the second to say which is missing.
export function fileSource(name: string, file: string | null): string | null {
  const p = cache.get(name);
  if (!p) return null;
  if (file == null) return Object.values(p.files)[0] as string;
  return typeof p.files[file] === 'string' ? p.files[file] : null;
}

// The sources an execute module (or job.js) imports, keyed by specifier; {} when it imports none.
export function sourcesFor(code: string): Record<string, string> {
  return pk.collectSources(code, fileSource);
}

// The package's code, as one hash: a secret's grant to a package holds for this code only
// (secrets.mjs packageMayUse), so a change the user didn't make here needs their tick again.
export function codeHash(p: any): string | null {
  if (!p?.files) return null;
  const files = Object.keys(p.files)
    .sort()
    .map((f) => [f, p.files[f]]);
  return createHash('sha256').update(JSON.stringify(files)).digest('hex');
}

export function hashOf(name: string): string | null {
  return codeHash(cache.get(name));
}

export interface SaveFields {
  name: string;
  description?: string;
  files?: Record<string, string>;
  remove?: string[];
  by?: 'user' | 'ai';
  // The AI page renames a package by saving it under a new name with `rename` set to the old one.
  rename?: string;
  // The user saved it on this computer (the AI page): secrets allowed for its old code stay allowed.
  // Any other save (the AI's) leaves them for the user to allow again.
  byUserHere?: boolean;
}

// Save a package: a new one, or changes to one (the files given replace theirs; others stay).
export function save(fields: SaveFields) {
  const run = writes.then(async () => {
    const name = pk.cleanPackageName(fields?.name);
    const from = fields?.rename ? pk.cleanPackageName(fields.rename) : name;
    const prev = cache.get(from) || null;
    if (fields?.rename && !prev) throw new Error('No package with that name');
    if (from !== name && cache.has(name)) throw new Error(`There is already a package named ${name}`);
    if (!prev && cache.size >= pk.MAX_PACKAGES) {
      throw new Error(`There are already ${pk.MAX_PACKAGES} packages. Delete one before adding another.`);
    }
    const rec = pk.makePackage(
      { name, description: fields?.description, files: fields?.files, remove: fields?.remove, by: fields?.by },
      prev
    );
    // makePackage checks the shape; this checks the JavaScript parses, as the execute sandbox will.
    for (const file of Object.keys(fields?.files || {})) {
      const f = pk.cleanFileName(file);
      const spec = pk.specifierFor(rec.name, f);
      try {
        new vm.Script(pk.packageFactorySource(rec.files[f], spec), { filename: spec });
      } catch (err: any) {
        throw new Error(`${spec} doesn't parse: ${err.message}`);
      }
    }
    await vault.putAppRecord(pk.packagePath(rec.name), rec);
    if (from !== name) {
      await vault.delAppRecord(pk.packagePath(from));
      cache.delete(from);
    }
    cache.set(rec.name, rec);
    if (fields?.byUserHere && prev) {
      await secretStore.movePackageGrants(from, rec.name, codeHash(prev), codeHash(rec)).catch(() => {});
    }
    events.emit('changed');
    return rec;
  });
  writes = run.catch(() => {});
  return run;
}

export function remove(name: string) {
  const run = writes.then(async () => {
    if (!cache.has(name)) throw new Error('No package with that name');
    await vault.delAppRecord(pk.packagePath(name));
    await secretStore.movePackageGrants(name, null, null, null).catch(() => {});
    if (cache.delete(name)) events.emit('changed');
  });
  writes = run.catch(() => {});
  return run;
}
