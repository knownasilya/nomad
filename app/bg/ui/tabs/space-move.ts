// Moving a tab to another Space, from the tab's right-click menu (Move to Space). Each Space has
// its own browser session (its partition), and a page can't change session, so a moved tab's
// pages open again in the new Space: its split view and titles come along, its group doesn't (a
// group belongs to one Space). These are the pure parts; manager.ts `moveTabToSpace` does it.

/** The fields of a Space (dbs/spaces.ts) the menu needs. */
export interface MoveSpace {
  id: number;
  name: string;
  color?: string;
  partition?: string;
}

/** The Spaces a tab in `fromSpaceId` can move to, in the Spaces menu's order. */
export function moveTargets<S extends MoveSpace>(
  spaces: S[],
  fromSpaceId: number,
): S[] {
  return (Array.isArray(spaces) ? spaces : []).filter(
    (s) => s && typeof s.id === 'number' && s.id !== fromSpaceId,
  );
}

/**
 * A tab's session snapshot (Tab.getSessionSnapshot) as the same tab in `space`: its pages and
 * layout, in the new Space's session, out of any group, and pinned only when `pinUrl` is given
 * (its pin moved too).
 */
export function movedSnapshot(
  snapshot: any,
  space: MoveSpace,
  pinUrl: string | null = null,
) {
  return {
    ...snapshot,
    isActive: undefined,
    isSpaceActive: undefined,
    groupId: null,
    isPinned: Boolean(pinUrl),
    pinUrl: pinUrl || undefined,
    spaceId: space.id,
    partition: space.partition || '',
  };
}

const HEX_RE = /^#([0-9a-f]{6})$/i;

/**
 * A round dot in the Space's color, `size` px across, as the BGRA bytes
 * nativeImage.createFromBitmap takes (premultiplied alpha, edges softened). null for a color that
 * isn't #rrggbb.
 */
export function colorDot(
  color: string | undefined,
  size: number,
): Buffer | null {
  const m = HEX_RE.exec(String(color || ''));
  if (!m || !(size > 0)) return null;
  const n = parseInt(m[1], 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  const buf = Buffer.alloc(size * size * 4);
  const c = size / 2;
  const radius = size * 0.4;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x + 0.5 - c, y + 0.5 - c);
      const alpha = Math.max(0, Math.min(1, radius + 0.5 - d));
      if (!alpha) continue;
      const i = (y * size + x) * 4;
      buf[i] = Math.round(b * alpha);
      buf[i + 1] = Math.round(g * alpha);
      buf[i + 2] = Math.round(r * alpha);
      buf[i + 3] = Math.round(alpha * 255);
    }
  }
  return buf;
}
