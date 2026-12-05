// Find in page (the menu's "Find in page"). The page's text is searched by a script run in the
// tab's WebView: every match is drawn with the CSS Custom Highlight API (the one on screen in
// orange, the rest in yellow, as in Chrome), the current one is scrolled into the middle, and the
// page answers with a { type: 'find', count, index } message (app/index.tsx handleWebMessage).
// Case and accents are ignored. Nothing is written into the page's DOM but one <style>.
//
// The script is a string, not a function's toString(): Hermes keeps no source for functions.

// Lowercase, accents off ("Café" finds "cafe"), one character for one, so a position in the
// folded text is the same position in the page's text. FOLD_JS is the same rule in the page.
export function foldText (s: string): string {
  let out = ''
  for (const ch of s) {
    const base = ch.normalize('NFD').replace(/[̀-ͯ]/g, '')
    const one = base.length === 1 ? base : ch
    const low = one.toLowerCase()
    out += low.length === ch.length ? low : ch
  }
  return out
}

// Where `query` is in `text`, folded: the start of each match, not overlapping.
export function findAll (text: string, query: string, limit = 1000): number[] {
  const q = foldText(query)
  if (!q) return []
  const t = foldText(text)
  const out: number[] = []
  let at = t.indexOf(q)
  while (at !== -1 && out.length < limit) {
    out.push(at)
    at = t.indexOf(q, at + q.length)
  }
  return out
}

export const FIND_LIMIT = 1000

const FIND_FN = `function (query, step) {
  var w = window;
  function fold (s) {
    var out = '';
    for (var ch of s) {
      var base = ch.normalize('NFD').replace(/[\\u0300-\\u036f]/g, '');
      var one = base.length === 1 ? base : ch;
      var low = one.toLowerCase();
      out += low.length === ch.length ? low : ch;
    }
    return out;
  }
  var state = w.__nomadFind || (w.__nomadFind = { query: '', ranges: [], index: -1 });
  var hl = window.CSS && CSS.highlights;
  function post () {
    try { w.ReactNativeWebView.postMessage(JSON.stringify({ type: 'find', count: state.ranges.length, index: state.index })); } catch (e) {}
  }
  function paint () {
    if (!hl || typeof w.Highlight !== 'function') {
      var sel = window.getSelection();
      if (sel) { sel.removeAllRanges(); if (state.index >= 0) sel.addRange(state.ranges[state.index]); }
      return;
    }
    if (!document.getElementById('__nomad-find-style')) {
      var style = document.createElement('style');
      style.id = '__nomad-find-style';
      style.textContent = '::highlight(nomad-find){background-color:#ffeb3b;color:#000}::highlight(nomad-find-current){background-color:#ff9632;color:#000}';
      (document.head || document.documentElement).appendChild(style);
    }
    var all = new w.Highlight();
    state.ranges.forEach(function (r) { all.add(r); });
    hl.set('nomad-find', all);
    if (state.index >= 0) hl.set('nomad-find-current', new w.Highlight(state.ranges[state.index]));
    else hl.delete('nomad-find-current');
  }
  if (!query) {
    state.query = ''; state.ranges = []; state.index = -1;
    if (hl) { hl.delete('nomad-find'); hl.delete('nomad-find-current'); }
    return;
  }
  if (step === 0 || query !== state.query) {
    var q = fold(query), ranges = [];
    var skip = /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|TEXTAREA|SELECT|OPTION)$/;
    var walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT, {
      acceptNode: function (node) {
        var el = node.parentElement;
        if (!el || skip.test(el.tagName)) return NodeFilter.FILTER_REJECT;
        if (!el.getClientRects().length) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    for (var node = walker.nextNode(); node && ranges.length < ${FIND_LIMIT}; node = walker.nextNode()) {
      var text = fold(node.nodeValue || '');
      var at = text.indexOf(q);
      while (at !== -1 && ranges.length < ${FIND_LIMIT}) {
        var r = document.createRange();
        r.setStart(node, at);
        r.setEnd(node, at + q.length);
        ranges.push(r);
        at = text.indexOf(q, at + q.length);
      }
    }
    state.query = query;
    state.ranges = ranges;
    var first = -1;
    for (var i = 0; i < ranges.length; i++) { if (ranges[i].getBoundingClientRect().bottom >= 0) { first = i; break; } }
    state.index = ranges.length ? Math.max(0, first) : -1;
  } else if (state.ranges.length) {
    state.index = (state.index + step + state.ranges.length) % state.ranges.length;
  }
  paint();
  var cur = state.ranges[state.index];
  if (cur) {
    var box = cur.getBoundingClientRect(), vw = window.innerWidth, vh = window.innerHeight;
    if (box.top < 0 || box.bottom > vh || box.left < 0 || box.right > vw) {
      window.scrollBy({ top: box.top - vh / 2 + box.height / 2, left: (box.left < 0 || box.right > vw) ? box.left - vw / 2 : 0 });
    }
  }
  post();
}`

// The script to inject: search (step 0), the next (1) or previous (-1) match, or clear (query '').
export function findJs (query: string, step: -1 | 0 | 1 = 0): string {
  return `(${FIND_FN})(${JSON.stringify(String(query || ''))}, ${step}); true;`
}
