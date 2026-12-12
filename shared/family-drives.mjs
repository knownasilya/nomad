// nomad/shared/family-drives.mjs
//
// Family-only drives (ADR-0054): the switch's records and rules, shared by desktop
// (app/bg/hyper/family.ts), the phone's backend and the Peer (mobile/backend/lib/family.mjs).
//
// A drive in an unshared Space keeps its record in the Vault; a drive in a shared Space keeps it in
// the Space Library, so every member's Devices see it and gate the drive the same way:
//
//   /.vault/family-drives/<driveKey>.json     the user's Devices are its family
//   /.space/family-drives/<driveKey>.json     the user's Devices and every current member
//
// Scope ids name who may have a drive: 'vault' (a Device or Peer of the Vault the proving connection
// shares with this Device) and 'space:<library key>' (a Device on a current member's record).
//
// No bare imports, nothing Bare lacks touched as the module loads. Tests:
// tests/unit/family-drives.test.js.

export const FAMILY_DRIVE_TYPE = 'nomad/family-drive';
export const VAULT_FAMILY_PREFIX = '/.vault/family-drives/';
export const LIB_FAMILY_PREFIX = '/.space/family-drives/';
export const VAULT_SCOPE = 'vault';

const KEY_RE = /^[0-9a-f]{64}$/;
export const isKey = (k) => typeof k === 'string' && KEY_RE.test(k);

export function spaceScope(libraryKey) {
  if (!isKey(libraryKey)) throw new Error('Not a Space Library key: ' + libraryKey);
  return 'space:' + libraryKey;
}

// The Library key a scope id names, or null for the Vault's.
export function scopeLibrary(scope) {
  if (typeof scope !== 'string' || !scope.startsWith('space:')) return null;
  const k = scope.slice(6);
  return isKey(k) ? k : null;
}

export function vaultFamilyPath(drive) {
  if (!isKey(drive)) throw new Error('Not a drive key: ' + drive);
  return VAULT_FAMILY_PREFIX + drive + '.json';
}

export function libFamilyPath(drive) {
  if (!isKey(drive)) throw new Error('Not a drive key: ' + drive);
  return LIB_FAMILY_PREFIX + drive + '.json';
}

// The drive key a record path names, or null.
export function driveOfPath(path) {
  const m = /\/family-drives\/([0-9a-f]{64})\.json$/.exec(String(path || ''));
  return m ? m[1] : null;
}

/**
 * The record. `space` is the Space's Root Drive key; `by` the Device or member that turned it on.
 * @param {{ drive: string, space?: string | null, by?: string | null }} f
 */
export function makeFamilyDrive(
  { drive, space = null, by = null },
  now = new Date().toISOString()
) {
  vaultFamilyPath(drive); // validates
  return {
    type: FAMILY_DRIVE_TYPE,
    drive,
    space: isKey(space) ? space : null,
    by: typeof by === 'string' && by ? by.slice(0, 64) : null,
    at: now,
  };
}

export function isFamilyDrive(rec) {
  return !!rec && rec.type === FAMILY_DRIVE_TYPE && isKey(rec.drive);
}

/**
 * Every Family-only drive this Device knows, with the scopes whose proven connections may have it.
 * `vaultRecords`: the Vault's records. `libraries`: [{ library, records }] for each shared Space this
 * Device is in. A drive in both is in the Library's (sharing moves it there).
 * @returns {Map<string, string[]>}
 */
export function familyScopes(vaultRecords = [], libraries = []) {
  const out = new Map();
  for (const rec of vaultRecords || []) {
    if (isFamilyDrive(rec)) out.set(rec.drive, [VAULT_SCOPE]);
  }
  for (const { library, records } of libraries || []) {
    if (!isKey(library)) continue;
    for (const rec of records || []) {
      if (isFamilyDrive(rec)) out.set(rec.drive, [VAULT_SCOPE, spaceScope(library)]);
    }
  }
  return out;
}

/**
 * Whether this Device may turn the switch for a drive, and why not: the drive must be an Autobase
 * drive in one of the user's Spaces, and in a shared Space the user must be an owner or an editor.
 * @param {{ inSpace: boolean, autobase: boolean, shared?: boolean, role?: string | null }} s
 * @returns {string | null} the reason it can't, or null
 */
export function switchError({ inSpace, autobase, shared = false, role = null }) {
  if (!inSpace) return 'Add the drive to your library first';
  if (!autobase) return 'Only drives made with this version of Nomad can be family only';
  if (shared && role !== 'owner' && role !== 'editor')
    return 'Only someone who can edit this Space can change this';
  return null;
}

/**
 * Who the drive's family is, in words for the switch: "your devices" or "your devices and the
 * 3 people in Home".
 * @param {{ shared?: boolean, spaceName?: string, members?: number }} s
 */
export function familyWords({ shared = false, spaceName = '', members = 0 } = {}) {
  if (!shared) return 'your devices';
  const others = Math.max(0, members - 1);
  const where = spaceName ? ` in ${spaceName}` : ' in this Space';
  if (others === 0) return `your devices and anyone you add${where}`;
  return `your devices and the ${others === 1 ? 'person' : `${others} people`}${where}`;
}

/**
 * Whether `key` may prove `scope` now. `devices`/`peers`: the Vault's Device and Peer keys.
 * `members`: the Library's member records for that scope's Space (each with `writers`).
 */
export function listedFor(scope, key, { devices = [], peers = [], members = [] } = {}) {
  if (!isKey(key)) return false;
  if (scope === VAULT_SCOPE) return devices.includes(key) || peers.includes(key);
  if (!scopeLibrary(scope)) return false;
  return (members || []).some(
    (m) => m && m.memberId && Array.isArray(m.writers) && m.writers.includes(key)
  );
}

// The Vault records to move into a Space Library when the Space is shared (ADR-0054 §2).
export function recordsToMove(vaultRecords = [], space) {
  return (vaultRecords || []).filter((r) => isFamilyDrive(r) && r.space === space);
}
