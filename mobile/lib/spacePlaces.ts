// What the Spaces card shows of the Space you're in, above the list to change Space: its apps, and
// the places in its library worth opening from anywhere (pinned pages, its drives, its bookmarks).
// Everything here is already on the phone (usePersistence, the drive title cache), so the card
// opens at once and asks the backend nothing. components/SpaceSwitcher.tsx draws it.

import type { SavedDrive, SavedSite } from './usePersistence'

export type SpaceApp = 'notes' | 'calendar' | 'assets' | 'reader' | 'chat' | 'contacts' | 'library'

export interface SpaceAppEntry { id: SpaceApp; label: string; icon: string }

const APPS: SpaceAppEntry[] = [
  { id: 'notes', label: 'Notes', icon: 'sticky-note' },
  { id: 'calendar', label: 'Calendar', icon: 'calendar-alt' },
  { id: 'assets', label: 'Assets', icon: 'folder-open' },
  { id: 'chat', label: 'Chat', icon: 'hashtag' },
  { id: 'reader', label: 'Reader', icon: 'rss' },
  { id: 'contacts', label: 'Contacts', icon: 'address-book' },
  { id: 'library', label: 'My Library', icon: 'book' }
]

// The Space's apps. Chat is only for a Space shared with other people (ADR-0051): any other Space
// has none to open.
export function spaceApps (sharedWithPeople: boolean): SpaceAppEntry[] {
  return APPS.filter((a) => a.id !== 'chat' || sharedWithPeople)
}

export const PLACES_LIMIT = { pins: 8, drives: 3, bookmarks: 3 }

export interface SpacePlaces {
  pins: SavedSite[]
  drives: SavedDrive[]
  bookmarks: SavedSite[]
  moreDrives: number // drives not shown here, in My Library
  moreBookmarks: number
}

const sameUrl = (a: string, b: string) => a.replace(/\/+$/, '') === b.replace(/\/+$/, '')

// Pinned pages in their own order; the newest drives and bookmarks, leaving out a bookmark already
// pinned (it is right above).
export function spacePlaces (
  { pins, drives, bookmarks }: { pins: SavedSite[]; drives: SavedDrive[]; bookmarks: SavedSite[] },
  limit = PLACES_LIMIT
): SpacePlaces {
  const shownPins = pins.slice(0, limit.pins)
  const newest = <T extends { ts: number }>(list: T[]) => list.map((x, i) => ({ x, i })).sort((a, b) => (b.x.ts || 0) - (a.x.ts || 0) || a.i - b.i).map(({ x }) => x)
  const allDrives = newest(drives)
  const allBookmarks = newest(bookmarks.filter((b) => !pins.some((p) => sameUrl(p.url, b.url))))
  return {
    pins: shownPins,
    drives: allDrives.slice(0, limit.drives),
    bookmarks: allBookmarks.slice(0, limit.bookmarks),
    moreDrives: Math.max(0, allDrives.length - limit.drives),
    moreBookmarks: Math.max(0, allBookmarks.length - limit.bookmarks)
  }
}

export function isEmpty (p: SpacePlaces) {
  return !p.pins.length && !p.drives.length && !p.bookmarks.length
}
