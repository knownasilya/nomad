import { EventEmitter } from 'events';
import * as db from './profile-data-db';
import * as settingsDb from './settings';

// Emits 'changed' after a Space is created, updated or removed, so the Vault can republish this
// Device's Space list (hyper/vault.ts publishOwnSpaces).
export const events = new EventEmitter();

// types
// =

/** A row of the profile DB's `spaces` table. */
export interface Space {
  id: number;
  name: string;
  icon: string;
  color: string;
  /** The Electron session partition, `persist:space-<id>` ('' for Personal). */
  partition: string;
  root_drive_url: string | null;
  sort_order: number;
  created_at: number;
}

export interface SpaceChanges {
  name?: string;
  icon?: string;
  color?: string;
  rootDriveUrl?: string;
}

// globals
// =

var activeSpaceId = 1;
var spacesCache: Space[] = [];

// exported api
// =

export async function setup() {
  spacesCache = await db.all<Space>('SELECT * FROM spaces ORDER BY sort_order ASC, id ASC');
  const stored = await settingsDb.get('active_space_id');
  activeSpaceId = stored ? Number(stored) : 1;

  // ensure active space id is valid
  if (!spacesCache.find((s) => s.id === activeSpaceId)) {
    activeSpaceId = spacesCache[0]?.id || 1;
  }
}

// Called from filesystem.setup() after the root drive URL is known
// The default space's Root Drive is always the profile's root drive. Keep the stored URL in step
// with it: setup recreates the root drive when the old one is unusable, and a stale URL here is what
// the Vault publishes to other Devices. Returns the previous URL when it changed, else null.
export async function backfillDefaultSpaceDrive(rootDriveUrl: string): Promise<string | null> {
  // Always query DB directly — don't rely on the in-memory cache being ready
  const space = await db.get<Space>('SELECT * FROM spaces WHERE id = 1');
  if (space && space.root_drive_url !== rootDriveUrl) {
    await db.run('UPDATE spaces SET root_drive_url = ? WHERE id = 1', [rootDriveUrl]);
    // refresh cache entry
    const cached = spacesCache.find((s) => s.id === 1);
    if (cached) cached.root_drive_url = rootDriveUrl;
    events.emit('changed');
    return space.root_drive_url || null;
  }
  return null;
}

export async function list(): Promise<Space[]> {
  spacesCache = await db.all<Space>('SELECT * FROM spaces ORDER BY sort_order ASC, id ASC');
  return spacesCache;
}

export async function get(id: number): Promise<Space | undefined> {
  return db.get<Space>('SELECT * FROM spaces WHERE id = ?', [id]);
}

export function getCachedAll(): Space[] {
  return spacesCache;
}

export function getCachedActiveId(): number {
  return activeSpaceId;
}

export function getCachedActive(): Space | null {
  return spacesCache.find((s) => s.id === activeSpaceId) || spacesCache[0] || null;
}

export async function getActive(): Promise<Space | undefined> {
  return get(activeSpaceId);
}

export async function setActive(id: number | string): Promise<Space> {
  const spaceId = Number(id);
  const space = await get(spaceId);
  if (!space) throw new Error('Space not found: ' + spaceId);
  activeSpaceId = spaceId;
  await settingsDb.set('active_space_id', String(spaceId));
  // refresh cache
  spacesCache = await db.all<Space>('SELECT * FROM spaces ORDER BY sort_order ASC, id ASC');
  return space;
}

export async function create({
  name,
  icon = 'circle',
  color = '#6c6cff',
}: {
  name: string;
  icon?: string;
  color?: string;
}): Promise<Space> {
  // The root_drive_url is set later by filesystem after the drive is created
  const result = await db.run(
    'INSERT INTO spaces (name, icon, color, partition, created_at) VALUES (?, ?, ?, ?, ?)',
    [name, icon, color, '__pending__', Date.now()]
  );
  const id = result.lastID;
  // Update partition now that we have the id
  await db.run('UPDATE spaces SET partition = ? WHERE id = ?', [`persist:space-${id}`, id]);
  const space = await get(id);
  spacesCache = await db.all<Space>('SELECT * FROM spaces ORDER BY sort_order ASC, id ASC');
  events.emit('changed');
  return space;
}

export async function update(
  id: number,
  { name, icon, color, rootDriveUrl }: SpaceChanges
): Promise<Space | undefined> {
  const fields: string[] = [];
  const values: unknown[] = [];
  if (name !== undefined) {
    fields.push('name = ?');
    values.push(name);
  }
  if (icon !== undefined) {
    fields.push('icon = ?');
    values.push(icon);
  }
  if (color !== undefined) {
    fields.push('color = ?');
    values.push(color);
  }
  if (rootDriveUrl !== undefined) {
    fields.push('root_drive_url = ?');
    values.push(rootDriveUrl);
  }
  if (!fields.length) return get(id);
  values.push(id);
  await db.run(`UPDATE spaces SET ${fields.join(', ')} WHERE id = ?`, values);
  const space = await get(id);
  // update cache
  const idx = spacesCache.findIndex((s) => s.id === id);
  if (idx !== -1) spacesCache[idx] = space;
  events.emit('changed');
  return space;
}

export async function remove(id: number): Promise<void> {
  if (id === 1) throw new Error('Cannot delete the Personal space');
  await db.run('DELETE FROM spaces WHERE id = ?', [id]);
  spacesCache = spacesCache.filter((s) => s.id !== id);
  if (activeSpaceId === id) {
    await setActive(1);
  }
  events.emit('changed');
}
