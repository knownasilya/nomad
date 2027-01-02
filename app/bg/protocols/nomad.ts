import errorPage from '../lib/error-page';
import * as mime from '../lib/mime';
import { drivesDebugPage } from '../hyper/debugging';
import * as logLib from '../logger';
import path from 'path';
import fs from 'fs';
import jetpack from 'fs-jetpack';
import ICO from 'icojs';
import { HTML_PREVIEW_CSP } from '../../../shared/assets.mjs';
import * as assets from '../web-apis/bg/assets';
import * as autobases from '../hyper/autobases';
import * as settingsDb from '../dbs/settings';
import { editorRoute } from '../../lib/editor-route';
import { ISOLATION_HEADERS } from '../../lib/cross-origin-isolation';
import { parseRange, rangeResponse } from '../../../shared/byte-range.mjs';

// constants
// =

// content security policies
const NOMAD_CSP = `
  default-src 'self' nomad:;
  img-src nomad: asset: data: blob: hyper: http: https;
  script-src 'self' nomad: 'unsafe-eval';
  media-src 'self' nomad: hyper:;
  style-src 'self' 'unsafe-inline' nomad:;
  child-src 'self';
`.replace(/\n/g, '');
const NOMAD_APP_CSP = `
  default-src 'self' nomad:;
  img-src nomad: asset: data: blob: hyper: http: https;
  script-src 'self' nomad: hyper: 'unsafe-eval';
  media-src 'self' nomad: hyper:;
  style-src 'self' 'unsafe-inline' nomad:;
  child-src 'self' hyper:;
`.replace(/\n/g, '');
// nomad://sidebar-widgets, the shelf of widgets pinned to the sidebar (bg/ui/subwindows/
// sidebar-shelf.ts): its own scripts, and the drives' widget pages in frames, nothing else.
const SHELF_CSP = `
  default-src 'self' nomad:;
  img-src nomad: asset: data: hyper:;
  script-src 'self' nomad:;
  style-src 'self' 'unsafe-inline' nomad:;
  frame-src hyper:;
  child-src hyper:;
  object-src 'none';
`.replace(/\n/g, '');
// nomad://assets shows any file a Space keeps: a video, a song or a PDF plays from a blob: URL the
// page makes from the file's bytes, and pdf.js renders a PDF in a worker. Its frames are an e-book's
// pages, blob: documents the page builds with every script dropped, in `sandbox="allow-same-origin"`
// frames, under this same policy (a blob: document inherits it), so the book's pictures, styles and
// fonts are blob: URLs and nothing reaches the network; and an HTML file's frame, below. frame-src
// also holds any frame that tries to navigate somewhere else.
const ASSETS_CSP = `
  default-src 'self' nomad:;
  connect-src 'self' nomad: data: blob:;
  img-src nomad: asset: data: blob:;
  script-src 'self' nomad: 'unsafe-eval';
  worker-src 'self' nomad: blob:;
  media-src 'self' nomad: data: blob:;
  style-src 'self' 'unsafe-inline' nomad:;
  font-src 'self' nomad: data: blob:;
  frame-src blob: nomad://assets/html-frame;
  object-src 'none';
`.replace(/\n/g, '');
// The frame an HTML file in Assets runs in (userland/assets/html-frame.html): no origin (the
// sandbox), no network, no forms or popups; its own scripts and inline styles run.
const HTML_FRAME_CSP = `${HTML_PREVIEW_CSP}; sandbox allow-scripts`;
// nomad://search reaches a configurable, external index endpoint (a crawler's HTTP/JSON API,
// ADR-0014 §6) over fetch(), so it needs connect-src for http/https. The endpoint is the user's own
// choice (default localhost), matching the "no privileged indexer" stance — the page talks only to
// the index the user points it at.
const SEARCH_CSP = `
  default-src 'self' nomad:;
  connect-src 'self' nomad: http: https:;
  img-src nomad: asset: data: blob: hyper: http: https;
  script-src 'self' nomad: hyper: 'unsafe-eval';
  media-src 'self' nomad: hyper:;
  style-src 'self' 'unsafe-inline' nomad:;
  child-src 'self' hyper:;
`.replace(/\n/g, '');
const SIDEBAR_CSP = `
default-src 'self' nomad:;
img-src nomad: asset: data: blob: hyper: http: https;
script-src 'self' nomad: hyper: blob: 'unsafe-eval';
media-src 'self' nomad: hyper:;
style-src 'self' 'unsafe-inline' nomad:;
child-src 'self' nomad:;
`.replace(/\n/g, '');
// The editor hosts the Monaco TypeScript language service, which spawns web
// workers from nomad://assets/vs/* (a different host than the nomad://editor
// page). Allow those cross-host + blob: workers via worker-src/child-src.
// Monaco (>=0.44) inlines the codicon icon font as a data:font/ttf URI in
// editor.main.css, so font-src must allow data:.
const EDITOR_CSP = `
default-src 'self' nomad:;
img-src nomad: asset: data: blob: hyper: http: https;
script-src 'self' nomad: blob: 'unsafe-eval';
media-src 'self' nomad: hyper:;
style-src 'self' 'unsafe-inline' nomad:;
font-src 'self' nomad: data:;
child-src 'self' nomad: blob:;
worker-src 'self' nomad: blob:;
`.replace(/\n/g, '');

// The drive editor as VS Code's workbench (nomad://editor/vscode/, app/userland/editor/vscode-src/).
// It is cross-origin isolated (COOP + COEP, app/lib/cross-origin-isolation.ts): the TypeScript
// extension's server reads the drive's files and Nomad's types only with SharedArrayBuffer, and
// without it knows only the open files. Its TextMate grammars run WebAssembly, its workers and
// extension host come from blob: and its own files, and its icon font and theme images can be
// data: URLs.
const VSCODE_EDITOR_CSP = `
default-src 'self' nomad: blob: data:;
img-src nomad: asset: data: blob: hyper: http: https:;
script-src 'self' nomad: blob: 'unsafe-eval' 'wasm-unsafe-eval';
media-src 'self' nomad: hyper: blob:;
style-src 'self' 'unsafe-inline' nomad: blob:;
font-src 'self' nomad: data: blob:;
connect-src 'self' nomad: blob: data:;
child-src 'self' nomad: blob:;
frame-src 'self' nomad: blob:;
worker-src 'self' nomad: blob: data:;
`.replace(/\n/g, '');
// The extension host's frame: the same, plus its inline script (see app/lib/editor-route.ts).
const VSCODE_HOST_FRAME_CSP = VSCODE_EDITOR_CSP.replace("script-src 'self'", "script-src 'self' 'unsafe-inline'");

const logger = logLib.child({ category: 'nomad', subcategory: 'nomad-scheme' });

// nomad://assets/stream/<token>: the file's bytes with HTTP Range, streamed from its blob (the
// scheme has the `stream` privilege, main.js, so <video> seeks with ranges). Cancelling the request
// (a seek, the viewer closing) cancels the body, which stops the blob's download.
async function serveAssetStream(request: Request, token: string): Promise<Response> {
  const target = /^[0-9a-f]{16,128}$/.test(token) ? await assets.streamTarget(token) : null;
  if (!target) return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  const size = autobases.recordByteLength(target.record);
  const r = rangeResponse(parseRange(request.headers.get('range'), size), size);
  const headers = {
    'Content-Type': target.mime,
    'Cache-Control': 'no-store',
    // TV mode draws a frame of a film too. The token is the secret; this only names who may read.
    'Access-Control-Allow-Origin': request.headers.get('origin') === 'nomad://tv' ? 'nomad://tv' : 'nomad://assets',
    Vary: 'Origin',
    ...r.headers,
  };
  if (r.status === 416 || request.method === 'HEAD' || size === 0) {
    return new Response(null, { status: r.status, headers });
  }
  let chunks;
  try {
    chunks = await autobases.openRecordStream(target.record, { start: r.start, end: r.end });
  } catch (err) {
    logger.warn('Failed to stream an Asset', { err: String(err) });
    return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  }
  const it = chunks[Symbol.asyncIterator]();
  const body = new ReadableStream({
    async pull(controller) {
      try {
        const { value, done } = await it.next();
        if (done) controller.close();
        else controller.enqueue(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
      } catch (err) {
        controller.error(err);
      }
    },
    cancel() {
      chunks.destroy();
    },
  });
  return new Response(body, { status: r.status, headers });
}

// exported api
// =

export function register(protocol: Electron.Protocol) {
  protocol.handle('nomad', nomadProtocol);
}

// internal methods
// =

// Answers a nomad:// request: a file's path (read and sent), a function that makes the body, or
// nothing for an error page.
type Respond = (
  statusCode: number,
  status: string,
  contentType?: string,
  filePath?: string | (() => any),
  CSP?: string,
  extraHeaders?: Record<string, string>
) => Promise<Response>;

async function nomadProtocol(request: Request): Promise<Response> {
  logger.silly('nomad protocol request', { url: request.url });
  try {
    var cb: Respond = async (statusCode, status, contentType, filePath, CSP, extraHeaders) => {
      const headers = {
        'Cache-Control': 'no-cache',
        'Content-Type': contentType || 'text/html; charset=utf-8',
        'Content-Security-Policy': CSP || NOMAD_CSP,
        'Access-Control-Allow-Origin': '*',
        ...extraHeaders,
      };
      let body;
      if (typeof filePath === 'string') {
        try {
          // Read the file into a buffer and hand the whole body to Electron at
          // once. Re-wrapping a net.fetch() ReadableStream in a new Response
          // (`new Response(fileRes.body)`) races the stream pump across the
          // protocol.handle boundary on Electron 42 — intermittently the bytes
          // never reach the renderer, so nomad://desktop/ resolves with no
          // document and the tab falls to chrome-error / ERR_UNKNOWN_URL_SCHEME.
          // Buffering removes the race; nomad:// assets are small.
          const data = await fs.promises.readFile(filePath);
          return new Response(data, { status: statusCode, headers });
        } catch (e) {
          logger.warn('Failed to serve nomad asset', { filePath, err: e });
          return new Response(errorPage({ errorCode: 404, errorDescription: 'Not Found' }), {
            status: 404,
            headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' },
          });
        }
      } else if (typeof filePath === 'function') {
        body = filePath();
      } else {
        body = errorPage({ errorCode: statusCode, errorDescription: status });
      }
      return new Response(body, { status: statusCode, headers });
    };

    async function serveICO(filePath: string, size = 16) {
      // read the file
      const data = await jetpack.readAsync(filePath, 'buffer');

      // parse the ICO to get the 16x16
      const images = await ICO.parse(data, 'image/png');
      let image = images[0];
      for (let i = 1; i < images.length; i++) {
        if (Math.abs(images[i].width - size) < Math.abs(image.width - size)) {
          image = images[i];
        }
      }

      // serve
      return cb(200, 'OK', 'image/png', () => Buffer.from(image.buffer));
    }

    let requestUrl = request.url;

    // strip off the hash
    if (requestUrl.includes('#')) {
      requestUrl = requestUrl.slice(0, requestUrl.indexOf('#'));
    }

    // strip off the query
    if (requestUrl.includes('?')) {
      requestUrl = requestUrl.slice(0, requestUrl.indexOf('?'));
    }

    // redirects from old pages
    if (requestUrl.startsWith('nomad://start/')) {
      return cb(
        200,
        'OK',
        'text/html',
        () => `<!doctype html><meta http-equiv="refresh" content="0; url=nomad://desktop/">`
      );
    }

    // browser ui
    if (requestUrl === 'nomad://shell-window/') {
      return cb(
        200,
        'OK',
        'text/html; charset=utf-8',
        path.join(__dirname, 'fg', 'shell-window', 'index.html')
      );
    }
    if (requestUrl === 'nomad://shell-window/main.js') {
      return cb(
        200,
        'OK',
        'application/javascript; charset=utf-8',
        path.join(__dirname, 'fg', 'shell-window', 'index.build.js')
      );
    }
    // The AI Sidebar's dictation recorder, an AudioWorklet module (fg/shell-window/dictation.ts).
    if (requestUrl === 'nomad://shell-window/dictation-capture.js') {
      return cb(
        200,
        'OK',
        'application/javascript; charset=utf-8',
        path.join(__dirname, 'fg', 'shell-window', 'dictation-capture.js')
      );
    }
    if (requestUrl === 'nomad://location-bar/') {
      return cb(
        200,
        'OK',
        'text/html; charset=utf-8',
        path.join(__dirname, 'fg', 'location-bar', 'index.html')
      );
    }
    if (requestUrl === 'nomad://shell-menus/') {
      return cb(
        200,
        'OK',
        'text/html; charset=utf-8',
        path.join(__dirname, 'fg', 'shell-menus', 'index.html')
      );
    }
    if (requestUrl === 'nomad://prompts/') {
      return cb(
        200,
        'OK',
        'text/html; charset=utf-8',
        path.join(__dirname, 'fg', 'prompts', 'index.html')
      );
    }
    if (requestUrl === 'nomad://perm-prompt/') {
      return cb(
        200,
        'OK',
        'text/html; charset=utf-8',
        path.join(__dirname, 'fg', 'perm-prompt', 'index.html')
      );
    }
    if (requestUrl === 'nomad://modals/') {
      return cb(
        200,
        'OK',
        'text/html; charset=utf-8',
        path.join(__dirname, 'fg', 'modals', 'index.html')
      );
    }
    if (requestUrl === 'nomad://assets/syntax-highlight.js') {
      return cb(
        200,
        'OK',
        'application/javascript; charset=utf-8',
        path.join(__dirname, 'assets/js/syntax-highlight.js')
      );
    }
    if (requestUrl === 'nomad://assets/syntax-highlight.css') {
      return cb(
        200,
        'OK',
        'text/css; charset=utf-8',
        path.join(__dirname, 'assets/css/syntax-highlight.css')
      );
    }
    if (requestUrl === 'nomad://assets/design-tokens.css') {
      return cb(
        200,
        'OK',
        'text/css; charset=utf-8',
        path.join(__dirname, 'assets/css/design-tokens.css')
      );
    }
    if (requestUrl === 'nomad://assets/font-awesome.css') {
      return cb(
        200,
        'OK',
        'text/css; charset=utf-8',
        path.join(__dirname, 'assets/css/fa-all.min.css')
      );
    }
    if (requestUrl === 'nomad://assets/webfonts/fa-regular-400.woff2') {
      return cb(
        200,
        'OK',
        'text/css; charset=utf-8',
        path.join(__dirname, 'assets/fonts/fa-regular-400.woff2')
      );
    }
    if (requestUrl === 'nomad://assets/webfonts/fa-regular-400.woff') {
      return cb(
        200,
        'OK',
        'text/css; charset=utf-8',
        path.join(__dirname, 'assets/fonts/fa-regular-400.woff')
      );
    }
    if (requestUrl === 'nomad://assets/webfonts/fa-regular-400.svg') {
      return cb(
        200,
        'OK',
        'text/css; charset=utf-8',
        path.join(__dirname, 'assets/fonts/fa-regular-400.svg')
      );
    }
    if (requestUrl === 'nomad://assets/webfonts/fa-solid-900.woff2') {
      return cb(
        200,
        'OK',
        'text/css; charset=utf-8',
        path.join(__dirname, 'assets/fonts/fa-solid-900.woff2')
      );
    }
    if (requestUrl === 'nomad://assets/webfonts/fa-solid-900.woff') {
      return cb(
        200,
        'OK',
        'text/css; charset=utf-8',
        path.join(__dirname, 'assets/fonts/fa-solid-900.woff')
      );
    }
    if (requestUrl === 'nomad://assets/webfonts/fa-solid-900.svg') {
      return cb(
        200,
        'OK',
        'text/css; charset=utf-8',
        path.join(__dirname, 'assets/fonts/fa-solid-900.svg')
      );
    }
    if (requestUrl === 'nomad://assets/webfonts/fa-brands-400.woff2') {
      return cb(
        200,
        'OK',
        'text/css; charset=utf-8',
        path.join(__dirname, 'assets/fonts/fa-brands-400.woff2')
      );
    }
    if (requestUrl === 'nomad://assets/webfonts/fa-brands-400.woff') {
      return cb(
        200,
        'OK',
        'text/css; charset=utf-8',
        path.join(__dirname, 'assets/fonts/fa-brands-400.woff')
      );
    }
    if (requestUrl === 'nomad://assets/webfonts/fa-brands-400.svg') {
      return cb(
        200,
        'OK',
        'text/css; charset=utf-8',
        path.join(__dirname, 'assets/fonts/fa-brands-400.svg')
      );
    }
    if (requestUrl === 'nomad://assets/font-photon-entypo') {
      return cb(
        200,
        'OK',
        'application/font-woff',
        path.join(__dirname, 'assets/fonts/photon-entypo.woff')
      );
    }
    if (requestUrl === 'nomad://assets/font-source-sans-pro') {
      return cb(
        200,
        'OK',
        'application/font-woff2',
        path.join(__dirname, 'assets/fonts/source-sans-pro.woff2')
      );
    }
    if (requestUrl === 'nomad://assets/font-source-sans-pro-le') {
      return cb(
        200,
        'OK',
        'application/font-woff2',
        path.join(__dirname, 'assets/fonts/source-sans-pro-le.woff2')
      );
    }
    if (requestUrl === 'nomad://assets/logo-black.svg') {
      return cb(200, 'OK', 'image/svg+xml', path.join(__dirname, 'assets/img/logo-black.svg'));
    }
    if (requestUrl === 'nomad://assets/spinner.gif') {
      return cb(200, 'OK', 'image/gif', path.join(__dirname, 'assets/img/spinner.gif'));
    }
    if (requestUrl.startsWith('nomad://assets/logo2')) {
      return cb(200, 'OK', 'image/png', path.join(__dirname, 'assets/img/logo2.png'));
    }
    if (requestUrl.startsWith('nomad://assets/logo-ondark')) {
      return cb(200, 'OK', 'image/png', path.join(__dirname, 'assets/img/logo-ondark.png'));
    }
    if (requestUrl.startsWith('nomad://assets/logo')) {
      return cb(200, 'OK', 'image/png', path.join(__dirname, 'assets/img/logo.png'));
    }
    if (requestUrl.startsWith('nomad://assets/default-user-thumb')) {
      return cb(200, 'OK', 'image/jpeg', path.join(__dirname, 'assets/img/default-user-thumb.jpg'));
    }
    if (requestUrl.startsWith('nomad://assets/default-thumb')) {
      return cb(200, 'OK', 'image/jpeg', path.join(__dirname, 'assets/img/default-thumb.jpg'));
    }
    if (requestUrl.startsWith('nomad://assets/default-frontend-thumb')) {
      return cb(
        200,
        'OK',
        'image/jpeg',
        path.join(__dirname, 'assets/img/default-frontend-thumb.jpg')
      );
    }
    if (requestUrl.startsWith('nomad://assets/search-icon-large')) {
      return cb(200, 'OK', 'image/jpeg', path.join(__dirname, 'assets/img/search-icon-large.png'));
    }
    if (requestUrl.startsWith('nomad://assets/favicons/')) {
      return serveICO(
        path.join(__dirname, 'assets/favicons', requestUrl.slice('nomad://assets/favicons/'.length))
      );
    }
    if (requestUrl.startsWith('nomad://assets/search-engines/')) {
      return cb(
        200,
        'OK',
        'image/png',
        path.join(
          __dirname,
          'assets/img/search-engines',
          requestUrl.slice('nomad://assets/search-engines/'.length)
        )
      );
    }
    if (requestUrl.startsWith('nomad://assets/img/templates/')) {
      let imgPath = requestUrl.slice('nomad://assets/img/templates/'.length);
      return cb(200, 'OK', 'image/png', path.join(__dirname, `assets/img/templates/${imgPath}`));
    }
    if (requestUrl.startsWith('nomad://assets/img/frontends/')) {
      let imgPath = requestUrl.slice('nomad://assets/img/frontends/'.length);
      return cb(200, 'OK', 'image/png', path.join(__dirname, `assets/img/frontends/${imgPath}`));
    }
    if (requestUrl.startsWith('nomad://assets/img/drive-types/')) {
      let imgPath = requestUrl.slice('nomad://assets/img/drive-types/'.length);
      return cb(200, 'OK', 'image/png', path.join(__dirname, `assets/img/drive-types/${imgPath}`));
    }

    // userland
    if (requestUrl === 'nomad://app-stdlib' || requestUrl.startsWith('nomad://app-stdlib/')) {
      return serveAppAsset(requestUrl, path.join(__dirname, 'userland', 'app-stdlib'), cb);
    }
    if (requestUrl === 'nomad://diff' || requestUrl.startsWith('nomad://diff/')) {
      return serveAppAsset(requestUrl, path.join(__dirname, 'userland', 'diff'), cb);
    }
    if (requestUrl === 'nomad://library' || requestUrl.startsWith('nomad://library/')) {
      return serveAppAsset(
        requestUrl,
        path.join(__dirname, 'userland', 'library'),
        cb,
        // @ts-ignore
        { fallbackToIndexHTML: true }
      );
    }
    if (requestUrl === 'nomad://drive-view' || requestUrl.startsWith('nomad://drive-view/')) {
      return serveAppAsset(requestUrl, path.join(__dirname, 'userland', 'drive-view'), cb);
    }
    if (requestUrl === 'nomad://cmd-pkg' || requestUrl.startsWith('nomad://cmd-pkg/')) {
      return serveAppAsset(requestUrl, path.join(__dirname, 'userland', 'cmd-pkg'), cb);
    }
    if (requestUrl === 'nomad://site-info' || requestUrl.startsWith('nomad://site-info/')) {
      return serveAppAsset(
        requestUrl,
        path.join(__dirname, 'userland', 'site-info'),
        cb,
        // @ts-ignore
        { fallbackToIndexHTML: true }
      );
    }
    if (requestUrl === 'nomad://setup' || requestUrl.startsWith('nomad://setup/')) {
      return serveAppAsset(
        requestUrl,
        path.join(__dirname, 'userland', 'setup'),
        cb,
        // @ts-ignore
        { fallbackToIndexHTML: true }
      );
    }
    if (requestUrl === 'nomad://init' || requestUrl.startsWith('nomad://init/')) {
      return serveAppAsset(
        requestUrl,
        path.join(__dirname, 'userland', 'init'),
        cb,
        // @ts-ignore
        { fallbackToIndexHTML: true }
      );
    }
    if (requestUrl === 'nomad://editor' || requestUrl.startsWith('nomad://editor/')) {
      const editorDir = path.join(__dirname, 'userland', 'editor');
      const route = editorRoute(request.url, Number(await settingsDb.get('editor_vscode')) === 1);
      if (route.redirect) return Response.redirect(route.redirect, 302);
      return serveAppAsset(
        requestUrl,
        editorDir,
        cb,
        // @ts-ignore
        {
          CSP: route.hostFrame ? VSCODE_HOST_FRAME_CSP : route.vscode ? VSCODE_EDITOR_CSP : EDITOR_CSP,
          headers: route.vscode ? ISOLATION_HEADERS : undefined,
        }
      );
    }
    if (requestUrl === 'nomad://explorer' || requestUrl.startsWith('nomad://explorer/')) {
      return serveAppAsset(
        requestUrl,
        path.join(__dirname, 'userland', 'explorer'),
        cb,
        // @ts-ignore
        { fallbackToIndexHTML: true }
      );
    }
    if (
      requestUrl === 'nomad://hypercore-tools' ||
      requestUrl.startsWith('nomad://hypercore-tools/')
    ) {
      return serveAppAsset(
        requestUrl,
        path.join(__dirname, 'userland', 'hypercore-tools'),
        cb,
        // @ts-ignore
        { fallbackToIndexHTML: true }
      );
    }
    if (requestUrl === 'nomad://webterm' || requestUrl.startsWith('nomad://webterm/')) {
      return serveAppAsset(requestUrl, path.join(__dirname, 'userland', 'webterm'), cb, {
        fallbackToIndexHTML: true,
        CSP: SIDEBAR_CSP,
      });
    }
    if (
      requestUrl === 'nomad://sidebar-widgets' ||
      requestUrl.startsWith('nomad://sidebar-widgets/')
    ) {
      return serveAppAsset(requestUrl, path.join(__dirname, 'userland', 'sidebar-widgets'), cb, {
        CSP: SHELF_CSP,
      });
    }
    if (requestUrl === 'nomad://desktop' || requestUrl.startsWith('nomad://desktop/')) {
      return serveAppAsset(requestUrl, path.join(__dirname, 'userland', 'desktop'), cb, {
        CSP: NOMAD_APP_CSP,
        fallbackToIndexHTML: true,
      });
    }
    if (requestUrl === 'nomad://history' || requestUrl.startsWith('nomad://history/')) {
      return serveAppAsset(requestUrl, path.join(__dirname, 'userland', 'history'), cb);
    }
    if (requestUrl === 'nomad://notes' || requestUrl.startsWith('nomad://notes/')) {
      return serveAppAsset(
        requestUrl,
        path.join(__dirname, 'userland', 'notes'),
        cb,
        // @ts-ignore
        { fallbackToIndexHTML: true }
      );
    }
    // A drive's version history (shared/drive-history.mjs): ?drive=<url>&path=<file>.
    if (requestUrl === 'nomad://versions' || requestUrl.startsWith('nomad://versions/')) {
      return serveAppAsset(
        requestUrl,
        path.join(__dirname, 'userland', 'versions'),
        cb,
        // @ts-ignore
        { fallbackToIndexHTML: true }
      );
    }
    // The family calendar: the user's and the Space's events, and iCal feeds. ?day= is a route.
    if (requestUrl === 'nomad://calendar' || requestUrl.startsWith('nomad://calendar/')) {
      return serveAppAsset(
        requestUrl,
        path.join(__dirname, 'userland', 'calendar'),
        cb,
        // @ts-ignore
        { fallbackToIndexHTML: true }
      );
    }
    // TV mode (ADR-0063): the Space's movies, music, reading and apps for a screen across the room.
    if (requestUrl === 'nomad://tv' || requestUrl.startsWith('nomad://tv/')) {
      return serveAppAsset(requestUrl, path.join(__dirname, 'userland', 'tv'), cb, { CSP: ASSETS_CSP });
    }
    // Chat in a shared Space (ADR-0051). ?space=&channel=&thread= and ?space=&dm= are routes.
    if (requestUrl === 'nomad://chat' || requestUrl.startsWith('nomad://chat/')) {
      return serveAppAsset(
        requestUrl,
        path.join(__dirname, 'userland', 'chat'),
        cb,
        // @ts-ignore
        { fallbackToIndexHTML: true }
      );
    }
    // The Persona Inbox (ADR-0036): direct messages. /new and ?persona=&with= are routes of one page.
    if (requestUrl === 'nomad://messages' || requestUrl.startsWith('nomad://messages/')) {
      return serveAppAsset(
        requestUrl,
        path.join(__dirname, 'userland', 'messages'),
        cb,
        // @ts-ignore
        { fallbackToIndexHTML: true }
      );
    }
    if (requestUrl === 'nomad://reader' || requestUrl.startsWith('nomad://reader/')) {
      return serveAppAsset(
        requestUrl,
        path.join(__dirname, 'userland', 'reader'),
        cb,
        // @ts-ignore
        { fallbackToIndexHTML: true }
      );
    }
    if (requestUrl === 'nomad://search' || requestUrl.startsWith('nomad://search/')) {
      return serveAppAsset(
        requestUrl,
        path.join(__dirname, 'userland', 'search'),
        cb,
        // @ts-ignore
        { CSP: SEARCH_CSP, fallbackToIndexHTML: true }
      );
    }
    // The user's AI: its chats, memory, skills, packages, sites and setup (userland/ai). /chats, /memory, /skills, /packages,
    // /sites and /setup are routes of one page.
    if (requestUrl === 'nomad://ai' || requestUrl.startsWith('nomad://ai/')) {
      return serveAppAsset(
        requestUrl,
        path.join(__dirname, 'userland', 'ai'),
        cb,
        // @ts-ignore
        { fallbackToIndexHTML: true }
      );
    }
    if (requestUrl === 'nomad://settings' || requestUrl.startsWith('nomad://settings/')) {
      return serveAppAsset(requestUrl, path.join(__dirname, 'userland', 'settings'), cb);
    }
    if (requestUrl === 'nomad://objects' || requestUrl.startsWith('nomad://objects/')) {
      return serveAppAsset(
        requestUrl,
        path.join(__dirname, 'userland', 'objects'),
        cb,
        // @ts-ignore
        { fallbackToIndexHTML: true }
      );
    }
    if (requestUrl === 'nomad://webmcp' || requestUrl.startsWith('nomad://webmcp/')) {
      return serveAppAsset(
        requestUrl,
        path.join(__dirname, 'userland', 'webmcp'),
        cb,
        // @ts-ignore
        { fallbackToIndexHTML: true }
      );
    }
    if (requestUrl.startsWith('nomad://assets/img/onboarding/')) {
      let imgPath = requestUrl.slice('nomad://assets/img/onboarding/'.length);
      return cb(200, 'OK', 'image/png', path.join(__dirname, `assets/img/onboarding/${imgPath}`));
    }
    if (requestUrl === 'nomad://assets/monaco.js') {
      return cb(
        200,
        'OK',
        'application/javascript; charset=utf-8',
        path.join(__dirname, 'assets/js/editor/monaco.js')
      );
    }
    if (requestUrl.startsWith('nomad://assets/vs/') && requestUrl.endsWith('.js')) {
      let filePath = requestUrl.slice('nomad://assets/vs/'.length);
      return cb(
        200,
        'OK',
        'application/javascript',
        path.join(__dirname, `assets/js/editor/vs/${filePath}`)
      );
    }
    if (requestUrl.startsWith('nomad://assets/vs/') && requestUrl.endsWith('.css')) {
      let filePath = requestUrl.slice('nomad://assets/vs/'.length);
      return cb(
        200,
        'OK',
        'text/css; charset=utf-8',
        path.join(__dirname, `assets/js/editor/vs/${filePath}`)
      );
    }
    if (requestUrl.startsWith('nomad://assets/vs/') && requestUrl.endsWith('.ttf')) {
      let filePath = requestUrl.slice('nomad://assets/vs/'.length);
      return cb(200, 'OK', 'font/ttf', path.join(__dirname, `assets/js/editor/vs/${filePath}`));
    }

    // An Asset's video or song as it streams (ADR-0018), behind a token only the viewer got.
    if (requestUrl.startsWith('nomad://assets/stream/')) {
      return serveAssetStream(request, requestUrl.slice('nomad://assets/stream/'.length));
    }
    if (requestUrl === 'nomad://assets/html-frame') {
      return cb(
        200,
        'OK',
        'text/html; charset=utf-8',
        path.join(__dirname, 'userland', 'assets', 'html-frame.html'),
        HTML_FRAME_CSP
      );
    }
    // Assets (ADR-0044): a Space's files. It shares its host with the static assets above, which are
    // matched first; the page is the root (`?id=` opens one file) and its own css/ and js/.
    if (
      requestUrl === 'nomad://assets' ||
      requestUrl === 'nomad://assets/' ||
      requestUrl.startsWith('nomad://assets/css/') ||
      requestUrl.startsWith('nomad://assets/js/')
    ) {
      // @ts-ignore
      return serveAppAsset(requestUrl, path.join(__dirname, 'userland', 'assets'), cb, {
        CSP: ASSETS_CSP,
      });
    }

    // debugging
    if (requestUrl === 'nomad://active-drives/') {
      return cb(200, 'OK', 'text/html; charset=utf-8', drivesDebugPage);
    }

    return cb(404, 'Not Found');
  } catch (e) {
    logger.error('nomad protocol handler error', { url: request.url, err: e });
    return new Response(errorPage({ errorCode: 500, errorDescription: 'Internal Error' }), {
      status: 500,
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' },
    });
  }
}

// helper to serve requests to app packages
async function serveAppAsset(
  requestUrl: string,
  dirPath: string,
  cb: Respond,
  {
    CSP,
    fallbackToIndexHTML,
    headers,
  }: { CSP?: string; fallbackToIndexHTML?: boolean; headers?: Readonly<Record<string, string>> } = {}
) {
  // resolve the file path
  const urlp = new URL(requestUrl);
  var pathname = urlp.pathname;
  if (pathname === '' || pathname.endsWith('/')) {
    pathname += pathname ? 'index.html' : '/index.html';
  }
  var filepath = path.join(dirPath, pathname);

  // make sure the file exists
  try {
    await fs.promises.stat(filepath);
  } catch (e) {
    if (fallbackToIndexHTML) {
      filepath = path.join(dirPath, '/index.html');
    } else {
      return cb(404, 'Not Found');
    }
  }

  // identify the mime type
  var contentType = mime.identify(filepath);

  // serve
  return cb(200, 'OK', contentType, filepath, CSP, headers ? { ...headers } : undefined);
}
