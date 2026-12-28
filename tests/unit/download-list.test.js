import { describe, it, expect } from 'vitest';
import {
  startedAt,
  dayLabel,
  timeLabel,
  groupByDay,
  fileIcon,
  formatBytes,
  destinations,
  metaLine,
  clearableCount,
} from '../../app/userland/library/js/lib/download-list.js';

const at = (y, m, d, h = 12, min = 0) => new Date(y, m - 1, d, h, min).getTime();
const NOW = at(2026, 12, 28, 15, 37);

describe('download list (My Library → Downloads)', () => {
  it('reads Electron start times in seconds', () => {
    expect(startedAt({ startTime: NOW / 1000 })).toBe(NOW);
    expect(startedAt({ startTime: NOW })).toBe(NOW);
    expect(startedAt({})).toBe(0);
  });

  it('labels days: Today, Yesterday, a weekday, then dates with the year when it differs', () => {
    expect(dayLabel(at(2026, 12, 28, 0, 5), NOW)).toBe('Today');
    expect(dayLabel(at(2026, 12, 27, 23, 59), NOW)).toBe('Yesterday');
    expect(dayLabel(at(2026, 12, 24), NOW)).toBe('Thursday');
    expect(dayLabel(at(2026, 12, 20), NOW)).toBe('Dec 20');
    expect(dayLabel(at(2025, 11, 3), NOW)).toBe('Nov 3, 2025');
    expect(dayLabel(0, NOW)).toBe('Earlier');
  });

  it('shows times on a 12-hour clock', () => {
    expect(timeLabel(at(2026, 12, 28, 15, 7))).toBe('3:07 PM');
    expect(timeLabel(at(2026, 12, 28, 0, 30))).toBe('12:30 AM');
    expect(timeLabel(at(2026, 12, 28, 12, 0))).toBe('12:00 PM');
  });

  it('groups newest first under their day, and filters by name', () => {
    const list = [
      { id: 1, name: 'old.zip', startTime: at(2026, 12, 27) / 1000 },
      { id: 2, name: 'new.pdf', startTime: at(2026, 12, 28, 14) / 1000 },
      { id: 3, name: 'newer.png', startTime: at(2026, 12, 28, 15) / 1000 },
      { id: 4, name: '', startTime: NOW / 1000 },
    ];
    const groups = groupByDay(list, NOW);
    expect(groups.map((g) => g.label)).toEqual(['Today', 'Yesterday']);
    expect(groups[0].items.map((d) => d.id)).toEqual([3, 2]);
    expect(groupByDay(list, NOW, 'ZIP').map((g) => g.items.map((d) => d.id))).toEqual([[1]]);
  });

  it('picks a file icon by kind', () => {
    expect(fileIcon('Photo.HEIC')).toBe('fa-file-image');
    expect(fileIcon('talk.mp4')).toBe('fa-file-video');
    expect(fileIcon('song.flac')).toBe('fa-file-audio');
    expect(fileIcon('form.pdf')).toBe('fa-file-pdf');
    expect(fileIcon('nomad.dmg')).toBe('fa-file-archive');
    expect(fileIcon('notes.md')).toBe('fa-file-alt');
    expect(fileIcon('app.js')).toBe('fa-file-code');
    expect(fileIcon('mystery')).toBe('fa-file');
  });

  it('formats sizes', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(3.4 * 1024 * 1024)).toBe('3.4 MB');
    expect(formatBytes(40 * 1024 * 1024)).toBe('40 MB');
  });

  it('says where a download went: the folder, Assets, or both', () => {
    const saved = { state: 'completed', folder: '~/Downloads' };
    expect(destinations(saved)).toEqual([{ kind: 'folder', label: '~/Downloads', title: 'Show in ~/Downloads' }]);
    const both = { ...saved, asset: { state: 'added', id: 'a1', spaceName: 'Home' } };
    expect(destinations(both).map((c) => [c.kind, c.label])).toEqual([
      ['folder', '~/Downloads'],
      ['assets', 'Assets · Home'],
    ]);
    // saved straight to Assets: its temp file isn't a place the user keeps
    const toAssets = { state: 'completed', toAssets: true, folder: '', asset: { state: 'added', id: 'a2' } };
    expect(destinations(toAssets).map((c) => c.label)).toEqual(['Assets']);
    expect(destinations({ state: 'progressing', folder: '~/Downloads' })).toEqual([]);
    expect(destinations({ ...saved, asset: { state: 'adding' } }).map((c) => c.kind)).toEqual(['folder']);
  });

  it('writes the line under the name', () => {
    const t = at(2026, 12, 28, 15, 7) / 1000;
    const MB = 1024 * 1024;
    expect(metaLine({ state: 'completed', startTime: t, totalBytes: 3 * MB }, 'example.com')).toBe(
      'example.com · 3:07 PM · 3 MB'
    );
    expect(
      metaLine({ state: 'progressing', startTime: t, receivedBytes: MB, totalBytes: 40 * MB, downloadSpeed: 256 * 1024 })
    ).toBe('3:07 PM · 1 MB of 40 MB · 256 KB/s');
    expect(metaLine({ state: 'progressing', isPaused: true, startTime: t, receivedBytes: MB })).toBe('3:07 PM · Paused · 1 MB');
    expect(metaLine({ state: 'cancelled', startTime: t })).toBe('3:07 PM · Cancelled');
    expect(metaLine({ state: 'interrupted', startTime: t })).toBe('3:07 PM · Failed');
  });

  it('Clear all counts everything but running downloads', () => {
    expect(clearableCount([{ state: 'completed' }, { state: 'progressing' }, { state: 'cancelled' }])).toBe(2);
    expect(clearableCount([])).toBe(0);
  });
});
