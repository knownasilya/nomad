import { describe, it, expect, vi, afterEach } from 'vitest';
import { SHOW_MS, showFor, hideTimers, editorAfterHide } from '../../app/userland/library/js/lib/shown-passwords.js';

afterEach(() => vi.useRealTimers());

describe('shown passwords (My Library → Passwords)', () => {
  it('says how long one stays shown', () => {
    expect(SHOW_MS).toBe(30_000);
    expect(showFor()).toBe('30 seconds');
    expect(showFor(1000)).toBe('1 second');
    expect(showFor(60_000)).toBe('a minute');
    expect(showFor(120_000)).toBe('2 minutes');
  });

  it('hides each password on its own timer, restarted by Show', () => {
    vi.useFakeTimers();
    const hidden = [];
    const t = hideTimers((id) => hidden.push(id));
    t.start('a');
    vi.advanceTimersByTime(20_000);
    t.start('b');
    vi.advanceTimersByTime(10_000);
    expect(hidden).toEqual(['a']);
    t.start('b'); // shown again: a full 30 s from now
    vi.advanceTimersByTime(29_999);
    expect(hidden).toEqual(['a']);
    vi.advanceTimersByTime(1);
    expect(hidden).toEqual(['a', 'b']);
    expect(t.size).toBe(0);
  });

  it('stop and stopAll cancel without hiding', () => {
    vi.useFakeTimers();
    const hidden = [];
    const t = hideTimers((id) => hidden.push(id), { ms: 1000 });
    t.start('a');
    t.start('b');
    t.start('c');
    t.stop('a');
    t.stop('nope');
    expect(t.size).toBe(2);
    t.stopAll();
    vi.advanceTimersByTime(5000);
    expect(hidden).toEqual([]);
    expect(t.size).toBe(0);
  });

  it('empties an edit field that still holds the shown password, so the saved one stays', () => {
    const e = { id: 'a', password: 'hunter2', showPassword: true, site: 'x.com' };
    expect(editorAfterHide(e, 'hunter2')).toEqual({ ...e, password: '', showPassword: false });
  });

  it('only masks a password the user typed', () => {
    const e = { id: 'a', password: 'new-one', showPassword: true };
    expect(editorAfterHide(e, 'hunter2')).toEqual({ ...e, showPassword: false });
    expect(editorAfterHide(e, undefined)).toEqual({ ...e, showPassword: false });
    const masked = { id: 'a', password: 'new-one', showPassword: false };
    expect(editorAfterHide(masked, undefined)).toBe(masked);
    expect(editorAfterHide(null, 'x')).toBe(null);
  });
});
