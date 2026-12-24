import { describe, it, expect } from 'vitest';
import { downloadsToStop, isDownloadsPage } from '../../app/lib/download-stop.ts';

const running = [
  { id: 'a', name: 'studio.dmg', sourceId: 7 },
  { id: 'b', name: '', sourceId: 9 },
  { id: 'c', name: 'photos.zip', sourceId: 9 },
];

describe('the top bar Stop button while a download runs', () => {
  it('stands for the downloads the page started', () => {
    expect(downloadsToStop(running, 7, 'https://developer.android.com/studio')).toEqual({
      ids: ['a'],
      title: 'Stop downloading studio.dmg',
    });
    expect(downloadsToStop(running, 9, 'https://example.com/')).toEqual({
      ids: ['b', 'c'],
      title: 'Stop 2 downloads',
    });
  });

  it('says only "Stop downloading" before the file has a name', () => {
    expect(downloadsToStop([running[1]], 9, 'https://example.com/').title).toBe('Stop downloading');
  });

  it('is nothing on a page that started none', () => {
    expect(downloadsToStop(running, 3, 'https://example.com/')).toBeNull();
    expect(downloadsToStop([], 7, 'https://example.com/')).toBeNull();
  });

  it('stands for every running download on the Downloads page', () => {
    expect(isDownloadsPage('nomad://library/downloads')).toBe(true);
    expect(isDownloadsPage('nomad://library/downloads?x=1')).toBe(true);
    expect(isDownloadsPage('nomad://library/')).toBe(false);
    expect(downloadsToStop(running, 42, 'nomad://library/downloads')).toEqual({
      ids: ['a', 'b', 'c'],
      title: 'Stop 3 downloads',
    });
    expect(downloadsToStop([], 42, 'nomad://library/downloads')).toBeNull();
  });
});
