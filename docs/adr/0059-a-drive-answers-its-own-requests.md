# A drive answers its own requests: routes, headers, a service worker and a handler

**Status: Proposed.** 2026-12-14. Spikes 2 and 3 passed and spike 1 passed in Chromium on 2026-12-14
(see Spikes); an Android WebView check is left. Answers section 6 of issue #43 ("Server-style routing, headers and
rendering"). Builds on ADR-0010 (one `nomad.fs`), ADR-0012 (Draft Mode), ADR-0015 (the manifest
`fallback`), and ADR-0052 (durable objects), whose QuickJS sandbox this reuses.

A drive's whole serving surface today is three `index.json` keys: `fallback` (one shell file for a page
navigation that misses, ADR-0015), `csp`, and `crossOriginIsolated`. A drive can't redirect a moved
page, set a header on one path, answer `/api/search?q=…` from its own files, or render HTML for a URL
before the page's scripts run. Static hosts answer the first two with a rules file (Netlify's
`_redirects` and `_headers`, Cloudflare Pages, IPFS gateways through IPIP-0002), and the last two with a
function (Cloudflare Workers, Deno Deploy, a service worker). This ADR gives a drive both, in four
steps, each useful alone.

This does **not** bring back a server's authority. Everything here runs in the visitor's own Nomad,
from code anyone can read, over files anyone with the key can read. It answers requests. It can't keep
a secret, charge a card or decide anything for other people (#43 §2 and §4 stay as they are).

## Where things are today

- **Desktop** serves `hyper://` from `app/bg/protocols/hyper.ts`, registered with the older
  `protocol.registerStreamProtocol`. The scheme is privileged with `standard`, `secure`, `corsEnabled`,
  `stream` and `allowServiceWorkers` (`app/main.js`), so a page can already call
  `navigator.serviceWorker.register('/sw.js')`. Nobody has tried that in a running build. The handler
  reads `index.json` on each request for `fallback`, `csp` and `crossOriginIsolated`
  (`app/lib/cross-origin-isolation.ts`). It reads only the path: the method, the query and a body are
  ignored.
- **The phone** serves each drive from its own HTTP server on `127.0.0.1`
  (`mobile/backend/lib/http-gateway.mjs`), on a port the OS picks (`server.listen(0, …)`), and closes
  the server once no tab shows the drive. So a drive's origin changes every time it opens:
  `localStorage`, IndexedDB and any service worker are lost each time (Bakery's "Your orders" forgets
  on the phone, ADR-0052 notes). A port the OS hands to drive B after drive A let it go would show
  drive B under drive A's origin, with A's storage and A's worker. The gateway honors `fallback` and
  sends none of `csp` or `crossOriginIsolated`.
- **The rules shared by both** are `shared/frontend-routing.mjs` (`manifestFallback`,
  `isDocumentNavigation`).
- **Capability URLs** (`hyper://<token>.cap/…`) are served as plain sandboxed files by `serveCapFile`,
  with no shell and no script.

## Decision

### 1. Each drive has a stable origin on the phone

The gateway listens on **one port** for every drive, and names the drive in the host:
`http://<z32 key>.localhost:<port>/`. The key is z-base-32 (52 characters, one DNS label; hex is 64,
over the 63 a label may have). The port is picked once, kept in the backend's storage, and reused; only
if it's taken at launch does the gateway pick another and keep that one (every drive's storage starts
over once, the way it does today on every open). Chromium resolves `*.localhost` to loopback itself
and treats it as a secure context, and each host is its own origin, so drives keep their storage
apart, a service worker is registered for one drive only, and nothing a drive leaves behind can show
up under another one.

The gateway reads the drive from the `Host` header (anything that isn't a known drive's label gets a
404), `toHyperUrl` parses the host instead of looking up a port, and the server stays up while the
backend runs. `HyperView` and the link routing (`routeLink`) learn the new shape. This step fixes the
lost `localStorage` on its own, and it is the prerequisite for steps 3 and 4 on the phone.

The rule (`originFor(key, port)`, `driveFromHost(host)`) goes in a new `shared/drive-origin.mjs`.

### 2. `routes` in `index.json`: redirects, rewrites and headers, with no code

```json
{
  "routes": [
    { "from": "/blog/*", "to": "/posts/:splat", "status": 301 },
    { "from": "/docs", "to": "/docs/getting-started/", "status": 302, "force": true },
    { "from": "/p/:id", "to": "/post.html", "status": 200 },
    { "path": "/assets/*", "headers": { "Cache-Control": "max-age=31536000, immutable" } },
    { "path": "/embed/*", "headers": { "Content-Security-Policy": "frame-ancestors *" } }
  ]
}
```

- A **redirect** (`301`, `302`, `307`, `308`) or **rewrite** (`200`, the URL stays) has `from` and `to`.
  `from` is a path with `:name` segments and one trailing `*`; `to` uses them and `:splat`. A query
  string carries over unless `to` has its own. `to` may be another drive (`hyper://…`) or `https://`
  for a redirect, never for a rewrite. Rules are tried in order and the first match wins.
- **Real files win**, as in ADR-0015 and IPIP-0002: a redirect or rewrite runs only when the path has
  no file, unless it says `"force": true`. A rewrite's target must be a real file in the same drive; it
  doesn't chain into another rule.
- A **headers** rule (`path`, `headers`) adds headers to every response it matches, files, rewrites and
  the fallback alike; every match applies, a later one replacing the same header name.
- Nomad keeps the headers that belong to it. `routes` can't set `Content-Length`, `Content-Range`,
  `Content-Type` on a file (it comes from the file name), `Transfer-Encoding`, `Set-Cookie`, any
  `Access-Control-*` (every drive is CORS-open), the COOP and COEP that `crossOriginIsolated` sends, or
  `Service-Worker-Allowed`. `Content-Security-Policy` from `routes` is sent beside the manifest's `csp`,
  and a browser enforces both, so a rule can tighten a page's policy and never loosen it.
- At most 200 rules; a malformed rule is skipped (and named in the console of a page that loads), never
  an error for the whole drive, the way a malformed `fallback` turns it off.

Order of a request, the same on both platforms: forced redirects and rewrites, then the file, then the
handler (step 4) if the drive has one, then the other redirects and rewrites, then `fallback` for a page
navigation, then 404. Headers rules apply to whatever answered.

The rules are pure and live in a new `shared/drive-routes.mjs` (`parseRoutes`, `matchRoute`,
`headersFor`, `BLOCKED_HEADERS`), used by `hyper.ts` (both serve paths) and `drive-manager.mjs`, with
tests in `tests/unit/drive-routes.test.js`. The phone gateway also starts sending `csp` and
`crossOriginIsolated`'s headers in this step, so a drive answers the same on both platforms.

### 3. `"worker": "/sw.js"`: Nomad registers the drive's service worker

```json
{ "worker": "/sw.js" }
```

A drive can already register a worker from its own page script. The key makes it the drive's, not one
page's: Nomad registers it, scope `/`, as the first page of the drive starts loading (from the webview
preload on desktop and an injected script on the phone), even when that page is a cold deep link the
worker can't answer yet. When the key goes away or names another file, Nomad unregisters the old one;
when the user forgets the drive, Nomad clears its origin's storage and workers. A worker written with
`hono/service-worker` (or plain `addEventListener('fetch', …)`) can then answer redirects, headers, "API"
routes built from drive files, and rendered HTML, with the drive's own `fetch` to read files.

What a worker can't do, and why step 4 exists: it doesn't run for the first visit, or for a deep link
opened before it is installed, and a browser may stop it at any time. So `fallback` stays the baseline,
and a worker is an optimization, not where the routing lives.

Two things the worker must not break. In Draft preview (ADR-0012) the author's tab must see the merged
Draft, and a worker answering from its cache would hide it, so Nomad unregisters the drive's worker
while the drive is previewed and registers it again when the preview ends. And drives change live, so
the templates and docs say: cache only what a version names, and use the network first for the rest.
Capability URLs never register a worker.

### 4. `"handler": "/server.js"`: Nomad runs the drive's request handler

```json
{ "handler": { "path": "/server.js", "routes": ["/api/*", "/feed.xml"] } }
```

```js
// /server.js
import { Hono } from '/vendor/hono.js'
const app = new Hono()
app.get('/api/search', async (c) => {
  const index = await c.env.drive.get('/search-index.json', 'json')
  return c.json(search(index, c.req.query('q')))
})
app.get('/feed.xml', async (c) => c.body(await renderFeed(c.env.drive), 200, { 'Content-Type': 'application/rss+xml' }))
export default app // anything with fetch(request, env) works; Hono's app has one
```

- **The contract** is the standard one Cloudflare Workers, Deno and Bun share: the module's default
  export has `fetch(request, env)` returning a `Response`. Hono fits it with no adapter, and so does a
  hand-written object, so Nomad isn't tied to one framework. `request` is a real `Request` (method, URL
  with its query, headers, and a body up to 1 MB); `env.drive` is the drive, read-only: `get(path,
  encoding)`, `stat`, `list`, the same shapes as `nomad.fs`. There is no network, no other drive, no
  secret, no Vault, no writing, no timers past the request. A handler that wants to change state does
  it the way a page does, through `nomad.objects` from the page (a later amendment may give `env` an
  object's read-only state).
- **When it runs.** For a path matching one of `routes`, before files: the handler owns it. Otherwise
  only when nothing else answered (step 2's order), so a handler with no `routes` behaves like a smarter
  `fallback`. It runs for every kind of request, page loads and `fetch()` alike. A response with status
  404 is final; a handler that throws or runs out of budget answers 500 (a page navigation on a drive
  with `fallback` gets the shell instead, so a broken handler doesn't take the site down).
- **Where it runs.** In QuickJS, the sandbox `shared/objects-sandbox.mjs` already uses for objects
  (ADR-0052): drive code is untrusted and Node's `vm` is not a security boundary. The same QuickJS
  release is already in both apps (`quickjs-emscripten` 0.32.0: `@jitl/quickjs-wasmfile-release-sync` on
  desktop, `@jitl/quickjs-singlefile-mjs-release-sync` in the phone's Bare backend), so one handler
  behaves the same on both. Unlike an object it needn't be deterministic, so `Date` and `Math.random`
  are real. A prelude gives the context `Request`, `Response`, `Headers`, `URL`, `URLSearchParams`,
  `TextEncoder`/`TextDecoder`, `atob`/`btoa` and `crypto.getRandomValues`; host reads are promises the
  host settles (`context.newPromise`), so the sync build is enough. The module's own imports resolve to
  files in the same drive and nothing else. QuickJS's module loader is synchronous in that build, so the
  host reads every file the handler imports before it loads (up to 20 files, the way `ai.ts`
  `collectSources` does for packages, ADR-0058); a bare specifier such as `hono` fails, so a drive ships
  Hono as a file (`/vendor/hono.js`) or bundles its handler into one file.
- **Budgets.** Per request: a step budget and 2 s of wall time, 64 MB per drive's runtime, a 10 MB
  response. Load: the module is compiled once per drive version (the handler file's blob and the files
  it imports) and kept while requests come, so state between requests may survive, but nothing promises
  it. Desktop runs it in a utility process bundled like `execute-worker.build.js` (one process for all
  drives, so a long request never stalls the main process); the phone runs it in the backend.
- **The same everywhere it serves.** The Draft preview reads through the preview view, as the serve
  path does. Capability URLs never run it. A family-only drive (ADR-0054) runs it only where the drive
  is already readable.
- **Seen by its author.** Every handler call, its status, time and any error goes to the drive's console
  log (`hyper` category on desktop), and site info's Tools menu gets an entry beside Inspect objects
  later.

The pure parts (manifest parsing, which path the handler owns, the prelude, Request/Response
marshalling, budgets) go in `shared/drive-handler.mjs`; `app/bg/protocols/drive-handler-host.ts` and
`drive-handler-worker.ts` (bundled) run it on desktop, `mobile/backend/lib/drive-handler.mjs` on the
phone.

### 5. Docs and templates

`index.json-manifest.md` and `frontends.md` on nomad.dev gain `routes`, `worker` and `handler` as each
step lands, and `app/lib/schemas/index.json` gains the keys. A **Hono** template on nomad.dev (an API
route over drive files, a rendered page, a redirect) comes with step 4, and the worker variant with
step 3.

## Considered options

- **A `_redirects` and `_headers` file, as Netlify and IPFS read.** Familiar, and IPFS gateways would
  serve the same drive the same way. Rejected for now: `index.json` is already read on every request and
  already holds `fallback` and `csp`, and a second format has to be parsed and documented on both
  platforms. A later amendment can read `/_redirects` into the same rules.
- **Service workers alone (step 3 without 4).** No new runtime in Nomad. Rejected as the whole answer:
  the first visit and cold deep links never reach a worker, which are exactly the visits a redirect or a
  rendered page is for.
- **Run the handler with Node's `vm`, in the utility process.** Simplest on desktop. Rejected: `vm` is
  not a security boundary for someone else's code, and the phone's Bare has no `vm`.
- **A hidden renderer (desktop) or hidden WebView (phone) per drive.** A full web runtime, real
  `Request`/`Response`. Rejected: heavy per drive, a different engine on each platform, and a hidden
  WebView on Android has no clean way to answer the gateway's HTTP request.
- **Embed `workerd` or Deno.** Real Workers compatibility. Rejected: large native binaries per platform,
  none for Bare on Android.
- **Fixed ports per drive on the phone (a hash of the key).** Keeps the current one-server-per-drive
  shape. Rejected: two keys can hash to one port, another app can hold any port, and every drive would
  need its own listening socket.
- **A Hono-specific API.** Rejected: the `fetch(request, env)` export is what Hono already produces, and
  it lets a drive use any framework or none.

## Consequences

- A drive can move pages, set caching and embedding headers, answer JSON from its own files, and render
  a page for a URL on its first visit, the same way on desktop and the phone.
- The phone's drives keep their storage across opens (step 1), which fixes a bug today independent of
  everything else.
- Nomad runs more of a drive's code, in more places: every visitor's computer and phone runs its
  handler. The sandbox, the budgets and the read-only `env` are what make that acceptable; a drive that
  abuses it can only slow its own pages.
- Moving the phone's drives to `*.localhost` changes every drive's origin once: storage made under the
  old random ports is already lost on every open, so nothing kept is lost.
- A handler is public code over public files. It is not where a site keeps secrets, and the docs must say
  so beside the template.

## Spikes

Run on 2026-12-14 in a cloud container. The scripts are kept in the project files
(`tools/adr-0059-spikes/`).

1. **One loopback port, the drive in the host.** In Chromium 158, `http://<label>.localhost:<port>/`
   resolved with no DNS, was a secure context, and two labels on the same port kept their own
   `localStorage` and their own service worker; the server told them apart by `Host`. A 64-character
   hex label failed with `ERR_NAME_NOT_RESOLVED` (over the 63-character DNS label limit), so the label is
   the 52-character z-base-32 key, as step 1 says. **Left:** the same check in Android's WebView on a
   phone. The resolution is in Chromium's network code, which WebView shares, but it hasn't been seen
   working there. If it doesn't resolve them, the fallback is to answer those hosts in
   `shouldInterceptRequest` in the existing react-native-webview patch.
2. **Electron service workers on `hyper://`.** Passed on Electron 45.3.3, with both
   `registerStreamProtocol` (what Nomad uses) and `protocol.handle`, with Nomad's scheme privileges.
   The worker registered, took control, answered a `fetch('/api/…')` with the query, passed a file
   request through to the protocol, and answered a cold deep link to a path the protocol 404s. It
   still answered after Electron restarted with the same profile. It answered only for its own drive:
   another drive's deep link reached the protocol. After `unregister()`, the protocol got the request
   again. A 64-character hex host is fine on `hyper://` (no DNS). So step 3 doesn't need a move to
   `protocol.handle`.
3. **Hono under QuickJS.** Passed. A sample app (a JSON route that reads a drive file through a host
   promise, a `:param` route rendering HTML, a POST that reads `c.req.json()` and a header, a 301
   redirect, a 404) ran **unchanged** on Hono 5.0.3, both `hono/tiny` (36 KB bundled) and the full
   `hono` (57 KB), inside quickjs-emscripten 0.32.0 with a prelude of about 90 lines (Headers,
   Request, Response, URL, URLSearchParams, TextEncoder/TextDecoder). Results were the same on the
   desktop build (`wasmfile-release-sync`) and the phone's (`singlefile-mjs-release-sync`, run under
   Node, not yet Bare): QuickJS loads in 13 to 28 ms, the app in 22 to 27 ms, and a warm request takes
   about 0.2 ms. An endless loop was stopped by the interrupt handler with `InternalError: interrupted`.
   The prelude's URL is a small parser; the real one should follow the WHATWG URL rules for the parts a
   handler sees (path, query, host).

## Rollout

Each step is its own PR and can ship alone: 1, then 2, then 3, then 4. Step 2 doesn't need step 1.
Steps 3 and 4 need step 1 before they are offered on the phone.
