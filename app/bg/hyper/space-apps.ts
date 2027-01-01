//
// Who edits each app in a shared Space, and changes sent for approval (#302, ADR-0057).
//
// An owner of the Space sets each app's level for the people who can edit the Space: 'edit',
// 'approve' or 'view' (rules: shared/space-apps.mjs). space-library.ts `sync` gives and takes
// Space Writer grants by it, so a member below 'edit' can't write the drive. A member with 'approve'
// edits in a Draft (bg/hyper/drafts.js, which stages into their Vault whether or not they write the
// drive) and sends it: the Draft's files go into the Space Library as a proposal, and someone who
// edits the app publishes them from My Library → Sharing or the home page's Needs you.

import b4a from 'b4a';
import * as logLib from '../logger';
import * as autobases from './autobases';
import * as drafts from './drafts';
import * as spaceLibrary from './space-library';
import * as sa from '../../../shared/space-apps.mjs';
import * as sl from '../../../shared/space-library.mjs';

const logger = logLib.get().child({ category: 'hyper', subcategory: 'space-apps' });

const { listIn, putIn, delIn } = spaceLibrary.io;

// The biggest file shown as text when reviewing a proposal.
const MAX_TEXT = 256 * 1024;

async function membersOf(lib) {
  const list = await spaceLibrary.members(lib.space);
  return { list, me: list.find((m) => m.memberId === lib.memberId) || null };
}

async function accessOf(lib, drive) {
  const rec = await autobases.readJson(lib.sess, sa.accessPath(drive)).catch(() => null);
  return sa.isAccess(rec) ? rec : null;
}

async function driveTitle(driveKey) {
  const drive = await autobases.openWithin(driveKey);
  if (!drive) return null;
  return (await autobases.readJson(drive, '/index.json').catch(() => null))?.title || null;
}

async function spaceName(lib) {
  const index = await autobases.readJson(lib.sess, sl.LIB_INDEX).catch(() => null);
  return (sl.isSpaceIndex(index) && index.name) || 'this Space';
}

// This person's level on `driveKey`, or null when it isn't an app of a shared Space they're in.
export async function levelOf(driveKey) {
  const found = await spaceLibrary.spaceOfDrive(driveKey).catch(() => null);
  if (!found) return null;
  const { me } = await membersOf(found.lib);
  return sa.levelFor(await accessOf(found.lib, driveKey), me);
}

// Whether this Device can't write `driveKey` and the person's changes to it need approval: then a
// Publish sends the Draft for approval (fs.ts publishDraft, the tab's Draft menu).
export async function needsApproval(driveKey) {
  const drive = await autobases.openWithin(driveKey);
  if (!drive || drive.writable) return false;
  return (await levelOf(driveKey).catch(() => null)) === 'approve';
}

// What site info's Editors tab shows for an app of a shared Space, or null.
export async function getAccess(driveKey) {
  const found = await spaceLibrary.spaceOfDrive(driveKey);
  if (!found) return null;
  const { space, lib } = found;
  const { list, me } = await membersOf(lib);
  const access = await accessOf(lib, driveKey);
  return {
    space,
    spaceName: await spaceName(lib),
    role: lib.role,
    canChange: sa.canSetAccess(lib.role) && lib.writable,
    everyone: access?.everyone || 'edit',
    mine: sa.levelFor(access, me),
    owners: list.filter((m) => m.role === 'owner').map((m) => ({ memberId: m.memberId, name: m.name || 'Someone' })),
    editors: list
      .filter((m) => m.role === 'editor')
      .map((m) => ({
        memberId: m.memberId,
        name: m.name || 'Someone',
        level: sa.levelFor(access, m),
        own: !!access?.members?.[m.memberId],
        me: m.memberId === lib.memberId,
      })),
    viewers: list.filter((m) => m.role === 'viewer').length,
  };
}

// Every app of the caller's shared Space with who edits it, for My Library → Sharing.
export async function listApps(space) {
  const lib = await spaceLibrary.forSpace(space);
  if (!lib) return null;
  const { list: people, me } = await membersOf(lib);
  const drives = ((await autobases.readJson(lib.sess, sl.LIB_DRIVES))?.drives || []).filter((d) => d && sl.isKey(d.key));
  const access = new Map(
    (await listIn(lib.sess, sa.APPS_PREFIX)).map((r) => r.value).filter(sa.isAccess).map((a) => [a.drive, a])
  );
  const editors = people.filter((m) => m.role === 'editor');
  return {
    canChange: sa.canSetAccess(lib.role) && lib.writable,
    editors: editors.map((m) => ({ memberId: m.memberId, name: m.name || 'Someone', me: m.memberId === lib.memberId })),
    apps: await Promise.all(
      drives.map(async (d) => {
        const a = access.get(d.key) || null;
        return {
          drive: d.key,
          title: (await driveTitle(d.key)) || d.title || d.key.slice(0, 8),
          everyone: a?.everyone || 'edit',
          members: a?.members || {},
          mine: sa.levelFor(a, me),
        };
      })
    ),
  };
}

// Set an app's levels. Only an owner of the Space, on a Device that writes its Library.
export async function setAccess(driveKey, { everyone = 'edit', members = {} } = {}) {
  const found = await spaceLibrary.spaceOfDrive(driveKey);
  if (!found) throw new Error('This drive isn’t in a shared Space');
  const { lib } = found;
  if (!sa.canSetAccess(lib.role) || !lib.writable) throw new Error('Only an owner of the Space can change who edits it');
  const rec = sa.makeAccess({ drive: driveKey, everyone, members, by: lib.memberId });
  await putIn(lib.sess, sa.accessPath(driveKey), rec);
  logger.info('Set who edits an app', { drive: driveKey, everyone: rec.everyone, people: Object.keys(rec.members).length });
  // Give or take grants now, where this Device writes the drive.
  spaceLibrary.sync(lib.library).catch(() => {});
  return getAccess(driveKey);
}

// Send this Device's Draft of `driveKey` for approval. The Draft is cleared: its changes are in the
// proposal now, and a declined one can be reopened as a Draft.
export async function propose(driveKey, { note = '' } = {}) {
  const found = await spaceLibrary.spaceOfDrive(driveKey);
  if (!found) throw new Error('This drive isn’t in a shared Space');
  const { lib } = found;
  const { me } = await membersOf(lib);
  if (!me || !lib.writable) throw new Error('You can view this Space, but not change it');
  if (sa.levelFor(await accessOf(lib, driveKey), me) !== 'approve')
    throw new Error('Your changes to this drive don’t need approval');
  const staged = await drafts.stagedChanges(driveKey);
  const id = sa.newProposalId();
  const rec = sa.makeProposal({
    id,
    drive: driveKey,
    memberId: me.memberId,
    name: me.name || '',
    title: (await driveTitle(driveKey)) || '',
    note,
    changes: staged.map((c) => ({
      path: c.path,
      op: c.op,
      size: c.size,
    })),
  });
  for (const c of rec.changes) {
    const s = staged.find((x) => x.path === c.path || x.path === c.path.slice(1));
    if (!s) continue;
    // A big file is copied into the Space Library: the other members can't read this person's Vault.
    if (s.record) await lib.sess.base.append(await autobases.buildCopyOp(lib.sess, sa.proposalBlobPath(id, c.path), s.record));
    await putIn(lib.sess, sa.proposalFilePath(id, c.path), {
      op: c.op,
      ...(c.op === 'put' ? { executable: s.executable || undefined } : {}),
      ...(s.record ? { file: true, size: s.size } : c.op === 'put' ? { contentB64: s.contentB64 } : {}),
    });
  }
  await putIn(lib.sess, sa.proposalPath(id), rec);
  await drafts.discard(driveKey);
  logger.info('Sent changes for approval', { drive: driveKey, files: rec.changes.length });
  return { id, changes: rec.changes.length };
}

async function proposalsIn(lib) {
  return (await listIn(lib.sess, sa.PROPOSALS_PREFIX)).map((r) => r.value).filter(sa.isProposal);
}

// The caller's Space: changes waiting on this person (`incoming`) and the ones they sent (`mine`).
export async function list(space) {
  const lib = await spaceLibrary.forSpace(space);
  if (!lib) return { incoming: [], mine: [] };
  const { list: people, me } = await membersOf(lib);
  const drives = ((await autobases.readJson(lib.sess, sl.LIB_DRIVES))?.drives || []).map((d) => d?.key).filter(Boolean);
  const all = await proposalsIn(lib);
  const incoming = [];
  for (const p of sa.openProposals(all, people, drives)) {
    if (p.memberId === lib.memberId) continue;
    const access = await accessOf(lib, p.drive);
    if (sa.levelFor(access, me) !== 'edit') continue;
    const drive = await autobases.openWithin(p.drive);
    incoming.push({ ...p, canAnswer: sa.canAnswer(access, me, p) && !!drive?.writable && lib.writable });
  }
  const mine = all
    .filter((p) => p.memberId === lib.memberId)
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    .map((p) => ({ ...p, answeredByName: people.find((m) => m.memberId === p.answeredBy)?.name || null }));
  if (lib.writable) clearStale(lib, all).catch(() => {});
  return { incoming, mine };
}

async function clearStale(lib, all) {
  for (const p of sa.staleProposals(all)) {
    await removeFiles(lib, p);
    await delIn(lib.sess, sa.proposalPath(p.id));
  }
}

async function removeFiles(lib, p) {
  for (const c of p.changes || []) {
    await delIn(lib.sess, sa.proposalFilePath(p.id, c.path)).catch(() => {});
    const big = sa.proposalBlobPath(p.id, c.path);
    const rec = await autobases.readRecord(lib.sess, big).catch(() => null);
    if (!rec) continue;
    await delIn(lib.sess, big).catch(() => {});
    await autobases.clearBlob(lib.sess, rec.blob);
  }
}

// A proposal's changed file as a drive record (inline, or a big file's blob), or null while it isn't
// here yet.
async function changedRecord(lib, id, path, f) {
  if (f?.op !== 'put') return null;
  if (f.file) return autobases.readRecord(lib.sess, sa.proposalBlobPath(id, path)).catch(() => null);
  return f.contentB64 ? { metadata: {}, blob: null, value: f.contentB64 } : null;
}

async function readProposal(lib, id) {
  const rec = await autobases.readJson(lib.sess, sa.proposalPath(id));
  if (!sa.isProposal(rec)) throw new Error('Those changes are gone');
  return rec;
}

const looksText = (buf) => buf.length <= MAX_TEXT && !buf.subarray(0, 8000).includes(0);

// One changed file of a proposal, for the review: the new text and the published text, when both
// are text and small enough to show.
export async function file(space, id, path) {
  const lib = await spaceLibrary.forSpace(space);
  if (!lib) throw new Error('This Space isn’t shared');
  const rec = await readProposal(lib, id);
  const change = rec.changes.find((c) => c.path === path);
  if (!change) throw new Error('That file isn’t in these changes');
  const f = await autobases.readJson(lib.sess, sa.proposalFilePath(id, path));
  const content = await changedRecord(lib, id, path, f);
  const size = content ? autobases.recordByteLength(content) : 0;
  const next = content && size <= MAX_TEXT ? await autobases.resolveRecordContent(content) : null;
  const drive = await autobases.getOrLoadCollaborativeDrive(rec.drive).catch(() => null);
  const now = drive ? await autobases.readContent(drive, path).catch(() => null) : null;
  return {
    path,
    op: change.op,
    size,
    text: next && looksText(next) ? b4a.toString(next) : null,
    current: now && looksText(now) ? b4a.toString(now) : null,
    existed: !!now,
  };
}

// Publish or decline a proposal. Publishing writes its files into the drive, so this Device must
// write the drive, and the person must edit the app.
export async function answer(space, id, { approve = false, reason = '' } = {}) {
  const lib = await spaceLibrary.forSpace(space);
  if (!lib?.writable) throw new Error('You can view this Space, but not change it');
  const rec = await readProposal(lib, id);
  if (rec.status !== 'open') throw new Error('Someone answered these changes already');
  const { me } = await membersOf(lib);
  if (!sa.canAnswer(await accessOf(lib, rec.drive), me, rec)) throw new Error('Only someone who can edit this drive can publish them');
  if (approve) {
    const drive = await autobases.getOrLoadCollaborativeDrive(rec.drive);
    if (!drive?.writable) throw new Error('This computer can’t write to this drive yet. Try again in a moment');
    for (const c of rec.changes) {
      if (c.op === 'del') {
        await drive.base.append({ op: 'del', path: c.path });
        continue;
      }
      const f = await autobases.readJson(lib.sess, sa.proposalFilePath(id, c.path));
      const content = await changedRecord(lib, id, c.path, f);
      if (!content) throw new Error(`${c.path} hasn’t arrived on this computer yet. Try again in a moment`);
      await drive.base.append(await autobases.buildCopyOp(drive, c.path, content, { executable: f.executable }));
    }
    await drive.base.update();
  }
  await putIn(lib.sess, sa.proposalPath(id), sa.answered(rec, { approve, by: lib.memberId, reason }));
  // A declined one keeps its files, so its sender can reopen it as a Draft (cleared after 30 days).
  if (approve) await removeFiles(lib, rec);
  logger.info(approve ? 'Published changes sent for approval' : 'Declined changes sent for approval', { drive: rec.drive });
  return { ok: true };
}

// Take back changes this person sent, before anyone answers. They come back as a Draft.
export async function withdraw(space, id) {
  const lib = await spaceLibrary.forSpace(space);
  if (!lib?.writable) throw new Error('You can view this Space, but not change it');
  const rec = await readProposal(lib, id);
  if (rec.memberId !== lib.memberId) throw new Error('Those aren’t your changes');
  if (rec.status !== 'open') throw new Error('Someone answered these changes already');
  await restage(lib, rec);
  await removeFiles(lib, rec);
  await delIn(lib.sess, sa.proposalPath(id));
  return { ok: true };
}

// Put a declined proposal's changes back in this Device's Draft, to work on and send again.
export async function reopen(space, id) {
  const lib = await spaceLibrary.forSpace(space);
  if (!lib) throw new Error('This Space isn’t shared');
  const rec = await readProposal(lib, id);
  if (rec.memberId !== lib.memberId) throw new Error('Those aren’t your changes');
  if (rec.status !== 'declined') throw new Error('Only declined changes can be reopened');
  const n = await restage(lib, rec);
  if (!n) throw new Error('These changes aren’t kept any more');
  if (lib.writable) {
    await removeFiles(lib, rec);
    await delIn(lib.sess, sa.proposalPath(id)).catch(() => {});
  }
  return { ok: true, drive: rec.drive };
}

async function restage(lib, rec) {
  let n = 0;
  for (const c of rec.changes) {
    if (c.op === 'del') {
      await drafts.stageDel(rec.drive, c.path);
      n++;
      continue;
    }
    const f = await autobases.readJson(lib.sess, sa.proposalFilePath(rec.id, c.path)).catch(() => null);
    const content = await changedRecord(lib, rec.id, c.path, f);
    if (!content) continue;
    const opts = { executable: !!f.executable };
    if (content.blob) await drafts.stagePutFrom(rec.drive, c.path, await autobases.openRecordStream(content), f.size, opts);
    else await drafts.stagePut(rec.drive, c.path, b4a.from(content.value, 'base64'), opts);
    n++;
  }
  if (n) await drafts.beginDraft(rec.drive);
  return n;
}
