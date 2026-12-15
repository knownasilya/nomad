import { describe, it, expect } from 'vitest';
import { frameMayCall, IFRAME_WHITELIST } from '../../app/lib/frame-calls.ts';

const KEY = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);
const FRAME = `hyper://${KEY}/widgets/latest.html`;

describe('frameMayCall', () => {
  it('keeps the old reads for a frame on a web or drive page', () => {
    for (const name of IFRAME_WHITELIST) {
      const [api, method] = name.split('.');
      expect(frameMayCall(api, method, ['/x'], FRAME, 'https://example.com/')).toBe(true);
    }
    expect(frameMayCall('fs', 'readFile', ['hyper://private/'], FRAME, `hyper://${OTHER}/`)).toBe(true);
  });

  it('never lets a frame write or reach other APIs', () => {
    expect(frameMayCall('fs', 'writeFile', ['/x', 'y'], FRAME, 'https://example.com/')).toBe(false);
    expect(frameMayCall('vault', 'listNotes', [], FRAME, 'https://example.com/')).toBe(false);
    expect(frameMayCall('fs', 'writeFile', [`hyper://${KEY}/x`, 'y'], FRAME, 'nomad://desktop/')).toBe(false);
  });

  it('on a nomad:// page, a frame reads only its own drive by full address', () => {
    const top = 'nomad://desktop/';
    expect(frameMayCall('fs', 'readFile', [`hyper://${KEY}/posts.json`, 'utf8'], FRAME, top)).toBe(true);
    expect(frameMayCall('fs', 'watch', [`hyper://${KEY.toUpperCase()}/`], FRAME, top)).toBe(true);
    expect(frameMayCall('fs', 'readFile', ['hyper://private/'], FRAME, top)).toBe(false);
    expect(frameMayCall('fs', 'readFile', [`hyper://${OTHER}/a`], FRAME, top)).toBe(false);
    expect(frameMayCall('fs', 'readFile', ['/posts.json'], FRAME, top)).toBe(false);
    expect(frameMayCall('fs', 'query', [{ path: '/x' }], FRAME, top)).toBe(false);
    expect(frameMayCall('fs', 'readFile', [`hyper://${KEY}/a`, 'https://x/'], 'https://x/', top)).toBe(false);
  });

  it("on a nomad:// page, never the user's Draft", () => {
    const top = 'nomad://desktop/';
    expect(frameMayCall('fs', 'readFile', [`hyper://${KEY}/a`, { encoding: 'utf8', draft: true }], FRAME, top)).toBe(false);
    expect(frameMayCall('fs', 'readFile', [`hyper://${KEY}/a`, { encoding: 'utf8' }], FRAME, top)).toBe(true);
  });
});
