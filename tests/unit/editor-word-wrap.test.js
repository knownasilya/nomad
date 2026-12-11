// Word wrap in the editor (app/userland/editor/js/word-wrap.ts).
import { describe, it, expect } from 'vitest';
import {
  WRAP_DEFAULTS,
  readWrap,
  storageKey,
  wrapKind,
  wrapLabel,
  wrapOption,
  writeWrap,
} from '../../app/userland/editor/js/word-wrap.ts';

function memoryStore() {
  const m = new Map();
  return {
    m,
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
  };
}

describe('which files wrap', () => {
  it('lets code scroll sideways and wraps prose', () => {
    expect(wrapKind('javascript')).toBe('code');
    expect(wrapKind('typescript')).toBe('code');
    expect(wrapKind('html')).toBe('code');
    expect(wrapKind('json')).toBe('code');
    expect(wrapKind('markdown')).toBe('prose');
    expect(wrapKind('plaintext')).toBe('prose');
    expect(wrapKind(undefined)).toBe('code');
    expect(WRAP_DEFAULTS).toEqual({ prose: true, code: false });
    expect(readWrap('code', memoryStore())).toBe(false);
    expect(readWrap('prose', memoryStore())).toBe(true);
    expect(readWrap('code', null)).toBe(false);
  });
});

describe('the user’s choice', () => {
  it('is kept per kind of file', () => {
    const store = memoryStore();
    writeWrap('code', true, store);
    expect(readWrap('code', store)).toBe(true);
    expect(readWrap('prose', store)).toBe(true);
    writeWrap('prose', false, store);
    expect(readWrap('prose', store)).toBe(false);
    expect(readWrap('code', store)).toBe(true);
  });

  it('forgets a choice equal to the default', () => {
    const store = memoryStore();
    writeWrap('code', true, store);
    writeWrap('code', false, store);
    expect(store.m.has(storageKey('code'))).toBe(false);
    expect(readWrap('code', store)).toBe(false);
  });

  it('ignores junk and storage that throws', () => {
    const store = memoryStore();
    store.setItem(storageKey('code'), 'maybe');
    expect(readWrap('code', store)).toBe(false);
    const broken = {
      getItem() {
        throw new Error('blocked');
      },
      setItem() {
        throw new Error('full');
      },
      removeItem() {
        throw new Error('blocked');
      },
    };
    expect(readWrap('prose', broken)).toBe(true);
    expect(() => writeWrap('code', true, broken)).not.toThrow();
  });
});

describe('Monaco option and button text', () => {
  it('maps to wordWrap and names the shortcut', () => {
    expect(wrapOption(true)).toBe('on');
    expect(wrapOption(false)).toBe('off');
    expect(wrapLabel(false, false)).toBe('Turn on word wrap (Alt+Z)');
    expect(wrapLabel(true, true)).toBe('Turn off word wrap (⌥Z)');
  });
});
