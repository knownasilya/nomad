// Renaming, recoloring and deleting a Space (shared/space-records.mjs): the rules desktop's Spaces
// menu and the phone's Space switcher share, and the tombstone a deleted Space leaves in the Vault.
import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'
import {
  SPACE_COLORS,
  SPACE_NAME_MAX,
  cleanSpaceName,
  spaceEditError,
  editSpaceRecord,
  deletedSpace,
  isDeletedSpace,
  isLiveSpace,
  removeKind,
  personalTaken,
} from '../../shared/space-records.mjs'
import { SPACE_COLORS as PHONE_COLORS, SPACE_NAME_MAX as PHONE_MAX, cleanSpaceName as phoneClean } from '../../mobile/lib/spaceRules.ts'

const K = 'a'.repeat(64)
const K2 = 'b'.repeat(64)

describe('space names and colors', () => {
  it('tidies a name and caps its length', () => {
    expect(cleanSpaceName('  Work   stuff ')).toBe('Work stuff')
    expect(cleanSpaceName('x'.repeat(100))).toHaveLength(SPACE_NAME_MAX)
    expect(cleanSpaceName('   ')).toBe('')
    expect(cleanSpaceName(undefined)).toBe('')
  })

  it('refuses an empty name or a color that is not a hex color', () => {
    expect(spaceEditError({ name: ' ' })).toMatch(/name/)
    expect(spaceEditError({ color: 'red' })).toMatch(/color/)
    expect(spaceEditError({ name: 'Home', color: '#3AB36E' })).toBe(null)
    expect(spaceEditError({})).toBe(null)
  })

  it('applies only the fields given and keeps the rest of the record', () => {
    const rec = { rootDriveKey: K, name: 'Work', icon: 'circle', color: '#6c6cff', library: 'b'.repeat(64) }
    expect(editSpaceRecord(rec, { name: ' Jobs ' })).toEqual({ ...rec, name: 'Jobs' })
    expect(editSpaceRecord(rec, { color: '#E85D4A' })).toEqual({ ...rec, color: '#e85d4a' })
  })

  it('keeps the phone in step with desktop', () => {
    expect(PHONE_COLORS).toEqual(SPACE_COLORS)
    expect(PHONE_MAX).toBe(SPACE_NAME_MAX)
    for (const name of ['  Work   stuff ', 'x'.repeat(100), '', 'Café  ☕ ']) expect(phoneClean(name)).toBe(cleanSpaceName(name))
  })
})

describe('deleting a Space', () => {
  it('leaves a tombstone with nothing but its key', () => {
    const t = deletedSpace(K, new Date('2026-11-06T12:00:00Z'))
    expect(t).toEqual({ rootDriveKey: K, deleted: true, deletedAt: '2026-11-06T12:00:00.000Z' })
    expect(isDeletedSpace(t)).toBe(true)
    expect(isLiveSpace(t)).toBe(false)
  })

  it('tells live Spaces from move pointers and tombstones', () => {
    expect(isLiveSpace({ rootDriveKey: K, name: 'Work' })).toBe(true)
    expect(isLiveSpace({ rootDriveKey: K, movedTo: 'b'.repeat(64) })).toBe(false)
    expect(isLiveSpace(null)).toBe(false)
    expect(isDeletedSpace({ rootDriveKey: K, deleted: 'yes' })).toBe(false)
  })

  it('leaves a shared Space and deletes the rest, never the Personal one', () => {
    expect(removeKind({ rootDriveKey: K, library: 'b'.repeat(64), role: 'viewer' })).toBe('leave')
    expect(removeKind({ rootDriveKey: K })).toBe('delete')
    expect(removeKind(null)).toBe('delete')
    expect(removeKind({ rootDriveKey: K }, { personal: true })).toBe(null)
  })
})

describe('personalTaken', () => {
  // The Vault holds exactly one Personal Space (#349): a Device that joined must not index its own
  // default Space (id 1) under a second key, or every other Device has two Personals to choose
  // between and one picking the newcomer moves the user's tabs and recent sites to its Space.
  it('is false while no other record is the Personal', () => {
    expect(personalTaken([], K)).toBe(false)
    expect(personalTaken(undefined, K)).toBe(false)
    expect(personalTaken([{ rootDriveKey: K, personal: true }], K)).toBe(false) // this Device's own record
    expect(personalTaken([{ rootDriveKey: K2, name: 'Personal' }], K)).toBe(false) // a name is not the flag
  })

  it('is true once another Device published the Personal', () => {
    expect(personalTaken([{ rootDriveKey: K2, personal: true }], K)).toBe(true)
    expect(personalTaken([{ rootDriveKey: K2, originId: 1 }], K)).toBe(true) // a pre-flag desktop
    expect(personalTaken([{ rootDriveKey: K2, originId: '1' }], K)).toBe(true)
  })

  it('ignores move pointers and tombstones', () => {
    expect(personalTaken([{ rootDriveKey: K2, personal: true, movedTo: 'c'.repeat(64) }], K)).toBe(false)
    expect(personalTaken([{ rootDriveKey: K2, personal: true, deleted: true }], K)).toBe(false)
  })

  it('registerSpace consults it, so every publisher goes through the guard', () => {
    // publishSpace, syncSpacesToVault and setSpacePersona all reach registerSpace; the guard sits
    // there, so a joined Device's default Space stays out of the Vault wherever it publishes from.
    const src = fs.readFileSync(path.join(process.cwd(), 'app/bg/hyper/vault.ts'), 'utf8')
    const fn = src.slice(src.indexOf('export async function registerSpace'), src.indexOf('export async function publishSpace'))
    expect(fn).toMatch(/space\.id === 1 && personalTaken\(/)
  })
})
