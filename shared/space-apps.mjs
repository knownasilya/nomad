// nomad/shared/space-apps.mjs
//
// Who edits each app in a shared Space (#302, ADR-0057). An app is a drive in the Space's Drive
// Registry. Its owner (an owner of the Space) sets, for the people who can edit the Space, one of
// three levels, for everyone and for each person:
//
//   'edit'     changes go live: their Devices get a Space Writer grant on the drive (as before)
//   'approve'  changes are a Draft they send for approval; someone with 'edit' publishes them
//   'view'     they only open it
//
// The rule is enforced by who writes the drive: a member below 'edit' gets no grant, and a grant
// they had is taken off (shared/space-library.mjs writersToGrant / writersToRevoke with `appLevel`).
// People who can only view the Space stay at 'view' (they can still ask for one drive, ADR-0029 §7).
//
// Records in the Space Library (an Autobase on the Drive reducer, inline JSON):
//
//   /.space/apps/<driveKey>.json                      access: { type, drive, everyone, members, by, updatedAt }
//   /.space/proposals/<id>.json                       a proposal: changes sent for approval
//   /.space/proposal-files/<id><path>                 one changed file: { op, contentB64?, executable? }
//   /.space/proposal-blobs/<id><path>                 a big one's bytes ({ op, file: true, size } above)
//
// The files sit under their own prefix so listing proposals never reads their bytes.
//
// Pure: no I/O, no globals (it runs on the phone's Bare worklet too).

export const ACCESS_TYPE = 'nomad/space-app-access';
export const PROPOSAL_TYPE = 'nomad/space-proposal';

export const APP_LEVELS = ['edit', 'approve', 'view'];
export const LEVEL_LABELS = { edit: 'Can edit', approve: 'Edits need approval', view: 'Can view' };
export const LEVEL_HINTS = {
  edit: 'Their changes go live.',
  approve: 'Their changes wait in a Draft until someone who can edit publishes them.',
  view: 'They open it but don’t change it.',
};

export const APPS_PREFIX = '/.space/apps/';
export const PROPOSALS_PREFIX = '/.space/proposals/';
export const PROPOSAL_FILES_PREFIX = '/.space/proposal-files/';
export const PROPOSAL_BLOBS_PREFIX = '/.space/proposal-blobs/';

// A proposal carries its files inline in the Space Library, like a Draft does in the Vault.
export const MAX_PROPOSAL_FILES = 200;
export const MAX_PROPOSAL_BYTES = 20 * 1024 * 1024;
export const MAX_NOTE = 500;

const KEY = /^[0-9a-f]{64}$/;
const MEMBER_ID = /^[0-9a-f]{32}$/;
const PROPOSAL_ID = /^[0-9a-z]{8,40}$/;

export const isLevel = (l) => APP_LEVELS.includes(l);
const isKey = (s) => typeof s === 'string' && KEY.test(s);
const isMemberId = (s) => typeof s === 'string' && MEMBER_ID.test(s);

export function accessPath(drive) {
  if (!isKey(drive)) throw new Error('Not a drive key: ' + drive);
  return APPS_PREFIX + drive + '.json';
}

/**
 * @param {{ drive: string, everyone?: string, members?: Record<string, string>, by?: string|null }} a
 * @param {string} [now]
 */
export function makeAccess({ drive, everyone = 'edit', members = {}, by = null }, now = new Date().toISOString()) {
  accessPath(drive);
  if (!isLevel(everyone)) throw new Error('Not a level: ' + everyone);
  /** @type {Record<string, string>} */
  const clean = {};
  for (const [id, level] of Object.entries(members || {})) {
    if (isMemberId(id) && isLevel(level) && level !== everyone) clean[id] = level;
  }
  return { type: ACCESS_TYPE, drive, everyone, members: clean, by: isMemberId(by) ? by : null, updatedAt: now };
}

export function isAccess(rec) {
  return !!rec && rec.type === ACCESS_TYPE && isKey(rec.drive) && isLevel(rec.everyone);
}

// A member's level on an app. `access` may be null (nothing set: everyone who can edit the Space
// edits it, as before #302). Owners always edit; viewers of the Space only view.
/** @param {any} access @param {{ memberId?: string, role?: string }|null|undefined} member */
export function levelFor(access, member) {
  if (!member) return 'view';
  if (member.role === 'owner') return 'edit';
  if (member.role !== 'editor') return 'view';
  if (!isAccess(access)) return 'edit';
  const own = member.memberId && access.members?.[member.memberId];
  return isLevel(own) ? own : access.everyone;
}

// `appLevel` for writersToGrant / writersToRevoke: (drive, memberId) => level, from the access
// records and members of one Library.
export function levelLookup(accessRecords, members) {
  const byDrive = new Map((accessRecords || []).filter(isAccess).map((a) => [a.drive, a]));
  const byId = new Map((members || []).filter((m) => m && m.memberId).map((m) => [m.memberId, m]));
  return (drive, memberId) => levelFor(byDrive.get(drive) || null, byId.get(memberId));
}

// Who may change an app's access: an owner of the Space.
export const canSetAccess = (role) => role === 'owner';

// Proposals
// =

export function proposalPath(id) {
  if (!PROPOSAL_ID.test(String(id))) throw new Error('Not a proposal id: ' + id);
  return PROPOSALS_PREFIX + id + '.json';
}

export function proposalFilesPrefix(id) {
  proposalPath(id);
  return PROPOSAL_FILES_PREFIX + id;
}

export function proposalFilePath(id, path) {
  const p = cleanPath(path);
  if (!p) throw new Error('Not a file path: ' + path);
  return proposalFilesPrefix(id) + p;
}

// A changed file too big for one record (shared/draft-rules.mjs MAX_INLINE_STAGED_BYTES): its bytes,
// as a file of their own. The record at proposalFilePath says `{ op: 'put', file: true, size }`.
export function proposalBlobPath(id, path) {
  return PROPOSAL_BLOBS_PREFIX + proposalFilePath(id, path).slice(PROPOSAL_FILES_PREFIX.length);
}

// A drive path as a proposal keeps it: absolute, no '..', no hidden Nomad data.
export function cleanPath(path) {
  if (typeof path !== 'string' || !path) return null;
  const p = ('/' + path).replace(/\/+/g, '/');
  if (p.split('/').some((seg) => seg === '..' || seg === '.')) return null;
  if (p.startsWith('/.data/nomad/') || p === '/') return null;
  return p;
}

/**
 * @param {{ id: string, drive: string, memberId: string, name?: string, title?: string, note?: string,
 *   changes: { path: string, op: string, size?: number }[] }} p
 * @param {string} [now]
 */
export function makeProposal({ id, drive, memberId, name = '', title = '', note = '', changes }, now = new Date().toISOString()) {
  proposalPath(id);
  if (!isKey(drive)) throw new Error('Not a drive key: ' + drive);
  if (!isMemberId(memberId)) throw new Error('Not a member id: ' + memberId);
  const list = [];
  const seen = new Set();
  let bytes = 0;
  for (const c of changes || []) {
    const path = cleanPath(c?.path);
    if (!path || seen.has(path) || (c.op !== 'put' && c.op !== 'del')) continue;
    seen.add(path);
    bytes += Math.max(0, Number(c.size) || 0);
    list.push({ path, op: c.op });
  }
  if (!list.length) throw new Error('There are no changes to send');
  if (list.length > MAX_PROPOSAL_FILES) throw new Error(`Send at most ${MAX_PROPOSAL_FILES} files at once`);
  if (bytes > MAX_PROPOSAL_BYTES) throw new Error('These changes are too big to send for approval (20 MB at most)');
  return {
    type: PROPOSAL_TYPE,
    id,
    drive,
    memberId,
    name: String(name || '').slice(0, 80),
    title: String(title || '').slice(0, 120),
    note: String(note || '').trim().slice(0, MAX_NOTE),
    changes: list,
    status: 'open',
    createdAt: now,
  };
}

export function isProposal(rec) {
  return (
    !!rec &&
    rec.type === PROPOSAL_TYPE &&
    PROPOSAL_ID.test(String(rec.id)) &&
    isKey(rec.drive) &&
    isMemberId(rec.memberId) &&
    Array.isArray(rec.changes)
  );
}

/** @param {any} rec @param {{ approve: boolean, by: string, reason?: string }} a */
export function answered(rec, { approve, by, reason = '' }, now = new Date().toISOString()) {
  return {
    ...rec,
    status: approve ? 'approved' : 'declined',
    answeredBy: isMemberId(by) ? by : null,
    answeredAt: now,
    ...(reason ? { reason: String(reason).slice(0, MAX_NOTE) } : {}),
  };
}

// Proposals waiting for an answer, oldest first: open, from someone still in the Space, for a drive
// still in it.
/** @param {any[]} records @param {any[]} members @param {string[]|null} [drives] */
export function openProposals(records, members, drives = null) {
  const ids = new Set((members || []).map((m) => m?.memberId));
  const inSpace = drives ? new Set(drives) : null;
  return (records || [])
    .filter((r) => isProposal(r) && r.status === 'open' && ids.has(r.memberId) && (!inSpace || inSpace.has(r.drive)))
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
}

// Whether `member` may answer a proposal for `drive`: they edit it (and the Device must write it).
export function canAnswer(access, member, proposal) {
  if (!member || !proposal) return false;
  if (member.memberId === proposal.memberId) return false;
  return levelFor(access, member) === 'edit';
}

// The answered proposals to clear from the Library: older than `keepMs` (30 days).
export function staleProposals(records, now = Date.now(), keepMs = 30 * 24 * 3600 * 1000) {
  return (records || []).filter(
    (r) => isProposal(r) && r.status !== 'open' && Date.parse(r.answeredAt || r.createdAt) < now - keepMs
  );
}

// A short id for a new proposal (time first, so ids sort by age).
/** @param {number} [now] @param {() => number} [rand] */
export function newProposalId(now = Date.now(), rand = Math.random) {
  let tail = '';
  for (let i = 0; i < 8; i++) tail += Math.floor(rand() * 36).toString(36);
  return now.toString(36) + tail;
}
