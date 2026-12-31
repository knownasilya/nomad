// The tab's title follows the page's document.title, as in Chrome.
//
// react-native-webview only says what the title is when the WebView reports a navigation: a page
// load finishing, or a history change (pushState, a hash). Most sites now set document.title after
// that, from script (an app that routes in the page, a title that counts unread messages, a page
// that fills its title once its data arrives), and the WebView sends nothing then, so the tab's
// card in the grid kept the title the page had a moment after it loaded. PAGE_TITLE_JS watches the
// title in the page and posts { type: 'page-title', page, title } whenever it changes; the app
// takes it with titleFromPage, only for the page the tab is on now.

// Longer titles are cut: a page can post anything.
export const MAX_TITLE = 300

export interface PageTitleMessage {
  page: string // location.href of the page that sent it
  title: string
}

// A title message from a page, checked.
export function parsePageTitle (msg: unknown): PageTitleMessage | null {
  if (!msg || typeof msg !== 'object') return null
  const m = msg as { type?: unknown; page?: unknown; title?: unknown }
  if (m.type !== 'page-title' || typeof m.page !== 'string' || typeof m.title !== 'string') return null
  const title = m.title.replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE)
  return { page: m.page, title }
}

// The path, query and nothing else of an address (no scheme, host or hash). Plain string work:
// React Native's URL can't read a pathname.
function pathOf (url: string): string {
  const rest = url.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i, '').split('#')[0]
  return rest.startsWith('/') ? rest : '/' + rest
}

function withoutHash (url: string): string {
  return url.split('#')[0]
}

interface TabLike {
  kind: 'home' | 'web' | 'hyper'
  url: string
  title: string
}

// The tab's new title from a page's message, or null to leave it. Only the page the tab shows now
// counts, so a message from the page it just left can't rename it. A drive page is served from the
// loopback gateway, whose port belongs to the tab's drive, so its path stands for the hyper:// one.
// An empty title (a page with none) leaves the tab as it is: the WebView's own answer then is the
// address, which the tab already shows.
export function titleFromPage (tab: TabLike, msg: unknown): string | null {
  const m = parsePageTitle(msg)
  if (!m || !m.title) return null
  if (tab.kind === 'web') {
    if (withoutHash(m.page) !== withoutHash(tab.url)) return null
  } else if (tab.kind === 'hyper') {
    if (!/^hyper:\/\//i.test(tab.url) || !/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?([/?#]|$)/i.test(m.page)) return null
    if (pathOf(m.page) !== pathOf(tab.url)) return null
    // A title that is only an address says nothing (HyperView's rule for the WebView's own).
    if (/^https?:\/\//i.test(m.title)) return null
  } else {
    return null
  }
  return m.title === tab.title ? null : m.title
}

// The script in every web page and drive page (injectedJavaScript). A string, not a function's
// source: Hermes keeps none. It sends the title once, then again whenever it or the page's address
// changes (a <title> set from script, an app that routes in the page), at most every 150 ms. It
// watches <head> only, where every title lives, so a page that changes its body all the time costs
// nothing here. No regex escapes either, since this is a template string.
export const PAGE_TITLE_JS = `(function(){
  try {
    if (window.__nomadPageTitle) return; window.__nomadPageTitle = true;
    var last, timer;
    function send(){
      timer = null;
      var title = String(document.title || '');
      var key = location.href.split('#')[0] + ' ' + title;
      if (key === last) return; last = key;
      try { window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'page-title', page: location.href, title: title })); } catch(e){}
    }
    function soon(){ if (!timer) timer = setTimeout(send, 150); }
    send();
    window.addEventListener('popstate', soon);
    window.addEventListener('hashchange', soon);
    window.addEventListener('load', soon);
    if (window.MutationObserver) {
      var mo = new MutationObserver(soon);
      var head = document.head || document.querySelector('head');
      if (head) mo.observe(head, { childList: true, subtree: true, characterData: true });
      var el = document.querySelector('title');
      if (el && (!head || !head.contains(el))) mo.observe(el, { childList: true, subtree: true, characterData: true });
    }
  } catch (e) {}
  true;
})();`
