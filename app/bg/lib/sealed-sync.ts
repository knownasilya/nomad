// Saved passwords, passkeys and Secrets synced between the user's own computers (ADR-0056
// amendment, 2026-12-28). The rules and the engine are shared/sealed-sync.mjs and
// shared/sealed-sync-engine.mjs; this module gives them the Vault, this computer's keychain
// (safeStorage) and the three stores, and runs them when the Vault or one of the stores changes.
//
// Every record in the Vault is sealed with a key only the user's Devices hold, so the Vault (not
// encrypted yet, ADR-0039), an Own Peer or a removed Device never reads one from it. This
// computer's half: <userData>/sealed-sync.json, its box and keys wrapped by safeStorage, and the
// last state it agreed on with the Vault (origins, names, times and keyed hashes; no values).
//
// The `sealed_sync` setting (My Library → Passwords, Passkeys or Secrets) turns it off on this
// computer.

import { app, safeStorage } from 'electron';
import { EventEmitter } from 'events';
import fs from 'fs';
import path from 'path';
import sodium from 'sodium-universal';
import * as S from '../../../shared/sealed-sync.mjs';
import { createSealedSync } from '../../../shared/sealed-sync-engine.mjs';
import * as vault from '../hyper/vault';
import * as settingsDb from '../dbs/settings';
import * as store from '../passwords/store';
import * as passkeyStore from '../passkeys/store';
import * as secretStore from '../ai/secret-store';
import * as logLib from '../logger';

const logger = logLib.get().child({ category: 'browser', subcategory: 'sealed-sync' });

const FILE = 'sealed-sync.json';
const SETTING = 'sealed_sync';
const VAULT_DEBOUNCE_MS = 1500;
const LOCAL_DEBOUNCE_MS = 400;
// Joining a Vault, and becoming able to write it, send no event here: look again until it can.
const RETRY_MS = 15000;

// Emits 'changed' when the sync's status changes, for My Library.
export const events = new EventEmitter();

export type SyncState =
  | 'off' // turned off on this computer
  | 'no-keychain' // nowhere to keep the key
  | 'no-vault' // not paired with anything yet
  | 'not-ready' // the Vault can't be written here yet
  | 'waiting' // another computer has the key and hasn't handed it to this one yet
  | 'removed' // the user removed this computer from their devices
  | 'on'
  | 'error'
  | 'starting';

export interface SyncStatus {
  on: boolean;
  state: SyncState;
  computers: number; // the user's other computers that hold the passwords
  at: string | null; // the last finished sync
  error?: string;
}

const filePath = () => path.join(app.getPath('userData'), FILE);

const toB64 = (b: Uint8Array) => Buffer.from(b).toString('base64');
const fromB64 = (s: string) => new Uint8Array(Buffer.from(s, 'base64'));

// This computer's box, keys and base (see the top of this file).
const engineState = {
  async load() {
    try {
      return JSON.parse(await fs.promises.readFile(filePath(), 'utf8'));
    } catch {
      return null;
    }
  },
  async save(obj: any) {
    const file = filePath();
    const tmp = file + '.tmp';
    await fs.promises.writeFile(tmp, JSON.stringify(obj, null, 2), { mode: 0o600 });
    await fs.promises.rename(tmp, file);
  },
};

const engine = createSealedSync({
  crypto: S.cryptoFromSodium(sodium),
  vault: {
    read: (p: string) => vault.readAppRecord(p),
    list: (prefix: string) => vault.listAppRecordEntries(prefix),
    put: (p: string, obj: any) => vault.putAppRecord(p, obj),
    del: (p: string) => vault.delAppRecord(p),
  },
  me: () => vault.writableDeviceKey(),
  // The records, not just the keys: a phone's (platform 'mobile') never gets the full key.
  devices: async () => (await vault.listDevices()).filter((d: any) => d && typeof d.key === 'string'),
  vaultId: () => vault.getVaultKey(),
  local: {
    list: () => store.list(),
    never: () => store.neverList(),
    password: (origin: string, username: string) => store.passwordOf(origin, username),
    apply: (changes: any) => store.applySynced(changes),
  },
  collections: [
    { kind: 'passkey', list: () => passkeyStore.syncList(), apply: (c: any) => passkeyStore.applySynced(c) },
    { kind: 'secret', list: () => secretStore.syncList(), apply: (c: any) => secretStore.applySynced(c) },
  ],
  keystore: {
    // The bytes as base64, encrypted by the keychain, as base64.
    async wrap(bytes: Uint8Array) {
      return (await safeStorage.encryptStringAsync(toB64(bytes))).toString('base64');
    },
    async unwrap(s: string) {
      return fromB64((await safeStorage.decryptStringAsync(Buffer.from(s, 'base64'))).result);
    },
  },
  state: engineState,
  log: {
    info: (msg: string, meta?: any) => logger.info(msg, meta),
    warn: (msg: string, meta?: any) => logger.warn(msg, meta),
  },
});

let status: SyncStatus = { on: true, state: 'starting', computers: 0, at: null };
let watchedBase: any = null;
let vaultTimer: NodeJS.Timeout | null = null;
let localTimer: NodeJS.Timeout | null = null;
let started = false;

function setStatus(next: SyncStatus) {
  const same = JSON.stringify(next) === JSON.stringify(status);
  status = next;
  if (!same) events.emit('changed', status);
}

export async function isOn(): Promise<boolean> {
  const v = await settingsDb.get(SETTING).catch(() => 1);
  return v === undefined || v === null || !!Number(v);
}

export function setup() {
  if (started) return;
  started = true;
  vault.events.on('changed', () => schedule(VAULT_DEBOUNCE_MS, 'vault'));
  for (const s of [store, passkeyStore, secretStore]) {
    s.events.on('changed', (info?: { synced?: boolean }) => {
      if (!info?.synced) schedule(LOCAL_DEBOUNCE_MS, 'local');
    });
  }
  settingsDb.on('set:' + SETTING, () => schedule(0, 'local'));
  schedule(0, 'vault');
}

function schedule(delay: number, which: 'vault' | 'local') {
  const timer = which === 'vault' ? vaultTimer : localTimer;
  if (timer) clearTimeout(timer);
  const t = setTimeout(() => {
    if (which === 'vault') vaultTimer = null;
    else localTimer = null;
    runNow().catch(() => {});
  }, delay);
  if (which === 'vault') vaultTimer = t;
  else localTimer = t;
}

/** One sync now (after the last one ends). */
export async function runNow(): Promise<SyncStatus> {
  const on = await isOn();
  if (!on) {
    setStatus({ on: false, state: 'off', computers: 0, at: status.at });
    return status;
  }
  const keychain = await store.encryptionStatus();
  if (!keychain.ok) {
    setStatus({ on, state: 'no-keychain', computers: 0, at: null });
    return status;
  }
  // Never makes a Vault: with nothing paired there is nothing to sync with.
  let sess: any = null;
  try {
    sess = await vault.getVault();
  } catch {}
  if (!sess) {
    setStatus({ on, state: 'no-vault', computers: 0, at: null });
    schedule(RETRY_MS, 'vault');
    return status;
  }
  watchBase(sess.base);
  if (!sess.writable) {
    // It held a key for this Vault, so it could write it once: it was removed.
    const saved: any = await engineState.load();
    const removed = saved?.vault === sess.keyStr && Object.keys(saved?.keys || {}).length > 0;
    setStatus({ on, state: removed ? 'removed' : 'not-ready', computers: 0, at: null });
    if (!removed) schedule(RETRY_MS, 'vault');
    return status;
  }
  await Promise.all([store.load(), passkeyStore.load(), secretStore.load()]);
  const res: any = await engine.run();
  if (res.state === 'not-ready') schedule(RETRY_MS, 'vault');
  setStatus({
    on,
    state: res.state,
    computers: res.computers || 0,
    at: res.at || status.at,
    ...(res.error ? { error: res.error } : {}),
  });
  return status;
}

// Another computer's change arrives as an update of the Vault.
function watchBase(base: any) {
  if (!base || base === watchedBase) return;
  if (watchedBase) watchedBase.removeListener('update', onVaultUpdate);
  watchedBase = base;
  base.on('update', onVaultUpdate);
}

function onVaultUpdate() {
  schedule(VAULT_DEBOUNCE_MS, 'vault');
}

export function getStatus(): SyncStatus {
  return status;
}

export async function setOn(on: boolean) {
  await settingsDb.set(SETTING, on ? 1 : 0);
  await runNow();
}
