// Which Autobase drives this computer keeps open, and so in step with other Devices.
//
// An open drive takes in every change other Devices make, on the thread that also handles scrolling
// and typing. So only some stay open: the open Space's, the ones other people come to this computer
// for (hosted: listed for discovery, or open to other editors), and whatever is in use. The rest are
// still announced and served from disk to whoever asks, with nothing opened (bg/hyper/drive-keep.ts).

import { driveApp } from '../../shared/media.mjs';

/** What this computer remembers of a drive, so it needn't open it to know. */
export interface DriveNote {
  /** This computer can edit it. */
  writable: boolean;
  /** Its listing for discovery (ADR-0016), or null when it isn't listed. */
  listing: Listing | null;
  /** It takes requests to edit. */
  collaborative: boolean;
  /** When its last open invite link ends (ms), or 0. */
  invitesUntil: number;
  /** What it is for a TV (index.json `app`, shared/media.mjs driveApp), or null. Not there in a
   *  note from before this was kept. */
  app?: { kind: string; players: number; input: string; cover?: string } | null;
  /** The `type` of a drive with an `app`, to know a game from a template again. */
  type?: string;
}
export interface Listing {
  title?: string;
  description?: string;
  type?: string;
  topics: string[];
  keywords: string[];
}

/** Closed after this long unused. */
export const IDLE_MS = 15 * 60_000;

const texts = (v: unknown) => (Array.isArray(v) ? v.filter((t) => typeof t === 'string') : []);
const text = (v: unknown) => (typeof v === 'string' ? v : undefined);

export function noteOf(
  manifest: any,
  { writable, invites = [] }: { writable: boolean; invites?: Array<{ expiresAt?: unknown }> }
): DriveNote {
  let invitesUntil = 0;
  for (const i of invites) {
    const t = Date.parse(String(i?.expiresAt));
    if (t > invitesUntil) invitesUntil = t;
  }
  const app = driveApp(manifest);
  return {
    writable: !!writable,
    listing: manifest?.indexable
      ? {
          title: text(manifest.title),
          description: text(manifest.description),
          type: text(manifest.type),
          topics: texts(manifest.topics),
          keywords: texts(manifest.keywords),
        }
      : null,
    collaborative: !!manifest?.collaborative,
    invitesUntil,
    app,
    ...(app && text(manifest.type) ? { type: manifest.type } : {}),
  };
}

/** Other people come to this computer for it: they find it, or ask it to let them edit. */
export function isHosted(note: DriveNote | null | undefined, now: number): boolean {
  return !!note?.writable && (!!note.listing || note.collaborative || note.invitesUntil > now);
}

/** The drives to open at start or on a change of Space, in order: the open Space's, hosted ones, then
 * the ones this computer knows nothing about yet (looked at once, and noted). */
export function drivesToOpen(
  all: string[],
  { openSpace, notes, now }: { openSpace: Set<string>; notes: Record<string, DriveNote>; now: number }
): string[] {
  const rank = (key: string) => (openSpace.has(key) ? 0 : isHosted(notes[key], now) ? 1 : notes[key] ? -1 : 2);
  return [...new Set(all)].filter((k) => rank(k) >= 0).sort((a, b) => rank(a) - rank(b));
}

/** The drives of the Spaces shown. A new drive is always put in the Personal Space's list (Space 1),
 * whichever Space it was made in, so a drive another Space lists too counts as that Space's. */
export function openSpaceDrives(bySpace: Map<number, string[]>, shown: number[]): Set<string> {
  const elsewhere = new Set([...bySpace].flatMap(([id, keys]) => (id === 1 ? [] : keys)));
  return new Set(
    shown.flatMap((id) => (bySpace.get(id) || []).filter((k) => id !== 1 || !elsewhere.has(k)))
  );
}

/** May an open drive be closed now? `kept`: another part of Nomad holds it. `watched`: something
 * listens for its changes. */
export function mayClose(d: {
  idleMs: number;
  kept: boolean;
  watched: boolean;
  shown: boolean;
  inOpenSpace: boolean;
  hosted: boolean;
}): boolean {
  return d.idleMs >= IDLE_MS && !d.kept && !d.watched && !d.shown && !d.inOpenSpace && !d.hosted;
}

/** The drive keys in hyper:// addresses. */
export function driveKeysIn(urls: Iterable<string>): Set<string> {
  const out = new Set<string>();
  for (const u of urls) {
    const m = /^hyper:\/\/([0-9a-f]{64})(?:\+[^/]*)?(?:[/?#]|$)/i.exec(String(u || ''));
    if (m) out.add(m[1].toLowerCase());
  }
  return out;
}
