// The Explorer's "Reload the side panel when the file changes" setting
// (app/userland/explorer/js/lib/auto-reload.ts): which file the side panel shows, and the watch
// that follows it.
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  previewTarget,
  PreviewWatcher,
  freshUrl,
} from '../../app/userland/explorer/js/lib/auto-reload.ts';

const file = { isFile: () => true, isDirectory: () => false };
const folder = { isFile: () => false, isDirectory: () => true };
const notFound = { isFile: () => false, isDirectory: () => false };
const drive = { url: 'hyper://abc/' };
const item = (realPath, stat = file, d = drive) => ({ realPath, stat, drive: d });

describe('previewTarget', () => {
  it('follows the one selected file', () => {
    expect(previewTarget([item('/notes/a.md')], item('/notes', folder))).toEqual({
      driveUrl: 'hyper://abc/',
      path: '/notes/a.md',
      key: 'hyper://abc/notes/a.md',
    });
  });

  it('follows the open file when nothing is selected', () => {
    expect(previewTarget([], item('/index.html'))?.path).toBe('/index.html');
    expect(previewTarget(undefined, item('/index.html'))?.path).toBe('/index.html');
  });

  it('follows nothing for folders, many items, .view queries or a missing path', () => {
    expect(previewTarget([item('/notes', folder)], item('/', folder))).toBeNull();
    expect(previewTarget([], item('/', folder))).toBeNull();
    expect(previewTarget([item('/a'), item('/b')], item('/', folder))).toBeNull();
    expect(previewTarget([], item('/recent.view'))).toBeNull();
    expect(previewTarget([], item('/gone.txt', notFound))).toBeNull();
    expect(previewTarget([], undefined)).toBeNull();
    expect(previewTarget([], { realPath: '/a', stat: file, drive: null })).toBeNull();
  });

  it('keys a file by its drive and path, with or without a trailing slash on the drive', () => {
    const a = previewTarget([item('/a.txt', file, { url: 'hyper://abc' })], undefined);
    const b = previewTarget([item('/a.txt')], undefined);
    expect(a.key).toBe(b.key);
  });
});

function fakeWatch() {
  const streams = [];
  const watch = vi.fn((driveUrl, path) => {
    const listeners = {};
    const s = {
      driveUrl,
      path,
      closed: false,
      addEventListener: (type, cb) => (listeners[type] = cb),
      close: () => (s.closed = true),
      emit: (type) => listeners[type] && listeners[type]({}),
    };
    streams.push(s);
    return s;
  });
  return { watch, streams };
}

describe('PreviewWatcher', () => {
  afterEach(() => vi.useRealTimers());

  it('opens one watch per file and keeps it while the file stays the same', () => {
    const { watch, streams } = fakeWatch();
    const w = new PreviewWatcher(watch, () => {});
    const t = previewTarget([item('/a.md')], undefined);
    w.follow(t);
    w.follow({ ...t }); // a new render, the same file
    expect(watch).toHaveBeenCalledTimes(1);
    expect(streams[0].path).toBe('/a.md');
  });

  it('closes the old watch when the file changes, and when turned off', () => {
    const { streams, watch } = fakeWatch();
    const w = new PreviewWatcher(watch, () => {});
    w.follow(previewTarget([item('/a.md')], undefined));
    w.follow(previewTarget([item('/b.md')], undefined));
    expect(streams[0].closed).toBe(true);
    expect(streams[1].closed).toBe(false);
    w.follow(null);
    expect(streams[1].closed).toBe(true);
    expect(w.following).toBeNull();
  });

  it('reloads once after a burst of changes', () => {
    vi.useFakeTimers();
    const { streams, watch } = fakeWatch();
    const onChange = vi.fn();
    const w = new PreviewWatcher(watch, onChange, 300);
    const t = previewTarget([item('/a.md')], undefined);
    w.follow(t);
    streams[0].emit('changed');
    vi.advanceTimersByTime(100);
    streams[0].emit('changed');
    vi.advanceTimersByTime(299);
    expect(onChange).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0][0].path).toBe('/a.md');
  });

  it('ignores a change to a file it stopped following', () => {
    vi.useFakeTimers();
    const { streams, watch } = fakeWatch();
    const onChange = vi.fn();
    const w = new PreviewWatcher(watch, onChange, 300);
    w.follow(previewTarget([item('/a.md')], undefined));
    streams[0].emit('changed');
    w.follow(previewTarget([item('/b.md')], undefined)); // before the reload fires
    vi.advanceTimersByTime(1000);
    streams[0].emit('changed'); // a late event on the closed stream
    vi.advanceTimersByTime(1000);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('carries on when the drive cannot be watched', () => {
    const w = new PreviewWatcher(() => {
      throw new Error('no permission');
    }, () => {});
    expect(() => w.follow(previewTarget([item('/a.md')], undefined))).not.toThrow();
  });
});

describe('freshUrl', () => {
  it('adds a cache-buster only after a reload', () => {
    expect(freshUrl('hyper://abc/cat.png', 0)).toBe('hyper://abc/cat.png');
    expect(freshUrl('hyper://abc/cat.png', 2)).toBe('hyper://abc/cat.png?v=2');
    expect(freshUrl('hyper://abc/cat.png?x=1', 2)).toBe('hyper://abc/cat.png?x=1&v=2');
  });
});
