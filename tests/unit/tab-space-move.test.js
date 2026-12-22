import { describe, it, expect } from 'vitest';
import {
  moveTargets,
  movedSnapshot,
  colorDot,
} from '../../app/bg/ui/tabs/space-move.ts';

const spaces = [
  { id: 1, name: 'Personal', color: '#6c6cff', partition: '' },
  { id: 2, name: 'Work', color: '#e85d4a', partition: 'persist:space-2' },
  { id: 3, name: 'Home', color: '#3ab36e', partition: 'persist:space-3' },
];

describe('moveTargets', () => {
  it("lists every other Space, in the Spaces' order", () => {
    expect(moveTargets(spaces, 2).map((s) => s.id)).toEqual([1, 3]);
  });

  it('offers nothing when there is no other Space', () => {
    expect(moveTargets([spaces[0]], 1)).toEqual([]);
    expect(moveTargets(undefined, 1)).toEqual([]);
  });
});

describe('movedSnapshot', () => {
  const snapshot = {
    isActive: true,
    isSpaceActive: true,
    isPinned: true,
    pinUrl: 'https://a.example/',
    groupId: 'g1',
    spaceId: 1,
    partition: '',
    stacks: [
      {
        layoutWidth: 50,
        panes: [{ url: 'https://a.example/', title: 'A', layoutHeight: 100 }],
      },
      {
        layoutWidth: 50,
        panes: [{ url: 'https://b.example/', title: 'B', layoutHeight: 100 }],
      },
    ],
  };

  it("keeps the pages and split view, in the new Space's session, out of its group", () => {
    const out = movedSnapshot(snapshot, spaces[1]);
    expect(out.stacks).toEqual(snapshot.stacks);
    expect(out.spaceId).toBe(2);
    expect(out.partition).toBe('persist:space-2');
    expect(out.groupId).toBe(null);
    expect(out.isActive).toBeUndefined();
    expect(out.isSpaceActive).toBeUndefined();
  });

  it('is pinned only when its pin moved too', () => {
    expect(movedSnapshot(snapshot, spaces[1]).isPinned).toBe(false);
    expect(movedSnapshot(snapshot, spaces[1]).pinUrl).toBeUndefined();
    const pinned = movedSnapshot(snapshot, spaces[1], 'https://a.example/');
    expect(pinned.isPinned).toBe(true);
    expect(pinned.pinUrl).toBe('https://a.example/');
  });

  it("uses the default session for Personal's empty partition", () => {
    expect(
      movedSnapshot(
        { ...snapshot, partition: 'persist:space-2' },
        { id: 1, name: 'P' },
      ).partition,
    ).toBe('');
  });
});

describe('colorDot', () => {
  it('draws a dot in the color, BGRA, clear at the corners', () => {
    const buf = colorDot('#e85d4a', 16);
    expect(buf.length).toBe(16 * 16 * 4);
    const center = (8 * 16 + 8) * 4;
    expect([...buf.subarray(center, center + 4)]).toEqual([
      0x4a, 0x5d, 0xe8, 255,
    ]);
    expect(buf[3]).toBe(0);
  });

  it('premultiplies the soft edge', () => {
    const buf = colorDot('#ffffff', 16);
    for (let i = 0; i < buf.length; i += 4)
      expect(buf[i]).toBeLessThanOrEqual(buf[i + 3]);
  });

  it('gives null for a color it cannot read', () => {
    expect(colorDot('red', 16)).toBe(null);
    expect(colorDot(undefined, 16)).toBe(null);
    expect(colorDot('#123456', 0)).toBe(null);
  });
});
