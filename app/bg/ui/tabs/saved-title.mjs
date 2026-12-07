// A tab that has to load its page (one restored at startup, a reopened closed tab, a new tab
// opened on a page the user has been to) shows the title that page had last time, until the page
// gives its own or finishes loading. Without it the tab strip shows a bare address, or nothing.
// The title comes from the saved session (Tab.getSessionSnapshot) or else from history.

const MAX_TITLE = 300;

// Forms of an address that Chromium uses as a page's title when the page has none.
function addressForms(url) {
  const forms = new Set();
  if (!url || typeof url !== 'string') return forms;
  const add = (s) => {
    forms.add(s);
    forms.add(s.replace(/\/$/, ''));
  };
  add(url);
  add(url.replace(/^[a-z][a-z0-9+.-]*:\/\//i, ''));
  add(url.replace(/^[a-z][a-z0-9+.-]*:\/\/(www\.)?/i, ''));
  return forms;
}

/**
 * A title worth keeping for `url`: one line, trimmed, not too long, and not just the address
 * (which is what a page with no title of its own reports). '' when there's none.
 * @param {unknown} title
 * @param {string} [url]
 * @returns {string}
 */
export function savedTitle(title, url) {
  if (typeof title !== 'string') return '';
  let t = title.replace(/\s+/g, ' ').trim();
  if (!t) return '';
  if (addressForms(url).has(t)) return '';
  if (t.length > MAX_TITLE) t = t.slice(0, MAX_TITLE - 1).trimEnd() + '…';
  return t;
}

/**
 * Whether a `page-title-updated` event means the page has a title of its own now. Chromium also
 * fires it with the address (`explicitSet` false) when a page without a <title> commits.
 * @param {string} title
 * @param {boolean | undefined} explicitSet
 * @param {string} [url]
 */
export function isPageOwnTitle(title, explicitSet, url) {
  if (explicitSet === false) return false;
  return Boolean(savedTitle(title, url));
}
