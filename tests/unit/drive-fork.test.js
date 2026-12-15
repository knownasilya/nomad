// Forking an Autobase drive (app/lib/drive-fork.ts): what the copy leaves out, and its index.json.
import { describe, it, expect } from 'vitest';
import { forkFields, forkSkips } from '../../app/lib/drive-fork.ts';

describe('forkSkips', () => {
  it('copies the files', () => {
    for (const p of ['/index.html', '/app.js', '/posts/a/post.md', '/.data/walled.garden/x.json'])
      expect(forkSkips(p)).toBe(false);
  });
  it('leaves out index.json, writers, invites, Nomad records and object calls', () => {
    for (const p of [
      '/index.json',
      '/.data/walled.garden/writers/abc',
      '/.data/nomad/invites/123.json',
      '/.data/nomad/anything',
      '/.objects/counter/abc/1-x.json',
    ])
      expect(forkSkips(p)).toBe(true);
  });
  it('keeps a file that only starts like index.json', () => {
    expect(forkSkips('/index.json.bak')).toBe(false);
  });
});

describe('forkFields', () => {
  const src = {
    title: 'Forum',
    description: 'Talk',
    type: 'walled.garden/forum',
    author: 'x',
    fallback: '/index.html',
    collaborative: true,
    forkOf: 'hyper://old/',
  };
  it('keeps the manifest, names the drive forked from, drops author', () => {
    expect(forkFields(src, 'hyper://abc/')).toEqual({
      title: 'Forum',
      description: 'Talk',
      type: 'walled.garden/forum',
      fallback: '/index.html',
      collaborative: true,
      forkOf: 'hyper://abc/',
    });
  });
  it('takes a new title and description', () => {
    const f = forkFields(src, 'hyper://abc/', {
      title: ' Mine ',
      description: 'Copy',
    });
    expect(f.title).toBe('Mine');
    expect(f.description).toBe('Copy');
  });
  it('a detached copy does not say where it came from', () => {
    expect(forkFields(src, 'hyper://abc/', { detached: true }).forkOf).toBeUndefined();
  });
  it('a drive with no index.json still gets one', () => {
    expect(forkFields(null, 'hyper://abc/')).toEqual({
      forkOf: 'hyper://abc/',
    });
  });
});
