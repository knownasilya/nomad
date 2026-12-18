// A paired phone's Space list follows the Vault (mobile/lib/spacesMerge.ts, run by useSpaces.ts).
import { describe, it, expect } from 'vitest'
import { mergeVaultSpaces, pickVaultPersonal, PERSONAL_ID } from '../../mobile/lib/spacesMerge.ts'

const A = 'a'.repeat(64)
const B = 'b'.repeat(64)
const C = 'c'.repeat(64)
const P = 'f'.repeat(64)

const personal = (extra = {}) => ({ id: PERSONAL_ID, name: 'Personal', icon: 'home', color: '#6c6cff', sortOrder: 0, createdAt: 1, source: 'local', ...extra })
const local = (key, name, extra = {}) => ({ id: key, name, icon: 'circle', color: '#e85d4a', rootDriveKey: key, rootDriveUrl: `hyper://${key}/`, ns: 'ns-' + name, sortOrder: 1, createdAt: 1, source: 'local', ...extra })
const rec = (key, name, extra = {}) => ({ rootDriveKey: key, name, icon: 'circle', color: '#3ab36e', createdAt: '2026-01-01T00:00:00Z', ...extra })

describe('pickVaultPersonal', () => {
  it('prefers the personal flag, then originId 1, then the name', () => {
    expect(pickVaultPersonal([rec(A, 'Personal'), rec(B, 'Home', { originId: 1 }), rec(C, 'Mine', { personal: true })]).rootDriveKey).toBe(C)
    expect(pickVaultPersonal([rec(A, 'Personal'), rec(B, 'Home', { originId: 1 })]).rootDriveKey).toBe(B)
    expect(pickVaultPersonal([rec(A, 'Work'), rec(B, 'personal')]).rootDriveKey).toBe(B)
    expect(pickVaultPersonal([rec(A, 'Work')])).toBe(null)
  })

  it('takes the oldest when several Devices published one', () => {
    const list = [rec(A, 'Personal', { originId: 1, createdAt: '2026-05-01T00:00:00Z' }), rec(B, 'Personal', { originId: 1, createdAt: '2026-02-01T00:00:00Z' })]
    expect(pickVaultPersonal(list).rootDriveKey).toBe(B)
  })

  it('reads desktop’s numeric-ms createdAt as a time', () => {
    // Desktop writes its Space's numeric-ms created_at; Date.parse of a number is NaN, which made
    // every record tie for "oldest" and the choice fall to the order records came back in (#349).
    const list = [rec(B, 'Personal', { personal: true, createdAt: 200 }), rec(A, 'Personal', { personal: true, createdAt: 100 })]
    expect(pickVaultPersonal(list).rootDriveKey).toBe(A)
  })

  it('compares numeric-ms and ISO dates in one list', () => {
    const list = [
      rec(A, 'Personal', { personal: true, createdAt: '2026-06-01T00:00:00Z' }),
      rec(B, 'Personal', { personal: true, createdAt: Date.UTC(2026, 0, 1) }),
    ]
    expect(pickVaultPersonal(list).rootDriveKey).toBe(B) // Jan 2026 (numeric) is older than Jun 2026 (ISO)
  })

  it('breaks a tie by Root Drive key, the same on every Device and every sync', () => {
    const list = [rec(B, 'Personal', { personal: true }), rec(A, 'Personal', { personal: true })]
    expect(pickVaultPersonal(list).rootDriveKey).toBe(A)
    expect(pickVaultPersonal(list.slice().reverse()).rootDriveKey).toBe(A)
  })

  it('keeps the phone’s current Personal when the choice is a tie', () => {
    // A two-Personal Vault (before the guard) must not make the phone bounce between the two on
    // every sync: the one it already follows wins among records of equal age.
    const list = [rec(A, 'Personal', { personal: true }), rec(B, 'Personal', { personal: true })]
    expect(pickVaultPersonal(list, B).rootDriveKey).toBe(B)
    expect(pickVaultPersonal(list, C).rootDriveKey).toBe(A) // not a candidate: smallest key
  })

  it('takes a strictly older Personal over the one the phone follows', () => {
    // The phone was repointed to a newcomer’s copy; the older record is the truth, so the pick
    // doesn't yield to the current one when the ages differ.
    const list = [rec(B, 'Personal', { personal: true, createdAt: 200 }), rec(A, 'Personal', { personal: true, createdAt: 100 })]
    expect(pickVaultPersonal(list, B).rootDriveKey).toBe(A)
  })
})

describe('mergeVaultSpaces', () => {
  it('changes nothing while the index is empty', () => {
    const prev = [personal(), local(A, 'Trips')]
    const res = mergeVaultSpaces(prev, [])
    expect(res.changed).toBe(false)
    expect(res.next).toBe(prev)
    expect(res.toPublish).toEqual([])
  })

  it('gives the phone Personal the Vault Personal Root Drive and keeps its id', () => {
    const res = mergeVaultSpaces([personal()], [rec(P, 'Personal', { originId: 1, icon: 'home', color: '#6c6cff' })])
    expect(res.changed).toBe(true)
    expect(res.next).toHaveLength(1)
    expect(res.next[0]).toMatchObject({ id: PERSONAL_ID, rootDriveKey: P, rootDriveUrl: `hyper://${P}/`, ns: undefined })
  })

  it('replaces a Root Drive the phone made for its Personal before pairing', () => {
    const res = mergeVaultSpaces([personal({ rootDriveKey: A, rootDriveUrl: `hyper://${A}/`, ns: 'mine' })], [rec(P, 'Personal', { personal: true })])
    expect(res.next[0]).toMatchObject({ id: PERSONAL_ID, rootDriveKey: P, ns: undefined })
    expect(res.toPublish).toEqual([])
  })

  it('folds an earlier second copy of the Vault Personal into the phone Personal', () => {
    const dup = { ...local(P, 'Personal'), id: P, ns: undefined, source: 'vault' }
    const res = mergeVaultSpaces([personal(), dup], [rec(P, 'Personal', { originId: 1 })])
    expect(res.next.map((s) => s.id)).toEqual([PERSONAL_ID])
    expect(res.next[0].rootDriveKey).toBe(P)
    expect(res.dropped).toEqual([P])
  })

  it('adds the Vault Spaces the phone lacks and skips movedTo pointers', () => {
    const res = mergeVaultSpaces([personal()], [rec(P, 'Personal', { originId: 1 }), rec(B, 'Work'), { rootDriveKey: C, movedTo: B }])
    expect(res.next.map((s) => [s.id, s.name, s.source])).toEqual([[PERSONAL_ID, 'Personal', 'local'], [B, 'Work', 'vault']])
  })

  it('takes names, icons and colors from the Vault', () => {
    const res = mergeVaultSpaces([personal({ rootDriveKey: P }), local(A, 'Trips')], [rec(P, 'Personal', { originId: 1 }), rec(A, 'Travel', { color: '#2b9fd4' })])
    expect(res.next[1]).toMatchObject({ name: 'Travel', color: '#2b9fd4', ns: 'ns-Trips' })
  })

  it('publishes the Spaces the phone made before pairing, never its Personal', () => {
    const res = mergeVaultSpaces([personal({ rootDriveKey: A, ns: 'mine' }), local(B, 'Trips'), { ...local(C, 'Old'), source: 'vault' }], [rec(B.replace(/b/g, 'd'), 'Work')])
    expect(res.toPublish.map((s) => s.rootDriveKey)).toEqual([B])
  })

  it('drops a Space deleted on another Device and never publishes it again', () => {
    const tomb = { rootDriveKey: A, deleted: true, deletedAt: '2026-11-06T00:00:00Z' }
    const res = mergeVaultSpaces([personal({ rootDriveKey: P }), local(A, 'Trips'), { ...local(B, 'Work'), source: 'vault' }], [rec(P, 'Personal', { originId: 1 }), tomb, rec(B, 'Work')])
    expect(res.next.map((s) => s.id)).toEqual([PERSONAL_ID, B])
    expect(res.dropped).toEqual([A])
    expect(res.toPublish).toEqual([])
  })

  it('never adds a tombstone or drops the phone Personal for one', () => {
    const res = mergeVaultSpaces([personal({ rootDriveKey: P })], [rec(P, 'Personal', { originId: 1 }), { rootDriveKey: C, deleted: true }, { rootDriveKey: P, deleted: true }])
    expect(res.next.map((s) => s.id)).toEqual([PERSONAL_ID])
    expect(res.dropped).toEqual([])
  })

  it('repoints a Space whose Root Drive moved', () => {
    const res = mergeVaultSpaces([personal({ rootDriveKey: P }), { ...local(A, 'Trips'), source: 'vault' }], [rec(P, 'Personal', { originId: 1 }), { rootDriveKey: A, movedTo: B }, rec(B, 'Trips')])
    expect(res.next[1]).toMatchObject({ id: A, rootDriveKey: B, rootDriveUrl: `hyper://${B}/` })
    expect(res.next).toHaveLength(2)
  })

  it('is stable once in step', () => {
    const vault = [rec(P, 'Personal', { originId: 1 }), rec(B, 'Work')]
    const first = mergeVaultSpaces([personal()], vault, 5)
    const second = mergeVaultSpaces(first.next, vault, 6)
    expect(second.changed).toBe(false)
    expect(second.next).toBe(first.next)
  })

  it('comes home from a second Personal a newcomer published (#349)', () => {
    // Two Devices published a Personal before the Vault guard: the phone ended up on the
    // newcomer's (newer) copy. The older record is the truth, so the phone repoints back to it
    // and folds a stray local copy of the newcomer's Root Drive away.
    const vault = [
      rec(P, 'Personal', { personal: true, createdAt: 100 }), // the original, older
      rec(A, 'Personal', { personal: true, createdAt: 200 }), // a newcomer's, published before the guard
    ]
    const res = mergeVaultSpaces([personal({ rootDriveKey: A, rootDriveUrl: `hyper://${A}/` }), local(P, 'Personal')], vault, 5)
    expect(res.next.find((s) => s.id === PERSONAL_ID)).toMatchObject({ rootDriveKey: P, ns: undefined })
    expect(res.dropped).toEqual([P])
    expect(res.toPublish).toEqual([])
  })

  it('does not bounce between two equally old Personals', () => {
    // The Vault still lists both (a two-Personal Vault from before the guard), equally old: the
    // phone stays where it is no matter which order the records come back in.
    const vault = [rec(A, 'Personal', { personal: true }), rec(B, 'Personal', { personal: true })]
    const prev = [
      personal({ rootDriveKey: B, icon: 'circle', color: '#3ab36e' }),
      { ...local(A, 'Personal', { color: '#3ab36e' }), source: 'vault', ns: undefined },
    ]
    const first = mergeVaultSpaces(prev, vault, 5)
    expect(first.changed).toBe(false)
    const second = mergeVaultSpaces(first.next, [rec(B, 'Personal', { personal: true }), rec(A, 'Personal', { personal: true })], 6)
    expect(second.next.find((s) => s.id === PERSONAL_ID).rootDriveKey).toBe(B)
  })
})
