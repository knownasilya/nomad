import { describe, it, expect } from 'vitest';
import { savedTitle, isPageOwnTitle } from '../../app/bg/ui/tabs/saved-title.mjs';

describe('savedTitle', () => {
  it('keeps a real title, on one line and trimmed', () => {
    expect(savedTitle('  Inbox (3)\n – Mail ', 'https://mail.example.com/')).toBe(
      'Inbox (3) – Mail'
    );
  });

  it("drops the address, which a page with no <title> reports as its title", () => {
    const url = 'https://www.example.com/docs/';
    expect(savedTitle(url, url)).toBe('');
    expect(savedTitle('www.example.com/docs/', url)).toBe('');
    expect(savedTitle('www.example.com/docs', url)).toBe('');
    expect(savedTitle('example.com/docs', url)).toBe('');
    expect(savedTitle('Docs', url)).toBe('Docs');
  });

  it('drops anything that is not a non-empty string', () => {
    expect(savedTitle(undefined, 'https://a.test/')).toBe('');
    expect(savedTitle(null)).toBe('');
    expect(savedTitle(42)).toBe('');
    expect(savedTitle('   ')).toBe('');
  });

  it('shortens a very long title', () => {
    const t = savedTitle('x'.repeat(1000), 'https://a.test/');
    expect(t.length).toBe(300);
    expect(t.endsWith('…')).toBe(true);
  });
});

describe('isPageOwnTitle', () => {
  const url = 'https://example.com/a';
  it("is the page's own when it set one", () => {
    expect(isPageOwnTitle('A page', true, url)).toBe(true);
    expect(isPageOwnTitle('A page', undefined, url)).toBe(true);
  });

  it('is not when Chromium only filled in the address', () => {
    expect(isPageOwnTitle('example.com/a', false, url)).toBe(false);
    expect(isPageOwnTitle('A page', false, url)).toBe(false);
    expect(isPageOwnTitle(url, true, url)).toBe(false);
    expect(isPageOwnTitle('', true, url)).toBe(false);
  });
});
