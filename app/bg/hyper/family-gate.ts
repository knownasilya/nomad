// The replication gate for Family-only drives on desktop (ADR-0054 §3, shared/family-gate.mjs).
//
// One gate, installed on the root Corestore as the daemon starts, before any drive opens. It holds
// what it knew at the last run (<userData>/family-cores.json): which drives are Family-only, their
// scopes and every core of theirs it has seen, so a stranger who asks for one of those cores by its
// discovery key right after a restart is held before the Vault or the drive has even loaded.
// app/bg/hyper/family.ts keeps it current from the Vault and the Space Libraries, and proves
// connections with the nomad/family link.

import fs from 'fs';
import path from 'path';
import b4a from 'b4a';
import crypto from 'hypercore-crypto';
import * as logLib from '../logger';
import { createFamilyGate } from '../../../shared/family-gate.mjs';

const logger = logLib.get().child({ category: 'hyper', subcategory: 'family' });

const FILE = 'family-cores.json';

export const gate = createFamilyGate({
  b4a,
  discoveryKey: (key) => crypto.discoveryKey(key),
  log: (...args) => logger.info(args.join(' ')),
});

let file: string | null = null;
let saveTimer: NodeJS.Timeout | null = null;

// Put the gate on `store` and restore what it knew. `dir`: the user data folder.
export function install(store: any, dir: string) {
  file = path.join(dir, FILE);
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (saved && saved.version === 1) gate.restore(saved.drives);
  } catch (e: any) {
    if (e?.code !== 'ENOENT')
      logger.warn('Could not read the family-only drives file', { error: String(e) });
  }
  gate.install(store);
  gate.onChange(() => saveSoon());
}

function saveSoon() {
  if (!file || saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    save();
  }, 500);
  saveTimer.unref?.();
}

function save() {
  if (!file) return;
  try {
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, drives: gate.snapshot() }));
    fs.renameSync(tmp, file);
  } catch (e) {
    logger.warn('Could not save the family-only drives file', { error: String(e) });
  }
}

// Write now (on quit).
export function flush() {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  save();
}

/** `store`, with every core opened through it recorded as drive `key`'s (or `key()`'s, once known). */
export function track<T>(key: string | (() => string | null), store: T): T {
  return gate.trackStore(key, store);
}

// A drive's ops name the blobs cores its writers keep its files in: record those as its cores too,
// since file bytes are read through the root store (fs-core readContent).
export function noteBlobs(key: string | null, nodes: any[]) {
  if (!key || !nodes) return;
  for (const n of nodes) {
    const core = n?.value?.blob?.core;
    if (typeof core !== 'string' || !/^[0-9a-f]{64}$/.test(core)) continue;
    gate.addCore(key, b4a.toString(crypto.discoveryKey(b4a.from(core, 'hex')), 'hex'));
  }
}
