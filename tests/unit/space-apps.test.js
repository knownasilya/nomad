import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import * as sa from '../../shared/space-apps.mjs';
import * as sl from '../../shared/space-library.mjs';
import { waiting } from '../../shared/home-dashboard.mjs';

const D = 'a'.repeat(64);
const D2 = 'b'.repeat(64);
const W1 = 'c'.repeat(64);
const W2 = 'd'.repeat(64);
const OWNER = { memberId: '1'.repeat(32), role: 'owner', name: 'Ilya' };
const ANA = { memberId: '2'.repeat(32), role: 'editor', name: 'Ana' };
const BO = { memberId: '3'.repeat(32), role: 'editor', name: 'Bo' };
const KID = { memberId: '4'.repeat(32), role: 'viewer', name: 'Kid' };
const members = [OWNER, ANA, BO, KID].map((m) => ({ type: sl.MEMBER_TYPE, ...m }));

describe('app levels (#302)', () => {
  it('defaults to what the Space role gives when nothing is set', () => {
    expect(sa.levelFor(null, OWNER)).toBe('edit');
    expect(sa.levelFor(null, ANA)).toBe('edit');
    expect(sa.levelFor(null, KID)).toBe('view');
    expect(sa.levelFor(null, null)).toBe('view');
  });

  it('uses everyone, then a person’s own level; owners always edit, viewers only view', () => {
    const a = sa.makeAccess({ drive: D, everyone: 'approve', members: { [BO.memberId]: 'edit', [KID.memberId]: 'edit' } });
    expect(sa.levelFor(a, ANA)).toBe('approve');
    expect(sa.levelFor(a, BO)).toBe('edit');
    expect(sa.levelFor(a, OWNER)).toBe('edit');
    expect(sa.levelFor(a, KID)).toBe('view');
  });

  it('drops bad levels and ones equal to everyone', () => {
    const a = sa.makeAccess({ drive: D, everyone: 'view', members: { [ANA.memberId]: 'view', [BO.memberId]: 'nope', bad: 'edit' } });
    expect(a.members).toEqual({});
    expect(() => sa.makeAccess({ drive: D, everyone: 'admin' })).toThrow();
    expect(() => sa.makeAccess({ drive: 'x' })).toThrow();
  });

  it('only owners change it', () => {
    expect(sa.canSetAccess('owner')).toBe(true);
    expect(sa.canSetAccess('editor')).toBe(false);
  });
});

describe('grants follow the app level', () => {
  const grant = (drive, writerKey, m) => sl.makeSpaceWriter({ drive, writerKey, memberId: m.memberId, kind: 'editor' });
  const access = [sa.makeAccess({ drive: D, everyone: 'approve', members: { [BO.memberId]: 'edit' } })];
  const appLevel = sa.levelLookup(access, members);

  it('grants an editor only where they edit', () => {
    const recs = [grant(D, W1, ANA), grant(D, W2, BO), grant(D2, W1, ANA)];
    const out = sl.writersToGrant(recs, members, () => true, null, appLevel);
    expect(out.map((g) => [g.drive, g.memberId])).toEqual([
      [D, BO.memberId],
      [D2, ANA.memberId],
    ]);
    // Without appLevel, as before #302.
    expect(sl.writersToGrant(recs, members, () => true)).toHaveLength(3);
  });

  it('takes a granted key off once the level drops below edit', () => {
    const g = sl.markWriterGranted(grant(D, W1, ANA), OWNER.memberId);
    expect(sl.writersToRevoke([g], members, () => true, appLevel)).toHaveLength(1);
    expect(sl.writersToRevoke([g], members, () => true)).toHaveLength(0);
    const ok = sl.markWriterGranted(grant(D, W2, BO), OWNER.memberId);
    expect(sl.writersToRevoke([ok], members, () => true, appLevel)).toHaveLength(0);
  });
});

describe('proposals', () => {
  const make = (over = {}) =>
    sa.makeProposal({
      id: sa.newProposalId(1700000000000, () => 0.5),
      drive: D,
      memberId: ANA.memberId,
      name: 'Ana',
      title: 'Chores',
      changes: [
        { path: '/index.html', op: 'put', size: 10 },
        { path: 'app.js', op: 'put', size: 10 },
        { path: '/old.txt', op: 'del' },
        { path: '/../etc', op: 'put' },
        { path: '/.data/nomad/x', op: 'put' },
        { path: '/index.html', op: 'put' },
      ],
      ...over,
    });

  it('keeps clean, unique paths', () => {
    const p = make();
    expect(p.changes).toEqual([
      { path: '/index.html', op: 'put' },
      { path: '/app.js', op: 'put' },
      { path: '/old.txt', op: 'del' },
    ]);
    expect(p.status).toBe('open');
    expect(sa.isProposal(p)).toBe(true);
  });

  it('refuses an empty or too big one', () => {
    expect(() => make({ changes: [] })).toThrow(/no changes/);
    expect(() => make({ changes: [{ path: '/big', op: 'put', size: sa.MAX_PROPOSAL_BYTES + 1 }] })).toThrow(/too big/);
  });

  it('keeps file records apart from proposal records', () => {
    const p = make();
    expect(sa.proposalFilePath(p.id, '/index.html').startsWith(sa.PROPOSALS_PREFIX)).toBe(false);
    expect(sa.proposalFilePath(p.id, '/index.html')).toBe(sa.PROPOSAL_FILES_PREFIX + p.id + '/index.html');
  });

  it('lists open ones from people still in the Space, for drives still in it', () => {
    const p = make();
    const gone = { ...make({ memberId: '9'.repeat(32) }), id: 'zzzzzzzzzz' };
    const done = sa.answered({ ...p, id: 'yyyyyyyyyy' }, { approve: true, by: OWNER.memberId });
    expect(sa.openProposals([p, gone, done], members, [D]).map((x) => x.id)).toEqual([p.id]);
    expect(sa.openProposals([p], members, [D2])).toEqual([]);
  });

  it('is answered by someone who edits the app, not by its sender', () => {
    const p = make();
    const a = sa.makeAccess({ drive: D, everyone: 'approve' });
    expect(sa.canAnswer(a, OWNER, p)).toBe(true);
    expect(sa.canAnswer(a, BO, p)).toBe(false);
    expect(sa.canAnswer(null, BO, p)).toBe(true);
    expect(sa.canAnswer(null, ANA, p)).toBe(false);
  });

  it('clears answered ones after 30 days', () => {
    const p = sa.answered(make(), { approve: false, by: OWNER.memberId }, '2026-01-01T00:00:00.000Z');
    expect(sa.staleProposals([p], Date.parse('2026-01-20'))).toHaveLength(0);
    expect(sa.staleProposals([p], Date.parse('2026-02-05'))).toHaveLength(1);
  });

  it('shows on the home page as Needs you', () => {
    const p = make({ note: 'New chore list' });
    const [w] = waiting({ proposals: [p] });
    expect(w.kind).toBe('proposal');
    expect(w.title).toBe('Ana sent changes to Chores');
    expect(w.body).toBe('“New chore list”');
    expect(w.url).toBe('nomad://library/sharing#proposal=' + p.id);
  });
});

describe('copies', () => {
  it('My Library’s levels match the shared ones', () => {
    const src = readFileSync(new URL('../../app/userland/library/js/views/space-apps.js', import.meta.url), 'utf8');
    expect(src).toContain(`export const LEVELS = ${JSON.stringify(sa.APP_LEVELS).replace(/"/g, "'").replace(/,/g, ', ')};`);
    for (const [k, v] of Object.entries(sa.LEVEL_LABELS)) expect(src).toContain(`${k}: '${v}'`);
  });
});
