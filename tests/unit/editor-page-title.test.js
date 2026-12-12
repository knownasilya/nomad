// The editor's tab title (app/userland/editor/js/page-title.ts).
import { describe, it, expect } from 'vitest';
import {
  APP_TITLE,
  driveLabel,
  editorPageTitle,
  fileName,
  shortKey,
} from '../../app/userland/editor/js/page-title.ts';

const KEY = 'a'.repeat(6) + '0123456789abcdef'.repeat(3) + 'b'.repeat(8) + 'ef';

describe('editor tab title', () => {
  it('names the file, then the drive, then the app', () => {
    expect(
      editorPageTitle({ url: `hyper://${KEY}/js/app.js`, path: '/js/app.js', driveTitle: 'My Blog' })
    ).toBe('app.js · My Blog · Editor');
  });

  it('names only the drive when no file is open', () => {
    expect(editorPageTitle({ url: `hyper://${KEY}/`, path: '/', driveTitle: 'My Blog' })).toBe(
      'My Blog · Editor'
    );
    expect(editorPageTitle({ url: `hyper://${KEY}/posts/`, path: '/posts/', driveTitle: 'Blog' })).toBe(
      'Blog · Editor'
    );
  });

  it('is the app name before anything loads', () => {
    expect(editorPageTitle({ url: '' })).toBe(APP_TITLE);
  });

  it('falls back to a short key for a drive with no title', () => {
    expect(shortKey(KEY)).toBe('aaaaaa..ef');
    expect(editorPageTitle({ url: `hyper://${KEY}/index.html`, path: '/index.html' })).toBe(
      'index.html · aaaaaa..ef · Editor'
    );
    expect(driveLabel(`hyper://${KEY}+12/index.html`, '  ')).toBe('aaaaaa..ef');
  });

  it('calls hyper://private/ My Private Drive unless it has a title', () => {
    expect(driveLabel('hyper://private/notes.md')).toBe('My Private Drive');
    expect(driveLabel('hyper://private/notes.md', 'Private')).toBe('Private');
  });

  it('names an http(s) page by its host', () => {
    expect(editorPageTitle({ url: 'https://example.com/a/b.css', path: '/a/b.css' })).toBe(
      'b.css · example.com · Editor'
    );
  });

  it('flattens whitespace in a drive title', () => {
    expect(driveLabel(`hyper://${KEY}/`, ' Family\n  recipes ')).toBe('Family recipes');
  });

  it('takes the last name of a path', () => {
    expect(fileName('/a/b/c.md')).toBe('c.md');
    expect(fileName('/')).toBe('');
    expect(fileName('')).toBe('');
    expect(fileName(null)).toBe('');
  });
});
