import { describe, it, expect } from 'vitest';
import { assignGroupSpaces, groupsInSpace } from '../../app/bg/ui/tabs/group-spaces.mjs';

describe('assignGroupSpaces', () => {
  it("gives an old group its first tab's Space", () => {
    const groups = [{ id: 'g1' }];
    const tabs = [
      { spaceId: 2, groupId: null },
      { spaceId: 3, groupId: 'g1' },
    ];
    assignGroupSpaces(groups, tabs, 1);
    expect(groups[0].spaceId).toBe(3);
  });

  it("gives an empty old group the window's Space", () => {
    const groups = [{ id: 'g1' }];
    assignGroupSpaces(groups, [], 1);
    expect(groups[0].spaceId).toBe(1);
  });

  it('keeps a Space a group already has', () => {
    const groups = [{ id: 'g1', spaceId: 4 }];
    assignGroupSpaces(groups, [{ spaceId: 4, groupId: 'g1' }], 1);
    expect(groups[0].spaceId).toBe(4);
  });

  it("takes a tab out of another Space's group, and out of a group that's gone", () => {
    const groups = [{ id: 'g1', spaceId: 2 }];
    const tabs = [
      { spaceId: 2, groupId: 'g1' },
      { spaceId: 5, groupId: 'g1' },
      { spaceId: 2, groupId: 'gone' },
    ];
    assignGroupSpaces(groups, tabs, 1);
    expect(tabs.map((t) => t.groupId)).toEqual(['g1', null, null]);
  });
});

describe('groupsInSpace', () => {
  it("lists only that Space's groups", () => {
    const groups = [
      { id: 'a', spaceId: 1 },
      { id: 'b', spaceId: 2 },
    ];
    expect(groupsInSpace(groups, 2).map((g) => g.id)).toEqual(['b']);
  });
});
