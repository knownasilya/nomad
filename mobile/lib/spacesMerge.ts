// Pure rules for how a paired phone's Space list follows the Vault (useSpaces.ts runs them). Once the
// phone is in a Vault it has no Spaces of its own: it shows the Vault's, and the Spaces it made before
// pairing are published into the Vault so the user's other Devices get them too.

export interface MergeSpace {
  id: string
  name: string
  icon: string
  color: string
  rootDriveKey?: string
  rootDriveUrl?: string
  ns?: string
  sortOrder: number
  createdAt: number
  source: 'local' | 'vault'
}

export interface MergeVaultSpace {
  rootDriveKey: string
  name?: string
  icon?: string
  color?: string
  movedTo?: string
  deleted?: boolean // a tombstone: the Space was deleted or left on one of the user's Devices
  personal?: boolean // set by desktop on its default Personal Space
  originId?: number | string // desktop's local Space id (1 is its Personal), a hint only
  createdAt?: string | number // an ISO date (the phone, older desktops) or numeric ms (desktop's space record)
}

export const PERSONAL_ID = 'personal'
const FALLBACK_COLOR = '#6c6cff'

// A Vault record's createdAt as a timestamp. Desktop writes its Space's numeric-ms created_at; the
// phone and older desktops write an ISO string. Date.parse of a number is NaN, which made every
// record tie for "oldest" and the choice fall to the order records came back in — a phone could
// repoint its Personal to whichever newcomer synced last (#349). Read both shapes.
const time = (s?: string | number) => {
  if (typeof s === 'number') return Number.isFinite(s) ? s : Infinity
  const t = s ? Date.parse(String(s)) : NaN
  return Number.isFinite(t) ? t : Infinity
}

// The Vault's Personal Space: the one desktop marks `personal` (or, from a desktop before that
// flag, originId 1), else one named Personal. The oldest wins when several Devices published one.
// `currentKey` is the phone's Personal's Root Drive key: among records of equal age (a tie, or
// times this can't read) the one the phone already follows wins, so a two-Personal Vault can't
// make it bounce between them on every sync; otherwise the smallest key breaks the tie, the same
// choice on every Device and every sync (#349).
export function pickVaultPersonal<T extends MergeVaultSpace> (live: T[], currentKey?: string): T | null {
  const oldest = (list: T[]) =>
    list
      .slice()
      .sort((a, b) => {
        const ta = time(a.createdAt)
        const tb = time(b.createdAt)
        if (ta !== tb) return ta - tb
        if (currentKey && (a.rootDriveKey === currentKey || b.rootDriveKey === currentKey))
          return a.rootDriveKey === currentKey ? -1 : 1
        return a.rootDriveKey < b.rootDriveKey ? -1 : a.rootDriveKey > b.rootDriveKey ? 1 : 0
      })[0] || null
  return oldest(live.filter((vs) => vs.personal === true)) ||
    oldest(live.filter((vs) => Number(vs.originId) === 1)) ||
    oldest(live.filter((vs) => (vs.name || '').trim().toLowerCase() === 'personal'))
}

export interface MergeResult<S extends MergeSpace> {
  next: S[]
  changed: boolean
  // The phone's own Spaces that the Vault doesn't list yet. The caller publishes them when the
  // Vault is writable here.
  toPublish: S[]
  // Ids that left the list (a second copy of the Vault's Personal, or a Space deleted on another
  // Device). The caller moves off them.
  dropped: string[]
}

// Bring `prev` (the phone's list) in line with the Vault's Space index. `vaultSpaces` is every
// record, `movedTo` pointers and tombstones (`deleted`, shared/space-records.mjs) included. An empty
// index (not replicated yet) changes nothing.
export function mergeVaultSpaces<S extends MergeSpace> (prev: S[], vaultSpaces: MergeVaultSpace[], now = Date.now()): MergeResult<S> {
  const live = vaultSpaces.filter((vs) => vs.rootDriveKey && !vs.movedTo && !vs.deleted)
  if (!live.length) return { next: prev, changed: false, toPublish: [], dropped: [] }
  const byKey = new Map(live.map((vs) => [vs.rootDriveKey, vs]))
  // A Space whose Root Drive got a new key on another device: old key -> new key.
  const moves = new Map(vaultSpaces.filter((vs) => vs.movedTo).map((vs) => [vs.rootDriveKey, vs.movedTo!]))
  let changed = false
  const dropped: string[] = []

  // Repoint local copies in place. The id stays, so the Space keeps its tabs and history. A copy
  // whose Space moved to one the phone already has (a computer's own Personal merged into the
  // Vault's, app/lib/personal-merge.ts) is the same Space twice, so it goes.
  let list = prev.flatMap((s) => {
    const to = s.rootDriveKey && moves.get(s.rootDriveKey)
    if (!to) return [s]
    if (prev.some((o) => o.rootDriveKey === to)) {
      if (s.id === PERSONAL_ID) return [s]
      dropped.push(s.id)
      changed = true
      return []
    }
    changed = true
    return [{ ...s, rootDriveKey: to, rootDriveUrl: `hyper://${to}/`, ns: undefined }]
  })

  // A Space deleted (or left) on another Device goes from here too. Never the phone's Personal.
  const gone = new Set(vaultSpaces.filter((vs) => vs.deleted && vs.rootDriveKey).map((vs) => vs.rootDriveKey))
  if (gone.size) {
    list = list.filter((s) => {
      if (s.id === PERSONAL_ID || !s.rootDriveKey || !gone.has(s.rootDriveKey)) return true
      dropped.push(s.id)
      changed = true
      return false
    })
  }

  // The phone's Personal is the Vault's Personal. It keeps its id (and so its tabs and history);
  // an earlier sync's second copy of the Vault's Personal goes. The phone's current key is offered
  // to the pick as the tie-breaker: a strictly older Vault Personal still wins, so a phone left
  // pointing at a newcomer's copy (a two-Personal Vault from before the guard) comes home (#349).
  const personal = list.find((s) => s.id === PERSONAL_ID)
  const vp = pickVaultPersonal(live, personal?.rootDriveKey)
  if (vp && personal && personal.rootDriveKey !== vp.rootDriveKey) {
    list = list.flatMap((s) => {
      if (s.id === PERSONAL_ID) return [{ ...s, rootDriveKey: vp.rootDriveKey, rootDriveUrl: `hyper://${vp.rootDriveKey}/`, ns: undefined }]
      if (s.rootDriveKey === vp.rootDriveKey) { dropped.push(s.id); return [] }
      return [s]
    })
    changed = true
  }

  // Names, icons and colors follow the Vault.
  list = list.map((s) => {
    const vs = s.rootDriveKey ? byKey.get(s.rootDriveKey) : undefined
    if (!vs) return s
    const name = vs.name || s.name
    const icon = vs.icon || s.icon
    const color = vs.color || s.color
    if (name === s.name && icon === s.icon && color === s.color) return s
    changed = true
    return { ...s, name, icon, color }
  })

  // The Vault's Spaces this phone doesn't have yet.
  const have = new Set(list.map((s) => s.rootDriveKey).filter(Boolean) as string[])
  live.forEach((vs, i) => {
    if (have.has(vs.rootDriveKey)) return
    have.add(vs.rootDriveKey)
    list.push({
      id: vs.rootDriveKey,
      name: vs.name || 'Space',
      icon: vs.icon || 'circle',
      color: vs.color || FALLBACK_COLOR,
      rootDriveKey: vs.rootDriveKey,
      rootDriveUrl: `hyper://${vs.rootDriveKey}/`,
      sortOrder: prev.length + i,
      createdAt: now,
      source: 'vault'
    } as S)
    changed = true
  })

  // Spaces made on this phone before it paired (or while the Vault was still opening) go into the
  // Vault. Never the phone's Personal: that one is the Vault's.
  const toPublish = list.filter((s) => s.id !== PERSONAL_ID && s.source === 'local' && s.rootDriveKey && !byKey.has(s.rootDriveKey) && !gone.has(s.rootDriveKey))

  return { next: changed ? list : prev, changed, toPublish, dropped }
}
