// One Personal Space across the user's computers: the rules.
//
// Every desktop makes its own Personal Space (local Space id 1, its own Root Drive) the first time
// it starts. Pairing into a Vault that already has a Personal kept that one too, and the Vault's
// Personal came in beside it as a second Space also called "Personal" (vault.ts
// `syncSpacesFromVault`). New Notes, Assets, bookmarks and Reader feeds go to the Space that is open,
// so each computer filled a different "Personal" and neither showed the other's. The phone already
// folds into the Vault's Personal (mobile/lib/spacesMerge.ts).
//
// The fix: a desktop whose own Personal isn't the Vault's merges its own into the Vault's once,
// then makes the Vault's its Personal (bg/hyper/personal-merge.ts). This module decides when, and
// which records move. Pure: no I/O (tests/unit/personal-merge.test.js).

const KEY_RE = /^[0-9a-f]{64}$/;
export const isKey = (k: unknown): k is string => typeof k === 'string' && KEY_RE.test(k);

export interface VaultSpace {
  rootDriveKey?: string;
  name?: string;
  icon?: string;
  color?: string;
  personal?: boolean;
  originId?: number | string;
  createdAt?: string | number;
  movedTo?: string;
  deleted?: boolean;
  library?: string;
}

export interface LocalSpace {
  id: number;
  root_drive_url?: string | null;
}

// The setting that remembers a merge until the restart after it has carried everything over:
// the old Personal's Root Drive key.
export const MERGED_FROM_SETTING = 'personal_merged_from';

// Vault records kept per Space under `<prefix><spaceKey>/`, which follow a Space to its new key:
// Reader (ADR-0017), the Space's own Notes, Names, Assets, calendar and contacts (space-lib,
// ADR-0029/0042/0044/0046), its home page (ADR-0048) and the sites logged in there (ADR-0031).
export const SPACE_KEYED_PREFIXES = [
  '/.vault/reader/',
  '/.vault/space-lib/',
  '/.vault/home/spaces/',
  '/.vault/sessions/',
];

const time = (s?: string | number) => {
  if (typeof s === 'number') return Number.isFinite(s) ? s : Infinity;
  const t = s ? Date.parse(String(s)) : NaN;
  return Number.isFinite(t) ? t : Infinity;
};

const live = (s: VaultSpace | null | undefined): s is VaultSpace =>
  !!s && isKey(s.rootDriveKey) && !s.movedTo && !s.deleted;

// The Vault's Personal Space, the same pick as the phone's (mobile/lib/spacesMerge.ts
// pickVaultPersonal; tests/unit/personal-merge.test.js checks they agree): the one a desktop marks
// `personal` (or, before that flag, originId 1), else one named Personal; the oldest wins, then the
// one `currentKey` names, then the smallest key. Every Device picks the same one, so two computers
// can never each merge into the other's.
export function pickVaultPersonal<T extends VaultSpace>(records: T[], currentKey?: string | null): T | null {
  const all = (records || []).filter(live) as T[];
  const oldest = (list: T[]) =>
    list.slice().sort((a, b) => {
      const ta = time(a.createdAt);
      const tb = time(b.createdAt);
      if (ta !== tb) return ta - tb;
      if (currentKey && (a.rootDriveKey === currentKey || b.rootDriveKey === currentKey))
        return a.rootDriveKey === currentKey ? -1 : 1;
      return a.rootDriveKey! < b.rootDriveKey! ? -1 : a.rootDriveKey! > b.rootDriveKey! ? 1 : 0;
    })[0] || null;
  return (
    oldest(all.filter((s) => s.personal === true)) ||
    oldest(all.filter((s) => Number(s.originId) === 1)) ||
    oldest(all.filter((s) => (s.name || '').trim().toLowerCase() === 'personal'))
  );
}

const keyOfUrl = (url?: string | null): string | null => {
  const m = /^hyper:\/\/([0-9a-f]{64})\/?/.exec(url || '');
  return m ? m[1] : null;
};

export interface MergePlan {
  // The Root Drive key of this computer's own Personal (Space 1), which merges away.
  from: string;
  // The Vault's Personal, which becomes Space 1.
  into: string;
  name?: string;
  color?: string;
  icon?: string;
  // Local Spaces (not 1) that are a copy of the Vault's Personal: their tabs move to Space 1 and
  // they go.
  copies: number[];
}

// What to merge, or null when this computer's Personal already is the Vault's (or the Vault has
// none yet, or this computer's own isn't known). `ownKey` is Space 1's Root Drive key.
export function personalMergePlan(
  records: VaultSpace[],
  ownKey: string | null | undefined,
  local: LocalSpace[] = []
): MergePlan | null {
  if (!isKey(ownKey)) return null;
  const vp = pickVaultPersonal(records, ownKey);
  if (!vp || vp.rootDriveKey === ownKey) return null;
  // A shared Space is never anyone's Personal.
  if (isKey(vp.library)) return null;
  const into = vp.rootDriveKey!;
  const copies = (local || [])
    .filter((s) => s && s.id !== 1 && keyOfUrl(s.root_drive_url) === into)
    .map((s) => s.id);
  return { from: ownKey, into, name: vp.name, color: vp.color, icon: vp.icon, copies };
}

// Where a Space-keyed record moves: `path` under `<prefix><from>/` to the same place under `into`,
// or null for a path that isn't one of `from`'s.
export function movedPath(path: string, from: string, into: string): string | null {
  for (const prefix of SPACE_KEYED_PREFIXES) {
    const head = `${prefix}${from}/`;
    if (path.startsWith(head)) return `${prefix}${into}/${path.slice(head.length)}`;
  }
  return null;
}

// Two pins.json lists as one: the target's order, then the source's pins it lacks.
export function mergePinLists(into: string[], from: string[]): string[] {
  const out = [...(into || [])];
  for (const p of from || []) if (!out.includes(p)) out.push(p);
  return out;
}

// Local Spaces (not 1) whose Root Drive moved (a `movedTo` record) to a key another local Space
// already has: a second copy of that Space, which goes, its tabs moving to `into`, the local Space
// that has the key. `local` is the spaces DB list.
export function staleMovedCopies(records: VaultSpace[], local: LocalSpace[]): { id: number; into: number }[] {
  const moves = new Map<string, string>();
  for (const r of records || []) if (r && isKey(r.rootDriveKey) && isKey(r.movedTo)) moves.set(r.rootDriveKey, r.movedTo);
  const byKey = new Map<string, number>();
  for (const s of local || []) {
    const k = keyOfUrl(s?.root_drive_url);
    // Space 1 wins a key two local Spaces share.
    if (k && (!byKey.has(k) || s.id === 1)) byKey.set(k, s.id);
  }
  const out: { id: number; into: number }[] = [];
  for (const s of local || []) {
    if (!s || s.id === 1) continue;
    const to = moves.get(keyOfUrl(s.root_drive_url) || '');
    const into = to ? byKey.get(to) : undefined;
    if (into !== undefined && into !== s.id) out.push({ id: s.id, into });
  }
  return out;
}
