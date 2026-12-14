// The AI runtime and model the user picked for one drive's own pages (#299): when a drive's app calls
// nomad.ai.chat() (a `page` turn), it runs on this pick instead of the AI page's. It is the user's
// choice, set in site info's AI tab, never the drive's: a drive can't pick what runs its prompts.
// Kept on this computer in the `ai_drive_models` setting: { [driveKey]: { runtime, model } }.

import * as settingsDb from '../dbs/settings';

export interface DriveAiPick {
  runtime: string;
  model: string;
}

const KEY_RE = /^[0-9a-f]{64}$/;

/** The drive key a hyper:// URL names ('' for anything else: a name, a capability, private). */
export function driveKeyOf(url: string): string {
  try {
    const u = new URL(String(url || ''));
    if (u.protocol !== 'hyper:') return '';
    const host = u.hostname.toLowerCase();
    return KEY_RE.test(host) ? host : '';
  } catch {
    return '';
  }
}

/** Every pick, cleaned: only drive keys with a runtime id. */
export function cleanPicks(raw: unknown): Record<string, DriveAiPick> {
  const out: Record<string, DriveAiPick> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [key, v] of Object.entries(raw as Record<string, any>)) {
    if (!KEY_RE.test(key) || !v || typeof v.runtime !== 'string' || !v.runtime) continue;
    out[key] = { runtime: v.runtime.slice(0, 200), model: typeof v.model === 'string' ? v.model.slice(0, 200) : '' };
  }
  return out;
}

export async function getPick(url: string): Promise<DriveAiPick | null> {
  const key = driveKeyOf(url);
  if (!key) return null;
  return cleanPicks(await settingsDb.get('ai_drive_models'))[key] || null;
}

/** Set (or, with null, clear) the pick for the drive `url` names. */
export async function setPick(url: string, pick: DriveAiPick | null): Promise<DriveAiPick | null> {
  const key = driveKeyOf(url);
  if (!key) throw new Error('Pick an AI model for a drive (a hyper:// address)');
  const all = cleanPicks(await settingsDb.get('ai_drive_models'));
  if (pick && typeof pick.runtime === 'string' && pick.runtime) {
    all[key] = cleanPicks({ [key]: pick })[key];
  } else {
    delete all[key];
  }
  await settingsDb.set('ai_drive_models', all);
  return all[key] || null;
}
