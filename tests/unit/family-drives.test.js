// Family-only drive records and rules (shared/family-drives.mjs, ADR-0054 §2).

import { describe, it, expect } from 'vitest'
import {
  makeFamilyDrive, isFamilyDrive, vaultFamilyPath, libFamilyPath, driveOfPath, familyScopes,
  switchError, familyWords, listedFor, recordsToMove, spaceScope, scopeLibrary, VAULT_SCOPE
} from '../../shared/family-drives.mjs'

const D = 'd1'.repeat(32)
const D2 = 'd2'.repeat(32)
const S = '5a'.repeat(32)
const L = '1b'.repeat(32)

describe('family drive records', () => {
  it('makes and checks a record', () => {
    const r = makeFamilyDrive({ drive: D, space: S, by: 'me' }, '2026-12-12T00:00:00.000Z')
    expect(r).toEqual({ type: 'nomad/family-drive', drive: D, space: S, by: 'me', at: '2026-12-12T00:00:00.000Z' })
    expect(isFamilyDrive(r)).toBe(true)
    expect(isFamilyDrive({ ...r, drive: 'x' })).toBe(false)
    expect(() => makeFamilyDrive({ drive: 'nope' })).toThrow()
  })

  it('has a path in the Vault and in a Library', () => {
    expect(vaultFamilyPath(D)).toBe('/.vault/family-drives/' + D + '.json')
    expect(libFamilyPath(D)).toBe('/.space/family-drives/' + D + '.json')
    expect(driveOfPath(libFamilyPath(D))).toBe(D)
    expect(driveOfPath('/other.json')).toBe(null)
  })

  it('names scopes', () => {
    expect(spaceScope(L)).toBe('space:' + L)
    expect(scopeLibrary('space:' + L)).toBe(L)
    expect(scopeLibrary(VAULT_SCOPE)).toBe(null)
  })
})

describe('familyScopes', () => {
  it('gives an own drive the Vault, a shared one the Vault and its Space', () => {
    const m = familyScopes(
      [makeFamilyDrive({ drive: D }), { type: 'junk' }],
      [{ library: L, records: [makeFamilyDrive({ drive: D2 })] }]
    )
    expect(m.get(D)).toEqual(['vault'])
    expect(m.get(D2)).toEqual(['vault', 'space:' + L])
  })

  it('takes the Library’s when both have it', () => {
    const m = familyScopes([makeFamilyDrive({ drive: D })], [{ library: L, records: [makeFamilyDrive({ drive: D })] }])
    expect(m.get(D)).toEqual(['vault', 'space:' + L])
  })
})

describe('who can flip it, and who may prove', () => {
  it('needs a library drive, an Autobase, and an editor in a shared Space', () => {
    expect(switchError({ inSpace: false, autobase: true })).toMatch(/library/)
    expect(switchError({ inSpace: true, autobase: false })).toMatch(/version/)
    expect(switchError({ inSpace: true, autobase: true, shared: true, role: 'viewer' })).toMatch(/edit/)
    expect(switchError({ inSpace: true, autobase: true, shared: true, role: 'editor' })).toBe(null)
    expect(switchError({ inSpace: true, autobase: true })).toBe(null)
  })

  it('says who the family is', () => {
    expect(familyWords()).toBe('your devices')
    expect(familyWords({ shared: true, spaceName: 'Home', members: 4 })).toBe('your devices and the 3 people in Home')
    expect(familyWords({ shared: true, spaceName: 'Home', members: 2 })).toBe('your devices and the person in Home')
  })

  it('lists Devices and Peers for the Vault, member writers for a Space', () => {
    const k = 'ee'.repeat(32)
    expect(listedFor('vault', k, { devices: [k] })).toBe(true)
    expect(listedFor('vault', k, { peers: [k] })).toBe(true)
    expect(listedFor('vault', k, {})).toBe(false)
    expect(listedFor('space:' + L, k, { members: [{ memberId: 'm', writers: [k] }] })).toBe(true)
    expect(listedFor('space:' + L, k, { members: [{ memberId: 'm', writers: [] }] })).toBe(false)
  })

  it('moves an own Space’s records when it is shared', () => {
    const recs = [makeFamilyDrive({ drive: D, space: S }), makeFamilyDrive({ drive: D2, space: 'ff'.repeat(32) })]
    expect(recordsToMove(recs, S).map((r) => r.drive)).toEqual([D])
  })
})
