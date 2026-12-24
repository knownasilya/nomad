// "Desktop site" (the browser menu): the page laid out as on a computer, zoomed out to fit the
// screen, so the user pinches in on the part they want, as Chrome does.
//
// A computer's user agent (desktopUserAgent in lib/browserIntents.ts) isn't enough on its own:
// nearly every site today is responsive and says `<meta name="viewport" content="width=device-width">`,
// so the WebView still lays it out at the phone's width and its CSS picks the phone layout. Chrome's
// Desktop site ignores that tag and lays the page out at DESKTOP_WIDTH CSS pixels. DESKTOP_SITE_JS does
// the same in the page: it sets every viewport tag (and any the page adds or changes later) to
// `width=DESKTOP_WIDTH`, which also drops `initial-scale`, `maximum-scale` and `user-scalable=no`,
// so the page opens zoomed out to fit and can always be zoomed. A page with no tag gets one.
// With react-native-webview's default scalesPageToFit (Android's useWideViewPort and
// loadWithOverviewMode) the WebView then opens the page at the scale that fits its width.
//
// It runs before the page's own scripts on every page the tab loads while Desktop site is on
// (injectedJavaScriptBeforeContentLoaded), main frame only. A string, because Hermes keeps no
// function source.

// Chrome's width for a page laid out as on a computer.
export const DESKTOP_WIDTH = 980

export const DESKTOP_VIEWPORT = `width=${DESKTOP_WIDTH}`

export const DESKTOP_SITE_JS = `
(function () {
  if (window.__nomadDesktopSite) return;
  window.__nomadDesktopSite = true;
  var CONTENT = ${JSON.stringify(DESKTOP_VIEWPORT)};
  function isViewport (n) {
    return !!n && n.nodeType === 1 && n.tagName === 'META' && String(n.getAttribute('name') || '').trim().toLowerCase() === 'viewport';
  }
  function fix (m) {
    if (m.getAttribute('content') !== CONTENT) m.setAttribute('content', CONTENT);
  }
  function fixIn (n) {
    if (isViewport(n)) { fix(n); return; }
    if (n && n.nodeType === 1 && n.getElementsByTagName) {
      var metas = n.getElementsByTagName('meta');
      for (var i = 0; i < metas.length; i++) if (isViewport(metas[i])) fix(metas[i]);
    }
  }
  var added = null;
  function sweep () {
    fixIn(document.documentElement);
    if (added && added.isConnected) return;
    var metas = document.getElementsByTagName('meta');
    for (var i = 0; i < metas.length; i++) if (isViewport(metas[i])) return;
    if (!document.head) return;
    added = document.createElement('meta');
    added.setAttribute('name', 'viewport');
    added.setAttribute('content', CONTENT);
    document.head.appendChild(added);
  }
  try {
    new MutationObserver(function (records) {
      for (var i = 0; i < records.length; i++) {
        var r = records[i];
        if (r.type === 'attributes') { if (isViewport(r.target)) fix(r.target); continue; }
        for (var j = 0; j < r.addedNodes.length; j++) fixIn(r.addedNodes[j]);
      }
    }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['content', 'name'] });
  } catch (e) {}
  sweep();
  document.addEventListener('DOMContentLoaded', sweep);
})();
true;
`
