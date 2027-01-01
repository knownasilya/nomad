import { webContents } from 'electron';
import { parseDriveUrl } from '../../lib/urls';
import { toNiceUrl } from '../../lib/strings';
import { Readable } from 'stream';
import parseRange from 'range-parser';
import once from 'once';
import b4a from 'b4a';
import * as logLib from '../logger';
import markdown from '../../lib/markdown';
import * as drives from '../hyper/drives';
import * as autobases from '../hyper/autobases';
import * as drafts from '../hyper/drafts';
import * as filesystem from '../filesystem/index';
import * as capabilities from '../hyper/capabilities';
import { capCovers, isScoped } from '../hyper/capability-rules.mjs';
import fsAPI, { openPublished } from '../web-apis/bg/fs';
import errorPage from '../lib/error-page';
import * as mime from '../lib/mime';
import * as auditLog from '../dbs/audit-log';
import * as wcTrust from '../wc-trust';
import { streamBlobBlocks } from '../../../shared/fs-core.mjs';
import { manifestFallback, isDocumentNavigation } from '../../../shared/frontend-routing.mjs';
import { isolationHeaders } from '../../lib/cross-origin-isolation';

const logger = logLib.child({ category: 'hyper', subcategory: 'hyper-scheme' });
const md = markdown({
  allowHTML: true,
  useHeadingIds: true,
  useHeadingAnchors: false,
  hrefMassager: undefined,
  highlight: undefined,
});

// How long to keep waiting for a freshly-resolved drive to replicate content
// before serving "Site not found". A drive just created on another device (e.g.
// a phone) can take several seconds to discover peers and replicate — longer than
// the fixed 5s warm-up in loadDrive() — so without this the first hit 404s and
// only a manual reload (by which point the peer has connected) succeeds.
const DRIVE_REPLICATE_TIMEOUT = 10000;

class WhackAMoleStream {
  declare onreadable: () => void;
  declare ended: boolean;
  declare stream: Readable;
  declare needsDeferredReadable: boolean;
  declare readableOnce: boolean;

  constructor(stream: Readable) {
    this.onreadable = noop;
    this.ended = false;
    this.stream = stream;
    this.needsDeferredReadable = false;
    this.readableOnce = false;

    stream.on('end', () => {
      this.ended = true;
    });

    stream.on('readable', () => {
      this.readableOnce = true;

      if (this.needsDeferredReadable) {
        setImmediate(this.onreadable);
        this.needsDeferredReadable = false;
        return;
      }

      this.onreadable();
    });
  }

  read(size?: number) {
    const buf = this.stream.read(size);
    this.needsDeferredReadable = buf === null;
    return buf;
  }

  on(name: string, fn: (...args: any[]) => void) {
    if (name === 'readable') {
      this.onreadable = fn;
      if (this.readableOnce) fn();
      return this.stream.on('readable', noop); // readable has sideeffects
    }

    return this.stream.on(name, fn);
  }

  destroy() {
    this.stream.on('error', noop);
    this.stream.destroy();
  }

  removeListener(name: string, fn: (...args: any[]) => void) {
    this.stream.removeListener(name, fn);

    if (name === 'readable') {
      this.onreadable = noop;
      this.stream.removeListener('readable', noop);
    }

    if (name === 'end' && !this.ended) {
      this.destroy();
    }
  }
}

function noop() {}

// exported api
// =

// A hyper:// request as the stream protocol gets it. `webContentsId` is the tab's, when Electron
// gives it (not always: see Draft Mode in CLAUDE.md).
type HyperRequest = Electron.ProtocolRequest & { webContentsId?: number };
// Electron reads `data` as a stream, and WhackAMoleStream (above) is one in all it uses.
type Respond = (
  res: Omit<Electron.ProtocolResponse, 'data'> & {
    data?: Electron.ProtocolResponse['data'] | WhackAMoleStream;
  }
) => void;
// Sends an error page (for an HTML request) or an empty error response.
type RespondError = (code: number, status: string, errorPageInfo?: Record<string, any>) => void;

export function register(protocol: Electron.Protocol) {
  // The handler's `respond` takes a WhackAMoleStream as `data`, which Electron's typings don't name.
  protocol.registerStreamProtocol('hyper', protocolHandler as any);
}

export const protocolHandler = async function (request: HyperRequest, respond: Respond) {
  var drive;
  var cspHeader = undefined;
  // COOP + COEP when the drive's index.json asks for `crossOriginIsolated` (threaded wasm).
  var isolation: Record<string, string> = {};
  var corsHeader = '*';
  var customFrontend = false;
  var wantsHTML = mime.acceptHeaderWantsHTML(request.headers.Accept);
  const logUrl = toNiceUrl(request.url);

  respond = once(respond);
  const respondBuiltinFrontend = async () => {
    // session.webRequest.onCompleted does not fire for hyper:// (custom protocol).
    // Set WC trust directly now that we know we're serving a trusted interface.
    if (request.webContentsId) {
      const wc = webContents.fromId(request.webContentsId);
      if (wc) wcTrust.setWcTrust(wc, wcTrust.TRUST.TRUSTED);
    }
    return respond({
      statusCode: 200,
      headers: {
        'Content-Type': 'text/html',
        'Access-Control-Allow-Origin': corsHeader,
        'Allow-CSP-From': '*',
        'Cache-Control': 'no-cache',
        'Content-Security-Policy': `default-src nomad:; img-src * data: asset: blob:; media-src * data: asset: blob:; style-src nomad: 'unsafe-inline';`,
        'Nomad-Trusted-Interface': '1', // see wc-trust.ts
      },
      data: intoStream(`<!doctype html>
<html>
  <head>
    <meta charset="utf-8">
    <link rel="stylesheet" href="nomad://app-stdlib/css/fontawesome.css">
    <script type="module" src="nomad://drive-view/index.js"></script>
  </head>
</html>`),
    });
  };
  const respondCustomFrontend = async (checkoutFS) => {
    return respond({
      statusCode: 200,
      headers: {
        'Content-Type': 'text/html',
        'Access-Control-Allow-Origin': corsHeader,
        'Allow-CSP-From': '*',
        'Content-Security-Policy': cspHeader,
        ...isolation,
      },
      data: intoStream(b4a.toString((await checkoutFS.drive.get('/.ui/ui.html')) || b4a.alloc(0))),
    });
  };
  // Serve the manifest-declared `fallback` file (ADR-0015): a miss-only 200 rewrite — the URL
  // stays what was requested. Returns false when the target doesn't exist so the caller falls
  // through to a normal 404; the target is read directly (not re-routed), so it can't recurse.
  const respondFallback = async (checkoutFS, fallbackPath) => {
    const buf = await checkoutFS.drive.get(fallbackPath).catch(() => null);
    if (!buf) return false;
    respond({
      statusCode: 200,
      headers: {
        'Content-Type': 'text/html',
        'Access-Control-Allow-Origin': corsHeader,
        'Allow-CSP-From': '*',
        'Cache-Control': 'no-cache',
        'Content-Security-Policy': cspHeader,
        ...isolation,
      },
      data: intoStream(buf),
    });
    return true;
  };
  const respondRedirect = (url) => {
    respond({
      statusCode: 200,
      headers: { 'Content-Type': 'text/html', 'Allow-CSP-From': '*' },
      data: intoStream(`<!doctype html><meta http-equiv="refresh" content="0; url=${url}">`),
    });
  };
  const respondError: RespondError = (code, status, errorPageInfo) => {
    if (errorPageInfo) {
      errorPageInfo.validatedURL = request.url;
      errorPageInfo.errorCode = code;
    }
    var accept = request.headers.Accept || '';
    if (accept.includes('text/html')) {
      respond({
        statusCode: code,
        headers: {
          'Content-Type': 'text/html',
          'Content-Security-Policy': "default-src 'unsafe-inline' nomad:;",
          'Access-Control-Allow-Origin': corsHeader,
          'Allow-CSP-From': '*',
        },
        data: intoStream(errorPage(errorPageInfo || code + ' ' + status)),
      });
    } else {
      respond({ statusCode: code });
    }
  };

  // validate request
  logger.silly(`Starting ${logUrl}`, { url: request.url });
  var urlp = parseDriveUrl(request.url, true);
  if (!urlp.host) {
    return respondError(404, 'Drive Not Found', {
      title: 'Site Not Found',
      errorDescription: 'Invalid URL',
      errorInfo: `${request.url} is an invalid hyper:// URL`,
    });
  }

  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return respondError(405, 'Method Not Supported');
  }

  // resolve the name
  var driveKey;
  var driveVersion;
  if (urlp.host.endsWith('.cap')) {
    let cap = capabilities.lookupCap(urlp.host);
    if (!cap) {
      return respondError(404, 'No record found for ' + urlp.host, {
        errorDescription: 'Invalid capability record',
        errorInfo: `No record found for hyper://${urlp.host}`,
      });
    }
    // A capability for part of a drive, or for the user's private drive, serves only the files it
    // covers, as plain files: no index page, no listing, no `fallback` shell, no script. Only one the
    // user picked reaches a private drive.
    const toRoot = filesystem.isRootUrl(`hyper://${cap.target.key}/`);
    if (toRoot && !cap.picked) {
      return respondError(404, 'No record found for ' + urlp.host, {
        errorDescription: 'Invalid capability record',
        errorInfo: `No record found for hyper://${urlp.host}`,
      });
    }
    if (toRoot || isScoped(cap.target)) {
      return serveCapFile(cap, urlp, request, respond, respondError);
    }
    driveKey = cap.target.key;
    driveVersion = cap.target.version;
  } else {
    try {
      if (urlp.host === 'private' && request.webContentsId) {
        // Resolve hyper://private/ per-request using the requesting tab's space,
        // so multiple windows with different active spaces each see their own root drive.
        const spaceId = filesystem.getSpaceIdForWebContents(request.webContentsId);
        const spaceUrl = spaceId ? filesystem.getSpaceRootDriveUrl(spaceId) : null;
        if (spaceUrl) {
          driveKey = await drives.fromURLToKey(spaceUrl, true);
        } else {
          driveKey = await drives.fromURLToKey(urlp.host, true);
        }
      } else {
        driveKey = await drives.fromURLToKey(urlp.host, true);
      }
      driveVersion = urlp.version;
    } catch (err) {
      return respondError(404, 'No DNS record found for ' + urlp.host, {
        errorDescription: 'No DNS record found',
        errorInfo: `No DNS record found for hyper://${urlp.host}`,
      });
    }
  }

  // protect the system drive
  if (filesystem.isRootUrl(`hyper://${driveKey}/`)) {
    corsHeader = undefined;
  }

  auditLog.record(
    '-browser',
    'serve',
    { url: urlp.origin, path: urlp.pathname },
    undefined,
    async () => {
      // Autobase drives must not be opened as a Hyperdrive first. A failed Hyperdrive open
      // holds the core, and the Autobase load that follows never finishes — the tab spins.
      // Registry type, an already-loaded session, or archives metadata (set at create time,
      // which survives a registry entry that lost its type marker) all count.
      const driveCfg = filesystem.getDriveConfig(driveKey);
      if (
        (driveCfg && driveCfg.type === 'autobase') ||
        (await autobases.isKnownAutobase(driveKey))
      ) {
        logger.silly(`Serving autobase drive ${logUrl}`, { url: request.url });
        return serveAutobase(
          driveKey,
          urlp,
          request,
          respond,
          respondError,
          respondRedirect,
          respondBuiltinFrontend
        );
      }

      try {
        // start searching the network
        logger.silly(`Loading drive for ${logUrl}`, { url: request.url });
        drive = await drives.getOrLoadDrive(driveKey);
      } catch (err) {
        // The key may be a collaborative (Autobase) drive that isn't registered locally yet —
        // e.g. one navigated to by URL on another machine. A Hyperdrive open fails on an
        // autobase core, so fall back to serving it as an autobase before giving up. Once
        // loaded, the cached collaborative session routes future loads via the check above.
        logger.warn(`Failed to open drive ${driveKey} as Hyperdrive; trying Autobase`, { err });
        return serveAutobase(
          driveKey,
          urlp,
          request,
          respond,
          respondError,
          respondRedirect,
          respondBuiltinFrontend
        );
      }

      // parse path
      let filepath = decodeURIComponent(urlp.path);
      if (!filepath) filepath = '/';
      if (filepath.indexOf('?') !== -1) {
        filepath = filepath.slice(0, filepath.indexOf('?')); // strip off any query params
      }
      let hasTrailingSlash = filepath.endsWith('/');

      // checkout version if needed
      let checkoutFS;
      try {
        const checkout = await drives.getDriveCheckout(drive, driveVersion);
        checkoutFS = checkout.checkoutFS;
      } catch (err) {
        logger.warn(`Failed to open drive checkout ${driveKey}`, { err });
        return respondError(500, 'Failed');
      }

      // read /index.json (used for CSP and path resolution)
      let manifest = null;
      try {
        const buf = await checkoutFS.drive.get('/index.json');
        if (buf) manifest = JSON.parse(b4a.toString(buf));
      } catch (e) {}

      // check to see if we actually have data from the drive
      // Hyperbee's version getter returns Math.max(1, core.length), so it is never
      // literally 0 — version <= 1 means either no blocks at all or only the
      // bootstrap header, i.e. no usable file entries have been replicated yet.
      //
      // On the FIRST hit to a freshly-created remote drive, peer discovery +
      // replication often hasn't finished. The session keeps connecting in the
      // background, so wait a bounded while for content to arrive rather than
      // 404ing immediately and forcing a manual reload. Only when serving the live
      // drive — a pinned +version that is genuinely empty should still fail fast.
      if (!driveVersion && checkoutFS.drive.version <= 1) {
        const deadline = Date.now() + DRIVE_REPLICATE_TIMEOUT;
        while (checkoutFS.drive.version <= 1 && Date.now() < deadline) {
          try {
            await checkoutFS.drive.update({ wait: true });
          } catch (e) {}
          if (checkoutFS.drive.version > 1) break;
          await new Promise((r) => setTimeout(r, 250));
        }
      }

      if (checkoutFS.drive.version <= 1) {
        logger.silly(`Drive not found ${logUrl}`, { url: request.url });
        return respondError(404, 'Site not found', {
          title: 'Site Not Found',
          errorDescription: 'No peers hosting this site were found',
          errorInfo: 'You may still be connecting to peers - try reloading the page.',
        });
      }

      // read manifest CSP
      if (manifest && manifest.csp && typeof manifest.csp === 'string') {
        cspHeader = manifest.csp;
      }
      isolation = isolationHeaders(manifest);

      // Frontend routing: a manifest-declared `fallback` (miss-only shell, ADR-0015) takes
      // precedence over the legacy /.ui/ui.html takeover, which is only consulted without one.
      const fallbackPath = manifestFallback(manifest);
      if (!fallbackPath) {
        const uiEntry = await checkoutFS.drive.entry('/.ui/ui.html').catch(() => null);
        if (uiEntry) customFrontend = true;
      }

      // resolve request path to a drive entry
      let statusCode = 200;
      let headers = {};
      let canExecuteHTML = true;
      let entry = await _resolveEntry(checkoutFS.drive, filepath, hasTrailingSlash);

      // handle folder
      if (entry && entry.isDirectory()) {
        if (!hasTrailingSlash) {
          // make sure there's a trailing slash
          logger.silly(`Redirecting to trailing slash ${logUrl}`, {
            url: request.url,
          });
          return respondRedirect(
            `hyper://${urlp.host}${urlp.version ? '+' + urlp.version : ''}${
              urlp.pathname || ''
            }/${urlp.search || ''}`
          );
        }

        if (customFrontend) {
          logger.silly(`Serving custom frontend ${logUrl}`, {
            url: request.url,
          });
          return respondCustomFrontend(checkoutFS);
        }

        // A directory with no index file is a miss under `fallback` routing: a page
        // navigation gets the shell; anything else keeps today's builtin drive-view.
        if (
          fallbackPath &&
          isDocumentNavigation(request.headers) &&
          (await respondFallback(checkoutFS, fallbackPath))
        ) {
          logger.silly(`Serving fallback ${logUrl}`, { url: request.url });
          return;
        }

        logger.silly(`Serving builtin frontend ${logUrl}`, {
          url: request.url,
        });
        return respondBuiltinFrontend();
      }

      // custom frontend
      if (customFrontend && wantsHTML) {
        logger.silly(`Serving custom frontend ${logUrl}`, { url: request.url });
        return respondCustomFrontend(checkoutFS);
      }

      // 404 — or, for a page navigation on a `fallback` drive, the declared shell (miss-only
      // 200 rewrite; real files above always win, unlike the legacy .ui takeover)
      if (!entry) {
        if (
          fallbackPath &&
          isDocumentNavigation(request.headers) &&
          (await respondFallback(checkoutFS, fallbackPath))
        ) {
          logger.silly(`Serving fallback ${logUrl}`, { url: request.url });
          return;
        }
        logger.silly('Not found', { url: request.url });
        return respondError(404, 'File Not Found', {
          errorDescription: 'File Not Found',
          errorInfo: `Nomad could not find the file at ${urlp.path}`,
          title: 'File Not Found',
        });
      }

      // handle .goto redirects
      if (entry.path.endsWith('.goto') && entry.metadata.href) {
        try {
          let u = new URL(entry.metadata.href); // make sure it's a valid url
          logger.silly(`Redirecting for .goto ${logUrl} to ${entry.metadata.href}`, {
            url: request.url,
            href: entry.metadata.href,
          });
          return respondRedirect(entry.metadata.href);
        } catch (e) {
          // pass through
        }
      }

      // detect mimetype
      let mimeType = entry.metadata.mimetype || entry.metadata.mimeType;
      if (!mimeType) {
        mimeType = mime.identify(entry.path);
      }
      if (!canExecuteHTML && mimeType.includes('text/html')) {
        mimeType = 'text/plain';
      }

      // handle range
      headers['Accept-Ranges'] = 'bytes';
      let length;
      const rangeHeader = request.headers.Range || request.headers.range;
      const range = rangeHeader ? parseRange(entry.size, rangeHeader) : null;
      if (range === -1 && entry.size > 0) return respondBadRange(respond, entry.size);
      let byteRange: { start: number; end: number } | null = null; // only the first range given
      if (range && range !== -1 && range !== -2 && range.type === 'bytes' && range[0]) {
        byteRange = range[0];
        statusCode = 206;
        length = byteRange.end - byteRange.start + 1;
        headers['Content-Length'] = '' + length;
        headers['Content-Range'] =
          'bytes ' + byteRange.start + '-' + byteRange.end + '/' + entry.size;
      } else {
        if (entry.size) {
          length = entry.size;
          headers['Content-Length'] = '' + length;
        }
      }

      Object.assign(headers, {
        'Content-Security-Policy': cspHeader,
        'Access-Control-Allow-Origin': corsHeader,
        'Allow-CSP-From': '*',
        'Cache-Control': 'no-cache',
        ...isolation,
      });

      // markdown rendering (a small text file, read whole)
      if (
        !range &&
        entry.path.endsWith('.md') &&
        mime.acceptHeaderWantsHTML(request.headers.Accept)
      ) {
        const fileBuf = await checkoutFS.drive.get(entry.path);
        if (!fileBuf) {
          return respondError(404, 'File Not Found', {
            errorDescription: 'File Not Found',
            errorInfo: `Nomad could not find the file at ${urlp.path}`,
            title: 'File Not Found',
          });
        }
        let content = b4a.toString(fileBuf);
        let contentType = canExecuteHTML ? 'text/html' : 'text/plain';
        content = canExecuteHTML
          ? `<!doctype html>
<html>
  <head>
    <meta charset="utf8">
    <style>
      body {
        font-family: sans-serif;
        max-width: 800px;
        margin: 0 auto;
        padding: 0 10px;
        line-height: 1.4;
      }
      body * {
        max-width: 100%;
      }
    </style>
  </head>
  <body>
    ${md.render(content)}
  </body>
</html>`
          : content;
        delete headers['Content-Length'];
        logger.silly(`Serving markdown ${logUrl}`, { url: request.url });
        return respond({
          statusCode: 200,
          headers: Object.assign(headers, { 'Content-Type': contentType }),
          data: intoStream(content),
        });
      }

      headers['Content-Type'] = mimeType;
      logger.silly(`Serving file ${logUrl}`, { url: request.url });

      // HEAD: the length and Accept-Ranges with no body (players read the length from it).
      if (request.method === 'HEAD') {
        return respond({ statusCode, headers, data: intoStream('') });
      }
      if (!entry.size) {
        headers['Content-Length'] = '0';
        return respond({ statusCode: 200, headers, data: intoStream('') });
      }
      // Stream the file (ADR-0018), its blocks fetched from the swarm a little ahead of the reader.
      const blobs = await checkoutFS.drive.getBlobs();
      const body = streamBlobBlocks(blobs.core.session(), entry.blob, {
        ...(byteRange ? { start: byteRange.start, end: byteRange.end } : {}),
        timeout: autobases.STREAM_BLOCK_TIMEOUT_MS,
      });
      respond({ statusCode, headers, data: streamBody(body) });
    }
  );
};

// Serve one file through a capability that covers part of a drive or the user's private drive. It
// reads through nomad.fs as the browser itself (no page sender), so the capability's own scope check
// in fs.ts applies. HTML is sent as text and every response is sandboxed, so a picked file never
// runs as a page.
async function serveCapFile(
  cap,
  urlp,
  request: HyperRequest,
  respond: Respond,
  respondError: RespondError
) {
  const path = urlp.pathname || '/';
  const notFound = () =>
    respondError(404, 'File Not Found', {
      errorDescription: 'File Not Found',
      errorInfo: `Nomad could not find the file at ${path}`,
      title: 'File Not Found',
    });
  if (!capCovers(cap.target, path)) return notFound();
  const url = `hyper://${urlp.host}${path}`;
  const ctx = {};
  let st;
  try {
    st = await fsAPI.stat.call(ctx, url);
  } catch {
    return notFound();
  }
  const isDir =
    !st ||
    (typeof st.isDirectory === 'function' ? st.isDirectory() : (st.mode & 0o170000) === 0o040000);
  if (isDir) return notFound();
  let file: { size: number; stream: (start: number, end: number) => Promise<AsyncIterable<Uint8Array>> };
  try {
    file = await openPublished(ctx, url);
    if (!file) {
      // A drive whose kind isn't known here yet: nomad.fs works it out as it reads.
      const buf = await fsAPI.get.call(ctx, url, { encoding: 'binary', draft: false });
      if (buf == null) return notFound();
      file = { size: buf.length, stream: async (start, end) => Readable.from([buf.subarray(start, end + 1)]) };
    }
  } catch {
    return notFound();
  }
  let mimeType = mime.identify(path);
  if (mimeType.includes('text/html')) mimeType = 'text/plain';
  const headers = {
    'Content-Type': mimeType,
    'Content-Length': '' + file.size,
    'Accept-Ranges': 'bytes',
    'Content-Security-Policy': 'sandbox',
    'X-Content-Type-Options': 'nosniff',
    // A picked item is the user's grant to the site that asked for it, so that site may fetch it.
    'Access-Control-Allow-Origin': cap.picked ? '*' : undefined,
    'Cache-Control': 'no-cache',
  };
  // Streamed, with ranges, like any drive's file (ADR-0018), so a picked film plays and seeks.
  const rangeHeader = request.headers.Range || request.headers.range;
  const range = rangeHeader ? parseRange(file.size, rangeHeader) : null;
  if (range === -1 && file.size > 0) return respondBadRange(respond, file.size);
  let statusCode = 200;
  let start = 0;
  let end = file.size - 1;
  if (range && range !== -1 && range !== -2 && range.type === 'bytes' && range[0]) {
    ({ start, end } = range[0]);
    statusCode = 206;
    headers['Content-Length'] = '' + (end - start + 1);
    headers['Content-Range'] = `bytes ${start}-${end}/${file.size}`;
  }
  if (request.method === 'HEAD') return respond({ statusCode, headers, data: intoStream('') });
  if (!file.size) return respond({ statusCode, headers, data: intoStream('') });
  let body;
  try {
    body = await file.stream(start, end);
  } catch (err) {
    logger.warn(`Failed to read ${path} through a capability`, { err });
    return notFound();
  }
  return respond({ statusCode, headers, data: streamBody(body) });
}

function intoStream(text: string | Uint8Array): Readable {
  return new Readable({
    read() {
      this.push(typeof text === 'string' ? b4a.from(text) : text);
      this.push(null);
    },
  });
}

// True until the linearised Autobase view has at least one block (some content
// replicated). Mirrors the mobile reader's viewEmpty check.
function _autobaseViewEmpty(base) {
  try {
    return !base.view || !base.view.core || base.view.core.length === 0;
  } catch {
    return true;
  }
}

async function serveAutobase(
  driveKey: string,
  urlp,
  request: HyperRequest,
  respond: Respond,
  respondError: RespondError,
  respondRedirect: (url: string) => void,
  respondBuiltinFrontend: () => Promise<void>
) {
  let sess;
  try {
    sess = await autobases.getOrLoadCollaborativeDrive(driveKey);
    if (!sess) throw new Error('Not found');
  } catch (err) {
    logger.warn(`Failed to load autobase ${driveKey}`, { err });
    return respondError(500, 'Failed to load collaborative drive');
  }

  const bee = sess.drive;

  // Draft Mode preview (ADR-0012): when this Drive's preview is toggled on, resolve lookups through
  // the merged (Draft-over-base) view instead of the published Hyperbee. Local-only — a peer never
  // hits this serve path, and the Draft never replicates, so the published view is unaffected.
  const previewDraft = drafts.isPreview(driveKey);
  const view = previewDraft ? { get: (p) => drafts.previewNode(driveKey, p) } : bee;

  // Pull any newly-replicated state before reading. A drive that was empty on its first
  // load (no peer had delivered the bootstrap yet) keeps replicating in the background.
  // Wait a bounded while for the linearised view to gain content so the FIRST hit to a
  // freshly-created remote drive serves it, instead of 404ing until a manual reload.
  const abDeadline = Date.now() + DRIVE_REPLICATE_TIMEOUT;
  try {
    await sess.base.update();
  } catch {}
  while (_autobaseViewEmpty(sess.base) && Date.now() < abDeadline) {
    await new Promise((r) => setTimeout(r, 250));
    try {
      await sess.base.update();
    } catch {}
  }

  // This key demonstrably serves as an Autobase — self-heal a typeless /drives.json entry
  // so future boots/serves route straight here (no wrong-backend Hyperdrive attempt first).
  if (!_autobaseViewEmpty(sess.base)) {
    filesystem.noteAutobaseDrive(driveKey).catch(() => {});
  }

  let filepath = decodeURIComponent(urlp.path);
  if (!filepath) filepath = '/';
  if (filepath.indexOf('?') !== -1) filepath = filepath.slice(0, filepath.indexOf('?'));
  const hasTrailingSlash = filepath.endsWith('/');

  // Manifest routing config (ADR-0015). A malformed or absent index.json reads as
  // "no fallback declared", never as an error.
  let manifest = null;
  try {
    const manifestNode = await view.get('/index.json');
    if (manifestNode) {
      const manifestBuf = await autobases.resolveRecordContent(manifestNode.value);
      if (manifestBuf) manifest = JSON.parse(b4a.toString(manifestBuf));
    }
  } catch {}
  const fallbackPath = manifestFallback(manifest);
  // COOP + COEP when the manifest asks for `crossOriginIsolated` (threaded wasm).
  const isolation = isolationHeaders(manifest);

  // Legacy custom frontend at /.ui/ui.html — only consulted when the manifest doesn't declare
  // a `fallback`. Records are v1 { metadata, blob, value }; resolve the content (inline or
  // blob) rather than reading raw bytes off the view.
  if (!fallbackPath) {
    const uiNode = await view.get('/.ui/ui.html').catch(() => null);
    if (uiNode) {
      // Any HTML-wanting request to a "directory-like" path → serve the UI
      const wantsHTML = mime.acceptHeaderWantsHTML(request.headers.Accept);
      if (wantsHTML && (filepath === '/' || hasTrailingSlash || !filepath.includes('.'))) {
        const buf = await autobases.resolveRecordContent(uiNode.value);
        return respond({
          statusCode: 200,
          headers: {
            'Content-Type': 'text/html',
            'Access-Control-Allow-Origin': '*',
            'Allow-CSP-From': '*',
            'Cache-Control': 'no-cache',
            ...isolation,
          },
          data: intoStream(buf),
        });
      }
    }
  }

  // Serve the requested file from the Hyperbee view.
  const lookupPath = filepath.replace(/\/$/, '') || '/';

  // Try exact path first
  let node = await view.get(lookupPath).catch(() => null);

  // Try directory index files
  if (!node) {
    const prefix = lookupPath.endsWith('/') ? lookupPath : lookupPath + '/';
    for (const name of ['index.html', 'index.md']) {
      node = await view.get(prefix + name).catch(() => null);
      if (node) {
        filepath = prefix + name;
        break;
      }
    }
  }

  if (!node) {
    // No file/index at this path. Redirect a bare DIRECTORY path (has children in the view) to a
    // trailing slash first so relative links resolve — a fallback shell is then served under the
    // canonical URL too.
    const isDir =
      filepath === '/' || hasTrailingSlash || (await autobases.dirHasChildren(sess, lookupPath));
    if (isDir && filepath !== '/' && !hasTrailingSlash) {
      return respondRedirect(
        `hyper://${urlp.host}${urlp.version ? '+' + urlp.version : ''}${urlp.pathname || ''}/${urlp.search || ''}`
      );
    }

    // Manifest `fallback` (ADR-0015): a page-navigation miss serves the declared shell — 200
    // rewrite, URL unchanged. Sub-resource requests fall through and 404 honestly, and a
    // missing fallback target falls through to today's behavior (builtin view / 404).
    if (fallbackPath && isDocumentNavigation(request.headers)) {
      const fallbackNode = await view.get(fallbackPath).catch(() => null);
      const fallbackBuf = fallbackNode
        ? await autobases.resolveRecordContent(fallbackNode.value)
        : null;
      if (fallbackBuf != null) {
        return respond({
          statusCode: 200,
          headers: {
            'Content-Type': 'text/html',
            'Access-Control-Allow-Origin': '*',
            'Allow-CSP-From': '*',
            'Cache-Control': 'no-cache',
            ...isolation,
          },
          data: intoStream(fallbackBuf),
        });
      }
    }

    if (isDir) {
      const wantsHTML = mime.acceptHeaderWantsHTML(request.headers.Accept);
      if (wantsHTML && typeof respondBuiltinFrontend === 'function') {
        return respondBuiltinFrontend();
      }
    }
    return respondError(404, 'File Not Found', {
      errorDescription: 'File Not Found',
      errorInfo: `Could not find ${urlp.path} in this collaborative drive`,
      title: 'File Not Found',
    });
  }

  // v1 record: real size comes from the record; content resolves from inline value or a blob
  // in the owning writer's Hyperblobs core (ranged reads supported for <video>/<img> etc.).
  const record = node.value;
  const size = autobases.recordByteLength(record);
  const mimeType = mime.identify(node.key);

  // .goto redirect — on Autobase the href lives in the file body (JSON), not entry metadata
  // (which is now filesystem stat). Mirrors the Hyperdrive serve path's .goto handling.
  if (node.key.endsWith('.goto')) {
    try {
      const gotoBuf = await autobases.resolveRecordContent(record);
      const href = gotoBuf && JSON.parse(b4a.toString(gotoBuf)).href;
      if (href) {
        new URL(href);
        return respondRedirect(href);
      }
    } catch {
      /* not a valid .goto — fall through to normal serve */
    }
  }

  // Markdown → HTML (parity with the Hyperdrive serve path). Skipped for ranged requests.
  if (
    (node.key.endsWith('.md') || node.key.endsWith('.markdown')) &&
    mime.acceptHeaderWantsHTML(request.headers.Accept) &&
    !(request.headers.Range || request.headers.range)
  ) {
    const mdBuf = await autobases.resolveRecordContent(record);
    if (mdBuf) {
      const html = `<!doctype html>
<html><head><meta charset="utf8"><style>
body { font-family: sans-serif; max-width: 800px; margin: 0 auto; padding: 0 10px; line-height: 1.4; }
body * { max-width: 100%; }
</style></head><body>${md.render(b4a.toString(mdBuf))}</body></html>`;
      return respond({
        statusCode: 200,
        headers: {
          'Content-Type': 'text/html',
          'Access-Control-Allow-Origin': '*',
          'Allow-CSP-From': '*',
          'Cache-Control': 'no-cache',
          ...isolation,
        },
        data: intoStream(html),
      });
    }
  }

  const headers = {
    'Content-Type': mimeType || 'application/octet-stream',
    'Access-Control-Allow-Origin': '*',
    'Allow-CSP-From': '*',
    'Cache-Control': 'no-cache',
    'Accept-Ranges': 'bytes',
    ...isolation,
  };

  let statusCode = 200;
  let readRange: { start: number; end: number } | null = null;
  const rangeHeader = request.headers.Range || request.headers.range;
  const range = rangeHeader ? parseRange(size, rangeHeader) : null;
  if (range === -1 && size > 0) return respondBadRange(respond, size);
  if (range && range !== -1 && range !== -2 && range.type === 'bytes' && range[0]) {
    const r = range[0]; // only handle the first range
    statusCode = 206;
    const length = r.end - r.start + 1;
    headers['Content-Length'] = '' + length;
    headers['Content-Range'] = 'bytes ' + r.start + '-' + r.end + '/' + size;
    readRange = { start: r.start, end: r.end };
  } else {
    headers['Content-Length'] = '' + size;
  }

  // HEAD says how big the file is and that it takes ranges, with no body (a player reads the length
  // from it, so no 204).
  if (request.method === 'HEAD') {
    return respond({ statusCode, headers, data: intoStream('') });
  }
  // Stream the bytes (ADR-0018): a blob comes from its Hyperblobs core block by block, fetched
  // from the swarm in order ahead of the read, so a video starts at once and a seek (a new range,
  // the old request cancelled) stops the old download.
  let body;
  try {
    body = await autobases.openRecordStream(record, readRange || {});
  } catch (err) {
    logger.warn(`Failed to read ${urlp.path} in ${driveKey}`, { err });
    return respondError(404, 'File Not Found', {
      errorDescription: 'File Not Found',
      errorInfo: `Could not read ${urlp.path} in this collaborative drive`,
      title: 'File Not Found',
    });
  }
  return respond({ statusCode, headers, data: streamBody(body) });
}

// A Range past the end of the file.
function respondBadRange(respond: Respond, size: number) {
  return respond({
    statusCode: 416,
    headers: {
      'Content-Range': 'bytes */' + size,
      'Content-Length': '0',
      'Access-Control-Allow-Origin': '*',
    },
    data: intoStream(''),
  });
}

// A response body from a stream of byte chunks (a blob's read stream). Electron cancelling the
// request (a seek, a closed tab) destroys it, which stops the blob's download.
function streamBody(chunks: AsyncIterable<Uint8Array>): WhackAMoleStream {
  const rs = Readable.from(chunks, { objectMode: false });
  rs.on('error', (err) => logger.debug('hyper:// stream ended early', { err: String(err) }));
  return new WhackAMoleStream(rs);
}

/**
 * Resolve a request path to a drive entry object.
 * Returns null if not found.
 */
async function _resolveEntry(drive, filepath: string, hasTrailingSlash: boolean) {
  // Normalise: strip trailing slash for entry lookup
  const lookupPath = filepath.replace(/\/$/, '') || '/';

  // Try exact file
  const entry = await drive.entry(lookupPath).catch(() => null);
  if (entry && entry.value?.blob) {
    return {
      path: entry.key,
      size: entry.value.blob.byteLength || 0,
      blob: entry.value.blob,
      metadata: entry.value.metadata || {},
      isDirectory() {
        return false;
      },
    };
  }

  // Try as directory: look for index files
  const prefix = lookupPath.endsWith('/') ? lookupPath : lookupPath + '/';
  for (const name of ['index.html', 'index.md', 'index.txt']) {
    const idxEntry = await drive.entry(prefix + name).catch(() => null);
    if (idxEntry && idxEntry.value?.blob) {
      if (!hasTrailingSlash) {
        // Signal caller to redirect (return as directory so redirect fires)
        return {
          path: prefix,
          size: 0,
          metadata: {},
          isDirectory() {
            return true;
          },
        };
      }
      return {
        path: prefix + name,
        size: idxEntry.value.blob.byteLength || 0,
        blob: idxEntry.value.blob,
        metadata: idxEntry.value.metadata || {},
        isDirectory() {
          return false;
        },
      };
    }
  }

  // Check if any entries exist under this prefix (i.e., it's a directory)
  // eslint-disable-next-line no-unreachable-loop
  for await (const _e of drive.list(prefix, { recursive: false })) {
    return {
      path: prefix,
      size: 0,
      metadata: {},
      isDirectory() {
        return true;
      },
    };
  }

  return null;
}
