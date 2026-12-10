// Opening the drive terminal (app/lib/terminal-open.ts): the ~ key, where ~ may open it, and where
// "Open in Terminal" starts it.
import { describe, it, expect } from 'vitest';
import {
  TERMINAL_URL,
  isTerminalKey,
  keyOpensTerminalOn,
  terminalPlace,
  terminalUrl,
  typingIn,
} from '../../app/lib/terminal-open.ts';

const KEY = 'a'.repeat(64);

describe('isTerminalKey', () => {
  it('is ~ with no modifier but Shift', () => {
    expect(isTerminalKey({ key: '~', code: 'Backquote', shiftKey: true })).toBe(true);
    expect(isTerminalKey({ key: '~' })).toBe(true);
  });
  it('is Shift+` where that is a dead key', () => {
    expect(isTerminalKey({ key: 'Dead', code: 'Backquote', shiftKey: true })).toBe(true);
    expect(isTerminalKey({ key: 'Dead', code: 'Backquote', shiftKey: false })).toBe(false);
    expect(isTerminalKey({ key: 'Dead', code: 'Quote', shiftKey: true })).toBe(false);
  });
  it('is not with Ctrl, Cmd or Alt, held down, or while composing', () => {
    expect(isTerminalKey({ key: '~', ctrlKey: true })).toBe(false);
    expect(isTerminalKey({ key: '~', metaKey: true })).toBe(false);
    expect(isTerminalKey({ key: '~', altKey: true })).toBe(false);
    expect(isTerminalKey({ key: '~', repeat: true })).toBe(false);
    expect(isTerminalKey({ key: '~', isComposing: true })).toBe(false);
  });
  it('is not ` or another key', () => {
    expect(isTerminalKey({ key: '`', code: 'Backquote' })).toBe(false);
    expect(isTerminalKey({ key: 'a' })).toBe(false);
  });
});

describe('keyOpensTerminalOn', () => {
  it('opens on hyper://private/, which is always the user\'s own', () => {
    expect(keyOpensTerminalOn({ url: 'hyper://private/', writable: false })).toBe(true);
    expect(keyOpensTerminalOn({ url: 'hyper://private/notes/a.md' })).toBe(true);
  });
  it('opens on a drive the user can edit, or a Space\'s Root Drive', () => {
    expect(keyOpensTerminalOn({ url: `hyper://${KEY}/`, writable: true })).toBe(true);
    expect(keyOpensTerminalOn({ url: `hyper://${KEY}/`, writable: false, isOwnRoot: true })).toBe(true);
  });
  it('does not open on someone else\'s drive or a page that is not a drive', () => {
    expect(keyOpensTerminalOn({ url: `hyper://${KEY}/`, writable: false })).toBe(false);
    expect(keyOpensTerminalOn({ url: 'https://example.com/', writable: true })).toBe(false);
    expect(keyOpensTerminalOn({ url: 'nomad://explorer/private/', writable: true })).toBe(false);
    expect(keyOpensTerminalOn({ url: undefined, writable: true })).toBe(false);
  });
});

describe('terminalPlace and terminalUrl', () => {
  it('keeps a hyper:// place without its query or hash', () => {
    expect(terminalPlace(`hyper://${KEY}/posts/a.md?x=1#top`)).toBe(`hyper://${KEY}/posts/a.md`);
    expect(terminalPlace('hyper://private')).toBe('hyper://private/');
  });
  it('is null for anything else', () => {
    expect(terminalPlace('https://example.com/')).toBe(null);
    expect(terminalPlace('nomad://webterm/')).toBe(null);
    expect(terminalPlace('hyper://')).toBe(null);
    expect(terminalPlace(42)).toBe(null);
  });
  it('starts the terminal there', () => {
    expect(terminalUrl(`hyper://${KEY}/my posts/`)).toBe(
      `${TERMINAL_URL}?cwd=${encodeURIComponent(`hyper://${KEY}/my%20posts/`)}`
    );
    expect(new URL(terminalUrl('hyper://private/notes/')).searchParams.get('cwd')).toBe(
      'hyper://private/notes/'
    );
  });
  it('is the plain terminal without a place', () => {
    expect(terminalUrl()).toBe(TERMINAL_URL);
    expect(terminalUrl('https://example.com/')).toBe(TERMINAL_URL);
  });
});

describe('typingIn', () => {
  const el = (tagName, extra = {}) => ({ nodeType: 1, tagName, getAttribute: (n) => extra[n] ?? null, ...extra });
  it('is true in a field, an editable element or a textbox', () => {
    expect(typingIn([el('INPUT'), el('BODY')])).toBe(true);
    expect(typingIn([el('TEXTAREA')])).toBe(true);
    expect(typingIn([el('DIV', { isContentEditable: true })])).toBe(true);
    expect(typingIn([el('DIV', { role: 'textbox' })])).toBe(true);
  });
  it('is false elsewhere', () => {
    expect(typingIn([el('BUTTON'), el('BODY'), { nodeType: 9 }])).toBe(false);
    expect(typingIn([])).toBe(false);
  });
});
