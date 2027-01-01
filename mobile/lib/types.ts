import type { DriveType } from './hyperUrl'

export interface DirEntry {
  name: string
  path: string
  isDir: boolean
}

// backend -> UI messages (JSON payloads of the RPC_* commands)
export interface StatusMsg {
  tabId: string
  phase: string
  message: string
  peers: number
}

export interface ContentMsg {
  tabId: string
  url: string
  ok: boolean
  key: string
  driveType: DriveType
  title?: string | null // drive title from index.json / index.md / index.html
  isDir: boolean
  mime: string
  path?: string
  entries?: DirEntry[]
  bodyBase64?: string
  http?: string // loopback gateway URL to load in the WebView (files are served, not inlined)
  port?: number // the drive's gateway port, for mapping loopback URLs back to hyper:// ones
  updated?: boolean // a background instant-cache refresh replacing an earlier cached render
}

export interface ErrorMsg {
  tabId: string
  url: string
  message: string
}

export interface LogEntry {
  level: string // log | warn | error | info | debug
  text: string
  ts: number
}

// Injected into every page WebView to forward console output + errors to RN.
export const CONSOLE_SHIM = `(function(){
  if (window.__nomadDevtools) return; window.__nomadDevtools = true;
  function send(level, args){
    try {
      var text = Array.prototype.map.call(args, function(a){
        try { return (typeof a === 'object' && a !== null) ? JSON.stringify(a) : String(a); } catch(e){ return String(a); }
      }).join(' ');
      window.ReactNativeWebView && window.ReactNativeWebView.postMessage(JSON.stringify({type:'console', level:level, text:text}));
    } catch(e){}
  }
  ['log','warn','error','info','debug'].forEach(function(level){
    var orig = console[level];
    console[level] = function(){ send(level, arguments); if (orig) orig.apply(console, arguments); };
  });
  window.addEventListener('error', function(e){ send('error', [e.message + ' (' + (e.filename||'') + ':' + (e.lineno||0) + ')']); });
  window.addEventListener('unhandledrejection', function(e){ send('error', ['Unhandled rejection: ' + ((e.reason && e.reason.message) || e.reason)]); });
  true;
})();`

// Run after each page load to report the page's icon for shortcuts and tab cards. Picks the biggest
// declared icon (an SVG counts as big), else /favicon.ico, and draws it to a canvas so RN gets a
// PNG data URL: that also covers SVG icons (RN's Image can't draw SVG) and drive pages served from
// the loopback gateway, whose URLs stop working later. A cross-origin icon without CORS taints the
// canvas, so then only its URL is sent.
export const FAVICON_JS = `(function(){
  try {
    if (window.__nomadFavicon) return; window.__nomadFavicon = true;
    function post(m){ try { m.type = 'favicon'; m.page = location.href; window.ReactNativeWebView.postMessage(JSON.stringify(m)); } catch(e){} }
    var best = null, bestSize = -1, links = document.querySelectorAll('link[rel]');
    for (var i = 0; i < links.length; i++) {
      var l = links[i], rel = (l.getAttribute('rel') || '').toLowerCase();
      var touch = rel.indexOf('apple-touch-icon') !== -1;
      if (!l.href || (!touch && rel.split(/\\s+/).indexOf('icon') === -1)) continue;
      var size = touch ? 180 : 32, m = /(\\d+)x\\d+/.exec(l.getAttribute('sizes') || '');
      if (m) size = parseInt(m[1], 10);
      if (/svg/i.test(l.type || '') || /\\.svg([?#]|$)/i.test(l.href)) size = 1000;
      if (size > bestSize) { best = l.href; bestSize = size; }
    }
    var href = best || (location.origin + '/favicon.ico');
    var img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = function(){
      try {
        var c = document.createElement('canvas'); c.width = c.height = 96;
        c.getContext('2d').drawImage(img, 0, 0, 96, 96);
        post({ dataUrl: c.toDataURL('image/png'), href: href });
      } catch (e) { post({ href: href }); }
    };
    img.onerror = function(){ if (best) post({ href: href }); };
    img.src = href;
  } catch (e) {}
  true;
})();`

// Injected after load into every page WebView (with FAVICON_JS): reports the site's color for the
// browser's top bar (lib/siteTheme.ts), as Chrome picks it. A <meta name="theme-color"> whose media
// query matches (so a site's dark color in dark mode), else the web manifest's theme_color, else
// none. The page's own CSS engine resolves the color, so the app gets rgb()/rgba(). It reports again
// when a single-page app swaps the meta tag or the system turns dark or light, and only on a change.
export const THEME_COLOR_JS = `(function(){
  try {
    if (window.__nomadThemeColor) return; window.__nomadThemeColor = true;
    var last, manifest, fetching = false;
    function post(color){
      if (color === last) return; last = color;
      try { window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'theme-color', page: location.href, color: color })); } catch(e){}
    }
    function resolve(c){
      if (!c || typeof c !== 'string') return null;
      var el = document.createElement('i'); el.style.color = c;
      if (!el.style.color) return null;
      el.style.display = 'none'; (document.body || document.documentElement).appendChild(el);
      var v = getComputedStyle(el).color; el.remove();
      return v || null;
    }
    function fromMeta(){
      var metas = document.querySelectorAll('meta[name="theme-color" i]');
      for (var i = 0; i < metas.length; i++) {
        var media = metas[i].getAttribute('media');
        if (media && !window.matchMedia(media).matches) continue;
        var c = resolve(metas[i].getAttribute('content'));
        if (c) return c;
      }
      return null;
    }
    function update(){
      var c = fromMeta();
      if (c) return post(c);
      if (manifest !== undefined) return post(manifest);
      var link = document.querySelector('link[rel~="manifest" i]');
      if (!link || !link.href) return post(null);
      if (fetching) return; fetching = true;
      fetch(link.href, { credentials: link.crossOrigin === 'use-credentials' ? 'include' : 'same-origin' })
        .then(function(r){ return r.json(); })
        .then(function(j){ manifest = resolve(j && j.theme_color); })
        .catch(function(){ manifest = null; })
        .then(function(){ fetching = false; update(); });
    }
    update();
    if (window.MutationObserver && document.head) {
      new MutationObserver(update).observe(document.head, { childList: true, subtree: true, attributes: true, attributeFilter: ['content', 'media'] });
    }
    try { window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', update); } catch(e){}
  } catch (e) {}
  true;
})();`

// Tells the app when the page enters or leaves fullscreen (a video's fullscreen button,
// element.requestFullscreen()), so Android's back takes it out of fullscreen instead of leaving the
// page (backAction in lib/navStack.ts). It says so once at load too, which clears a page that left.
export const FULLSCREEN_JS = `(function(){
  try {
    if (window.__nomadFullscreen) return; window.__nomadFullscreen = true;
    function post(){
      var on = !!(document.fullscreenElement || document.webkitFullscreenElement);
      try { window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'page-fullscreen', on: on })); } catch(e){}
    }
    document.addEventListener('fullscreenchange', post);
    document.addEventListener('webkitfullscreenchange', post);
    post();
  } catch(e){}
})(); true;`

// Takes the page out of fullscreen, as Esc does on a computer.
export const EXIT_FULLSCREEN_JS = `(function(){
  try {
    if (document.exitFullscreen) document.exitFullscreen().catch(function(){});
    else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
  } catch(e){}
})(); true;`

// The color at the bottom of the page, for the strip under it (the navigation bar), as Chrome colors
// that bar with the page. It reads the element at the bottom middle of the screen and the first
// background behind it that you can't see through; a page with none has the WebView's canvas (dark
// for a page in color-scheme dark). Read again as the page scrolls, resizes or changes its look.
export const PAGE_BG_JS = `(function(){
  try {
    if (window.__nomadPageBg) return; window.__nomadPageBg = true;
    var last, timer;
    // Computed colors are rgb(r, g, b) or rgba(r, g, b, a). (No regex escapes: this is a template string.)
    function opaque(c){
      if (!c) return false;
      if (c.indexOf('rgb(') === 0) return true;
      return c.indexOf('rgba(') === 0 && parseFloat(c.split(',')[3]) >= 0.99;
    }
    function bgOf(el){
      for (; el && el.nodeType === 1; el = el.parentElement) {
        var c = getComputedStyle(el).backgroundColor;
        if (opaque(c)) return c;
      }
      return null;
    }
    function sample(){
      timer = null;
      var x = Math.floor(window.innerWidth / 2), y = Math.max(0, window.innerHeight - 2);
      var c = bgOf(document.elementFromPoint(x, y)) || bgOf(document.body) || bgOf(document.documentElement);
      if (!c) {
        var scheme = getComputedStyle(document.documentElement).colorScheme || '';
        if (!scheme || scheme === 'normal') {
          var meta = document.querySelector('meta[name="color-scheme" i]');
          scheme = (meta && meta.getAttribute('content')) || '';
        }
        var dark = /dark/.test(scheme) && !(/light/.test(scheme) && !window.matchMedia('(prefers-color-scheme: dark)').matches);
        c = dark ? 'rgb(18, 18, 18)' : null;
      }
      if (c === last) return; last = c;
      try { window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'page-bg', page: location.href, color: c })); } catch(e){}
    }
    function soon(){ if (!timer) timer = setTimeout(sample, 200); }
    sample();
    window.addEventListener('scroll', soon, { passive: true });
    window.addEventListener('resize', soon);
    window.addEventListener('load', soon);
    try { window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', soon); } catch(e){}
    if (window.MutationObserver) {
      var mo = new MutationObserver(soon);
      mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] });
      if (document.body) mo.observe(document.body, { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] });
    }
  } catch (e) {}
  true;
})();`

// nomad.session (ADR-0031) for a page in a tab: a drive page (before NOMAD_SHIM, which puts it on
// window.nomad) and a web page (WEB_NOMAD_SHIM). Each call posts { type: 'nomad-session' } and the app
// answers through __nomadSessionResolve; the app works out the page's site from the tab, never from
// what the page sends (lib/usePersonaLogin.ts). 'change' events come in through
// __nomadSessionChange once the page listens. Errors carry desktop's names (UserDeniedError, TypeError).
export const SESSION_SHIM = `(function(){
  if (window.__nomadSession) return;
  var pending = {}, seq = 0;
  function call(method, opts){
    return new Promise(function(resolve, reject){
      var id = 's' + (++seq);
      pending[id] = { resolve: resolve, reject: reject };
      try {
        window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'nomad-session', payload: { id: id, method: method, opts: opts || {} } }));
      } catch (e) { delete pending[id]; reject(e); }
    });
  }
  window.__nomadSessionResolve = function(id, result){
    var p = pending[id]; if (!p) return; delete pending[id];
    if (result && result.ok) return p.resolve(result.value === undefined ? null : result.value);
    var e = (result && result.name === 'TypeError') ? new TypeError(result.error) : new Error((result && result.error) || 'nomad.session error');
    if (result && result.name && result.name !== 'TypeError') e.name = result.name;
    p.reject(e);
  };
  var target = typeof EventTarget === 'function' ? new EventTarget() : null;
  var listening = false;
  window.__nomadSessionChange = function(session){
    if (!target) return;
    var ev = new Event('change');
    ev.session = session || null;
    target.dispatchEvent(ev);
  };
  window.__nomadSession = {
    requestLogin: function(opts){ return call('requestLogin', opts && typeof opts === 'object' ? { perms: opts.perms, maxAge: opts.maxAge } : {}); },
    getCurrent: function(){ return call('getCurrent'); },
    revoke: function(){ return call('revoke').then(function(){}); },
    addEventListener: function(type, fn, o){
      if (!target) return;
      target.addEventListener(type, fn, o);
      if (type === 'change' && !listening) { listening = true; call('watch').catch(function(){}); }
    },
    removeEventListener: function(type, fn, o){ if (target) target.removeEventListener(type, fn, o); },
    dispatchEvent: function(ev){ return target ? target.dispatchEvent(ev) : false; }
  };
  true;
})();`

// A web page (http/https) in a tab gets nomad.session, as on desktop, where every site can ask the
// user to log in with a Persona. Nothing else of window.nomad: the drive APIs stay on drive pages.
export const WEB_NOMAD_SHIM = SESSION_SHIM + `(function(){
  if (!window.nomad && window.__nomadSession) {
    window.nomad = { session: window.__nomadSession };
  }
  true;
})();`

// nomad.peersockets for a drive page (desktop: app/bg/web-apis/fg/external.ts). join(topic) and
// watch() give EventTargets with desktop's events; each posts { type: 'nomad-peersocket' } to the app,
// which adds the tab's drive (never the page's word for it) and forwards it to the backend
// (backend/lib/peersockets.mjs, the same wire as desktop, so a phone and a computer with the same
// drive open talk). Events come back through __nomadPeersocketEvent(page, id, event). `page` is a
// random id for this page load: the app closes an older load's topics when a new one speaks, and
// drops events meant for it. Messages cross the bridge as base64 and arrive as Uint8Array.
export const PEERSOCKETS_SHIM = `(function(){
  if (window.__nomadPeersockets) return;
  var page = Math.random().toString(36).slice(2, 10) || 'p';
  var seq = 0, open = {};
  function post(payload){
    payload.page = page;
    try { window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'nomad-peersocket', payload: payload })); } catch (e) {}
  }
  function toBase64(u8){
    var s = '';
    for (var i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return btoa(s);
  }
  function fromBase64(b){
    var s = atob(b || ''), u8 = new Uint8Array(s.length);
    for (var i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i);
    return u8;
  }
  function bytes(msg){
    if (msg instanceof Uint8Array) return msg;
    if (msg instanceof ArrayBuffer) return new Uint8Array(msg);
    if (ArrayBuffer.isView(msg)) return new Uint8Array(msg.buffer, msg.byteOffset, msg.byteLength);
    if (typeof msg === 'string') return new TextEncoder().encode(msg);
    throw new TypeError('A peersocket message is a Uint8Array');
  }
  function target(id, action, topic){
    var t = new EventTarget();
    var closed = false;
    t.close = function(){
      if (closed) return;
      closed = true;
      delete open[id];
      post({ id: id, action: action === 'join' ? 'leave' : 'close', topic: topic });
    };
    open[id] = t;
    return t;
  }
  window.__nomadPeersocketEvent = function(p, id, ev){
    if (p !== page || !ev) return;
    var t = open[id];
    if (!t) return;
    var e = new Event(ev.kind);
    e.peerId = ev.peerId;
    if (ev.kind === 'writer' || ev.kind === 'message') e.writerKey = ev.writerKey || null;
    if (ev.kind === 'message') e.message = fromBase64(ev.data);
    t.dispatchEvent(e);
  };
  window.__nomadPeersockets = {
    join: function(topic){
      if (typeof topic !== 'string' || !topic) throw new TypeError('A topic is a string');
      var id = 't' + (++seq);
      var t = target(id, 'join', topic);
      t.send = function(peerId, msg){
        if (!open[id]) return;
        post({ id: id, action: 'send', topic: topic, peerId: String(peerId), data: toBase64(bytes(msg)) });
      };
      post({ id: id, action: 'join', topic: topic });
      return t;
    },
    watch: function(){
      var id = 'w' + (++seq);
      var t = target(id, 'watch');
      post({ id: id, action: 'watch' });
      return t;
    }
  };
  window.addEventListener && window.addEventListener('pagehide', function(){ post({ action: 'closePage' }); });
  true;
})();`

// nomad.objects for a drive page (desktop: app/bg/web-apis/fg/external.ts). get(name) gives a handle
// with read(), call(action, args), info() and a 'change' event carrying `version`. Each call posts
// { type: 'nomad-object' } to the app, which adds the tab's drive (never the page's word for it) and
// asks the backend (backend/lib/objects.mjs, desktop's object run by the same files). Answers come
// back through __nomadObjectResult(id, result), changes through __nomadObjectEvent(name, version).
export const OBJECTS_SHIM = `(function(){
  if (window.__nomadObjects) return;
  var seq = 0, pending = {}, handles = {};
  function ask(payload){
    return new Promise(function(resolve, reject){
      var id = 'o' + (++seq);
      payload.id = id;
      pending[id] = { resolve: resolve, reject: reject };
      try { window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'nomad-object', payload: payload })); }
      catch (e) { delete pending[id]; reject(e); }
    });
  }
  window.__nomadObjectResult = function(id, r){
    var p = pending[id];
    if (!p) return;
    delete pending[id];
    if (r && r.ok) p.resolve(r.value);
    else p.reject(new Error((r && r.message) || 'The call failed'));
  };
  window.__nomadObjectEvent = function(name, version){
    var list = handles[name] || [];
    for (var i = 0; i < list.length; i++) {
      var e = new Event('change');
      e.version = version;
      list[i].dispatchEvent(e);
    }
  };
  window.__nomadObjects = {
    get: function(name){
      name = String(name);
      var h = new EventTarget();
      var add = h.addEventListener.bind(h);
      var watching = false;
      h.addEventListener = function(type, fn, opts){
        if (type === 'change' && !watching) {
          watching = true;
          (handles[name] = handles[name] || []).push(h);
          ask({ action: 'watch', name: name }).catch(function(){});
        }
        return add(type, fn, opts);
      };
      h.name = name;
      h.read = function(){
        return ask({ action: 'read', name: name }).then(function(r){
          if (!r || !r.ready) throw new Error((r && r.error) || 'The object isn’t ready');
          return r.state;
        });
      };
      h.call = function(action, args){ return ask({ action: 'call', name: name, call: String(action), args: args === undefined ? null : args }); };
      h.info = function(){ return ask({ action: 'info', name: name }); };
      return h;
    }
  };
  true;
})();`

// Injected into drive WebViews so in-page `nomad.fs.*` calls (used by app frontends like the blog
// template) work on mobile. Exposes the SAME `nomad.fs` surface as desktop (ADR-0010) — the method
// list is the canonical shared/fs-manifest.mjs — over a postMessage bridge to the Bare backend
// (resolved by window.__nomadResolve). Reads work today; writes + writer-management currently
// reject (see backend dispatchNomad) until the mobile Vault exposes writable drives through the bridge.
export const NOMAD_SHIM = `(function(){
  if (window.nomad) return;
  var pending = {}, seq = 0;
  function rpc(method, url, args){
    return new Promise(function(resolve, reject){
      var id = 'b' + (++seq);
      pending[id] = { resolve: resolve, reject: reject };
      try {
        window.ReactNativeWebView.postMessage(JSON.stringify({
          type: 'nomad-rpc',
          payload: { id: id, api: 'fs', method: method, url: url || null, args: args || [] }
        }));
      } catch (e) { delete pending[id]; reject(e); }
    });
  }
  window.__nomadResolve = function(id, result){
    var p = pending[id]; if (!p) return; delete pending[id];
    if (result && result.ok) p.resolve(result.value);
    else p.reject(new Error((result && result.error) || 'nomad bridge error'));
  };
  function join(base, path){
    if (!path) return base;
    if (String(path).indexOf('://') !== -1) return path;
    var b = base; while (b.charAt(b.length - 1) === '/') b = b.slice(0, -1);
    var p = String(path); while (p.charAt(0) === '/') p = p.slice(1);
    return b + '/' + p;
  }
  var noopStream = function(){ return { addEventListener: function(){}, removeEventListener: function(){}, close: function(){} }; };
  // A path ('/data/x.json') is this page's drive, as desktop's massageUrl reads it.
  function abs(url){
    if (url && typeof url === 'object') url = url.url || url.href;
    url = String(url || '/');
    if (url.indexOf('://') !== -1) return url;
    return page && page.origin ? join(page.origin, url) : url;
  }
  // get/readFile with 'binary' come over the bridge as base64; the page gets a Uint8Array.
  function wantsBinary(o){ return o === 'binary' || !!(o && typeof o === 'object' && o.encoding === 'binary'); }
  function fromBase64(b){
    var s = atob(b || ''), u8 = new Uint8Array(s.length);
    for (var i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i);
    return u8;
  }
  function read(method, url, o){
    return rpc(method, url, [o || {}]).then(function(v){ return wantsBinary(o) && typeof v === 'string' ? fromBase64(v) : v; });
  }
  // put/writeFile of a File, a Blob or bytes: base64 over the bridge, in pieces when it is big, which
  // the backend streams into the drive (backend/lib/page-uploads.mjs). Text goes as it is.
  var PIECE = 768 * 1024;
  function toBase64(blob){
    return new Promise(function(resolve, reject){
      var r = new FileReader();
      r.onload = function(){ var s = String(r.result); resolve(s.slice(s.indexOf(',') + 1)); };
      r.onerror = function(){ reject(r.error || new Error('Could not read that file')); };
      r.readAsDataURL(blob);
    });
  }
  function write(method, url, data, o){
    o = typeof o === 'string' ? { encoding: o } : o || {};
    if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) data = new Blob([data]);
    if (!(data instanceof Blob)) return rpc(method, url, [data, o]);
    if (data.size <= PIECE) {
      return toBase64(data).then(function(b){ return rpc(method, url, [b, Object.assign({}, o, { encoding: 'base64' })]); });
    }
    return rpc('beginUpload', url, [data.size, o]).then(function(id){
      function next(at){
        if (at >= data.size) return rpc('finishUpload', url, [id]);
        return toBase64(data.slice(at, at + PIECE))
          .then(function(b){ return rpc('uploadPiece', url, [id, at, b]); })
          .then(function(){ return next(at + PIECE); });
      }
      return next(0).catch(function(err){ rpc('abortUpload', url, [id]).catch(function(){}); throw err; });
    });
  }
  // desktop's createStat (app/bg/web-apis/fg/stat.ts), for readdir's includeStats.
  function check(mode, mask){ return function(){ return (mask & mode) === mask; }; }
  function createStat(d){
    if (!d) return null;
    var mode = d.mode || 0;
    return {
      mode: mode, size: d.size || 0, offset: 0, blocks: 0, downloaded: 0,
      atime: new Date(d.mtime || 0), mtime: new Date(d.mtime || 0), ctime: new Date(d.ctime || 0),
      linkname: null, metadata: d.metadata || {},
      isSocket: check(mode, 49152), isSymbolicLink: check(mode, 40960), isFile: check(mode, 32768),
      isBlockDevice: check(mode, 24576), isDirectory: check(mode, 16384),
      isCharacterDevice: check(mode, 8192), isFIFO: check(mode, 4096)
    };
  }
  function readdir(url, o){
    return rpc('readdir', url, [o || {}]).then(function(list){
      if (o && o.includeStats && Array.isArray(list)) list.forEach(function(n){ if (n) n.stat = createStat(n.stat); });
      return list;
    });
  }
  // Scoped drive handle — paths are relative to the drive (mirrors desktop fg/fs.js).
  function driveApi(url){
    return {
      get url(){ return url; },
      getInfo: function(o){ return rpc('getInfo', url, [o || {}]); },
      entry: function(p, o){ return rpc('entry', join(url, p), [o || {}]); },
      stat: function(p, o){ return rpc('stat', join(url, p), [o || {}]); },
      get: function(p, o){ return read('get', join(url, p), o); },
      readFile: function(p, o){ return read('readFile', join(url, p), o); },
      list: function(p, o){ return rpc('list', join(url, p || '/'), [o || {}]); },
      readdir: function(p, o){ return readdir(join(url, p || '/'), o); },
      query: function(p, o){ return rpc('query', join(url, p || '/'), [o || {}]); },
      put: function(p, data, o){ return write('put', join(url, p), data, o); },
      writeFile: function(p, data, o){ return write('writeFile', join(url, p), data, o); },
      del: function(p, o){ return rpc('del', join(url, p), [o || {}]); },
      configure: function(info, o){ return rpc('configure', url, [info, o || {}]); },
      createInvite: function(o){ return rpc('createInvite', url, [o || {}]); },
      listRequests: function(){ return rpc('listRequests', url, []); },
      approveRequest: function(k, o){ return rpc('approveRequest', url, [k, o || {}]); },
      denyRequest: function(k){ return rpc('denyRequest', url, [k]); },
      removeWriter: function(k){ return rpc('removeWriter', url, [k]); },
      listWriters: function(){ return rpc('listWriters', url, []); },
      // Draft Mode (ADR-0012) — stage/preview/discard work on mobile; Publish only for owned drives.
      beginDraft: function(){ return rpc('beginDraft', url, []); },
      endDraft: function(){ return rpc('endDraft', url, []); },
      draftStatus: function(){ return rpc('draftStatus', url, []); },
      publishDraft: function(o){ return rpc('publishDraft', url, [o || {}]); },
      discardDraft: function(o){ return rpc('discardDraft', url, [o || {}]); },
      setDraftPreview: function(on){ return rpc('setDraftPreview', url, [on]); },
      watch: noopStream,
      watchRequests: noopStream,
      watchDraft: noopStream
    };
  }
  // nomad.ai.chat — STREAMING (ADR-0013). The turn runs on a remote AI Provider (desktop) over the
  // Bridge; RN forwards each event back via window.__nomadAiEvent(id, ev). Returns an async iterator
  // of text chunks, mirroring desktop fg/ai.ts. The modifyDrive consent prompt is handled NATIVELY
  // by the RN app (that's where the human is), so the page never sees a 'prompt' event.
  var aiStreams = {};
  window.__nomadAiEvent = function(id, ev){
    var s = aiStreams[id]; if (!s) return;
    if (ev.kind === 'chunk') s.push({ value: ev.text, done: false });
    else if (ev.kind === 'tool') { if (s.onTool) { try { s.onTool(ev.event); } catch(e){} } }
    else if (ev.kind === 'reasoning') { if (s.onReasoning) { try { s.onReasoning(ev.text); } catch(e){} } }
    else if (ev.kind === 'done') { delete aiStreams[id]; s.end(); }
    else if (ev.kind === 'error') { delete aiStreams[id]; s.error(new Error((ev && ev.message) || 'AI error')); }
  };
  function aiChat(messages, opts){
    opts = opts || {};
    var id = 'a' + (++seq);
    var queue = [], done = false, err = null, waitResolve = null, waitReject = null;
    function push(item){ if (waitResolve){ var r = waitResolve; waitResolve = waitReject = null; r(item); } else queue.push(item); }
    function end(){ done = true; if (waitResolve){ var r = waitResolve; waitResolve = waitReject = null; r({ value: undefined, done: true }); } }
    function error(e){ if (waitReject){ var r = waitReject; waitResolve = waitReject = null; r(e); } else { err = e; } }
    aiStreams[id] = { push: push, end: end, error: error, onTool: opts.onToolEvent, onReasoning: opts.onReasoning };
    // The same opts desktop's fg/ai.ts forwards. driveUrl defaults to THIS page's Drive: desktop
    // reads the Drive (and its /ai/system.md) from the calling page's own URL, but the Provider
    // only sees driveUrl, so without it a page's own chat() ran with no Drive at all.
    var chatOpts = {
      driveUrl: opts.driveUrl || (page && page.origin) || null,
      allowWrite: opts.allowWrite,
      context: opts.context || null,
      model: opts.model || null,
      think: opts.think,
      effort: opts.effort || null,
      tools: opts.tools,
      maxTokens: opts.maxTokens
    };
    try {
      window.ReactNativeWebView.postMessage(JSON.stringify({
        type: 'nomad-ai-chat',
        payload: { id: id, messages: messages, opts: chatOpts }
      }));
    } catch (e) { delete aiStreams[id]; error(e); }
    var it = {
      next: function(){
        if (queue.length) return Promise.resolve(queue.shift());
        if (err){ var e = err; err = null; return Promise.reject(e); }
        if (done) return Promise.resolve({ value: undefined, done: true });
        return new Promise(function(resolve, reject){ waitResolve = resolve; waitReject = reject; });
      },
      // Consumer stopped early (break out of for-await) → cancel the remote turn.
      'return': function(){
        try { window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'nomad-ai-cancel', payload: { id: id } })); } catch (e){}
        delete aiStreams[id]; done = true;
        return Promise.resolve({ value: undefined, done: true });
      }
    };
    it[Symbol.asyncIterator] = function(){ return this; };
    return it;
  }

  var fs = function(url){ return driveApi(abs(url)); };
  fs.drive = function(url){ return driveApi(abs(url)); };
  fs.getInfo = function(url, o){ return rpc('getInfo', abs(url), [o || {}]); };
  fs.entry = function(url, o){ return rpc('entry', abs(url), [o || {}]); };
  fs.stat = function(url, o){ return rpc('stat', abs(url), [o || {}]); };
  fs.get = function(url, o){ return read('get', abs(url), o); };
  fs.readFile = function(url, o){ return read('readFile', abs(url), o); };
  fs.list = function(url, o){ return rpc('list', abs(url), [o || {}]); };
  fs.readdir = function(url, o){ return readdir(abs(url), o); };
  fs.query = function(url, o){ return rpc('query', abs(url), [o || {}]); };
  fs.put = function(url, data, o){ return write('put', abs(url), data, o); };
  fs.writeFile = function(url, data, o){ return write('writeFile', abs(url), data, o); };
  fs.del = function(url, o){ return rpc('del', abs(url), [o || {}]); };
  fs.isCollaborativeDrive = function(url){ return rpc('isCollaborativeDrive', abs(url), []); };
  fs.listWriters = function(url){ return rpc('listWriters', abs(url), []); };
  fs.mkdir = function(url, o){ return rpc('mkdir', abs(url), [o || {}]); };
  fs.createDrive = function(o){ return rpc('createDrive', null, [o || {}]).then(function(u){ return driveApi(u); }); };
  fs.createCollaborativeDrive = function(o){ return rpc('createCollaborativeDrive', null, [o || {}]).then(function(u){ return driveApi(u); }); };
  fs.beginDraft = function(url){ return rpc('beginDraft', abs(url), []); };
  fs.endDraft = function(url){ return rpc('endDraft', abs(url), []); };
  fs.draftStatus = function(url){ return rpc('draftStatus', abs(url), []); };
  fs.publishDraft = function(url, o){ return rpc('publishDraft', abs(url), [o || {}]); };
  fs.discardDraft = function(url, o){ return rpc('discardDraft', abs(url), [o || {}]); };
  fs.setDraftPreview = function(url, on){ return rpc('setDraftPreview', abs(url), [on]); };
  fs.watch = noopStream;
  fs.watchDraft = noopStream;
  // nomad.parseUrl — pure hyper:// URL parser (no RPC). Keep in sync with desktop's copy in
  // app/bg/web-apis/fg.ts. Returns null for non-hyper URLs. key is as-written (hex or z32).
  function parseUrl(url){
    var m = /^hyper:\\/\\/([^/+?#]+)(?:\\+([^/?#]+))?([^?#]*)(\\?[^#]*)?/.exec(String(url || ''));
    if (!m) return null;
    return { url: String(url), origin: 'hyper://' + m[1] + '/', key: m[1], version: m[2] || null, path: m[3] || '/', search: m[4] || '' };
  }
  // nomad.page — this page's own identity. The drive key/origin are HOST-provided (window.__nomadPage
  // is injected by the app for the drive it serves on this WebView); path/url are LIVE getters over
  // location, which is truthful here — pages load from the loopback http gateway (a real origin), so
  // native in-page navigations keep nomad.page.path current without re-injection.
  var page = null;
  if (window.__nomadPage && window.__nomadPage.key) {
    page = {
      key: window.__nomadPage.key,
      origin: 'hyper://' + window.__nomadPage.key + '/',
      version: null,
      get path () { return location.pathname || '/'; },
      get search () { return location.search || ''; },
      get url () { return this.origin + (location.pathname || '/').slice(1) + (location.search || ''); }
    };
  } else if (window.__nomadPage && window.__nomadPage.url) {
    page = parseUrl(window.__nomadPage.url);
  } else {
    page = parseUrl(location.href);
  }
  window.nomad = {
    page: page,
    parseUrl: parseUrl,
    fs: fs,
    ai: {
      chat: aiChat,
      // Mobile has no local runtime; connection testing is a Provider concern.
      testConnection: function(){ return Promise.resolve({ ok: false, error: 'AI runs on your desktop device' }); }
    },
    schemas: {
      validate: function(type, data){ return rpcApi('schemas', 'validate', null, [type, data]); }
    },
    markdown: {
      toHTML: function(md){ return rpcApi('markdown', 'toHTML', null, [md]); }
    },
    // nomad.session (ADR-0031): SESSION_SHIM, injected just before this.
    session: window.__nomadSession,
    // nomad.peersockets: PEERSOCKETS_SHIM, injected just before this.
    peersockets: window.__nomadPeersockets,
    // nomad.objects: OBJECTS_SHIM, injected just before this.
    objects: window.__nomadObjects,
    // nomad.input (ADR-0062): INPUT_SHIM (lib/inputShim.ts), injected just before this.
    input: window.__nomadInput
  };
  // schemas/markdown live on their own api names, so they use a small variant.
  function rpcApi(api, method, url, args){
    return new Promise(function(resolve, reject){
      var id = 'b' + (++seq);
      pending[id] = { resolve: resolve, reject: reject };
      try {
        window.ReactNativeWebView.postMessage(JSON.stringify({
          type: 'nomad-rpc',
          payload: { id: id, api: api, method: method, url: url || null, args: args || [] }
        }));
      } catch (e) { delete pending[id]; reject(e); }
    });
  }
  true;
})();`

// On-demand: ask the page for its current HTML (routed back as {type:'source'}).
export const VIEW_SOURCE_JS = `(function(){ try { window.ReactNativeWebView.postMessage(JSON.stringify({type:'source', html: '<!doctype html>\\n' + document.documentElement.outerHTML})); } catch(e){} true; })();`

export interface CreatedMsg {
  reqId: string
  ok: boolean
  url?: string
  key?: string
  type?: DriveType
  ns?: string
  title?: string
  message?: string
}
