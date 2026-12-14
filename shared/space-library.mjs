// nomad/shared/space-library.mjs
//
// Shared Spaces (ADR-0029): a Space's library in its own Autobase, the Space Library, shared with
// other people. The paths, record builders and role rules both apps use. Pure: no I/O.
//
// A Space Library is an Autobase with the Drive reducer (shared/fs-core.mjs). Its records are inline
// JSON at these paths:
//
//   /index.json                                  { type: 'nomad/space', name, icon, color, createdAt }
//   /drives.json                                 { drives: [...] }, the Space's Drive Registry
//   /bookmarks/<slug>.json                       a bookmark { href, title }
//   /reader/follows/<name>.json                  a Reader feed (shared/vault-apps.mjs followRecord, followName)
//   /notes/<id>.json                             a Note (shared/vault-apps.mjs)
//   /names/<name>.json                           a Name (shared/names.mjs)
//   /.space/members/<memberId>.json              a Member
//   /.space/writers/<driveKey>/<writerKey>.json  a Space Writer grant
//   /.space/notices/<id>.json                    a Notice: a Job's notification for everyone in the Space
//   /home/layout.json, /home/cards/<id>.json     the Space's home page (shared/home-layout.mjs)
//   /chat.json                                   the Space Chat's key (ADR-0051, shared/space-chat.mjs)
//
// A member's own Vault record for the Space (/.vault/spaces/<rootDriveKey>.json) gains `library`
// (the Space Library key), `role` and `memberId`. Read marks stay in each person's Vault.

import { followName } from './vault-apps.mjs';
import { shareCalendarPaths } from './calendar.mjs';
import { shareContactPaths } from './household-contacts.mjs';
import { shareHomePaths, hasOwnHome } from './home-layout.mjs';

export const SPACE_TYPE = 'nomad/space';
export const MEMBER_TYPE = 'nomad/space-member';
export const SPACE_WRITER_TYPE = 'nomad/space-writer';
export const NOTICE_TYPE = 'nomad/space-notice';
export const CHAT_POINTER_TYPE = 'nomad/space-chat-pointer';

export const ROLES = ['owner', 'editor', 'viewer'];
export const ROLE_LABELS = { owner: 'Owner', editor: 'Can edit', viewer: 'Can view' };

export const LIB_INDEX = '/index.json';
export const LIB_DRIVES = '/drives.json';
export const LIB_BOOKMARKS = '/bookmarks/';
export const LIB_FOLLOWS = '/reader/follows/';
export const LIB_NOTES = '/notes/';
export const LIB_NAMES = '/names/';
export const MEMBERS_PREFIX = '/.space/members/';
export const WRITERS_PREFIX = '/.space/writers/';
export const NOTICES_PREFIX = '/.space/notices/';
export const LIB_CHAT = '/chat.json';

const KEY = /^[0-9a-f]{64}$/;
const MEMBER_ID = /^[0-9a-f]{32}$/;

export function isKey(s) {
  return typeof s === 'string' && KEY.test(s);
}

export function isRole(role) {
  return ROLES.includes(role);
}

// Owners and editors write the Space Library; viewers only read it.
export function canEdit(role) {
  return role === 'owner' || role === 'editor';
}

// Only owners invite, change roles and remove members (an app rule, ADR-0029 §3).
export function canManage(role) {
  return role === 'owner';
}

// A shared Space's Vault record: it names its Space Library.
export function isShared(spaceRecord) {
  return !!spaceRecord && isKey(spaceRecord.library);
}

// Members
// =

// A member id: random, made when someone joins. Never the person's Vault key, which stays secret.
export function newMemberId(rand = randomHex) {
  return rand(16);
}

export function isMemberId(id) {
  return typeof id === 'string' && MEMBER_ID.test(id);
}

export function memberPath(memberId) {
  if (!isMemberId(memberId)) throw new Error('Not a member id: ' + memberId);
  return MEMBERS_PREFIX + memberId + '.json';
}

export function makeMember({ memberId, name, role, profileUrl, addedBy }, prev = null, now = new Date().toISOString()) {
  memberPath(memberId); // validates
  if (!isRole(role)) throw new Error('Not a role: ' + role);
  return {
    type: MEMBER_TYPE,
    memberId,
    name: String(name || (prev && prev.name) || 'Someone').slice(0, 100),
    role,
    ...(profileUrl || prev?.profileUrl ? { profileUrl: String(profileUrl || prev.profileUrl).slice(0, 200) } : {}),
    addedBy: (prev && prev.addedBy) || addedBy || null,
    addedAt: (prev && prev.addedAt) || now,
    updatedAt: now,
  };
}

export function isMember(rec) {
  return !!rec && rec.type === MEMBER_TYPE && isMemberId(rec.memberId) && isRole(rec.role);
}

// Members, owners first, then by name.
export function sortMembers(members) {
  const rank = { owner: 0, editor: 1, viewer: 2 };
  return (members || [])
    .filter(isMember)
    .slice()
    .sort((a, b) => rank[a.role] - rank[b.role] || a.name.localeCompare(b.name));
}

// Whether `memberId` may change `target` to `role`, or remove them (`role` null). An owner can't
// demote or remove the last owner, themselves included.
export function roleChangeError(members, { by, target, role = null }) {
  const list = (members || []).filter(isMember);
  const actor = list.find((m) => m.memberId === by);
  if (!actor || !canManage(actor.role)) return 'Only an owner can do that';
  const t = list.find((m) => m.memberId === target);
  if (!t) return 'That person isn’t in this Space';
  if (role !== null && !isRole(role)) return 'Not a role';
  const owners = list.filter((m) => m.role === 'owner');
  if (t.role === 'owner' && role !== 'owner' && owners.length === 1) return 'A Space needs an owner. Make someone else an owner first';
  return null;
}

// Whether `memberId` may leave: anyone but the last owner.
export function leaveError(members, memberId) {
  const list = (members || []).filter(isMember);
  const me = list.find((m) => m.memberId === memberId);
  if (me?.role === 'owner' && list.filter((m) => m.role === 'owner').length === 1 && list.length > 1) {
    return 'Make someone else an owner before you leave';
  }
  return null;
}

// Space Writer grants (ADR-0029 §6, §7)
// =
//
// `kind` is 'editor' for one an editor's Device asks for (granted with no prompt while the member
// can edit), 'request' for a viewer's ask for one Drive (granted only when someone approves), or
// 'member' for a Device's key on the Space Chat (ADR-0051), granted with no prompt to anyone in the
// Space, viewers too, and only on the chat.

export const GRANT_KINDS = ['editor', 'request', 'member'];

export function writerGrantPath(drive, writerKey) {
  if (!isKey(drive)) throw new Error('Not a drive key: ' + drive);
  if (!isKey(writerKey)) throw new Error('Not a writer key: ' + writerKey);
  return WRITERS_PREFIX + drive + '/' + writerKey + '.json';
}

/**
 * @param {{ drive: string, writerKey: string, memberId?: string, device?: string, kind?: string, note?: string }} grant
 * @param {string} [now]
 */
export function makeSpaceWriter({ drive, writerKey, memberId, device, kind = 'editor', note }, now = new Date().toISOString()) {
  writerGrantPath(drive, writerKey); // validates
  if (!isMemberId(memberId)) throw new Error('Not a member id: ' + memberId);
  if (!GRANT_KINDS.includes(kind)) throw new Error('Not a grant kind: ' + kind);
  return {
    type: SPACE_WRITER_TYPE,
    drive,
    writerKey,
    memberId,
    device: isKey(device) ? device : null,
    kind,
    ...(note ? { note: String(note).slice(0, 300) } : {}),
    requestedAt: now,
  };
}

export function isSpaceWriter(rec) {
  return !!rec && rec.type === SPACE_WRITER_TYPE && isKey(rec.drive) && isKey(rec.writerKey) && isMemberId(rec.memberId);
}

export function markWriterGranted(rec, by, now = new Date().toISOString()) {
  return { ...rec, grantedBy: by, grantedAt: now };
}

// The grants a Device makes with no prompt, not granted yet, for a Drive this Device writes
// (`canWrite`): an editor's, from a member who can still edit; and a member's key on the Space Chat
// (`chat`, its key), from anyone still in the Space.
// `appLevel` (shared/space-apps.mjs levelLookup) says who edits each app (#302): an editor's grant
// waits while their level on that drive is below 'edit'.
/**
 * @param {(drive: string) => boolean} [canWrite] @param {string|null} [chat]
 * @param {((drive: string, memberId: string) => string)|null} [appLevel]
 */
export function writersToGrant(records, members, canWrite = () => false, chat = null, appLevel = null) {
  const role = roleMap(members);
  return (records || []).filter((r) => {
    if (!isSpaceWriter(r) || r.grantedBy || !canWrite(r.drive)) return false;
    if (r.kind === 'editor')
      return canEdit(role.get(r.memberId)) && (!appLevel || appLevel(r.drive, r.memberId) === 'edit');
    if (r.kind === 'member') return !!chat && r.drive === chat && role.has(r.memberId);
    return false;
  });
}

// The viewers' asks waiting for someone who writes the Drive to approve or deny.
export function pendingRequests(records, members) {
  const role = roleMap(members);
  return (records || []).filter((r) => isSpaceWriter(r) && !r.grantedBy && r.kind === 'request' && role.has(r.memberId));
}

// The grants to take off a Drive this Device writes: a member who left or was removed, or an
// editor's grant once they can only view. A viewer's approved ask, and a member's key on the Space
// Chat, stay while they are a member.
// With `appLevel`, an editor's grant also goes once their level on that app is below 'edit' (#302).
/**
 * @param {(drive: string) => boolean} [canWrite]
 * @param {((drive: string, memberId: string) => string)|null} [appLevel]
 */
export function writersToRevoke(records, members, canWrite = () => false, appLevel = null) {
  const role = roleMap(members);
  return (records || []).filter((r) => {
    if (!isSpaceWriter(r) || !canWrite(r.drive)) return false;
    if (!role.has(r.memberId)) return true;
    if (r.kind !== 'editor') return false;
    return !canEdit(role.get(r.memberId)) || (!!appLevel && appLevel(r.drive, r.memberId) !== 'edit');
  });
}

// Whether a grant that arrived over nomad/space-control from someone who can't write the Library
// may be written down: a viewer's ask for one Drive, or any member's key on the Space Chat.
export function acceptsRelayedGrant(grant, member, chat = null) {
  if (!isSpaceWriter(grant) || !isMember(member) || member.memberId !== grant.memberId) return false;
  if (grant.kind === 'request') return member.role === 'viewer';
  if (grant.kind === 'member') return !!chat && grant.drive === chat;
  return false;
}

// The Space Chat (ADR-0051)
// =
//
// The Library names its Space Chat, an Autobase of its own that every member writes. Two Devices
// that start one at once both write /chat.json; the one the Library keeps wins, and the other copies
// what it wrote into the winner (desktop space-chat.ts).

export function makeChatPointer({ key, createdBy = null }, now = new Date().toISOString()) {
  if (!isKey(key)) throw new Error('Not a chat key: ' + key);
  return { type: CHAT_POINTER_TYPE, key, createdBy: isMemberId(createdBy) ? createdBy : null, createdAt: now };
}

export function isChatPointer(rec) {
  return !!rec && rec.type === CHAT_POINTER_TYPE && isKey(rec.key);
}

// The grant record a member's Device has for `drive`, if it asked: { pending, granted, kind } or null.
export function writerState(records, { drive, writerKey }) {
  const rec = (records || []).find((r) => isSpaceWriter(r) && r.drive === drive && r.writerKey === writerKey);
  if (!rec) return null;
  return { pending: !rec.grantedBy, granted: !!rec.grantedBy, kind: rec.kind, requestedAt: rec.requestedAt };
}

function roleMap(members) {
  return new Map((members || []).filter(isMember).map((m) => [m.memberId, m.role]));
}

// Notices
// =
//
// A Job made in a shared Space can notify everyone in it (shared/jobs.mjs `audience: 'space'`):
// "bins go out tonight". The computer that runs it writes the notification here, and each member's
// phone shows the ones other members sent (their own phone already has it from their Vault). Each
// member's Devices keep their own newest KEEP_NOTICES and delete older ones.

export const KEEP_NOTICES = 50;
export const MAX_NOTICE_TITLE = 80;
export const MAX_NOTICE_BODY = 300;
const NOTICE_ID = /^[0-9a-z]{8,12}-[0-9a-f]{8}$/;

// A notice id that sorts by time: base-36 milliseconds, then random hex.
export function newNoticeId(now = Date.now(), rand = randomHex) {
  return Math.floor(now).toString(36).padStart(9, '0') + '-' + rand(4);
}

export function isNoticeId(id) {
  return typeof id === 'string' && NOTICE_ID.test(id);
}

export function noticePath(id) {
  if (!isNoticeId(id)) throw new Error('Not a notice id: ' + id);
  return NOTICES_PREFIX + id + '.json';
}

export function makeNotice({ id, memberId, from, title, body, jobId = null }, now = new Date().toISOString()) {
  noticePath(id); // validates
  if (!isMemberId(memberId)) throw new Error('Not a member id: ' + memberId);
  const t = String(title || '').replace(/\s+/g, ' ').trim().slice(0, MAX_NOTICE_TITLE);
  const b = String(body || '').replace(/\s+/g, ' ').trim().slice(0, MAX_NOTICE_BODY);
  if (!t && !b) throw new Error('A notice needs a title or a body');
  return {
    type: NOTICE_TYPE,
    id,
    memberId,
    from: String(from || 'Someone').slice(0, 100),
    title: t,
    body: b,
    ...(typeof jobId === 'string' && jobId ? { jobId: jobId.slice(0, 40) } : {}),
    at: now,
  };
}

export function isNotice(rec) {
  return !!rec && rec.type === NOTICE_TYPE && isNoticeId(rec.id) && isMemberId(rec.memberId) && typeof rec.at === 'string';
}

// The notices a member's phone hasn't shown: other members' notices with an id after `since` (the
// newest id it already handled), oldest first. `since` null means it never looked: none show, and
// it starts from the newest. Returns { notify, since }. Ids are the sender's clock, never the phone's.
export function pendingNotices(records, since, ownMemberId = null) {
  const list = (records || []).filter(isNotice).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const newest = list.length ? list[list.length - 1].id : since || null;
  const next = since && newest && since > newest ? since : newest;
  if (since == null) return { notify: [], since: next };
  return { notify: list.filter((n) => n.id > since && n.memberId !== ownMemberId), since: next };
}

// This member's notices past the newest KEEP_NOTICES, to delete.
export function noticesToPrune(records, memberId, keep = KEEP_NOTICES) {
  return (records || [])
    .filter((n) => isNotice(n) && n.memberId === memberId)
    .sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
    .slice(keep);
}

// Sharing a Space (ADR-0029 §2)
// =

// The records a Space Library starts with when its owner shares it: its index, the owner's member
// record, and the Space's library moved in. `items` holds what the Space has today:
// { drives, bookmarks: [{ name, value }], follows: [rec], notes: [rec], names: [rec], events: [rec], feeds: [rec],
//   contacts: [rec], home: { layout, cards } }.
// Returns [{ path, value }]; /drives.json is the one record that isn't from a list.
/** @param {{ space: any, owner: any, items?: { drives?: any[], bookmarks?: any[], follows?: any[], notes?: any[], names?: any[], events?: any[], feeds?: any[], contacts?: any[], home?: any } }} plan */
export function planShare({ space, owner, items = {} }, now = new Date().toISOString()) {
  const out = [
    { path: LIB_INDEX, value: makeSpaceIndex(space, now) },
    { path: memberPath(owner.memberId), value: makeMember({ ...owner, role: 'owner', addedBy: owner.memberId }, null, now) },
    { path: LIB_DRIVES, value: { drives: Array.isArray(items.drives) ? items.drives : [] } },
  ];
  for (const b of items.bookmarks || []) {
    if (b && typeof b.name === 'string' && /^[^/]+$/.test(b.name) && b.value?.href) out.push({ path: LIB_BOOKMARKS + b.name, value: b.value });
  }
  for (const f of items.follows || []) {
    const host = followHost(f?.url);
    if (host) out.push({ path: LIB_FOLLOWS + host + '.json', value: f });
  }
  for (const n of items.notes || []) {
    if (n && typeof n.id === 'string' && /^[a-z0-9-]+$/.test(n.id)) out.push({ path: LIB_NOTES + n.id + '.json', value: n });
  }
  for (const n of items.names || []) {
    if (n && typeof n.name === 'string' && /^[a-z0-9-]+$/.test(n.name)) out.push({ path: LIB_NAMES + n.name + '.json', value: n });
  }
  // The Space's calendar: its events and the feeds it subscribes to (shared/calendar.mjs).
  out.push(...shareCalendarPaths(items));
  // Its household contacts (shared/household-contacts.mjs).
  out.push(...shareContactPaths(items));
  // Its home page, which becomes everyone's (shared/home-layout.mjs).
  out.push(...shareHomePaths(items));
  return out;
}

// What the share dialog says will be shared, e.g. "4 drives, 1 contact, 12 notes".
export function shareSummary(items = {}) {
  const drives = (items.drives || []).filter((d) => d && d.key);
  const contacts = drives.filter((d) => Array.isArray(d.tags) && d.tags.includes('contact')).length;
  const parts = [
    [drives.length - contacts, 'drive'],
    [contacts + (items.contacts || []).length, 'contact'],
    [(items.bookmarks || []).length, 'bookmark'],
    [(items.follows || []).length, 'feed'],
    [(items.notes || []).length, 'note'],
    [(items.names || []).length, 'name'],
    [(items.events || []).length, 'event'],
  ]
    .filter(([n]) => n > 0)
    .map(([n, word]) => `${n} ${word}${n === 1 ? '' : 's'}`);
  if (hasOwnHome(items.home)) parts.push('its home page');
  return parts.length ? parts.join(', ') : 'Nothing yet';
}

export function makeSpaceIndex(space = {}, now = new Date().toISOString()) {
  return {
    type: SPACE_TYPE,
    name: String(space.name || 'Space').slice(0, 100),
    icon: String(space.icon || 'circle').slice(0, 40),
    color: String(space.color || '#6c6cff').slice(0, 20),
    createdAt: space.createdAt || now,
  };
}

export function isSpaceIndex(rec) {
  return !!rec && rec.type === SPACE_TYPE && typeof rec.name === 'string';
}

// The name a follow record is filed under (the same file name as /.vault/reader/<space>/follows/):
// a drive's host, or web-<hash> for an RSS or Atom feed. Null for a record that isn't a feed.
export function followHost(url) {
  try {
    return followName(url);
  } catch {
    return null;
  }
}

// Invites (ADR-0029 §4)
// =
//
// The candidate sends this as blind-pairing userData. `writerKey` is the key it minted for the
// Space Library in a namespace it keeps for that Library.

export function makeJoinRequest({ memberId, name, writerKey, profileUrl }) {
  if (!isMemberId(memberId)) throw new Error('Not a member id: ' + memberId);
  if (!isKey(writerKey)) throw new Error('Not a writer key: ' + writerKey);
  return {
    memberId,
    name: String(name || 'Someone').slice(0, 100),
    writerKey,
    ...(profileUrl ? { profileUrl: String(profileUrl).slice(0, 200) } : {}),
  };
}

export function parseJoinRequest(data) {
  try {
    const obj = typeof data === 'string' ? JSON.parse(data) : data;
    if (!obj || !isMemberId(obj.memberId) || !isKey(obj.writerKey)) return null;
    return makeJoinRequest(obj);
  } catch {
    return null;
  }
}

function randomHex(bytes) {
  const c = globalThis.crypto;
  const buf = new Uint8Array(bytes);
  if (c && typeof c.getRandomValues === 'function') c.getRandomValues(buf);
  else for (let i = 0; i < bytes; i++) buf[i] = Math.floor(Math.random() * 256);
  return Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('');
}
