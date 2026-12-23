// One Personal Space across the user's computers (app/lib/personal-merge.ts).
import { describe, it, expect } from 'vitest'
import {
  pickVaultPersonal,
  personalMergePlan,
  movedPath,
  mergePinLists,
  staleMovedCopies,
  SPACE_KEYED_PREFIXES,
} from '../../app/lib/personal-merge.ts'
import { pickVaultPersonal as phonePick, mergeVaultSpaces, PERSONAL_ID } from '../../mobile/lib/spacesMerge.ts'
import { spaceLibPrefix, notesPrefix } from '../../shared/vault-apps.mjs'
import { vaultRoot } from '../../shared/assets.mjs'
import { HOME_SPACES_PREFIX } from '../../shared/home-layout.mjs'
import { sessionsPrefix } from '../../shared/personas.mjs'

const A = 'a'.repeat(64)
const B = 'b'.repeat(64)
const C = 'c'.repeat(64)
const rec = (key, name, extra = {}) => ({ rootDriveKey: key, name, icon: 'circle', color: '#3ab36e', createdAt: '2026-01-01T00:00:00Z', ...extra })
const space = (id, key) => ({ id, root_drive_url: key ? `hyper://${key}/` : null })

describe('pickVaultPersonal', () => {
  const cases = [
    [rec(A, 'Personal'), rec(B, 'Home', { originId: 1 }), rec(C, 'Mine', { personal: true })],
    [rec(A, 'Personal', { originId: 1, createdAt: '2026-05-01T00:00:00Z' }), rec(B, 'Personal', { originId: 1, createdAt: '2026-02-01T00:00:00Z' })],
    [rec(B, 'Personal', { personal: true, createdAt: 200 }), rec(A, 'Personal', { personal: true, createdAt: 100 })],
    [rec(B, 'Personal', { personal: true }), rec(A, 'Personal', { personal: true })],
    [rec(C, 'Personal', { personal: true }), rec(B, 'Personal', { personal: true })],
    [rec(A, 'Work')],
  ]

  it('picks what the phone picks, so no two Devices merge into different ones', () => {
    for (const list of cases) {
      for (const current of [undefined, A, B, C]) {
        const mine = pickVaultPersonal(list, current)?.rootDriveKey ?? null
        const phone = phonePick(list, current)?.rootDriveKey ?? null
        expect(mine).toBe(phone)
      }
    }
  })

  it('skips move pointers and tombstones', () => {
    const list = [rec(A, 'Personal', { personal: true, movedTo: B }), rec(C, 'Personal', { personal: true, deleted: true }), rec(B, 'Personal', { personal: true })]
    expect(pickVaultPersonal(list).rootDriveKey).toBe(B)
  })
})

describe('personalMergePlan', () => {
  it('merges this computer’s own Personal into the Vault’s, folding the local copy', () => {
    const plan = personalMergePlan([rec(A, 'Personal', { personal: true, color: '#111111' }), rec(C, 'Work')], B, [space(1, B), space(2, C), space(3, A)])
    expect(plan).toEqual({ from: B, into: A, name: 'Personal', color: '#111111', icon: 'circle', copies: [3] })
  })

  it('does nothing when this computer’s Personal is the Vault’s', () => {
    expect(personalMergePlan([rec(A, 'Personal', { personal: true })], A, [space(1, A)])).toBe(null)
  })

  it('does nothing before the Vault has a Personal, or before this computer has one', () => {
    expect(personalMergePlan([rec(C, 'Work')], B, [space(1, B)])).toBe(null)
    expect(personalMergePlan([], B, [space(1, B)])).toBe(null)
    expect(personalMergePlan([rec(A, 'Personal', { personal: true })], null, [])).toBe(null)
  })

  it('in a Vault with two Personals, only the newer one’s computer merges', () => {
    const vault = [rec(A, 'Personal', { personal: true, createdAt: 100 }), rec(B, 'Personal', { personal: true, createdAt: 200 })]
    expect(personalMergePlan(vault, A, [space(1, A), space(2, B)])).toBe(null)
    expect(personalMergePlan(vault, B, [space(1, B), space(2, A)])?.into).toBe(A)
  })

  it('never merges into a shared Space', () => {
    expect(personalMergePlan([rec(A, 'Personal', { personal: true, library: C })], B, [space(1, B)])).toBe(null)
  })
})

describe('movedPath', () => {
  it('re-keys every kind of Space-keyed record', () => {
    for (const path of [
      notesPrefix(B) + 'n1.json',
      spaceLibPrefix(B) + 'names/home.json',
      vaultRoot(B) + 'items/x.json',
      spaceLibPrefix(B) + 'calendar/events/e.json',
      `/.vault/reader/${B}/follows/x.json`,
      `${HOME_SPACES_PREFIX}${B}/layout.json`,
      sessionsPrefix(B, 'p1') + 'h.json',
    ]) {
      expect(movedPath(path, B, A)).toBe(path.replace(B, A))
    }
    expect(SPACE_KEYED_PREFIXES).toContain(HOME_SPACES_PREFIX)
  })

  it('leaves the user’s own records and other Spaces’ alone', () => {
    expect(movedPath('/.vault/notes/n1.json', B, A)).toBe(null)
    expect(movedPath(notesPrefix(C) + 'n1.json', B, A)).toBe(null)
    expect(movedPath('/.vault/messages/p/c/m.json', B, A)).toBe(null)
  })
})

describe('mergePinLists', () => {
  it('keeps the target’s order and adds the source’s new pins', () => {
    expect(mergePinLists(['https://a/', 'https://b/'], ['https://b/', 'https://c/'])).toEqual(['https://a/', 'https://b/', 'https://c/'])
    expect(mergePinLists([], ['https://c/'])).toEqual(['https://c/'])
  })
})

describe('staleMovedCopies', () => {
  it('folds a copy of a Space that moved to one already here', () => {
    const vault = [{ rootDriveKey: B, movedTo: A }, rec(A, 'Personal', { personal: true })]
    expect(staleMovedCopies(vault, [space(1, A), space(4, B)])).toEqual([{ id: 4, into: 1 }])
  })

  it('leaves a moved Space this Device doesn’t have the target of (it is repointed instead)', () => {
    expect(staleMovedCopies([{ rootDriveKey: B, movedTo: A }], [space(1, C), space(4, B)])).toEqual([])
  })

  it('never folds Space 1', () => {
    expect(staleMovedCopies([{ rootDriveKey: B, movedTo: A }], [space(1, B), space(2, A)])).toEqual([])
  })
})

describe('the phone drops a copy of a merged Personal', () => {
  it('drops a Space whose Root Drive moved to one it already has', () => {
    const prev = [
      { id: PERSONAL_ID, name: 'Personal', rootDriveKey: A, rootDriveUrl: `hyper://${A}/`, createdAt: 1, source: 'local' },
      { id: B, name: 'Personal', rootDriveKey: B, rootDriveUrl: `hyper://${B}/`, createdAt: 1, source: 'vault' },
    ]
    const res = mergeVaultSpaces(prev, [rec(A, 'Personal', { personal: true }), { rootDriveKey: B, movedTo: A }])
    expect(res.next.map((s) => s.id)).toEqual([PERSONAL_ID])
    expect(res.dropped).toContain(B)
  })
})
