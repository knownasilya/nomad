// Moving to a new computer (ADR-0061): the rules. The new computer is paired into the Vault like
// any Device, then takes over from the old one: it asks to edit every drive the old one edits,
// copies all of it, gets the old computer's own things (secrets, passwords, passkeys, site
// permissions, settings) sealed to it, and then retires the old one. Each computer keeps its own
// writer keys, so nothing ever writes with a copy of another's key.
//
// Records, all in the Vault, one writer each (never two Devices on one path):
//   /.vault/device-moves/<from>/move.json     the new computer's: { type, v, from, to, fromName,
//                                             toName, box, startedAt, state, received?, retiredAt? }
//   /.vault/device-moves/<from>/drives.json   the old computer's: every drive it has, and its own
//                                             writer key on each it can edit
//   /.vault/device-moves/<from>/handover.json the old computer's: when it sealed its things, to
//                                             which box key, and how many of each
//   /.vault/device-moves/<from>/items         the old computer's: the sealed things (a file). The
//                                             new computer reads it and deletes it.
//
// Pure: no I/O, so the rules are unit-tested (tests/unit/device-move.test.js).

export const MOVES_PREFIX = '/.vault/device-moves/';
export const MOVE_TYPE = 'nomad/device-move';
export const MOVE_VERSION = 1;

const KEY_RE = /^[0-9a-f]{64}$/;
export const isKey = (k: unknown): k is string =>
  typeof k === 'string' && KEY_RE.test(k);

export const movePath = (from: string) => `${MOVES_PREFIX}${from}/move.json`;
export const drivesPath = (from: string) =>
  `${MOVES_PREFIX}${from}/drives.json`;
export const handoverPath = (from: string) =>
  `${MOVES_PREFIX}${from}/handover.json`;
export const itemsPath = (from: string) => `${MOVES_PREFIX}${from}/items`;

export type MoveState = 'copying' | 'retiring' | 'retired';

export interface Received {
  at: string;
  box: string;
  counts: ItemCounts;
}

export interface Move {
  type: typeof MOVE_TYPE;
  v: number;
  from: string;
  to: string;
  fromName: string;
  toName: string;
  /** The new computer's public key for this run of Nomad (X25519, hex). The old one seals to it. */
  box: string;
  startedAt: string;
  state: MoveState;
  received?: Received | null;
  /** The user chose to retire the old computer without its things. */
  skipItems?: boolean;
  retiredAt?: string | null;
}

const name = (s: unknown, fallback: string) =>
  typeof s === 'string' && s.trim() ? s.trim().slice(0, 80) : fallback;

/** A move record. Throws for keys that aren't keys, or a computer moving to itself. */
export function makeMove(
  fields: Partial<Move>,
  prev: Move | null = null,
): Move {
  const from = fields.from ?? prev?.from;
  const to = fields.to ?? prev?.to;
  if (!isKey(from) || !isKey(to)) throw new Error('Not a Device key');
  if (from === to) throw new Error('A computer can’t take over from itself');
  const box = fields.box ?? prev?.box;
  if (!isKey(box)) throw new Error('Not a box key');
  const state = fields.state ?? prev?.state ?? 'copying';
  if (!['copying', 'retiring', 'retired'].includes(state))
    throw new Error('Not a move state');
  return {
    type: MOVE_TYPE,
    v: MOVE_VERSION,
    from,
    to,
    fromName: name(fields.fromName ?? prev?.fromName, 'Old computer'),
    toName: name(fields.toName ?? prev?.toName, 'New computer'),
    box,
    startedAt: fields.startedAt ?? prev?.startedAt ?? new Date().toISOString(),
    state,
    received:
      fields.received !== undefined
        ? fields.received
        : (prev?.received ?? null),
    skipItems: fields.skipItems ?? prev?.skipItems ?? false,
    retiredAt:
      fields.retiredAt !== undefined
        ? fields.retiredAt
        : (prev?.retiredAt ?? null),
  };
}

export function isMove(rec: any): rec is Move {
  return (
    !!rec &&
    rec.type === MOVE_TYPE &&
    isKey(rec.from) &&
    isKey(rec.to) &&
    rec.from !== rec.to &&
    isKey(rec.box)
  );
}

/** The live move this Device is part of, as `role` 'from' (the old one) or 'to' (the new one). */
export function moveFor(
  records: any[],
  self: string | null,
): { move: Move; role: 'from' | 'to' } | null {
  if (!isKey(self)) return null;
  const moves = (records || []).filter(isMove);
  const mine = moves.find((m) => m.to === self && m.state !== 'retired');
  if (mine) return { move: mine, role: 'to' };
  const theirs = moves.find((m) => m.from === self);
  if (theirs) return { move: theirs, role: 'from' };
  return null;
}

/**
 * The live move a Device is part of, either side. Removing it by hand while the move runs would cut
 * the move off halfway, so Settings hides Remove and the API refuses: the old computer leaves
 * through Retire, and either one can stop the move first.
 */
export function moveBlockingRemoval(records: any[], deviceKey: string | null): Move | null {
  if (!isKey(deviceKey)) return null;
  return (
    (records || [])
      .filter(isMove)
      .find((m) => m.state !== 'retired' && (m.from === deviceKey || m.to === deviceKey)) || null
  );
}

// The old computer's list of drives
// =

export type DriveKind = 'vault' | 'root' | 'library' | 'profile' | 'drive';
export type DriveType = 'autobase' | 'hyperdrive';

export interface MoveDrive {
  key: string;
  kind: DriveKind;
  type: DriveType;
  title: string;
  /** The Space it belongs to (its Root Drive key), when it's in one. */
  space: string | null;
  /** The old computer's own writer key on this drive, when it can edit it. */
  writerKey: string | null;
  /** The old computer's Personal Space (its hyper://private/). */
  personal?: boolean;
}

export interface DriveList {
  type: 'nomad/device-move-drives';
  from: string;
  listedAt: string;
  drives: MoveDrive[];
}

const KIND_ORDER: DriveKind[] = [
  'vault',
  'root',
  'library',
  'profile',
  'drive',
];

/** One entry per key: the first kind wins in KIND_ORDER (a Space's root is also in its registry). */
export function makeDriveList(
  from: string,
  drives: Partial<MoveDrive>[],
  listedAt = new Date().toISOString(),
): DriveList {
  if (!isKey(from)) throw new Error('Not a Device key');
  const byKey = new Map<string, MoveDrive>();
  for (const d of drives || []) {
    if (!d || !isKey(d.key)) continue;
    const kind = KIND_ORDER.includes(d.kind as DriveKind)
      ? (d.kind as DriveKind)
      : 'drive';
    const entry: MoveDrive = {
      key: d.key,
      kind,
      type: d.type === 'hyperdrive' ? 'hyperdrive' : 'autobase',
      title: name(d.title, ''),
      space: isKey(d.space) ? d.space : null,
      writerKey: isKey(d.writerKey) ? d.writerKey : null,
      ...(d.personal === true ? { personal: true } : {}),
    };
    const prev = byKey.get(d.key);
    if (!prev) {
      byKey.set(d.key, entry);
      continue;
    }
    const keep =
      KIND_ORDER.indexOf(prev.kind) <= KIND_ORDER.indexOf(kind) ? prev : entry;
    byKey.set(d.key, {
      ...keep,
      title: keep.title || prev.title || entry.title,
      space: keep.space || prev.space || entry.space,
      writerKey: keep.writerKey || prev.writerKey || entry.writerKey,
      ...(prev.personal || entry.personal ? { personal: true } : {}),
    });
  }
  const list = [...byKey.values()].sort(
    (a, b) =>
      KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) ||
      a.title.localeCompare(b.title),
  );
  return { type: 'nomad/device-move-drives', from, listedAt, drives: list };
}

export function isDriveList(rec: any, from: string): rec is DriveList {
  return (
    !!rec &&
    rec.type === 'nomad/device-move-drives' &&
    rec.from === from &&
    Array.isArray(rec.drives)
  );
}

// What the new computer sees of each drive
// =

export type DriveState =
  | 'waiting' // not open here yet
  | 'asking' // the old computer edits it; waiting for this one's key to be added
  | 'copying'
  | 'copied'
  | 'old-format'; // a single-writer Hyperdrive the old computer edits: copied, but read-only here

export interface DriveProgress {
  key: string;
  kind: DriveKind;
  type: DriveType;
  title: string;
  space: string | null;
  /** The old computer edits it, so this one should too. */
  needsWrite: boolean;
  loaded: boolean;
  writable: boolean;
  /** Blocks this computer has, and blocks there are, over every core of the drive. */
  have: number;
  length: number;
  /** Files the last full pass couldn't read. */
  missing: number;
  /** A full pass finished since the drive changed. */
  passed: boolean;
  /** This computer opened the drive before each drive had its own key, so it can't be added. */
  legacy?: boolean;
}

export function driveState(d: DriveProgress): DriveState {
  if (!d.loaded) return 'waiting';
  const copied = d.passed && d.missing === 0 && d.have >= d.length;
  if (d.needsWrite && (d.type === 'hyperdrive' || d.legacy))
    return copied ? 'old-format' : 'copying';
  if (d.needsWrite && !d.writable) return 'asking';
  return copied ? 'copied' : 'copying';
}

/** Whether a drive is as far along as a move can take it. */
export const driveDone = (d: DriveProgress) => {
  const s = driveState(d);
  return s === 'copied' || s === 'old-format';
};

export interface MoveSummary {
  drives: number;
  done: number;
  asking: number;
  oldFormat: number;
  have: number;
  length: number;
  /** 0 to 100. */
  percent: number;
}

export function summarize(list: DriveProgress[]): MoveSummary {
  let done = 0;
  let asking = 0;
  let oldFormat = 0;
  let have = 0;
  let length = 0;
  for (const d of list || []) {
    const s = driveState(d);
    if (s === 'copied' || s === 'old-format') done++;
    if (s === 'asking') asking++;
    if (s === 'old-format') oldFormat++;
    have += Math.min(d.have, d.length);
    length += d.length;
  }
  const drives = (list || []).length;
  const percent =
    drives === 0
      ? 100
      : length > 0
        ? Math.floor((have / length) * 100)
        : Math.floor((done / drives) * 100);
  return {
    drives,
    done,
    asking,
    oldFormat,
    have,
    length,
    percent: done === drives ? 100 : Math.min(percent, 99),
  };
}

// The old computer's things
// =

export interface ItemCounts {
  secrets: number;
  passwords: number;
  passkeys: number;
  sitePermissions: number;
  settings: number;
  sendGrants: number;
}

export const NO_ITEMS: ItemCounts = {
  secrets: 0,
  passwords: 0,
  passkeys: 0,
  sitePermissions: 0,
  settings: 0,
  sendGrants: 0,
};

export interface Items {
  v: number;
  from: string;
  at: string;
  secrets: { rec: any; value: string | null }[];
  passwords: { logins: any[]; never: string[] };
  passkeys: { rec: any; pkcs8: string }[];
  /** sitedata rows: permissions and the AI's site grants. */
  sitedata: { origin: string; key: string; value: number | string }[];
  /** Global settings, and each Space's by its Root Drive key. */
  settings: {
    global: Record<string, any>;
    spaces: Record<string, Record<string, any>>;
  };
  sendGrants: any[];
}

export function countItems(items: Partial<Items> | null): ItemCounts {
  if (!items) return { ...NO_ITEMS };
  const spaceSettings = Object.values(items.settings?.spaces || {}).reduce(
    (n, s) => n + Object.keys(s || {}).length,
    0,
  );
  return {
    secrets: (items.secrets || []).length,
    passwords: (items.passwords?.logins || []).length,
    passkeys: (items.passkeys || []).length,
    sitePermissions: (items.sitedata || []).length,
    settings: Object.keys(items.settings?.global || {}).length + spaceSettings,
    sendGrants: (items.sendGrants || []).length,
  };
}

/** "12 passwords, 3 passkeys and 2 secrets": what a handover carries, for the page. */
export function describeCounts(c: ItemCounts): string {
  const parts: string[] = [];
  const add = (n: number, one: string, many: string) => {
    if (n > 0) parts.push(`${n} ${n === 1 ? one : many}`);
  };
  add(c.passwords, 'password', 'passwords');
  add(c.passkeys, 'passkey', 'passkeys');
  add(c.secrets, 'secret', 'secrets');
  add(c.sitePermissions, 'site permission', 'site permissions');
  add(c.settings, 'setting', 'settings');
  add(c.sendGrants, 'site the AI may send to', 'sites the AI may send to');
  if (!parts.length) return 'nothing to bring';
  if (parts.length === 1) return parts[0];
  return parts.slice(0, -1).join(', ') + ' and ' + parts[parts.length - 1];
}

// Settings that belong to the computer they're on and never move: its Vault key and pairing state,
// the namespaces it minted Space Library keys in, its local Space ids (the active Space, pinned tabs,
// URL routing rules), its Linux machines (their disks stay behind), and this move's own marks.
// Everything else the user set (search engines, AI runtimes, notification switches, the marks of
// what it already notified) moves, so the new computer doesn't notify old news again.
const STAYS_SETTINGS = new Set([
  'active_space_id',
  'pinned_tabs',
  'url_routing_rules',
  'space_invites',
  'launch_on_startup',
  'ai_runtimes_migrated',
]);
const STAYS_PREFIXES = [
  'vault_',
  'space_library_ns:',
  'remote_update_',
  'linux_',
  'device_move',
];

/** Whether a stored setting moves to the new computer. */
export function settingMoves(key: string): boolean {
  if (typeof key !== 'string' || !key) return false;
  if (STAYS_SETTINGS.has(key)) return false;
  return !STAYS_PREFIXES.some((p) => key.startsWith(p));
}

/** The settings that move, out of every stored one. */
export function settingsToMove(
  stored: Record<string, any>,
): Record<string, any> {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(stored || {}))
    if (settingMoves(k)) out[k] = v;
  return out;
}

// Retiring the old computer
// =

export interface RetireCheck {
  ok: boolean;
  /** What still stops it, in words for the page. */
  waiting: string[];
  /** What the user loses or keeps read-only if they go on now. */
  warnings: string[];
}

export function canRetire({
  move,
  drives,
  oldConnected,
  listed,
}: {
  move: Move;
  drives: DriveProgress[];
  oldConnected: boolean;
  /** The old computer has published its list of drives. */
  listed: boolean;
}): RetireCheck {
  const waiting: string[] = [];
  const warnings: string[] = [];
  if (!listed)
    waiting.push(
      `Waiting for ${move.fromName} to list its drives. Open Nomad on it.`,
    );
  const asking = drives.filter((d) => driveState(d) === 'asking');
  if (asking.length)
    waiting.push(
      `Waiting for ${move.fromName} to let this computer edit ${asking.length} drive${asking.length === 1 ? '' : 's'}.`,
    );
  const copying = drives.filter((d) => {
    const s = driveState(d);
    return s === 'copying' || s === 'waiting';
  });
  if (copying.length)
    waiting.push(
      `Copying ${copying.length} drive${copying.length === 1 ? '' : 's'}.`,
    );
  if (!move.received && !move.skipItems)
    waiting.push(
      `Waiting for ${move.fromName} to hand over its passwords, passkeys, secrets and settings.`,
    );
  if (!oldConnected)
    waiting.push(
      `${move.fromName} isn’t connected. Keep it on and open Nomad on it, so it can confirm.`,
    );
  const old = drives.filter((d) => driveState(d) === 'old-format');
  if (old.length)
    warnings.push(
      `${old.length} older drive${old.length === 1 ? '' : 's'} can only be edited by ${move.fromName}. ${
        old.length === 1 ? 'It stays' : 'They stay'
      } here read-only. Fork one to edit it here.`,
    );
  if (move.skipItems && !move.received)
    warnings.push(
      `${move.fromName}’s passwords, passkeys, secrets and settings stay on it.`,
    );
  return { ok: waiting.length === 0, waiting, warnings };
}

/**
 * The writer keys to take off once the new computer edits a drive: the old computer's own key on
 * each drive it listed, where this computer can write. Never this computer's key, and never a key
 * another of the user's Devices uses for its own (a drive can list them both).
 */
export function removalsToMake(
  list: MoveDrive[],
  {
    writable,
    self,
    keep = [],
  }: { writable: (key: string) => boolean; self: string; keep?: string[] },
): { drive: string; writerKey: string }[] {
  const keepSet = new Set([self, ...keep]);
  const out: { drive: string; writerKey: string }[] = [];
  for (const d of list || []) {
    if (d.kind === 'vault' || d.type !== 'autobase' || !isKey(d.writerKey))
      continue;
    if (keepSet.has(d.writerKey) || !writable(d.key)) continue;
    out.push({ drive: d.key, writerKey: d.writerKey });
  }
  return out;
}

/** The Jobs that run on the old computer, which now run on the new one. */
export function jobsToMove(
  jobs: { id: string; device?: string | null }[],
  from: string,
): string[] {
  return (jobs || []).filter((j) => j && j.device === from).map((j) => j.id);
}

/** The Vault's Personal Space record the old computer published (its own hyper://private/). */
export function personalOf(spaces: any[]): any | null {
  const live = (spaces || []).filter(
    (s) => s && isKey(s.rootDriveKey) && !s.movedTo && !s.deleted,
  );
  return (
    live.find((s) => s.personal === true) ||
    live.find((s) => Number(s.originId) === 1) ||
    null
  );
}
