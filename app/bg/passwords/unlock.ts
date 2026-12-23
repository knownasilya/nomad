// Touch ID before a saved password is filled into a page, shown or copied (ADR-0056 amendment,
// 2026-12-23). On a Mac that can ask, and while the `passwords_touch_id` setting is on (it is unless
// the user turns it off, which itself asks), each use needs a Touch ID unless one was given in the
// last UNLOCK_MS. Locking the screen or putting the computer to sleep ends that. Where Touch ID
// can't ask (another OS, no sensor, a closed lid) nothing changes: the click in Nomad's own menu or
// My Library is the user's yes, as before. Rules: app/lib/passwords.ts (needsUnlock, unlockReason).

import { systemPreferences, powerMonitor } from 'electron';
import * as settingsDb from '../dbs/settings';
import * as P from '../../lib/passwords';

export class UnlockError extends Error {
  constructor(message = 'Touch ID didn’t confirm it’s you') {
    super(message);
    this.name = 'UnlockError';
  }
}

let unlockedAt = 0;
let asking: Promise<void> | null = null;

export function setup() {
  try {
    for (const ev of ['lock-screen', 'suspend'] as const) powerMonitor.on(ev as any, lock);
  } catch {}
}

/** Forget the last Touch ID, so the next use asks again. */
export function lock() {
  unlockedAt = 0;
}

/** Whether this computer can ask for Touch ID right now. */
export function available(): boolean {
  try {
    return process.platform === 'darwin' && systemPreferences.canPromptTouchID();
  } catch {
    return false;
  }
}

/** Whether the user wants Touch ID before a password is used (on unless they turned it off). */
export async function isOn(): Promise<boolean> {
  const v = await settingsDb.get('passwords_touch_id').catch(() => 1);
  return v === undefined || v === null || !!Number(v);
}

/** For My Library: whether this is a Mac (so the setting means something), and the rest. */
export async function status(): Promise<{ mac: boolean; available: boolean; on: boolean }> {
  return { mac: process.platform === 'darwin', available: available(), on: await isOn() };
}

/** Ask for Touch ID if this use needs it. Throws UnlockError when the user cancels or fails. */
export async function ensure(action: P.UnlockAction, host?: string | null): Promise<void> {
  const need = P.needsUnlock({ action, on: await isOn(), available: available(), unlockedAt, now: Date.now() });
  if (!need) return;
  // Two uses at once (Show, then Copy before the sheet closed) share one sheet.
  if (asking && action !== 'turnOff') return asking;
  const run = (async () => {
    try {
      await systemPreferences.promptTouchID(P.unlockReason(action, host));
    } catch {
      throw new UnlockError();
    }
    unlockedAt = Date.now();
  })();
  if (action !== 'turnOff') asking = run;
  try {
    await run;
  } finally {
    if (asking === run) asking = null;
  }
}

/** Turn the setting on, or off after a Touch ID. */
export async function setOn(on: boolean): Promise<void> {
  if (!on) await ensure('turnOff');
  await settingsDb.set('passwords_touch_id', on ? 1 : 0);
}
