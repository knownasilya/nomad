import { describe, it, expect } from 'vitest';
import {
  cardDownloads,
  statusLine,
  fractionOf,
  actionsOf,
  mainTitle,
  navButton,
  seenOnOpen,
  patchList,
  formatBytes,
  canSaveToAssets,
  isShown,
} from '../../app/lib/download-card.ts';

const MB = 1024 * 1024;
const running = {
  id: 'r',
  name: 'studio.dmg',
  state: 'progressing',
  receivedBytes: 12 * MB,
  totalBytes: 40 * MB,
  downloadSpeed: 2 * MB,
  startTime: 30,
};
const done = { id: 'd', name: 'photo.jpg', state: 'completed', receivedBytes: 2 * MB, totalBytes: 2 * MB, startTime: 20 };

describe('the download card', () => {
  it('leaves out a download still waiting on the save prompt, or whose prompt was cancelled', () => {
    expect(isShown({ id: 'x', state: 'progressing' })).toBe(false);
    expect(isShown({ id: 'x', state: 'cancelled', name: '' })).toBe(false);
    expect(isShown(running)).toBe(true);
    expect(isShown({ ...done, dismissed: true })).toBe(false);
  });

  it('lists the newest first and says how many more there are', () => {
    const list = [
      done,
      running,
      { ...done, id: 'a', startTime: 10 },
      { ...done, id: 'b', startTime: 5 },
      { ...done, id: 'c', startTime: 1, dismissed: true },
    ];
    const { shown, more } = cardDownloads(list);
    expect(shown.map((d) => d.id)).toEqual(['r', 'd', 'a']);
    expect(more).toBe(1);
    expect(cardDownloads([]).shown).toEqual([]);
  });

  it('says how far a download is, and never Infinity when the size is unknown', () => {
    expect(statusLine(running)).toBe('12 / 40 MB · 2 MB/s');
    expect(statusLine({ ...running, receivedBytes: 900 * 1024 })).toBe('900 KB / 40 MB · 2 MB/s');
    expect(statusLine({ ...running, isPaused: true })).toBe('Paused · 12 / 40 MB');
    expect(statusLine({ ...running, totalBytes: 0, downloadSpeed: 0 })).toBe('12 MB');
    expect(fractionOf(running)).toBe(0.3);
    expect(fractionOf({ ...running, totalBytes: 0 })).toBeNull();
    expect(statusLine(done)).toBe('Done · 2 MB');
    expect(statusLine({ ...done, state: 'cancelled' })).toBe('Cancelled');
    expect(statusLine({ ...done, state: 'interrupted' })).toBe('Failed');
  });

  it('follows a download into Assets', () => {
    expect(statusLine({ ...done, asset: { state: 'adding' } })).toBe('Adding to Assets…');
    expect(statusLine({ ...done, asset: { state: 'added', id: 'a1' } })).toBe('Added to Assets');
    expect(statusLine({ ...done, toAssets: true, asset: { state: 'added', id: 'a1' } })).toBe('Saved to Assets');
    expect(statusLine({ ...done, asset: { state: 'failed', error: 'Too big' } })).toBe('Too big');
  });

  it('opens a finished file, shows its folder, and offers Assets until it is there', () => {
    expect(actionsOf(done)).toEqual({ main: 'open', buttons: ['folder', 'assets'] });
    expect(mainTitle(done)).toBe('Open photo.jpg');
    expect(actionsOf({ ...done, asset: { state: 'added', id: 'a1' } }).buttons).toEqual(['folder']);
    expect(actionsOf({ ...done, asset: { state: 'adding' } }).buttons).toEqual(['folder']);
    expect(actionsOf({ ...done, asset: { state: 'failed' } }).buttons).toEqual(['folder', 'assets']);
  });

  it('opens one saved straight to Assets there, and anything unfinished on the Downloads page', () => {
    const saved = { ...done, toAssets: true, asset: { state: 'added', id: 'a1' } };
    expect(actionsOf(saved)).toEqual({ main: 'openAsset', buttons: [] });
    expect(mainTitle(saved)).toBe('Open photo.jpg in Assets');
    expect(actionsOf({ ...done, toAssets: true, asset: { state: 'adding' } }).main).toBe('downloads');
    expect(actionsOf(running)).toEqual({ main: 'downloads', buttons: [] });
    expect(mainTitle(running)).toBe('Show in Downloads');
  });
});

describe('the navbar download button', () => {
  it('shows only while something is there to see', () => {
    expect(navButton([]).show).toBe(false);
    expect(navButton([{ ...done, dismissed: true }]).show).toBe(false);
    expect(navButton([{ id: 'p', state: 'progressing' }]).show).toBe(false);
  });

  it('fills while files download', () => {
    const b = navButton([running, { ...running, id: 'r2', receivedBytes: 28 * MB }]);
    expect(b).toMatchObject({ show: true, running: 2, fraction: 0.5, title: 'Downloading 2 files' });
    expect(navButton([running]).title).toBe('Downloading studio.dmg');
    expect(navButton([running, { ...running, id: 'u', totalBytes: 0 }]).fraction).toBeNull();
  });

  it('says what finished, and marks a failure', () => {
    expect(navButton([done])).toMatchObject({ running: 0, failed: false, title: 'photo.jpg: Done · 2 MB' });
    expect(navButton([{ ...done, state: 'interrupted' }]).failed).toBe(true);
    expect(navButton([done, { ...done, id: 'e' }]).title).toBe('2 downloads');
  });

  it('counts the finished ones as seen when it opens the Downloads page', () => {
    expect(seenOnOpen([running, done, { ...done, id: 'z', asset: { state: 'adding' } }])).toEqual(['d']);
  });
});

describe('download helpers', () => {
  it('puts an update in by id, a new download first', () => {
    const list = patchList([done], running);
    expect(list.map((d) => d.id)).toEqual(['r', 'd']);
    const next = patchList(list, { id: 'r', receivedBytes: 20 * MB });
    expect(next[0]).toMatchObject({ name: 'studio.dmg', receivedBytes: 20 * MB });
    expect(patchList(list, null)).toBe(list);
  });

  it('formats sizes', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(3.42 * MB)).toBe('3.4 MB');
    expect(formatBytes(1.2 * 1024 * MB)).toBe('1.2 GB');
  });

  it('offers Save to Assets only for files Nomad can download', () => {
    for (const u of ['https://a.com/x.zip', 'http://a.com/', 'hyper://abc/x.png', 'data:image/png;base64,AA']) {
      expect(canSaveToAssets(u)).toBe(true);
    }
    for (const u of ['blob:https://a.com/1', 'nomad://assets/', 'file:///x', '', undefined]) {
      expect(canSaveToAssets(u)).toBe(false);
    }
  });
});
