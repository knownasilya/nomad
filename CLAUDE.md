# Nomad — Claude guidelines

## Releasing & versioning

**Never hand-edit version numbers.** Releases are driven by `standard-version`:

```
npm run release-version                        # patch bump
npm run release-version -- --release-as minor  # or major / 1.2.30
```

In one step this bumps **both** `package.json` **and** `app/package.json` (per `.versionrc`
`bumpFiles`), regenerates `CHANGELOG.md` from the conventional-commit history, makes a
`chore(release): X.Y.Z` commit, and creates the annotated `vX.Y.Z` tag. Then:

```
git push --follow-tags origin main
```

For a beta, add `--prerelease beta` (`1.22.0-beta.0`). The workflow marks a tag with a `-` as a
GitHub prerelease, which only apps with **Beta releases** turned on update to (desktop
`auto_update_prerelease`, mobile `hb:updates-beta`). See docs/releasing.md, "Cutting a beta release".

Pushing the tag triggers [`.github/workflows/release.yml`](.github/workflows/release.yml), which
builds desktop (macOS + Linux via electron-builder) **and** the mobile Android AAB/APK, attaching
all of them to one **draft** GitHub release — sanity-check and **publish it manually**.

Why both package.json files matter: `app/package.json` is the manifest the **Electron app actually
reports** (auto-updater + About box). A bump that touches only the root `package.json` ships a
desktop build that mis-identifies its own version — which is exactly the `standard-version` step
that hand-bumping skips. So don't bump by hand; let `standard-version` write both.

The mobile Android `versionName`/`versionCode` are derived from the **tag** in CI, so
`mobile/app.json`'s `version` is only a local-dev fallback and is not part of the
`standard-version` bump. Keep it roughly in step by hand when it matters, but the tag is the source
of truth for the shipped Android version.

See [docs/releasing.md](docs/releasing.md) for the CI jobs, Android signing/keystore, and secrets.

The Mac app is signed with a free **self-signed** certificate (`NOMAD_MAC_CERT`, made by
`scripts/make-mac-signing-cert.sh`), not an Apple Developer ID. Don't drop back to ad-hoc signing:
Squirrel.Mac rejects every update to an ad-hoc build ("code failed to satisfy specified code
requirement(s)"), and a build signed with a different certificate can't update either.

## TypeScript

The main process is moving to TypeScript one module at a time. Vite's main bundle compiles `.ts`
as it goes, and imports are extensionless, so converting a module in `app/bg` is `git mv x.js x.ts`
plus types; nothing that imports it changes. **New code is TypeScript**: a new module in `app/bg` or
`app/lib` is a `.ts` file. `tests/unit/new-code-is-ts.test.js` fails on any `.js` or `.mjs` file there that
isn't in `tests/unit/js-in-main-process.txt`, the JavaScript from before the rule; when you convert one,
delete its line, and never add one. Code that must run without Vite (Bare, a plain Node script) goes in
`shared/` as `.mjs` with JSDoc. `npm run typecheck`
(`tsconfig.json`: `app/main.js`, all of `app/bg`, `app/lib`, `shared/`, JS included through
`checkJs`) is at **zero errors** and CI (`.github/workflows/typecheck.yml`) keeps it there. The
config is still loose (`strict: false`), so an untyped parameter is `any`; type what a module
exports. `shared/*.mjs` stays JavaScript with JSDoc types: the phone's Bare worklet runs those files
as they are, and Bare can't read TypeScript (see the Bare notes below).

## Keeping the built-in AI prompt in sync with docs

`app/bg/ai/api-reference.mjs` is the hand-maintained summary of the public JavaScript APIs. It exports two strings:

- `STANDING_PROMPT` is the system text every `nomad.ai.chat()` turn receives. It teaches the two tools the model is offered, `search` and `execute`. `PERSONAL_PROMPT` is added on a personal turn (the user's own AI): Names, Notes and Reader.
- `API_REFERENCE` is the guide corpus. `search` (`app/bg/ai/search-execute.mjs`) splits it on `##` headings into entities such as `guide:nomad.fs` and `guide:nomad.fs#draft-mode`, and returns a section when the model opens that entity. Stable ids for the current headings live in `GUIDE_IDS` in that file. A new `##` heading still appears; its id is slugged until you add a prefix there.

**Whenever you add or change an API**, update all three:
1. `nomad.dev/src/content/docs/docs/api/apis/<api-name>.md` — the user-facing docs
2. `API_REFERENCE` in `app/bg/ai/api-reference.mjs` — the guide `search` serves. Edit `STANDING_PROMPT` in the same file when the every-turn instructions need to change.
3. `app/userland/editor/js/types/nomad-dts.js` — the `nomad.*` TypeScript declarations that drive
   autocomplete/hover in the code editor (Monaco)

The three should always reflect the same surface area. `tests/unit/nomad-dts-surface.test.js` builds the
page's `nomad.*` the way the preload does (`app/bg/web-apis/fg/*.ts`, over a stand-in RPC) and fails when
`nomad-dts.js` lacks a method a page gets, declares one it doesn't (mark a member that only some pages
get optional, `?`), or `API_REFERENCE` never names one (`nomad.<api>.<method>` or `.<method>(`).

`search` and `execute` are model tools on the chat turn (`MODEL_TOOLS` in `app/bg/ai/search-execute.mjs`), wired in `app/bg/web-apis/bg/ai.ts`. `execute` forks `app/bg/ai/execute-worker.mjs` via `app/bg/ai/execute-host.mjs`. The utility process loads `app/bg/ai/execute-worker.build.js`, which `scripts/build.js` bundles from `execute-worker.mjs` (with the repo-root `shared/` modules it reaches: a packaged build ships only `app/`). Any utilityProcess entry must be a bundle like that; `tests/unit/utility-process-entries.test.js` checks it. The module shape (`MODULE_EXAMPLE`) and the near misses `compileModule` accepts (a top-level `main` with no `export default`, comments above the import, no nomad:runtime import) are `app/bg/ai/module-shape.ts`; every shape error shows the example, and `tests/unit/module-shape.test.js` keeps it in `STANDING_PROMPT` and the execute tool's description.

A program on this machine can call the same two tools over MCP at `http://127.0.0.1:47655/mcp` (`app/bg/ai/localhost-mcp.mjs`, started from `ai.ts`). It binds to loopback. A call from another program uses the focused window's active tab. A chat turn on a CLI runtime (Claude) uses the same MCP, but `runChat` opens a turn (`openTurn`) and the CLI sends its token in the `x-nomad-turn` header, so each call runs with that turn's sender, drive, catalog, prompts and tool events. An unknown token fails; it never falls back to the focused tab (ADR-0021). `NOMAD_MCP=0` turns it off. `NOMAD_MCP_PORT` changes the port. Leave `search` and `execute` out of the nomad.dev API pages and out of `nomad-dts.js`. `nomad.ai.listTools()` returns `{ builtin, capabilities, page, pageOrigin, pageGranted }`. `builtin` is search and execute. `capabilities` is the catalog behind search, with the same write and vision gates `execute` enforces. If the nomad.dev `listTools` page describes that return value, keep `capabilities` in it.

## WebMCP page tools (`document.modelContext`)

Nomad polyfills the [WebMCP](https://webmachinelearning.github.io/webmcp/) standard so a page can
register tools the built-in AI assistant can call. The polyfill (`@mcp-b/webmcp-polyfill` 7, the W3C
`@w3c/webmcp-polyfill` plus declarative form tools) is injected into every eligible page's **main
world** by `app/fg/webview-preload/model-context.js` (same technique as `prompt.js`). The current draft
has `document.modelContext` only; the preload keeps `navigator.modelContext` as the same object, with
no console warning, for pages written to the old draft. It wraps `registerTool` so a tool's own error
message reaches the model (the polyfill's `executeTool` rejects with a bare `OperationError`); tool descriptors + invocations are bridged to bg by
`app/bg/web-apis/bg/model-context.ts` (pure helpers split into `webmcp-schema.ts` +
`webmcp-invoke.ts`, both unit-tested). `bg/ai.ts` `runChat` lists them in the `page` domain of
`search` on a local turn with page tools enabled. `execute` calls one as `nomad.page.<registeredName>(params)`.
The host invokes it as `page_<name>` through `invokePageTool`, gated once per origin by the
`webmcpTools:<origin>` permission. **Local path only** — page tools are never sent over the AI Bridge.
The polyfill watches the page for `<form toolname>` tools by reading every element after each change, so
`model-context.js` gives it a throttled `MutationObserver` of its own (`webmcp-form-watch.ts`, injected by
`toString()`: keep it self-contained); a form added to a page becomes a tool within about a second.
This is a web-platform API, so the sync triad above does not apply; the touchpoints are the
`## Page-provided tools (WebMCP)` section of `API_REFERENCE` (guide id `webmcp`), a `Document`/`Navigator`
block in `nomad-dts.js`, and `nomad.dev/src/content/docs/docs/api/developers/webmcp.md`.

**Debugging:** `nomad://webmcp` (the WebMCP Inspector app — `app/userland/webmcp/`, backed by
the internal `webmcp-devtools` API over `bg/model-context.ts`'s `listAll()` / `getInvokeLog()` /
`events`) lists every tab's tools, runs them by hand, and streams a live call log. Lower level:
in a page, `window.__nomadWebmcp.status` / `.tools()` / `.call(name, args)` and
`localStorage['nomad-webmcp-debug']='1'` for verbose `[webmcp]` console traces; in bg, every
event goes to the `webmcp` log category and `NOMAD_WEBMCP_DEBUG=1 npm start` mirrors it to the
terminal. Failure table + symptoms in the doc above.

## Editor TypeScript types

The Monaco editor (`app/userland/editor/`) gives autocomplete/hover for `nomad.*` and the
walled.garden schemas. Two type sources feed it via `addExtraLib` (see
`app/userland/editor/js/language-service.js`):
- `types/nomad-dts.js` — hand-maintained `nomad.*` declarations (keep in sync, above).
- `types/schemas-dts.js` and `types/schemas-json.js` — **generated** from the Zod schemas by
  `scripts/gen-schema-dts.mjs` (run automatically in `scripts/build.js`). The first gives JS/TS the
  `WalledGarden.*` types; the second is a combined JSON Schema (discriminated on the `type` field)
  registered with Monaco's JSON service so `.json` files get schema autocomplete/validation. Do not edit
  by hand; rerun the build after changing any `app/lib/schemas/walled.garden/*.ts`.

## The VS Code editor (experimental)

With `editor_vscode` on (Settings → Experimental), nomad://editor redirects to nomad://editor/vscode/:
VS Code's workbench on Monaco through `@codingame/monaco-vscode-api` (every `@codingame/*` package is
pinned to one version; upgrade them together). Source `app/userland/editor/vscode-src/`, built by
`scripts/tasks/build/bundle-vscode-editor.js` into `app/userland/editor/vscode/` (gitignored, its own
Vite build: no `process` polyfill, CSS as strings, workers as `?worker&url`, no source maps). The drive is
the folder `file:///drive` through `drive-fs.ts` (a file system overlay over `nomad.fs`; `watch` gives no
paths, so it diffs cached listings), and Nomad's commands (Draft Mode status item, View file, Open in
Terminal, Import/Export, Skip the Draft, Open in the Classic Editor) are a local extension in
`nomad-commands.ts`. Routing and CSPs are `app/lib/editor-route.ts` and `bg/protocols/nomad.ts`
(`?classic=1` keeps the classic editor). The same extension has File Details (size and
times; custom metadata fields only on old Hyperdrives, since an Autobase drive keeps none), Fork This
Drive (offered on a read-only drive), Preview Beside (the site in a pane attached to the editor, as the
classic editor's two panes: it reloads on save, and a page the pane goes to opens its file), and `window.__nomadAiHost` for the AI Sidebar (the drive, the
open file, save before a run, reload after the AI writes); pure parts `editor-extras.ts`. Preview
Beside opens as the editor opens unless a page is already attached or the `nomad.preview.openOnStart`
setting is off. The page is cross-origin isolated (`bg/protocols/nomad.ts`): the TypeScript extension's
server reads files other than the open ones only with SharedArrayBuffer. Nomad's types
(`js/types/nomad-dts.js`, `schemas-dts.js`) are a read-only file in memory at `/types/nomad.d.ts`, beside
the drive's folder, kept open as a document (`nomad-types.ts`), because that server doesn't pick up
`@types` packages; `.json` files get the walled.garden schema through `json.schemas`. Tests
`tests/unit/editor-vscode.test.js`.

Forking an Autobase drive is `forkDrive` in `bg/web-apis/bg/autobase.ts`: a new drive with a copy
of the files, leaving out writer and invite records, `/.data/nomad/` and `/.objects/` (rules
`app/lib/drive-fork.ts`, tests `tests/unit/drive-fork.test.js`); `prompt` opens the fork-drive dialog.

## Adding a walled.garden schema

walled.garden schemas are **content conventions** (Zod records identified by their `type` string), not
`nomad.*` APIs — the AI-prompt/dts sync above does not apply to them. To add one:
1. Create `app/lib/schemas/walled.garden/<name>.ts` (export a Zod schema **and** its inferred type,
   `export type <Name> = z.infer<typeof <Name>Schema>`; copy an existing one for style).
2. Register it in `app/lib/schemas/walled.garden/index.ts` — the schema export, the `type` re-export, the
   `SCHEMAS` map, and the `WalledGardenRecord` union. Import siblings with explicit `.ts` specifiers (the
   gen script loads this module under Node `--experimental-strip-types`, which won't rewrite `.js`→`.ts`).
3. Rerun `node scripts/build.js` (or `scripts/gen-schema-dts.mjs`) to regenerate the editor types. The gen
   script re-execs itself with the type-stripping flag, so no extra flags are needed.
4. Document it in `nomad.dev/src/content/docs/docs/api/developers/walled-garden-schemas.md`.

## `nomad.fs` is the ONE drive API (ADR-0010)

`nomad.fs` is the single, backend-agnostic filesystem API for `hyper://` drives — files, drive
lifecycle (`createDrive`/`forkDrive`/`configure`), writer management (`createInvite`/`approveRequest`/
`listWriters`/…), and bulk import/export. **`nomad.hyperdrive` and `nomad.autobase` no longer exist
as public APIs** (removed in Phase 4): all userland and the fg-process RPC layer use `nomad.fs`, and
the dts/AI-reference describe only `nomad.fs`. It gives real `stat` (mtime/ctime/size) and real
`get(path, 'json')`. Use `nomad.fs.drive(url)` for a scoped handle or the url-first helpers.

**Internal only:** `app/bg/web-apis/bg/{hyperdrive,autobase}.js` survive as *implementations* that
`bg/fs.js` dispatches to per URL (single-writer Hyperdrive vs multi-writer Autobase). Do NOT
reintroduce `nomad.hyperdrive`/`nomad.autobase` in userland.

**Shared across desktop + mobile:** the method list lives in **`shared/fs-manifest.mjs`** (the single
source of truth). Desktop's `manifests/external/fs.js` re-exports it; mobile builds the same
`window.nomad.fs` surface from it (`mobile/lib/types.ts` NOMAD_SHIM + `mobile/backend/backend.mjs`
`dispatchNomad` for `api:'fs'`). So a drive app written to `nomad.fs` runs on both platforms — on
mobile, reads work; writes + writer-management currently reject until the mobile writable-bridge lands.
When you add/rename an fs method, edit `shared/fs-manifest.mjs` AND update `bg/fs.js`, `fg/fs.js`, the
mobile shim + dispatcher, plus `nomad-dts.js` / `API_REFERENCE` in `app/bg/ai/api-reference.mjs` / nomad.dev docs.

### Capability URLs and the private file picker

`hyper://<token>.cap/…` (`nomad.capabilities`) stands in for a drive, or one file or folder in it,
without naming its key. Rules (paths, scope, what a page sees, what is kept) are
`app/bg/hyper/capability-rules.mjs` (tests `tests/unit/capability-rules.test.js`); the store is
`app/bg/hyper/capabilities.ts`. A page's own `create()` covers a whole drive and lives in memory. A
**picked** one is the user's share: `nomad.shell.selectFileDialog` always returns them to a web page
(only a trusted nomad:// page gets real URLs; `pickedCapability` in `bg/web-apis/bg/shell.ts`), and
`selectDriveDialog` warns a web page's user that it keeps the drive's address and, unless
`writable: true`, offers "Share read-only instead" (`readOnlyDrive`, a whole-drive one, never a
private drive). A picked one covers only what was picked, can reach `hyper://private/` (the user's
pick is the grant, so `fs.ts` skips the private-drive guard for it), and is kept in
`<userData>/capabilities.json` until the user removes it in site-info (Permissions → Shared with this
site, internal `nomad.sharedFiles`) or the page deletes it. Every capability is read-only:
`fs-router.ts` swaps it for its target, `fs.ts` `_capCheck` checks the call and the path, `getInfo`
hides the key, and Drafts are never read through one. The serve path (`bg/protocols/hyper.ts`
`serveCapFile`) serves a scoped or private one as plain sandboxed files only.

### Draft Mode (ADR-0012)

`nomad.fs` has a **Draft**: device-private staged edits held out of a Drive's replicated log until
**Publish**. It's hosted in the **Vault** (`/.drafts/<baseKey>/…`) — the one base every Device already
writes — so it syncs across your Devices with **no wire-format change and no §3 dependency**. Logic
lives in `app/bg/hyper/drafts.js` (desktop) and `mobile/backend/lib/drafts.mjs` (mobile); the facade
(`bg/fs.js`) routes writes→stage / content-reads→merge when Draft Mode is on (or `{ draft:true }` is
passed), and adds `beginDraft`/`endDraft`/`draftStatus`/`publishDraft`/`discardDraft`/`watchDraft`/
`setDraftPreview`. Reads stay on the published view unless `{ draft:true }`; the serve path
(`bg/protocols/hyper.ts`) previews the merge **only** for the author's own tab (never for peers — the
Draft never replicates). The rendered-preview toggle is a **pen-nib icon in the location bar** (`fg/shell-window/navbar/location.js`,
left of the peers/share button → `bg.views.toggleDraftPreview` → `bg/ui/tabs/manager.ts`), shown when
the tab's Drive has a Draft (`pane.hasDraft`). It flips a **per-Drive** preview flag
(`drafts.setPreview`/`isPreview`, keyed by hex Drive key — NOT webContentsId, which the stream-protocol
request doesn't reliably carry) and reloads. Two things then merge while a Drive is previewed: the serve
path (`bg/protocols/hyper.ts`, `drafts.isPreview(driveKey)`) for directly-served files, AND **`nomad.fs`
reads at runtime** (`bg/fs.js` treats `drafts.isPreview(baseKey)` like `{draft:true}`) so a drive app
rendered in the tab reads its own merged content. Because it's per-Drive, the editor/explorer pass an
explicit `{ draft:false }` when their own Draft Mode is off so a preview flag can't leak into their
published reads. Publish re-homes staged blobs into the base Drive's writer and is gated to
Devices that can write the Drive. Overlay semantics are locked by `tests/unit/drafts-overlay.test.js`.

A staged file up to 8 MB (`MAX_INLINE_STAGED_BYTES` in `shared/draft-rules.mjs`) is inline in its Vault
record; a bigger one is a file of its own at `/.drafts/<baseKey>/blobs/<id>`, which the record names
(`file`, `size`), since a Vault block over 16 MB can't replicate. Publish, Discard and staging again delete it
and free its blob. A proposal (ADR-0057) carries a big file the same way, at `/.space/proposal-blobs/`.
Tests `tests/unit/big-drafts.test.js`.

**Paths that skip the Draft** (#292): a Drive can list files and folders that save live even in Draft
Mode (a data file an app writes, a counter). The list is device-private, kept beside the Draft mode
record (`drafts.getLivePaths`/`setLivePaths`, internal `nomad.drives.draftLivePaths`/`setDraftLivePaths`),
rules `shared/draft-rules.mjs` (`skipsDraft`, `toggleLivePath`, tests `tests/unit/draft-rules.test.js`).
`fs.ts` `_wantsDraft(…, path)` and the phone's `draftOn` honor it; the editor's files panel toggles it
from the right-click menu and marks such a file "Saves live".

### The Autobase wire format (`FS_FORMAT_VERSION 1`)

The Autobase view is a Hyperbee (`valueEncoding: 'json'`) of path → `{ metadata:{mtime,ctime,executable?},
blob:{core,...hyperblobsId}|null, value:base64|null }`. File **content** is a `blob` in the owning
writer's per-writer Hyperblobs core (written **outside** `apply`; only the pointer is in the oplog);
small control records + apply-authored writer-records are **inline** `value`. The one reducer + blob
helpers live in `nomad/shared/fs-core.mjs` and are shared byte-for-byte with mobile — guarded by
`tests/unit/fs-core-golden.test.js`. **Never** change the record/op shape without bumping
`FS_FORMAT_VERSION`, regenerating the golden, and keeping both runtimes' dep pins identical, or
replication fails with `DECODING_ERROR`.

### Files stream, never buffer (ADR-0018)

A file's bytes are served as a stream: `openRecordStream` in `bg/hyper/autobases.ts` and `openFile` in the
phone's `drive-manager.mjs`, over `streamBlobBlocks` in `shared/fs-core.mjs`, which reads a range block by
block with an 8 MB window of readahead. Never ask the core for the whole range of a request: a player opens
with `bytes=0-`, so that copies a whole film to the viewer's disk (what Hyperblobs' own read stream does).
Range rules are `shared/byte-range.mjs`; desktop answers in `bg/protocols/hyper.ts`, the phone in
`mobile/backend/lib/send-stream.mjs`. A video or recording in Assets plays from
`nomad://assets/stream/<token>` (`assetStream` in `bg/web-apis/bg/assets.ts`, served by
`bg/protocols/nomad.ts`). Tests `tests/unit/stream-media.test.js`.

Writes stream too. `nomad.fs.writeFile`/`put` take a File or Blob: a big one goes in pieces (desktop's
`beginUpload`/`uploadPiece`/`finishUpload` in `fs.ts`, which are in desktop's manifest and not on `nomad.fs`,
over `app/bg/lib/staged-uploads.ts`, shared with Assets; the phone's are in `NOMAD_SHIM` and
`mobile/backend/lib/page-uploads.mjs`), kept in a temporary file, then streamed into the blob core with
`putBlobFrom`. To move a file between drives, `buildCopyOp` in `bg/hyper/autobases.ts` streams core to
core; it fetches what's missing first, because `putBlobFrom` holds the writer's blob core until the last
chunk. Tests `tests/unit/big-uploads.test.js`.

### Sync pauses for input

The main process's JavaScript runs on the thread that routes clicks, keys and scrolling, and Autobase
applies synced changes as one long run of promise continuations. Every `new Autobase` in
`bg/hyper/autobases.ts` gets `backoff: syncYield` (`bg/hyper/sync-yield.ts`), which gives the event loop a
turn every 8 ms, one drive a turn. Keep it on any new `new Autobase` in the main process
(`tests/unit/sync-yield.test.js`).

### Which drives stay open

Desktop doesn't open every drive at start: an open Autobase takes in every change other Devices make.
`bg/hyper/drive-keep.ts` (rules `app/lib/drive-keep.ts`, tests `tests/unit/drive-keep.test.js`) keeps open
the shown Spaces' drives, the hosted ones (listed, taking edit requests, or with an open invite link),
Root Drives, Profile Drives, and anything with an `update` listener (the Vault, Space Libraries and chats,
watched pages) or shown in a page. The rest open on use and close after `IDLE_MS`. Every drive is still
announced, and Corestore serves a closed one from disk (`tests/unit/drive-closed-serves.test.js`).
`<userData>/drive-keep.json` remembers what each manifest says, so a listed drive is listed again without
opening it. So **`getCollaborativeDrive(key)` only says whether a drive is open now**: use
`getOrLoadCollaborativeDrive` or `openWithin` to work on one, and `isAutobase(key)` to tell the backend.
Code that keeps a session for longer than one job needs an `update` listener or a place in `kept`
(`main.js`).

### Hosting pauses in battery saver mode

While the computer is in its battery saver mode (macOS Low Power Mode from `pmset -g`, Windows Energy
Saver through PowerShell only while on battery, Linux's power-saver profile from
`/sys/firmware/acpi/platform_profile` or `powerprofilesctl`; Electron has no API for it), desktop stops
hosting drives it can't write: no mirroring or announcing of hosted Hyperdrives (`drives.ts`
`setMirrorsPaused`), no drive-keep announce of such Autobases, and an open one joins as a client only
(`autobases.ts` `setHostingPaused`). The user's own drives stay announced. The `hosting_pause_battery_saver` setting
(Settings → Browser Settings, on by default; `pausesHosting`) turns the pause off; the phone's is
`pauseInBatterySaver` in its hosting settings (the Hosting screen's switch). Rules and the watch are
`app/lib/battery-saver.ts` (tests `tests/unit/battery-saver.test.js`), wiring `app/bg/lib/battery-saver.ts`
and `app/bg/hyper/hosting-pause.ts`; site info's Online tab says so. The phone pauses its hosted drives
the same way as the daily budget: `nomad-hosting-service` reports Android's Battery Saver
(`isPowerSaveMode`, `onPowerSaveMode`), `app/index.tsx` sends hosting `power`, and the backend's
`hostingPauseReason` answers `pausedFor` (`mobile/lib/hosting.ts` words it). A new place that announces
or mirrors a drive for others must honor the pause.

### Internal backend dispatch (bg only — userland never sees this)

`bg/fs.js` picks between two **internal** backend impls per URL; these are NOT public APIs:
- `bg/hyperdrive.js` — a single-writer Hyperdrive; its read API **fails on an Autobase core**, so it's
  used only for external Hyperdrives and drives made before ADR-0010 (`hyper://private/`, Space Root
  Drives and Profile Drives are Autobases).
- `bg/autobase.js` — a multi-writer Autobase (linearised Hyperbee view); `list(prefix)` is a flat
  Hyperbee key-range scan (recursive). This is the backend for all new drives.
- Backend detection is only reliable for locally-known/loaded drives (`isCollaborativeDrive` returns
  **false** for a never-loaded remote drive), so `bg/fs.js` reads with a try-detected-then-other
  fallback. Userland just calls `nomad.fs` and never does this dance.
- `bg/filesystem/index.ts getDriveIdentFull` deliberately **skips `getOrLoadDrive` for autobase keys** (it
  hangs) and reads `index.json` from the already-loaded collaborative session instead.

## Blog & Reader (walled.garden feeds)

`walled.garden/feed` (a drive's `index.json`) marks a drive as a feed; a **blog** is a feed whose items are
`walled.garden/post` records stored directory-per-post under `/posts/<YYYY-MM-DD-slug>/` (`post.json` +
`post.{md,html,txt}` body; legacy posts used `index.*` and consumers still read those — the rename keeps
`/posts/<slug>/` a navigation MISS so the manifest-`fallback` shell serves the themed post there, ADR-0009
amendment). The built-in **`nomad://reader`** (`app/userland/reader/`) subscribes via
`walled.garden/follows` and aggregates posts across both drive backends. Feed recognition sets `ident.feed`
(see above), surfaced as a "Subscribe in Reader" button in `userland/site-info/js/com/identity.js`. New
internal apps register in `bg/protocols/nomad.ts` (pass `{ fallbackToIndexHTML: true }` for SPA routing) and
get a menu entry in `fg/shell-menus/browser.js`. See `docs/adr/0008` and `0009`.

### Reader and Notes data lives in the Vault (ADR-0017)

`nomad://reader` subscriptions (per Space) and read marks, and `nomad://notes` notes (per user), go
through the internal `nomad.vault` API (`readerState`/`readerFollow`/…/`listNotes`/`saveNote`/
`deleteNote`/`renameNoteLinks`/`watchAppData`, backed by `bg/web-apis/bg/vault-apps.ts`). They are
Vault records, so the phone sees them (`mobile/components/Reader.tsx`, `Notes.tsx`, over `RPC_APPS`). Both
reload while open when the phone's backend pushes `RPC_VAULT_CHANGED` (`backend.onVaultChange`), as
desktop's pages do on `watchAppData()`.
The record layout and the shared rules (titles, `[[links]]`, conflict copies, read marks) are
`shared/vault-apps.mjs`, used by desktop and mobile (tests: `tests/unit/vault-apps*.test.js`). The
first write makes a Vault; a solo Vault can still join another one and bring its data (`adoptVault`).

The Notes editor (`app/userland/notes/js/editor/`, CodeMirror 6, Obsidian-style Live Preview) is
bundled into `notes/js/main.build.js` by `scripts/build.js`, and into the phone's WebView page
`mobile/lib/noteEditorHtml.ts` (committed) by **`npm run build:note-editor`** — rerun that after
changing the editor or `shared/vault-apps.mjs`.

### The canvas in Notes and Reader

Notes and Reader each have a List / Canvas switch: dots and lines laid out by a small force
simulation, with an arrowhead at the end a link points to. The canvas is shared:
`app/userland/app-stdlib/js/graph/layout.js` (the layout), `view.js` (SVG drawing, pan, wheel and
two-finger pinch zoom, tap to select on touch) and `app-stdlib/css/graph.css` (the `--graph-*`
colors). Each app only builds its graph: `notes/js/graph.js` (`noteGraph`, notes and their links)
and `reader/js/graph.js` (`readerGraph`: saved articles around their topic hubs, posts around their
feed, a post joined to a topic its tags name). nomad://reader is not bundled, so it imports both
the first time the canvas shows.

Search in Notes and Reader (lists and canvas, desktop and phone) follows one rule: every word typed,
in any order, ignoring case and accents. It is `app-stdlib/js/search-match.js` (used by `view.js`,
Notes' bundle, and nomad://reader, which imports it at start); the phone keeps a copy in
`mobile/lib/search.ts` because its bundle can't reach `app/`. Change both together:
`tests/unit/search-match.test.js` runs the same cases on each.

### Topics on Notes (ADR-0035)

A Note can have `topics` and `topicsBy` ('user' | 'ai') on its record (`shared/note-topics.mjs`, on
Reader's topic rules). `makeNote` keeps them on every save, and setting them never changes
`updatedAt` (so it is never a conflict). This Device's AI tags settled Notes in the background
(`app/bg/web-apis/bg/note-topics.ts`, `ai_note_topics` setting); the user sets them with
`nomad.vault.setNoteTopics`, the phone with `notes`/`setTopics`. On the canvas each topic is a hub
(`topic:<topic>`) tied to its notes by a dashed `kind: 'topic'` line. The phone draws the same canvas in a WebView
(`mobile/components/Canvas.tsx`) from `mobile/lib/canvasHtml.ts` (committed), which
**`npm run build:canvas`** bundles from `app-stdlib/js/graph/phone.js`: rerun it after changing the
canvas or either graph.

### Live Notes (ADR-0041)

An open Note is edited live: a Yjs session per open Note (`shared/note-live-session.mjs`, `LiveNote`)
and the sessions of one Device with their link frames (`shared/note-live-hub.mjs`), run by desktop's
bg (`app/bg/notes/live-note.mjs` gives it Yjs, `app/bg/notes/live-notes.ts` wires it) and by the
phone's backend (`mobile/backend/lib/live-notes.mjs`). Every nomad://notes tab joins it
(`nomad.vault.openLiveNote`/`liveNoteSend`, `notes/js/live.js`, bound with `yCollab`), the phone's
editor page too (`notes/js/mobile.js`, the same client over React Native and `RPC_NOTE_LIVE`), and
the same Note's session on the user's other Devices joins over `shared/note-live.mjs` (Protomux
`nomad/note-live`, each side signs `proofMessage(nonce, handshakeHash)` with its Vault writer key
before any Note frame). The record stays the Note: the session is seeded from it (a deterministic
seed client id, so two Devices don't double the text) and the **leader** (lowest key among the
session's Devices that can write the Vault, `saves` on `JOIN`) writes it back and folds outside
changes in (`shared/note-diff.mjs`). The AI's `writeNote` on an open Note (here or on the phone)
types its edits in with its own cursor (`aiEdit`, from the text `readNote` gave it); when they touch
text the user changed, it falls back to a conflict copy. Cursors and selections are awareness `cursor`s, drawn by yCollab. The phone's editor sends its own with `shareCursor` (`notes/js/mobile.js`), because yCollab and CodeMirror's `view.hasFocus` ask `document.hasFocus()`, which Android's WebView often answers false. Every awareness that relays others (the session, `live.js`) forgets a removed client's clock (`forgetClients`), so a Device that reconnects shows again at once and not after the 15 s renewal. A Note in a shared Space is live between its members too (ADR-0041 amendment 2):
`shared/note-live-spaces.mjs` (`createLiveRouter`) gives each shared Space the Device can edit its own hub
and link, keyed on its Space Library and proved with a Library writer key an editor's member record lists
(`editorKeys`); desktop and the phone both route every page and AI write through it. Tests: `tests/unit/note-diff.test.js`,
`note-live-session.test.js`, `note-live-link.test.js`, `note-live-hub.test.js`, `note-live-spaces.test.js`.

**Yjs on the phone's Bare worklet:** `yjs`, `y-protocols` and `lib0` are in `mobile/package.json`
at desktop's versions, and lib0's `node:crypto` import is mapped to
`mobile/backend/lib/node-crypto-shim.mjs` by `--imports tools/bare-imports.cjs` in `npm run bundle`
(without it the bundle fails: Bare has no `node:crypto`). `tests/unit/mobile-backend-deps.test.js`
checks every package the backend reaches is in `mobile/package-lock.json`. The phone's editor page
is built with Vite `resolve.dedupe` on Yjs, so y-codemirror.next and the rest share one copy.

### Names (ADR-0018)

The user's short names for Drives, app folders and URLs live in the Vault (`/.vault/names/`, rules in
`shared/names.mjs`, kept in memory by `app/bg/hyper/names.ts`). `hyper://<name>/` is resolved **only**
where the user navigates (`ui/tabs/pane.ts` `loadURL` and `onWillNavigate`) and in the AI's drive tools
(`drive` argument in `bg/web-apis/bg/ai.ts`). Don't resolve names in the hyper:// protocol handler or
in `nomad.fs` for pages: that gives a Drive a second origin and lets any page probe the user's names.
Only the user's own AI gets names and `drive`: the AI Sidebar (`ai-shell.ts`), the phone's AI panel over
the Bridge, and the loopback MCP. That is a **personal turn**. Each turn has a **stage**
(`app/bg/ai/stages.mjs`, ADR-0021): `page` (a page's `nomad.ai.chat()`, never personal), `sidebar`,
`phone` and `outside` (the loopback MCP). `ai.ts` `chat()` sets `page`; the phone's WebView handler sends
`personal: false`, and the Provider maps a remote turn to `phone` or `page` only (`remoteStage`). Keep it
that way for any new chat entry point.

### The assistant is not tied to a tab (ADR-0021)

The AI Sidebar and the phone's AI panel each keep one conversation, not one per site. The sidebar's
open state and width belong to the window (`toggleAiSidebarOpen` in `bg/ui/windows.ts`), so it stays
open across tabs. Their turns have
no Drive of their own: `runChat` passes a `currentTab` lookup, and `executeTool` calls it on every call
(live in the sidebar's window; on the phone, the `tab` snapshot the phone sends). That tab is the call's
sender, so a permission prompt is for the tab's site, and `askOncePerTurn` keeps one answer per
permission and site. The `currentTab` capability tells the model the tab. A read without `drive` uses
the tab's drive; a write must name its drive (`pickToolDrive`). The Drive's own AI Config
(`/ai/system.md`) is skipped for these turns. A `write` tool event names its `drive`, so the sidebar's
Revert and the phone's Draft banner work per drive. The sidebar's sessions live in
`hyper://private/.ai-chat/sessions/`; its model choice is the `ai_sidebar_prefs` setting, with vision
per model. The phone's AI panel saves its chats in the same files, in the active Space's Root Drive
(`mobile/backend/lib/ai-chats.mjs`, `RPC_APPS` `aiChats`; its history button lists, searches, opens,
renames and deletes them in `mobile/components/AiChats.tsx`). The format and the list's rules are
`shared/ai-chats.mjs`, used by desktop's `chat-store.js` too, so keep a saved chat's shape there.

### Pictures in the user's AI chat

The AI Sidebar takes pictures on a message from its picture button, a paste, or a drop anywhere on the
sidebar (the shell window would otherwise open a dropped file as a tab); the phone's AI panel takes
photos and camera shots (`mobile/lib/pickImages.ts`). Both shrink each to `MAX_SIDE` px JPEG and keep
them on the user message as `images` (data URLs, nomad.ai.chat's short form), so `content` stays a
string and a saved chat carries them. Each turn leaves the oldest out past `IMAGE_BUDGET`
(`fitImages`). Rules: `app/lib/ai-images.ts` (tests `tests/unit/ai-images.test.js`); the phone keeps its
own numbers in `AiPanel.tsx` and `pickImages.ts`. A sidebar or phone turn whose model can't see them
(`modelSeesImages` in `ai.ts`: Claude and Cursor can, else the sidebar's Vision switch for the model,
else Ollama's `/api/show`) gets a line in their place (`withoutImages`), never an error; the sidebar
says so before sending (`aiShell.modelInfo`'s `images`). Pictures never go into a steered message: they can be added while the assistant works, and a message with them sent then waits in the queue and goes as the next turn when the answer ends (its Send now stops the answer). The rule is `afterTurn` in `app/lib/ai-images.ts`, with the phone's copy in `mobile/lib/aiSteer.ts`.

### Auto mode and what a prompt says (ADR-0055)

The AI Sidebar's and the phone panel's **Auto** chip (`ai_sidebar_prefs.auto`, the phone's
`hb:ai-auto`) sends `auto` with each turn; `autoModeFor` honors it on the `sidebar` and `phone`
stages only. `runChat` wraps the turn's permission function with `autoPermit`
(`app/bg/ai/auto-mode.ts`): a permission in `AUTO_ALLOWS` (the user's own things on their own
Devices) is answered `'auto'` with no prompt and nothing kept; everything else still asks. A new
permission asks until it is put there on purpose; one that can carry data off the Devices
(a host, a secret, a site's code, a standing grant) never goes there. Every prompt the turn raises
gets `opts.doing`, the model's few words from `execute`'s `doing` (`withDoing`, `whileDoing`),
drawn first by `app/fg/perm-prompt` and the phone's `AiPromptSheet` (the PROMPT frame's `doing`).
A Linux line that only reads (`readOnlyLine` in `app/lib/command-prefix.ts`) never asks, in
`runLinux` and the drive terminal. Tests: `tests/unit/auto-mode.test.js`.

### Steering a running turn

The AI Sidebar and the phone's AI panel keep their input open while the assistant works. A message
sent then is **steered** into the running turn instead of waiting for it to end (Stop stays). The
queue is `app/bg/ai/steering.mjs`: the local loop in `runChat` adds waiting messages as a user
message before its next model call (after tool results, or when the model would stop); a CLI turn
gets them on its next loopback-MCP result (`withSteer`); a Bridge turn forwards them as `STEER`
frames and the Provider's loop answers `STEERED` (`shared/ai-bridge.mjs`). Every delivery emits a
`steer` event, and the UI moves the message into the transcript there. A message nothing read
(an older Provider, the turn was ending) is sent as the next turn; after Stop or an error it goes
back in the input. The sidebar steers through `aiShell.steer`/`unsteer` by the `turnId` it passes
to `chat`; the phone through `RPC_AI_STEER`/`RPC_AI_UNSTEER` (`mobile/lib/aiSteer.ts`). Page
turns (`nomad.ai.chat()`) and Jobs never steer. **Send now** on a queued message (`steering.now()`,
`aiShell.steerNow`, `RPC_AI_STEER_NOW`, the `STEER_NOW` frame) stops the model call in flight
(`runStep`: the text so far stays in the history, a CLI is stopped and run again) or, while tools
run, lets the running one finish and skips the rest of that round (`SKIPPED_FOR_STEER`); the loop
reads the message before its next call.

### The AI in the drive terminal

Ctrl+` (Developer → Toggle Terminal) opens nomad://webterm under the page, and so does ~ on a hyper://
page of a drive the user can edit (`fg/webview-preload/terminal-key.ts`, not while typing in a field; bg
checks the pane in `bg/ui/terminal.ts` `toggleFromKey`: `writable`, or `hyper://private/` and a Space's
Root Drive, whose drive info doesn't say so) and ~ in nomad://explorer. **Open in Terminal** in a
hyper:// page's right-click menu, the explorer's and the editor's files panel (internal
`nomad.browser.openTerminal(url)`) opens it in that folder (`?cwd=`) or moves an open one there
(`window.__nomadTerminal.openAt`, shown as `cd ~/…`). Rules: `app/lib/terminal-open.ts` (tests
`tests/unit/terminal-open.test.js`). `ai` / `?` in nomad://webterm (`app/userland/webterm/`, unbundled) is a sidebar-stage turn through
internal `nomad.aiTerminal` (`aiShell.chat` with `terminal: { cwd }`; `terminalPane` and
`describeTerminal` in `ai-shell.ts`, no genUi). That turn alone gets `runTerminalCommand`
(`gates: { personal, terminal }`, local path only, never Jobs): `makeTerminalRun` emits a `terminal`
event on the chat stream, the terminal runs the line where the user sees it, and answers with
`aiShell.terminalResult(id, …)` (only the asking webContents can). Which commands run at once, which
wait for the user's yes, and which are refused is `webterm/js/lib/ai-run.js` (tests
`tests/unit/webterm.test.js`); a command that changes the drive must stay in its ask list.
The terminal's `wasm` (a WASI program, `./tool.wasm` too, run in a Worker over the folder in memory,
changes written back when it ends; `webterm/js/builtins/wasm.js`, `js/wasm/worker.ts` bundled to
`js/lib/wasm-worker.build.js` with `@bjorn3/browser_wasi_shim`) and `http` (HTTPie syntax,
`builtins/http.js`) take their rules from `app/lib/terminal-tools.ts` (bundled to
`js/lib/terminal-tools.build.js`; tests `tests/unit/terminal-tools.test.js`). `http --secret NAME` goes
through internal `nomad.secrets.request` (only nomad://webterm), which runs the AI's `runHttpRequest`
in bg, so the page never holds a value. Both are in the AI's ask list; `http` always asks.

### The Linux machine (ADR-0050, experimental)

Off until `linux_machine` is on (Settings → Experimental, `settings/js/views/experimental.js`, internal
`nomad.machines`). `app/bg/machines/` runs [unkernel](https://docs.unkernel.dev/) (a Linux kernel
compiled to WebAssembly, with Alpine) in a utility process: `index.ts` is the host (boots on the first
command, stops after 10 idle minutes), `machine-worker.ts` the process (bundled to
`machine-worker.build.js`), `runtime.ts` the download, `drive-fs.ts` a drive's files for a mount, and
`rules.ts` the pure rules (tests `tests/unit/machines.test.js`). The unkernel package carries a GPL-2.0
kernel, so it is **downloaded when the user turns the setting on**, one pinned release checked against
the hashes in `rules.ts` (`RUNTIME`, `DISTRO`), into `<userData>/machines/`; never add it to
`package.json`. The only door is the drive terminal's `linux {line}` (`webterm/js/builtins/linux.js`):
the whole line goes to the machine's shell (`WHOLE_LINE` in `lib/line.js`), with the terminal's drive
mounted at `/drives/<key8>` for that run, through the asking page's own fs access. It never mounts
`hyper://private/` or a capability, hides `/.data/nomad/`, and has no network unless
`linux_machine_net` is on (then public addresses only, `netVerdict`). The terminal's AI may run
`linux` only after the user's yes (it is in `CHANGE` in `lib/ai-run.js`). The user's own AI elsewhere
(the sidebar and the Space Chat's @Assistant, the loopback MCP, and the phone's AI panel on the
computer's machine) has `runLinux` (ADR-0050 amendment 1; `app/bg/ai/linux-run.ts`, `linuxTurn` says
which turns): every command asks `aiLinuxRun` with the line shown, offering to allow commands that start the same way (`app/lib/command-prefix.ts`, ADR-0050 amendment 3) or all of them for the chat, a chat-long yes never holds once
the chat read private data while the machine has internet, a drive is mounted only when named and
read-only unless `write`, and a Draft-staged drive mounts as its Draft, so its writes, binary files too, stage there (amendment 2). The phone shows the prompt from the
PROMPT frame's `request` (kind `linux`, `mobile/lib/aiPrompts.ts`) and says so with `linuxPrompt`.
Never give it to Jobs or page turns.
Its size (memory, processors, disk) is set in the same Settings page and only the disk is grow-only
(`app/bg/machines/resources.ts`, ADR-0050 amendment 4); a change restarts the machine once no command
runs. The user's AI asks for more with `growLinuxMachine` (every turn with `runLinux`, and the drive
terminal's), an `aiLinuxGrow` prompt each time (the phone's with `linuxGrowPrompt`).
Settings graphs what it uses (ADR-0050 amendment 5): the utility process reads the guest's `/proc`
and `df` every 2 s while it runs (`app/bg/machines/usage.ts`), the host keeps 3 minutes, and Settings
reads them with internal `nomad.machines.usage()` and the `usage` event of `watch()`.
`docker` and `docker compose` work in it with no daemon (ADR-0050 amendment 6): they are unkernel host
commands (`machine-worker.ts`) that copy the project folder out of the guest with `tar` into a work copy
and run [unoci](https://github.com/taeold/unoci) on the computer with Electron's Node, each container its
own VM beside the machine. unoci is bundled by `scripts/tasks/build/bundle-unoci.js` into
`app/bg/machines/unoci/` (gitignored) with `unkernel/node` aliased to `docker-unkernel.ts`, which loads the
downloaded runtime: never bundle unkernel itself. Rules (which command copies what, env, the cache dir
under macOS's socket length, tar reading, the sync) are `docker-rules.ts` (tests
`tests/unit/machine-docker.test.js`); the worker side is `docker-command.ts`, the host side (running
containers, stop on quit/off) `docker.ts`. A published port never takes the computer's own: the bundle
edits unoci to listen on a free loopback port and record the one asked for, and the guest reaches it as
`host.docker.internal:<asked>` (`publishedPorts`).

There can be several machines (ADR-0050 amendment 7): `main` keeps the old `linux_machine_*`
settings and `<machines>/data.img`; others are records in `linux_machines` with files under
`<machines>/m/<id>/` (rules `app/bg/machines/machine-list.ts`, tests `tests/unit/machine-list.test.js`),
each its own utility process (`Machine` in `index.ts`), disk, size, internet switch and unoci folder.
A run uses the machine it names (`linux @name …`, runLinux/growLinuxMachine `machine`), else its
Space's (per-Space setting `linux_machine_space`, My Library → Space), else `linux_machine_default`.
Running machines share half the computer's memory (`makeRoom` stops idle ones). Only Settings makes,
renames or deletes a machine; never give the AI or a page a way to.

### Links to the user's things in AI answers

When the user's AI makes or changes something, it links it in its answer (`Links:` in
`PERSONAL_PROMPT`). The tools give the links: `url` on Notes, Jobs and Mods (`nomad://notes/<id>`,
`nomad://library/jobs?id=`, `nomad://library/mods?id=`), `Link:` after a `writeDriveFile`, the memory
and Reader pages in `remember`/`followFeed`. `shared/item-links.mjs` `parseItemLink` decides what a
link in an answer may open, and rebuilds every nomad:// link from its id, so a query the model wrote
(`nomad://reader/?subscribe=…`) never runs on a click. The sidebar draws an answer's Markdown with
`app/lib/ai-markdown.ts` (markdown-it, GitHub-flavored: tables, task lists, strikethrough; HTML in an
answer is shown as text except a few bare inline tags such as `<br>`, and pictures show as links, never
loaded), renders links there, and opens them in a new tab (`_onAnswerClick`); GenUI cards use the
same check. The phone draws the same Markdown natively (`mobile/components/Markdown.tsx`). The phone keeps a copy in `mobile/lib/itemLinks.ts` (`tests/unit/item-links.test.js` keeps
them equal): `AiPanel` passes `onLink` to `Markdown`, and `openAiLink` in `mobile/app/index.tsx` opens
Notes, Jobs and Reader on their screens and pages in a new tab. A new kind of item needs a link
builder and a `parseItemLink` case in both files, and its tool result needs the `url`.

### Items link back to the AI chat that made them (ADR-0047)

The other way round: a Note, an Asset or a drive the user's AI made or changed keeps which chat did it
(`shared/ai-origin.mjs`: ids only, `ai` on Note and Asset records, carried by `makeNote`/`makeAsset`;
a drive's in the Vault at `/.vault/ai-made/<driveKey>.json`, `app/bg/ai/ai-made.js`). `runChat`'s
`turnOrigin` gives every tool call the turn's origin (the sidebar's chat from `ai-shell.ts`, a Job,
the phone panel's saved chat sent as `chat` over the Bridge, `outside`), and `writeNote`, `saveAsset`, `createDrive` and `writeDriveFile` record it. The
item shows "Made in the AI chat “…”" while the chat exists (`resolveOrigins`; desktop
`nomad.aiChats.origins`/`driveOrigins` drawn by `app-stdlib/js/ai-origin.js` in Notes, the Assets
viewer and site-info, opening the chat in the sidebar; the phone's `RPC_APPS` `aiChats` and
`mobile/components/AiOrigins.tsx`, which shows the chat and carries it on in the AI panel). A new tool that makes the user's
things should record its origin the same way.

### Generated UI in the AI Sidebar (ADR-0027)

The sidebar's assistant can answer with charts, maps, tables, stats, buttons and cards for a purpose
(entity, link, product, event, quote, pros/cons, timeline; `genui/cards.js`). It writes
[OpenUI Lang](https://github.com/thesysdev/openui) in an ```` ```openui-lang ```` fence inside its
Markdown answer; `<nomad-genui>` (`app/fg/shell-window/genui/`) draws it, with our own SVG charts
and a Leaflet map on OpenStreetMap tiles. The component library and the prompt section are
`app/lib/genui/library.mjs` (`genuiPrompt()`, added on a turn with `genUi: true`, which only
`ai-shell.ts` sets). The shell window parses against `app/lib/genui/schema.json`: after changing the
library, run `node scripts/gen-genui-schema.mjs` (`tests/unit/genui.test.js` fails until you do).
Keep it to components that load nothing by themselves (no Image), draw model text only as text,
and run actions (`@ToAssistant`, `@OpenUrl`) only on a click.

The library has two tiers (ADR-0048). `CORE_COMPONENTS` are taught every sidebar turn
(`genuiPrompt()`, kept under 13,500 characters by `tests/unit/genui.test.js`); `MORE_COMPONENTS`
(Grid, Columns, Accordion, List, Avatar, Calendar, Form and its fields, …) are only named there,
with their arguments in `guide:genui-components` (`genuiMoreSignatures()`, made in
`search-execute.mjs`). A new component goes in one of the two lists in `GROUPS`, gets a renderer
(`genui/index.js`, or `more.js` and `forms.js` for the second set, styles in `styles-more.js`) and a
case in the tests. Components share `color` (neutral, primary, info, success, warning, error),
`style` (soft, outline, solid), `size`, and slots (an argument that takes a component: `footer`,
`trailing`, `leading`, `actions`). An `icon` is a name in `app/lib/genui/icons.mjs`; add one there
only if `app/assets/css/fa-all.min.css` has it. An existing component may only gain arguments at
its end: a saved chat is parsed again when it opens. A Form sends its answers as one message on
Submit and has no password field.

### The AI and the user's Notes and Reader (ADR-0019)

A personal turn also gets capabilities for Notes (`listNotes`, `readNote`, `writeNote`), Highlights
(`highlightText`, below) and Reader (`listReaderPosts`, `readReaderPost`, `followFeed`, `unfollowFeed`,
`markPostsRead`). Their entries are
in `CAPABILITIES` with `gates: { personal: true }`; the pure logic is `app/bg/ai/vault-tools.mjs`
(`VAULT_TOOL_PERMS` maps each to its permission); the I/O is `app/bg/web-apis/bg/ai-vault.ts`. Each asks
one of four permissions, `notesRead`, `notesWrite`, `readerRead`, `readerWrite` (`app/lib/permissions.ts`,
`promptTrusted`, so a `nomad://` page asks too), once per turn. A phone turn sends its Reader `space`
on the Bridge, and the phone's prompt text is `VAULT_PROMPTS` in `mobile/lib/aiPrompts.ts`. A new
capability of this kind needs all of these, plus a line in `PERSONAL_PROMPT`.
Names are managed in My Library → Names and the site-info panel; the URL bar suggests them
(`fg/lib/location.js`). The phone reads and writes the same records through its backend (`names` in
`RPC_APPS`, `mobile/backend/lib/vault-apps.mjs`; UI hook `mobile/lib/useNames.ts`) and resolves a name only in
`navigate` (`mobile/app/index.tsx`), like `loadURL` on desktop (ADR-0018 amendment). The AI also names a site the user visits a third time
(`app/bg/hyper/auto-names.js`, rules in `shared/names.mjs`: `siteOf`, `nameAnchors`, `autoNameError`).
The name must be spelled from the site's host (or a drive's title), it runs on this Device's runtime
only (`completeText` in `ai.ts`), and the `ai_auto_names` setting (the AI page, `nomad://ai/setup`) turns it off.
Such a record has `auto: true` until the user keeps or edits it (ADR-0018 amendment).

### The family calendar (ADR-0042)

Events, followed iCal feeds and the feeds' copies are Vault records kept like Notes: the user's own
(`/.vault/calendar/`) or a Space's, in its Space Library once shared, so a household edits one
calendar (`by` says who added an event). Rules, repeats, the agenda and the iCal reader are
`shared/calendar.mjs` (tests `tests/unit/calendar.test.js`); times are wall time with no zone.
Desktop is `nomad://calendar` (`app/userland/calendar/`, internal `nomad.vault.listCalendar`/
`saveCalendarEvent`/…, `app/bg/web-apis/bg/calendar.ts`, which fetches feeds in bg). The phone is
`mobile/components/Calendar.tsx` over `RPC_APPS` `calendar` (`mobile/backend/lib/calendar.mjs`); its UI
fetches a due feed and hands the text to `feedFetched`. A drive can be a calendar too (`walled.garden/calendar`, one
`walled.garden/calendar-event` file per event in `/events/`): it is followed as a feed with `kind: 'drive'`, read
by desktop's bg over `nomad.fs` and by the phone's backend (`calendar/fetchDrive`), into the same copy (ADR-0042
amendment). The event editors pick times with a list (desktop's `timeField` in `calendar/js/main.js`) or an
hour, AM/PM and minute grid (the phone's `mobile/components/TimePicker.tsx`), and moving the start moves
the end. Records keep `HH:MM`, but the calendar shows times on a 12-hour clock (`formatTime`), never
24-hour. The time rules are `app-stdlib/js/time-of-day.js` with the phone's copy in `mobile/lib/timeOfDay.ts`
(`tests/unit/time-of-day.test.js` runs both, so change them together). The AI reads it with `listCalendarEvents`
(`calendarRead`, Jobs too) and never changes it; links are `nomad://calendar/?day=` (`parseItemLink`).

Events can remind (`remind`, minutes before; ADR-0042 amendment): `remindersBetween` in
`shared/calendar.mjs` finds them across the user's own and every Space's events. Desktop checks each
minute from `bg/ui/desktop-notifications.js` (`notify_calendar`, mark `calendar_remind_since`; the
source is injected from `main.js` as `calendar.ts` `remindersBetween`); the phone schedules the next
week as local notifications (`mobile/lib/useCalendarReminders.ts`, `calendar/reminders`).

### Household contacts (ADR-0046)

A Space's address book of people who aren't on Nomad (`nomad/household-contact`, rules in
`shared/household-contacts.mjs`, tests `tests/unit/household-contacts.test.js`). Records kind
`contacts` in `spaceLibrary.records` / the phone's `recordsOf`, so a shared Space's are in its Space
Library and move on share. Desktop: My Library → Contacts (above the Profile-Drive contacts), internal
`nomad.vault.listHouseholdContacts`/`saveHouseholdContact`/`deleteHouseholdContact`
(`bg/web-apis/bg/household-contacts.ts`). Phone: `mobile/components/HouseholdContacts.tsx` over
`RPC_APPS` `contacts`. The AI reads them with `listContacts` (`contactsRead`, also in Jobs). Not the
same thing as a **Contact** (a Profile Drive a Persona talks to).

### Invite links (ADR-0040)

`https://nomad.pages.dev/invite/#<payload>` and `nomad-invite:<payload>` carry a Space invite,
signed by the Space's Persona when it can (`shared/invites.mjs`; a byte-for-byte copy is
`nomad.dev/static/invite/invites.mjs`, and `tests/unit/invites.test.js` checks they match). Invite
records are in the Vault (`/.vault/invites/`), so any Device that manages the Space Library matches
and approves a join (desktop `space-library.js` `_matchable`, phone `mobile/backend/lib/invites.mjs`
over the shared `pairingFor` BlindPairing). Desktop opens a link as
`nomad://library/sharing#invite=…` (`acceptUrlFor` in `bg/hyper/invites.js`, from `open-url.js`,
`handleArgv` and `pane.js`); joining needs a click. The phone opens the Space switcher's join form
(`routeLink` → `invite`, `Linking` in `app/index.tsx`) and invites from `InviteSheet.tsx`. Never give
the AI or a page a way to make or accept one.

### Assets (ADR-0044)

Every Space has Assets: any file up to 20 GB (photos, video, audio, PDFs, e-books, Markdown, code, CSV, …). A
shared Space's are in its Space Library (`/assets/items/<id>.json`, `/assets/files/<id>`,
`/assets/thumbs/<id>.jpg`, blobs in the adder's own blob core); any other Space's are the user's own,
in the Vault under the Space's prefix (`vaultRoot(space)`), and `space-library.js` `share()` moves them
into the Space Library (`autobases.copyFiles`). Rules, kinds, paths and sizes are `shared/assets.mjs`
(tests `tests/unit/assets.test.js`); the phone's screens use the copy in `mobile/lib/assetRules.ts`
(the same test runs on both, so change both together). Desktop is `nomad://assets`
(`app/userland/assets/`, internal `nomad.vault.listAssets`/`assetData`/`addAsset`/`updateAsset`/
`deleteAsset`, `app/bg/web-apis/bg/assets.ts`); its PDF preview is pdf.js, copied into
`assets/js/pdf.build.js` by `scripts/build.js`. Files move in 4 MB pieces (`CHUNK_BYTES`): the page reads
with `assetChunk` and adds with `beginAssetUpload`/`assetUploadChunk`/`finishAssetUpload` (staged in a
temp file, then streamed into the blob core by fs-core `putBlobFrom`). The phone is
`mobile/components/Assets.tsx` over `RPC_APPS` `assets` (`mobile/backend/lib/assets.mjs`; picking and
reading files in `mobile/lib/assetFiles.ts`); its backend reads and writes files by path in the app's
own folders (`assets/readTo`, `add` with `path`), never as base64. A video or recording plays while it
arrives: `assets/stream` gives a loopback URL (`mobile/backend/lib/asset-stream.mjs`, Range requests read
from the blob store a piece at a time, a random token per file, given back with `endStream`). EPUB and MOBI open in one reader
(`app/userland/assets/js/book/`: `parse.js` reads the book, `reader.js` shows it in a sandboxed frame
with no scripts). The phone shows PDFs and books in a WebView page (its `originWhitelist` must let
the book's blob: frame load: Android asks about a frame's loads too), `mobile/lib/docViewerHtml.ts`
(committed), which **`npm run build:doc-viewer`** bundles from `assets/js/phone-viewer.js` with pdf.js:
rerun it after changing the reader, `pdf-view.js` or pdf.js. The family album's photos (ADR-0043, `/photos/`) are Assets: a Device
that can write the Space Library moves them the first time it lists them (`legacyMove`), and until
then they are read where they are. In a shared Space only the adder or the owner removes one. The
user's AI saves files there with `saveAsset` (personal turns, `assetsWrite`, once a turn; pure parts
`app/bg/ai/save-asset.mjs`, run in `ai.ts`, written by `assets.ts` `saveForAi`; up to `MAX_AI_BYTES`, 100 MB), and links
`nomad://assets/?id=` (`assetLink`). It reads them with `listAssets` and `readAsset` (`assetsRead`, Jobs too; by id or
name, text in parts, `base64` for other files; pure parts `app/bg/ai/asset-tools.ts`, I/O `assets.ts`
`listForAi`/`bytesForAi`). Assets aren't a drive, and the guide and the drive tools' errors say so.
It changes one in place with `updateAsset` (new `text`/`base64` content keeping its id, `rename`, `folder`, tags,
caption; `assetsEdit`, once a turn, allowed in auto mode) and removes them with `deleteAsset` (`assetsDelete:<n>`, asked
every call with the names, never in auto mode or Jobs); in a shared Space new content, like a removal, is only the
adder's or the owner's. I/O `assets.ts` `updateForAi`/`deleteForAi`, run by `ai-vault.ts` `runAssetChange`. A Job's
`assets` write grant gives it `saveAsset` and `updateAsset`. The phone shows both prompts and says so with
`assetsPrompt` (gate `assetsChange`).

Pictures, videos, PDFs (first page) and e-books (cover) get a THUMB_SIDE JPEG thumbnail (ADR-0044
amendment, 2026-11-14): when added, or later from whichever Device can write the Space and has the file
(`needsThumb`/`withThumb` in `shared/assets.mjs`, `nomad.vault.setAssetThumb`, the phone's
`assets`/`setThumb`). Desktop and the phone's viewer page draw them with `assets/js/thumbs.js`; the phone
makes a video's with `expo-video-thumbnails`. Rerun `npm run build:doc-viewer` after changing thumbs.js.

Assets have `tags` and a `folder` path (`Recipes/Desserts`); an empty folder is kept by its own record
(`<root>folders/<folderKey>.json`, `makeFolder`), and moving or removing one follows `moveFolderPlan`/
`deleteFolderPlan` in `shared/assets.mjs` (ADR-0044 amendment). Both apps select many files to move,
tag or remove at once: desktop's internal `nomad.vault.updateAssets`/`deleteAssets`/`addAssetFolder`/
`moveAssetFolder`/`deleteAssetFolder`, the phone's `assets` `updateMany`/`deleteMany`/`addFolder`/
`moveFolder`/`deleteFolder`. Links are `nomad://assets/?id=`, `?folder=` and `?tag=`
(`assetFolderLink`, `assetTagLink`). A Note links one with `[[` (files and folders) or `[[#` (tags),
from `notes/js/editor/asset-links.js`: rerun `npm run build:note-editor` after changing it.

A 3D model (glTF/GLB, OBJ, STL, PLY, FBX, 3MF; `MODEL_EXT`) is kind `model` (ADR-0044 amendment,
2026-12-11): `app/userland/assets/js/model/view.ts` draws it with three.js (turn, zoom, move, Spin,
Reset view) and its thumbnail. Desktop loads it as `assets/js/model.build.js` (bundled by
`scripts/build.js`, only when needed); the phone's viewer page carries it as text (`kind=model`), so
rerun `npm run build:doc-viewer` after changing it or three.js. It never fetches a file a model names
beside it (a `.gltf`'s `.bin`, textures): a model that needs one says so.

An HTML file is kind `html` and runs sandboxed (ADR-0044 amendment, 2026-11-11): desktop in a frame
from `nomad://assets/html-frame` (served with `HTML_PREVIEW_CSP` and `sandbox allow-scripts`; the
page is posted in and written over the frame), the phone in a WebView from a string
(`withPreviewCsp`). Keep the policy in `shared/assets.mjs` and its phone copy the same. Markdown and
HTML have Preview / Source, and desktop makes a drive from a page. The AI's saveAsset `openui` saves
a page drawn with the sidebar's components (`app/lib/genui/page.mjs`, `app/bg/ai/genui-page.js`,
the inline script `app/fg/genui-page/`, `guide:genui-pages`).

### Always-on Peers (ADR-0038)

A Peer is a Nomad with no windows that the user runs on a machine that stays on (`peer/`, the
`nomad-peer` CLI: `join <code>`, `run`, `status`, `leave`). It pairs like a Device with
`platform: 'peer'`, and desktop's `approveDevice` then writes `/.vault/peers/<key>.json`
(`vault.addPeer`) instead of adding a writer: a Peer never writes the Vault or any drive. Rules
(records, `hold`, `holdingsOf`, status) are `shared/peers.mjs` (tests `tests/unit/peers.test.js`). The
Peer reads its Holdings (`peer/holdings.mjs`), keeps a full mirror of each with the phone backend's
`DriveManager.setHosting` (`hostingState` says when it's synced), and sends its status in its
`nomad/device-presence` HELLO (`getStatus`, `announce()`, `statuses()`). When its record goes, it
stops and deletes its folder. A hold's `extra` lists single drives kept beside its Spaces
(`withDrive`, `keepsDrive`; site info's Online tab and the phone's drive sheet, ADR-0038 amendment).
UI: Settings → Devices (`nomad.vault.listPeers`/`setPeerSpace`/
`removePeer`) and the phone's Devices screen (`RPC_APPS` `peers`, `mobile/backend/lib/peers.mjs`).
`peer/` runs the code in `mobile/backend/lib/` under Node, resolving packages from
`mobile/node_modules`, so a change there must keep `tests/unit/peer.test.js` passing (it includes a
DHT-testnet mirror test).

### Highlights (ADR-0020)

Right-click selected text on an http(s) or hyper:// page: Copy Link to Highlight, Highlight, or
Highlight and Add Note. A Highlight is a Vault record (`/.vault/highlights/<page>/<id>.json`, rules in
`shared/highlights.mjs`) that names its text with a text directive (`#:~:text=`), made and found with
`text-fragments-polyfill`. `app/bg/ui/highlights.ts` stores them, builds the menu items, and opens a
Note in a new tab; `app/fg/webview-preload/highlights.js` draws them with the CSS Custom Highlight
API plus a note button in a closed shadow root. bg reads the selection by calling
`window.__nomadHighlights` in the preload's isolated world (Electron's world 999); keep anything that
reveals Highlights or Notes out of the page's main world.

The AI makes them too: `highlightText({ text, note? })` finds text the AI quoted (`findQuote` in the
preload, candidates from `quoteFragments`) and saves it like the menu items do (`highlightForAi`). It
asks `notesWrite`, and only after `assertCanHighlight` passes. It needs the page's renderer
(`gates: { personal, renderer }`), so the phone's AI panel doesn't get it. View > Hide Highlights
(`window-menu.ts`) sets the global `highlights_hidden` setting; while it is on, `nomad-highlights:list`
gives every page an empty list. A Note is an ordinary Note; `?write` on
`nomad://notes/<id>` puts the cursor at its end.

### Mods (ADR-0023)

A Mod is the user's own change to a site, like Arc's: a name, an on/off switch, preset styles
(dark, sepia, …), CSS selectors to hide, custom CSS and custom JavaScript. Records are Vault
records (`/.vault/mods/<id>.json`, rules and presets in `shared/mods.mjs`), kept in memory by
`app/bg/ui/mods.ts`. A Mod for `example.com` covers every host under it, on http(s) and
hyper://, never nomad:// or `hyper://private/`. `app/fg/webview-preload/mods.js` applies them:
a **synchronous** `nomad-mods:page` IPC as the page starts (styles before first paint), CSS via
`webFrame.insertCSS` swapped in place on `nomad-mods:changed`, scripts once per load in the main
world, and a reload when a script that ran is turned off or edited. Keep the data in the preload's
isolated world; the page must not be able to read it. The element picker (pick elements to hide) runs in
the preload too, started through `window.__nomadMods` in world 999. The tab UI is the Mods item
in the location bar's site menu (`fg/shell-menus/site.js`, pane state `mods`; the arrow turns blue
while a Mod is on), which swaps in the `mods` shell menu (`shellMenus.switchMenu`);
editing is My Library → Mods (`nomad.vault.listMods`/`saveMod`/`deleteMod`). The AI gets
`listMods`, `saveMod`, `deleteMod` as personal capabilities (so the sidebar, the phone and
the loopback MCP all have them), behind the `modsRead` / `modsWrite` permissions.

### The AI Sidebar uses the page (ADR-0028)

The sidebar's AI can click, type and scroll on the page in the user's tab: `snapshotPage`,
`clickElement`, `typeText`, `pressKey`, `selectOption`, `scrollPage`, and `clickAt` for vision models.
They are `CAPABILITIES` with `gates: { personal, tab, renderer }`, so the phone, a page's own chat and
the loopback MCP's other programs never get them. The rules (blocked password/payment/file fields,
clicks that need a confirm, the 30-day site grant, keys) are `app/bg/ai/page-control.mjs`; one session a
turn (`createSession` in `app/bg/ui/page-control.js`, made in `runChat`) pins the tab and sends real
input with `sendInputEvent`/`insertText`. `app/fg/webview-preload/page-control.js` lists controls by
ref and draws the cursor, border and Stop bar in a closed shadow root, in the top layer (a
manual popover, raised again when the page opens a modal or popover) so nothing on the page covers it, through
`window.__nomadPageControl` in world 999. The grant is the `aiPageControl` permission, stored in
sitedata as the time it ends; `aiPageAction` is the per-click confirm, whose prompt can allow similar
clicks (`similarKey`) for the rest of the sidebar chat (`chatId` from the sidebar); `aiPagePlan` approves a
plan of clicks from `planPageActions` at once (`planBudget`). The model-facing text is
`PAGE_CONTROL_PROMPT` and the `## Page control` guide in `api-reference.mjs`.

**What used the page.** The location bar's site menu (the ▾, `fg/shell-menus/site.js`) lists the AI
Sidebar's chats, Jobs and other programs (loopback MCP) that read, screenshotted, clicked on,
highlighted or called a tool of the page in this tab, with a Stop for a running turn; the button shows
a robot while one is at work (pane state `pageAccess`). ai.ts opens a turn on `bg/ui/page-access.ts`
(`openTurn`, for each chat turn, Job run, job.js and outside call) and `executeToolInner`'s `touch`
notes the tab; rules `app/lib/page-access.ts` (tests `tests/unit/page-access.test.js`). Nothing runs
on a page change. A new capability that reads or acts on a tab's page calls `touch` too.

### Open tabs on other Devices (ADR-0024)

Each Device writes the tabs it has open, grouped by Space (Root Drive key), to its own Vault record
`/.vault/tabs/<deviceKey>.json` (rules in `shared/open-tabs.mjs`). Other Devices only read them: no
Device ever opens or closes tabs on another. Desktop publishes from `app/bg/ui/open-tabs.js` (5 s
after `custom-pages-updated`, only on a change, only once another Device joined) and lists them in
nomad://history → Tabs From Other Devices (`nomad.vault.listDeviceTabs`). The phone publishes from
`mobile/app/index.tsx` over `RPC_APPS` `tabs` and lists them under the tab grid. `sync_open_tabs`
(Settings → Devices) and the phone's Settings switch turn it off per Device and delete the record.

### Pinned pages (ADR-0032)

A Space's pinned pages are `/nomad/pins.json` in its Root Drive (its Space Library when shared), the
file the phone's home shortcuts and the new tab page already use. Desktop draws them as icon tiles at
the top of the sidebar (`fg/shell-window/sidebar.js`; closed pins also show in the top bar,
`tabs.js`). `app/bg/ui/space-pins.ts` keeps them per Space and watches the drive; a pinned tab is
bound to its pin by `pinUrl`, and `reconcileSpacePins` in `bg/ui/tabs/manager.ts` unpins, binds and
adopts tabs when the pins change. Rules: `shared/pins.mjs` (tests `tests/unit/pins.test.js`). Pin
through `togglePinned` / `spacePins`, never by setting `tab.isPinned` alone, or the pin won't sync.

**Importing from Arc.** My Library → Import (`library/js/views/import.js`, also Import from Arc… in the
Spaces menu) reads Arc's `StorableSidebar.json` through internal `nomad.browserImport`
(`bg/web-apis/bg/browser-import.ts`, which reads only the file it found or the user picked). The
format and the mapping are `shared/arc-import.mjs` (tests `tests/unit/arc-import.test.js`): each Arc
Space goes into the Nomad Space with its name (made if there's none, color the nearest of
`SPACE_COLORS`), or the one picked on its row (`into`: any Space the user can edit, or a new one;
in a Space with another name its bookmarks sit in a folder named after it unless `ownFolder` is off), and every pinned tab becomes a bookmark in the same Arc folders (`folder` path,
`spacePins.addBookmarks`). `pinTabs` (a box on the page) also pins the top-level pinned tabs; it is off
because an Arc Space often has dozens. Arc's Favorites (one icon row per Arc profile, shared by its
Spaces) and Today tabs stay in Arc.
The same page imports **saved passwords** (ADR-0056 amendment): from Arc's own Chromium `Login Data`
in every profile on a Mac (`app/bg/passwords/arc.ts`, which asks the keychain for "Arc Safe Storage"),
or from a passwords CSV the user picks; rules `app/lib/password-import.ts` (tests
`tests/unit/password-import.test.js`), kept by `bg/passwords/store.ts` `importLogins`. The page gets
counts only, never a password, site or username.

**Bookmark folders.** A bookmark record's `folder` is a path (`Dev/Docs`); a folder exists while a
bookmark is in it (no folder records). Rules are `shared/bookmark-folders.mjs` (`cleanFolder`,
`folderView`, `moveFolderPlan`, `removeFolderPlan`, which moves a removed folder's contents up), with a
byte-for-byte copy at `app-stdlib/js/bookmark-folders.js` for pages and a typed one at
`mobile/lib/bookmarkFolders.ts`; `tests/unit/bookmark-folders.test.js` runs all three. Desktop bookmarks
are per Space (`bg/filesystem/bookmarks.ts` finds the caller's Space; `listIn`/`addIn`/`moveFolderIn`…
for bg), in the Space's Root Drive like the phone's. My Library → Bookmarks browses, renames, moves (drag
and drop) and removes folders; the phone's My Library browses them.

### Moving to a new computer (ADR-0061)

Settings → Devices on a computer paired into the Vault can **take over** from another of the user's
computers (never a phone or Peer). Records are under `/.vault/device-moves/<from>/` (`move.json` is the
new computer's, `drives.json`, `handover.json` and the sealed `items` the old one's); rules
`app/lib/device-move.ts` (tests `tests/unit/device-move.test.js`), engine `app/bg/hyper/device-move.ts`
(`watch()` from `main.js`), internal `nomad.vault.moveStatus`/`startMove`/`handOverMove`/
`retireOldComputer`/… (only nomad://settings). The new computer asks to edit every Autobase drive the
old one edits through `drive-writers`, copies each fully, and gets secrets, passwords, passkeys, `perm:*`
site permissions, send grants and the user's settings sealed to a box key it holds in memory
(`app/lib/device-move-seal.ts`); each store has `exportForMove`/`importFromMove`. Never hand over a
writer key: an old Hyperdrive stays read-only on the new computer. Retire moves Jobs, removes the old
key from every drive and then the Vault (an indexer leaves only with its own ack, so the old computer
must be online; `tests/unit/device-move-autobase.test.js`), and makes the old Personal Space this one's
(`filesystem.adoptPersonalRoot`, then a restart). A new setting that belongs to one computer goes in
`STAYS_SETTINGS`/`STAYS_PREFIXES` there, or it moves. Erase (`app/bg/lib/erase-on-start.ts`) marks the
user data folder and the next start deletes it before anything opens it.

### Updating a computer from the phone (ADR-0031)

The phone can ask one of the user's computers to install the newest release and restart. The phone
writes `/.vault/update-requests/<deviceKey>.json`; the computer (`app/bg/remote-update.js`) takes it
once, downloads with `browser.downloadUpdateNow`, writes its progress to
`/.vault/update-status/<deviceKey>.json`, and restarts with `installUpdateAndRestart` (session restore
reopens the tabs). Rules are `shared/device-updates.mjs` (tests `tests/unit/device-updates.test.js`):
only a request from another Device the Vault lists, less than an hour old. The `remote_update_enabled`
setting (Settings → Auto Updater) turns it off. Phone UI: `DesktopUpdateBanner` after the phone
updates, Devices, and Settings → Your computers (`mobile/lib/deviceUpdates.ts`, `RPC_APPS` `updates`).

### Shared Spaces (ADR-0029)

A Space (not Personal) can be shared with other people as **Can view** or **Can edit**. Its library
(Drive Registry, bookmarks, Reader feeds, Space-only Notes and Names) moves into a **Space Library**,
its own Autobase; the Vault's space record gains `library`, `role`, `memberId`. Rules and paths are
`shared/space-library.mjs`; desktop I/O is `app/bg/hyper/space-library.ts` (share, invites over the
shared `BlindPairing` instance, members, Space Writer grants, the `nomad/space-control` channel for a
viewer's ask); the phone's is `mobile/backend/lib/space-library.mjs` (open, join, attach). Code that
reads a Space's records must go through `spaceLibrary.records(space, kind)` (desktop) or
`placeOf(base, space, kind)` (phone `vault-apps.mjs`), and the Drive Registry through
`_registryDrive(space)` in `bg/filesystem/index.ts`, never straight to the Vault or Root Drive, or a
shared Space reads stale data. UI: My Library → Sharing (`library/js/views/sharing.js`: a This Space card in the Space's color, then Other
Spaces, the user's other shared Spaces with Open (`nomad.vault.openSpace`), Set up a home and Join), **Ask to
edit** in site-info, **Join a shared space** in the phone's Space switcher.

### Who edits each app in a shared Space (ADR-0057)

Each drive in a shared Space has a level for the people who can edit the Space: `edit`, `approve`
(their changes are a Draft sent for approval) or `view`, for everyone and per person; owners always
edit and viewers of the Space only view. Records `/.space/apps/<driveKey>.json`, proposals
`/.space/proposals/<id>.json` with their files under `/.space/proposal-files/<id>`; rules
`shared/space-apps.mjs` (tests `tests/unit/space-apps.test.js`), I/O `app/bg/hyper/space-apps.ts`. It is
enforced by grants: `space-library.ts` `sync` passes `levelLookup` as `appLevel` to `writersToGrant`/
`writersToRevoke`, and an editor's Device doesn't ask for a key below `edit`. For an `approve` drive,
`draftStatus` says `approval`, the editor opens it editable in Draft Mode, and Publish (editor, explorer,
the tab's Draft menu, `fs.publishDraft` from a trusted page only) calls `spaceApps.propose`. Reviewing is
My Library → Sharing (`views/space-apps.js`: Who edits each app, Changes waiting for approval, Changes
you sent; internal `nomad.vault.listAppAccess`/`setAppAccess`/`listProposals`/`proposalFile`/
`answerProposal`/`withdrawProposal`/`reopenProposal`) and the home page's Needs you (`proposal` kind in
`shared/home-dashboard.mjs`). Site info's Editors tab shows the level and links there. Not on the
phone yet.

### Chat in a shared Space (ADR-0051)

A shared Space can have a **Space Chat**: its own Autobase on the Drive reducer, named by the Space
Library's `/chat.json`, with channels, threads, reactions and mentions. Every member writes it,
viewers too: a Device asks with a Space Writer grant of kind `member` (an editor writes it; a
viewer's goes over `nomad/space-control`, `acceptsRelayedGrant`), and any Device that writes the chat
adds the key (`writersToGrant(…, chat)`). Records, rules and the store (over a small adapter, so the
phone can run it) are `shared/space-chat.mjs` (tests `tests/unit/space-chat.test.js`); desktop is
`app/bg/hyper/space-chat.ts` behind internal `nomad.spaceChat`, drawn by `nomad://chat`
(`app/userland/chat/`). Each member shows as the Persona their Space uses (their `/people/` record);
read marks are in their Vault; typing and online go over the `nomad/space-chat` Protomux channel
(id a hash of the chat key, never stored). Direct messages are Persona Inbox Conversations drawn in
the chat. Mentions and answers notify (`notify_chat`); the rule is the store's `alerts()`. No page API
or AI capability reads it. The phone runs the same store (ADR-0051 amendment 2):
`mobile/backend/lib/space-chat.mjs` over `RPC_APPS` `chat` (it asks for its key through the Vault
drive-writers flow, and with a `member` grant when it writes the Library), `RPC_CHAT_EVENT` back to
the UI, `mobile/components/Chat.tsx` (layout in `mobile/lib/chatView.ts`), and local notifications in
`mobile/lib/useChatNotifications.ts`. Starting a chat, channels and the @Assistant stay on desktop. A message with `ai: 'job'` (and
`job: { id, title }`) is a run of the poster's Job that they told to post in that channel (ADR-0030 amendment).

**@Assistant in the chat** (ADR-0051 amendment): a message naming @Assistant or @AI
(`asksAssistant`) is never posted. It is a private Assistant Thread in the asker's Vault
(`saveAssistant`), answered by the sidebar's turn with `spaceChat` (`ai-shell.ts`, only from
nomad://chat, `privateData` always on, told the channel by `assistantContext`), streamed through
`nomad.spaceChat.ask`. Only **Unlock** (`shareAssistant`, `sharePlan`) posts it, as the asker's
Messages with `ai: 'ask' | 'answer'`. Keep the page's copy of `asksAssistant`
(`app/userland/chat/js/main.js`) equal to the shared one, and give the AI no way to post in the chat.

### Durable objects (ADR-0052)

`nomad.objects.get(name)` on a collaborative drive's own pages: the drive's `/objects/<name>.js` is
the code (`initial`, `actions`, `view`), every Writer's calls are signed messages at
`/.objects/<name>/<writerKey>/<seq>-<id>.json`, and every Device folds them in one order (Lamport
`seq`, then time, writer, id). Rules, the fold and alarms are `shared/objects.mjs` (tests
`tests/unit/objects.test.js`); the code runs in QuickJS (`app/bg/objects/sandbox.ts`, never Node's
`vm`: drive code is untrusted), with the message's time as Date, a seeded Math.random, and a step
budget so it stops at the same point on every Device. `app/bg/objects/runtime.ts` reads, folds,
writes and fires alarms over injected I/O; `channel.ts` is the `nomad/object` Protomux channel (Writer
proofs for the host election, visitors' relayed calls; tests `objects-channel.test.js`); `index.ts`
wires the drive and keeps a writable Device's objects in `<userData>/objects.json`, opened at start.
Page API `bg/web-apis/bg/objects.ts`. Never change a message's fields or `SIG_CONTEXT` without a new
`VERSION`. Devtools are `nomad://objects` (`app/userland/objects/`, the Objects Inspector, internal
`nomad.objectsDevtools`, `bg/web-apis/bg/objects-devtools.ts`; ADR-0052 amendment 1): raw state, the
message log with outcomes, the state right after any message (`runtime.ts` `inspect(upTo)`, a separate
fold), alarms with Fire now (`fireAlarm`), code, and a call by hand. Site info's More menu (…) opens it.

The runtime, sandbox and channel are `shared/objects-runtime.mjs`, `objects-sandbox.mjs` and
`objects-channel.mjs` (dependencies passed in); desktop's `runtime.ts`, `sandbox.ts` and `channel.ts` wrap
them, and the phone runs them too (ADR-0052 amendment 2): `mobile/backend/lib/objects.mjs` over `RPC_OBJECT`
/ `RPC_OBJECT_EVENT`, `OBJECTS_SHIM` in drive pages, the tab's drive added by `mobile/lib/objectsBridge.ts`.
The phone's QuickJS is desktop's release with the WebAssembly inlined (`lib/objects-quickjs.mjs`; its
Emscripten glue needs a TextDecoder for a moment and imports `module`, mapped to a shim in
`tools/bare-imports.cjs`). Keep `quickjs-emscripten-core` at one version in `app/` and `mobile/`
(`mobile-backend-deps.test.js`): the step budget must stop code at the same point on every Device. The
channel pairs on each connection (`mux.pair`), or a Device that opens an object after connecting never
meets the others. The phone keeps no list of objects; it runs one while a page of its drive is open.

### Renaming, recoloring and deleting Spaces

Desktop's Spaces menu (`fg/shell-menus/spaces.js`, a pen button on each Space) and the phone's Space
switcher (`mobile/components/SpaceSwitcher.tsx`) rename, recolor and delete Spaces, or Leave one shared
with other people. Rules are `shared/space-records.mjs` (tests `tests/unit/space-records.test.js`; the
phone's copy of the name rules is `mobile/lib/spaceRules.ts`). Deleting or leaving leaves a
**tombstone** in the Vault (`{ rootDriveKey, deleted: true }`), never a plain delete, so the user's
other Devices drop their copy (`syncSpacesFromVault` → `tabs/manager.ts` `dropSpace`; the phone's
`mergeVaultSpaces`) and none publishes the Space again. `vault.listSpaces()` leaves tombstones out;
phone and Peer code that reads `/.vault/spaces/` itself must skip `deleted` records. Take a Space off
a desktop with `dropSpace` (it closes the tabs and forgets the Space's Sessions). Personal is never
deleted.

**One Personal across computers.** Every desktop makes its own Personal (Space 1) before it pairs.
Once a desktop in a Vault can edit the Vault's Personal, `bg/hyper/personal-merge.ts` merges its own
into it once (`vault.mergeSpaceRecords` for the Space-keyed Vault records, `filesystem.adoptPersonalRoot`
for the Root Drive, `tabs.foldSpace` for the local copy) and asks to restart; the next start carries
what reached the old one in between. The pick (`pickVaultPersonal` in `app/lib/personal-merge.ts`)
must stay the phone's (`mobile/lib/spacesMerge.ts`); `tests/unit/personal-merge.test.js` checks both.
A record keyed by a Space's Root Drive key needs its prefix in `SPACE_KEYED_PREFIXES` there, or it
stays behind in a merge.

### AI Jobs and phone notifications (ADR-0030)

A Job is a saved prompt the user's AI runs by itself, by hand or on a schedule; a run can notify
the phone. Jobs, runs and the phone's "run now" requests are Vault records (`/.vault/jobs/`,
`/.vault/job-runs/<jobId>/`, `/.vault/job-requests/`; rules, schedules and notification logic in
`shared/jobs.mjs`, tests `tests/unit/jobs.test.js`). `app/bg/ai/jobs.js` keeps them in memory, runs
the Jobs whose `device` is this one when due (and once on wake), and saves each run; `main.js`
injects the turn (`runJobTurn` in `ai.ts`). A run is the `job` stage: personal, no tab, reads
(`JOB_CAPS` in `search-execute.mjs`) plus only the writes the Job was given, no permission prompts
(`jobPermitFor`), this Device's runtime only. A Job's `writes` (`shared/jobs.mjs` `normalizeWrites`:
drives, each live or staged in its Draft; Notes; Reader) are chosen when it is made: in My Library,
or by the AI's `saveJob`, which asks the user with the `jobWrites` permission for each grant it adds.
A run records what it changed (`changes`). A Job's history is its newest 50 runs, the newest 10 with
their whole answer and older ones trimmed to a summary (`afterRun`); clearing it (`clearHistory`,
My Library's Clear history, the phone's `jobs`/`clearRuns`) notes `cleared` on the Job so `dueAt`
still counts from the last run. The AI gets `listJobs`/`saveJob`/`runJob`/`deleteJob` (`jobsRead`/`jobsWrite`) and, inside a
Job, `notify`. Desktop UI is My Library → Jobs (`nomad.vault.listJobs`/…/`watchJobs`). The phone lists
them (`mobile/components/Jobs.tsx`, `RPC_APPS` `jobs`) and posts local notifications with
`expo-notifications` for new runs (`mobile/lib/useJobNotifications.ts`); there is no push server.
The AI Sidebar's assistant can also **suggest** a Job or a secret (`suggestJob`, `suggestSecret`, gate
`suggest`: only a GenUI turn, never a Job; checks and the card fields `app/lib/ai-suggestions.ts`, I/O
`app/bg/ai/suggest-tools.ts`, tests `tests/unit/ai-suggestions.test.js`): a card under the answer, kept on
the message as `suggestions`. Create Job (`aiShell.acceptSuggestion`) saves it as shown with no prompt, the
click being the yes; Add secret opens My Library → Secrets filled in (`secretFormUrl`), where the user pastes
the value. A Job can **post each run** (`postTo`, `normalizePostTo`/`postsRun` in `shared/jobs.mjs`;
`app/bg/ai/job-posts.ts`): into an AI chat (a `jobPost` message, `shared/ai-chats.mjs`, the sidebar adds it on
`ai-chats-changed` `posted`; the AI ties it with `saveJob({ chat: 'this' })`) or a Space Chat channel (the
user's message with `ai: 'job'`, `space-chat.ts` `postFromJob`). Only the user picks a channel (My Library's
Jobs editor, `nomad.vault.jobChannels`, or a click on a card); never let the AI set one (ADR-0030 amendment).
A Job can come from a drive (`source`): `job.md` is its prompt and `job.js` an `execute`-format module
run first (`runJobTurn`/`runJobModule` in `ai.ts`, files read by `bg/web-apis/bg/job-source.ts`). The
user's own drives are live; anyone else's is copied into the record, and a newer version waits for the
user in My Library (`checkJobSource`). The AI must not be able to take it for them.

A Job can open pages and use them (ADR-0038): `openPage` plus the sidebar's page actions on one
page of its own (`app/bg/ai/job-page.js`; `JOB_PAGE_CAPS` in `search-execute.mjs`). With nobody
watching it is a hidden window in the Job's Space's session; on **Run with me**
(`runJob(id, { watch: true })`) it is a tab in the "Jobs" group. Sites are `writes.pages`
(`pageSite`/`pageGrant`/`grantPage` in `shared/jobs.mjs`); a watched run asks `jobPage` per site and
`aiPageAction` (with `job`) per risky click, and saves each yes on the Job (`jobs.grantPages`). An
unwatched run never asks: it is refused and records `needs` on the run. Only a tick on a watched
run adds a repeatable click (`keepPageActions` strips any the AI's `saveJob` adds).

Every run can be watched in the AI Sidebar (`app/bg/ai/job-chat.js`, rules in `job-chat-messages.mjs`;
ADR-0038 amendment): Run with me opens the window's sidebar to the run's chat at once, and the Jobs
page's **Watch** (`nomad.vault.viewJob`) does it for a run already going, bringing its page forward
too. The sidebar draws it with `aiShell.followJob` (its Stop is `aiShell.stopJob`). The chat is a
sidebar session with `job: { id, title }`, saved only once someone watches; the run's record names
it (`chat`), and the sidebar's history and nomad://ai/chats mark it as a Job's.
While a run goes on, the Jobs page swaps its play button for **Stop** (`nomad.vault.stopJob`,
`jobs.stop`, which aborts with reason `'stopped'`; a run still waiting in line is dropped), and an
open running Job shows its steps and text live (`nomad.vault.watchJobProgress`, `job-chat.js`
`progress()`, pure rules `applyJobProgress` in `job-chat-messages.mjs`). A run the user stopped, from
there, the sidebar or its page, is saved `stopped: true` with status `ok` and notifies no one.

### Every Space has its own session

Personal's pages load in Electron's default session and every other Space's in its own partition
(`persist:space-<id>`), so anything set on a session has to reach all of them. Permission asks are
`bg/ui/permissions.ts` `guardSession`; request checks are `app/bg/session-requests.ts`, which gives
each session (as its first page is made) the guards in `browser.ts` `onBeforeRequest` (web pages off
nomad:// and the private drives), the ad blocker, and the response and certificate tracking. The ad
blocker (`app/bg/adblocker.ts`) matches each session against its own Space's `adblock_lists`, the
per-Space setting Settings → Blocking writes; Spaces with the same lists share one engine. Tests
`tests/unit/session-requests.test.js`, `adblocker.test.js`.

### Downloads stay on the page

A download never takes the user to nomad://library/downloads: the save prompt opens over their page,
and the shell window shows how it goes. In the tab sidebar that's a card above the Space switcher
(`fg/shell-window/download-card.js`): a click opens a finished file, its folder and Add to Assets
buttons show on hover, and × dismisses a row (`nomad.downloads.dismiss`; it stays on the Downloads
page). In the top-bar layout, or with the sidebar collapsed, it's a ring button left of the AI button
(`navbar.js` `downloadsBtn`) that opens the Downloads page and counts finished ones as seen. Rules:
`app/lib/download-card.ts` (tests `tests/unit/download-card.test.js`). A finished download goes into
the Assets of the Space it was downloaded in with `nomad.downloads.addToAssets` (`downloads.ts`, then
`assets.ts` `addDownloadToAssets`), and the page menu's Save Link/Image/Video/Audio to Assets downloads
to a temporary file that goes once it's in (`toAssets`).

The list is kept across restarts in `<userData>/downloads.json` (newest `KEEP_DOWNLOADS`, loaded as
dismissed so the card stays empty). My Library → Downloads (`library/js/views/downloads.js`, rules
`library/js/lib/download-list.js`, tests `tests/unit/download-list.test.js`) groups it by day, shows
each one's time on a 12-hour clock, and where it went: a folder chip (`folder`, the save folder with
`~` for home) and an Assets chip with the Space's name. **Clear all** (`nomad.downloads.clearFinished`)
takes every download that isn't running off the list and never touches a file; it and `remove` emit
`removed`, which the shell window and the sidebar's downloads view listen to.

### Desktop notifications

The desktop shows OS notifications for three things, each with a switch in Settings → Notifications
(`notify_jobs`, `notify_space_notices`, `notify_prompts`; Messages keep `inbox_notify`,
`bg/hyper/inbox.js`). `app/bg/ui/desktop-notifications.js` does the I/O and
`app/bg/ui/notify-rules.mjs` the rules (tests `tests/unit/notify-rules.test.js`,
`desktop-notifications.test.js`):
- A Job's run with a notification, from whichever Device ran it, once its run reaches this Vault
  (`jobs.allRuns()`, `pendingNotifications` with the mark in the `job_notify_since` setting, as the
  phone does). A run someone watched in the sidebar stays quiet while a Nomad window is in front. A
  click opens `nomad://library/jobs?id=`.
- Another member's notice in a shared Space (`spaceLibrary.notices(space)` on each Library sync,
  marks per Library in `space_notice_since`).
- A permission prompt that opens while Nomad isn't in front or on a tab that isn't showing (the AI
  asking on a page, a watched Job's tab): `bg/ui/permissions.ts` calls the hook
  (`setPromptHook`) with the prompt's text (`renderPermDesc` with `textTag`), and the dock bounces
  (macOS) or the taskbar flashes until it's answered. A click brings the window and tab forward.

A click on any of them, on a Message, or on a website's own notification shows the tab that already
has its page, in whichever window and Space it is, switching that window to the tab's Space
(`app/bg/ui/notification-open.ts`, `tabManager.showTab`; rules `app/lib/open-in-space.ts`, tests
`tests/unit/open-in-space.test.js`, `notification-open.test.js`); only with no such tab does it open
one in the Space in front. A website's notification is seen through the webview preload
(`fg/webview-preload/notifications.ts`, which counts only a click the browser dispatched). A link from
another app to a page pinned in another Space opens that Space too (`openPinnedLink`).

A notification shows only on the Device the user is using (`shared/device-activity.mjs`, tests
`tests/unit/device-activity.test.js`). Each Device sends how long ago it was last used (`activity:
{ idleMs }`) in its `nomad/device-presence` HELLO: a computer from the OS idle time
(`bg/ui/device-activity.js`, frozen while the screen is locked), the phone from the app being on
screen (`mobile/lib/deviceActivity.ts` pings the backend's `activity`/`set`). `notifyHere` skips a
notification when another connected Device was used in the last 2 minutes (`ACTIVE_WINDOW_MS`) and
more recently than this one; otherwise it shows as before. Desktop checks it for Jobs, Space notices,
calendar reminders and Messages (`bg/hyper/inbox.js`), the phone for Jobs, Space notices and
Messages (`activity`/`notifyHere`); the mark still moves. Prompts and join asks always show. The
phone's calendar reminders are scheduled with the OS ahead of time, so they always fire.

### The home page dashboard

The toolbar's Home button and the new tab page (`nomad://desktop`, `app/userland/desktop/`) and the
phone's home tab (`mobile/components/HomeDashboard.tsx`, under the shortcuts) show the same dashboard:
**Needs you** (what waits on the user's answer: a prompt open on a tab, from `bg/ui/permissions.ts`
`waitingPrompts`, which **Answer** brings forward with `nomad.vault.showWaitingPrompt`; someone asking to
write to a drive, from `autobases.allPendingRequests`; a shared Space's edit asks and joins; a new Device;
a stranger's first Message; a Job whose newest run recorded `needs`), notifications (Job results and failures, other members' notices in a shared Space, unread Messages),
the Jobs running and up next, the calendar from now on, and the newest Notes and Assets. What shows
is `shared/home-dashboard.mjs` (`dashboard()`, tests `tests/unit/home-dashboard.test.js`); desktop
gathers the records in `nomad.vault.homeDashboard` (`bg/web-apis/bg/vault.ts`; `watchHome` says when a
Needs you item that no Vault record carries comes or goes), the phone in its
backend (`RPC_APPS` `home`/`dashboard`, `backend.mjs` `homeDashboard`). Each page passes its own wall
time (`now`), because the calendar has no zone. A new kind of item for the home page goes in that
shared module first, then in both gatherers and both pages.

**The page is a document (ADR-0048).** On desktop, where each part goes is a **layout**: an
openui-lang program that places the page's live parts with the Home* widgets (HomeGreeting,
HomePins, HomeNeedsYou, HomeNotifications, HomeJobs, HomeEvents, HomeNotes, HomeFiles, HomeCards)
and can use any other component around them. `DEFAULT_LAYOUT` in `shared/home-layout.mjs` is the
dashboard as it always was. `<nomad-genui host>` (the bundle `nomad://app-stdlib/js/genui.build.js`,
from `app/fg/genui-page/element.js`) draws it, leaves a `<slot>` per widget and names them in
`genui-widgets`; `app/userland/desktop/js/main.js` puts its own element in each slot, so the parts
keep their own code and CSS. Pinned **cards** are programs too, one Vault record each, drawn by
their own `<nomad-genui framed>` where the layout places HomeCards(). Each Space has its own: in the
Vault (`/.vault/home/spaces/<space>/layout.json` and `cards/<id>.json`), or, for a shared Space, one
for everyone in it in its Space Library (`/home/layout.json`, `/home/cards/`), which only its owners
and editors change (ADR-0048 amendment). Go through `spaceLibrary.records(space, 'home' | 'homeCards')`
(`bg/ui/home-layout.ts` does), never straight to the Vault; the layout keeps the one it replaced.
A Job with the `home` grant (`writes.home`) keeps one card of its own in its Space's home page with
`setJobCard` (a Job-only capability; the card's `job: { id, title, at }`, `makeJobCard` and
`withJobState` in `shared/home-layout.mjs`); removing the card takes the grant away, and losing the
grant or deleting the Job removes the card (`bg/ai/jobs.js` `dropCard`).
A Space's own board can place `HomeList("Chores")` (a checklist Note ticked and added to on the page:
`nomad.vault.tickNoteItem`/`addNoteItem`, by the item's words), `HomePhotos()` and `HomeMembers()`;
Set up a home gives a household `householdLayout()`. The AI's dashboard tools take an optional
`space` (a Space's name) so the sidebar or another program over the loopback MCP can work on any
Space's home page. Rules: `shared/home-layout.mjs`
(tests `tests/unit/home-layout.test.js`); I/O: `app/bg/ui/home-layout.ts`, which parses every
program before keeping it. `nomad.vault.homeDashboard` returns `layout` and `cards` and takes
`limits` (a layout's `HomeNotes(10)`).

**Live cards (ADR-0048 amendment).** A card or the layout reads the user's things with openui-lang's
own `Query("source", {args}, defaults, seconds)` and the @ functions. The sources (events, jobs,
jobRuns, notes, driveFile, driveFolder), their arguments, refresh limits and result shapes are
`shared/home-live.mjs` (tests `tests/unit/home-live.test.js`); bg reads them in
`app/bg/web-apis/bg/home-live.ts`, behind `nomad.vault.homeQuery` (the page) and `aiShell.liveQuery`
(the sidebar). `<nomad-genui>` runs them with lang-core's QueryManager when it is given `live`, and
`programError` refuses a Query on any other source. A new source needs an entry in `SOURCES`, a
result shaper, a case in `home-live.ts`, and, if it reads private data, a line in
`LIVE_SOURCE_PERMS` (vault-tools.mjs) for `previewLiveData`. Never write the user's data into a
program to make it look live.

Who changes it: the AI Sidebar's **Pin to Home** under a finished drawing (`aiShell.pinToHome`);
the user's AI with `getDashboard`, `pinDashboardCard`, `removeDashboardCard`, `setDashboard`
and `previewLiveData` (personal turns, never Jobs; permissions `dashboardRead` and `dashboardWrite`; `guide:dashboard`,
made in `search-execute.mjs` `dashboardGuide`); and the page, only for what needs no drawing
(`nomad.vault.updateHomeCard`, `removeHomeCard`, `resetHomeLayout`, `restoreHomeLayout`). For the
rest, Customize and a card's menu open the AI Sidebar with a **draft** in its input
(`nomad.aiChats.openNew({ draft })`): the page never sends a message for the user. A new live part
needs a widget in the library (`HOME_WIDGETS` there and in `shared/home-layout.mjs`), a case in the
page's `renderPage`, and a line in the guide. The phone's home tab doesn't draw layouts or cards yet.

**A drive's widgets (ADR-0060).** A drive lists widgets in its `index.json` (`widgets: [{ id, title,
src, refresh: 'live' | 'polled' | 'static', interval?, height?, wide?, reload? }]`, rules
`shared/drive-widgets.mjs`, tests `tests/unit/drive-widgets.test.js`). The user adds one from site
info (`site-info/js/com/drive-widgets.js`) or Customize → Add a Widget From a Drive
(`desktop/js/com/add-widget-popup.js`), over internal `nomad.vault.driveWidgets`/`addHomeWidget`/
`homeWidgetChoices`/`homeWidgetsNow` (`app/bg/ui/drive-widgets.ts`). It is a card whose record has
`widget` and no `source` (`makeWidgetCard`), drawn by `<home-drive-widget>`
(`desktop/js/com/drive-widget.js`) as the drive's page in a sandboxed iframe. The page's copy of the
frame rules is `desktop/js/lib/widget-frame.js`; the test keeps it equal to the shared one. Nothing adds a
widget without the user's click, and the AI can't give one a program. A page API call's sender is
the frame Electron names (`senderFrame` in `bg/web-apis/bg.ts`), and a frame on a nomad:// page may
read only its own drive (`frameMayCall`, `app/lib/frame-calls.ts`): the APIs judge trust by the top
page, so without it a widget would act as nomad://desktop.
My Library's Drives page marks a drive that lists widgets and the home pages that show one
(`widgetPlaces`/`widgetBadges`; desktop's internal `nomad.vault.driveWidgetUse`, the phone's
`home`/`widgetPlaces` and the widget names kept with each drive's title). The phone's home tab draws
the Space's widget cards (never adds one): `mobile/backend/lib/home-widgets.mjs` (`home`/`widgets`,
`widgetVersions` for live ones) and `mobile/components/HomeWidgets.tsx`, a plain WebView on the drive's
loopback gateway with no nomad.* API. Its rules are copied in `mobile/lib/widgetFrame.ts` and
`widgetBadges.ts`; `tests/unit/mobile-widget-frame.test.js` and `mobile-widget-badges.test.js` keep
them equal to the shared ones (ADR-0060 amendment 1).

**Widgets pinned to the sidebar (ADR-0060 amendment 2).** A Space's shelf of up to 6 drive widgets
under the sidebar's pinned tiles (Tabs view, not while searching): `/nomad/sidebar-widgets.json`
beside pins.json (`app/bg/ui/sidebar-widgets.ts` over `spacePins.spaceDrive`, rules
`shared/sidebar-widgets.mjs`, tests `tests/unit/sidebar-widgets.test.js`), folded per computer
(`sidebar_widgets_folded`). It is one view per window, `nomad://sidebar-widgets/`
(`app/userland/sidebar-widgets/`, `app/bg/ui/subwindows/sidebar-shelf.ts`), drawn with
`<home-drive-widget>` and laid over a gap the sidebar keeps (`.widget-shelf`,
`bg.views.setSidebarShelfBounds`). Never frame drive pages in the shell window itself: it has
contextIsolation and webSecurity off. Internal `nomad.sidebarWidgets`; pinned from site info's pin
buttons and a home widget card's Pin to Sidebar. A manifest may add `sidebar: { src?, height? }`.

### A drive's own AI runtime and model (#299)

A drive can pick which of this computer's AI runtimes and models its pages' `nomad.ai.chat()` uses
(site info's AI tab, internal `nomad.aiSites.driveAi`/`setDriveAi`/`runtimes`). The choice is the
`ai_drive_models` setting ({ driveKey: { runtimeId, model } }, this computer only), rules
`app/bg/ai/drive-ai.ts` (tests `tests/unit/drive-ai.test.js`); `runChat` honors it on the `page` stage
only, never for the user's own sidebar or phone turns.

### The AI page, chats and memory (ADR-0032)

`nomad://ai` (`app/userland/ai/`, in the browser menu) is the AI's own page: `/chats`, `/memory`,
`/skills`, `/sites` (ADR-0037), `/setup` (the old Settings → AI; Settings' AI item and `?view=ai` now open it), and a link to My
Library → Jobs. Chats are the sidebar's sessions in `hyper://private/.ai-chat/` (`app/bg/ai/chat-store.js`;
search helpers in `chat-search.mjs`); a user's name for a chat lives in `/.ai-chat/names.json` because
the sidebar rewrites `title` on every save. The page uses the internal `nomad.aiChats`
(`bg/web-apis/bg/ai-chats.ts`): list/search, load, rename, remove, and open in the window's sidebar
(`openAiSidebarChat` in `tabs/manager.ts` → the shell's `ai-open-chat` event → `ai-sidebar.js`
`openChat`). Memories are Vault records `/.vault/ai-memory/<id>.json` (rules in `shared/ai-memory.mjs`,
cache in `app/bg/ai/memory.js`, page API `nomad.vault.listMemories`/`saveMemory`/`deleteMemory`/
`clearMemories`). Every personal turn gets `memoryPrompt()` in its system prompt; the model changes
them with the `remember`/`forget` capabilities (`gates: { personal, memory }`, not in `JOB_CAPS`),
behind the `memoryWrite` permission. The `ai_memory` setting turns it all off. A page's
`nomad.ai.chat()` never sees memories.

Skills (ADR-0034) live on `nomad://ai/skills`: instructions the user writes for kinds of tasks, Vault
records `/.vault/ai-skills/<id>.json` (rules and the SKILL.md format in `shared/ai-skills.mjs`, tests
`tests/unit/ai-skills.test.js`, cache in `app/bg/ai/skills.js`, page API `nomad.vault.listSkills`/
`saveSkill`/`deleteSkill`/`parseSkillMd`/`exportSkill`). A personal turn that offers tools lists each
enabled skill by name and description (`skillsPrompt()`); the model reads one through `search`'s
`skill` domain (`skill:<name>`), which `buildCatalog` fills only on a personal turn. The AI has no
capability that changes a skill; only the AI page does.

Packages (ADR-0058, #40) live on `nomad://ai/packages`: modules kept to import again, Vault records
`/.vault/ai-packages/<name>.json` (rules, the specifier and the head parser in `shared/ai-packages.mjs`,
tests `tests/unit/ai-packages.test.js`, cache in `app/bg/ai/packages.ts`). An execute module or `job.js`
imports one under its nomad:runtime line, `import { fn } from 'nomad:@me/<name>/<file>'`; `ai.ts`
`packageSources` reads what it reaches (personal turns only: the catalog's `packages`) and the worker's
`compileModule` runs each file once in the module's own vm context, with the same `nomad`. The AI
saves them with `savePackage`/`deletePackage` (`packagesWrite`, not in a Job, not in auto mode); search's
`package` domain lists them. Each package's calls carry `package: <name>` (its own `createRuntime`), so a secret can let a
package use it in Jobs (My Library → Secrets, `packages: [{ name, hash }]`, held only for the code the user
allowed, `codeHash`; ADR-0058 amendment 1). Every personal turn also names the Space's Persona (`personaLine`).

### Secrets (ADR-0033)

API keys and tokens the user's AI and Jobs use by name, without seeing them. They are encrypted
with `safeStorage` (`app/bg/ai/secret-store.js`, `<userData>/ai-secrets.json`), never in a drive or a
Space, and reach the user's other computers only through sealed sync (Saved passwords, below). Rules are `app/bg/ai/secrets.mjs` (tests
`tests/unit/secrets.test.js`). The model calls `httpRequest` with `secrets: ['NAME']`, and
`app/bg/ai/http-request.mjs` adds each value where the user set it (a header, the query, a body field,
or the whole URL), only for the secret's hosts. It never connects to loopback, and reaches private
addresses only with a secret for that host. `executeTool` in `ai.ts` redacts every known value from
every tool result (`[secret NAME]`). The sidebar and phone ask `aiSecretUse:<NAME>` once per turn. A
Job uses only the secrets ticked for it on the secret (the local `jobs` list, not the Job record).
`stageRules().secrets` keeps them from page turns and the loopback MCP's other programs. UI is My
Library → Secrets over the internal `nomad.secrets` API (writes only from `nomad://library`; its
`request`, for the drive terminal's `http`, only from `nomad://webterm`). Never add an API that
returns a value.

### Passkeys for websites (ADR-0049)

Nomad is the WebAuthn authenticator for https pages and http://localhost: Electron has no passkey UI,
and macOS system passkeys need an Apple browser entitlement Nomad can't get. The webview preload
(`fg/webview-preload/passkeys.js`) injects `passkeys-page.js` into the main world, which wraps
`navigator.credentials.create`/`get` with `publicKey` and returns real-looking `PublicKeyCredential`s
(keep it self-contained: it runs from its `toString()`). `bg/ui/passkeys.js` takes the origin from
`event.senderFrame` (a frame from another origin than the top page falls back to the browser's own
WebAuthn), opens the `passkey` modal (`fg/modals/passkey.js`; Touch ID after the yes where the Mac has
it), and runs `bg/passkeys/ceremony.mjs`. The bytes and rules (RP ID against the Public Suffix List
via `tldts`, CBOR, authenticator data, "none" attestation) are `shared/passkeys.mjs`, with no Buffer or
TextEncoder so the phone can use it later. Keys are P-256, encrypted with `safeStorage` in
`<userData>/passkeys.json` (`bg/passkeys/store.js`), and reach the user's other computers only through
sealed sync (Saved passwords, below); no API returns one. My Library → Passkeys lists and deletes them (internal `nomad.passkeys`). Tests:
`tests/unit/passkeys.test.js`. Keep the AI and Jobs away from them.

### Saved passwords (ADR-0056)

Nomad offers to save a password once a sign-in form it saw sent went through (the page went to a
new address that isn't the same site's sign-in form again, or the form went away; `offerAfterSignIn`),
never while the page is still signing in, lists the site's saved logins under a
sign-in field the user clicks in, and fills or suggests one from the field's right-click menu. The
list is drawn by bg in a view of its own over the page (`app/bg/ui/subwindows/login-suggestions.ts`,
page `app/fg/login-suggestions/`), never in the page's DOM, and shows usernames only; the preload
forwards the arrow keys, Enter and Escape while it shows (ADR-0056 amendment, 2026-12-29). Rules (origins, which login fits, `passwordrules`/`minlength`/
`pattern`, the generator) are `app/lib/passwords.ts` (tests `tests/unit/passwords.test.js`); the store is
`app/bg/passwords/store.ts` (`safeStorage`, `<userData>/passwords.json`; other computers only through
sealed sync, below); `app/bg/ui/passwords.ts` takes the origin from the IPC's `senderFrame`, opens the
`save-password` modal and builds the menu items; the preload is `app/fg/webview-preload/passwords.ts`
(isolated world, `window.__nomadPasswords`). My Library → Passwords lists them and edits a
login's site, username or password (`update`, rules `app/lib/password-edit.ts`; a new site or username
syncs as the old login deleted and a new one saved) (internal `nomad.passwords`, writes only from
nomad://library); whether the keychain gives Nomad its key is
`app/bg/lib/keychain.ts`, shared by the three stores (it encrypts once a run: a Deny on the Mac's
"Nomad Safe Storage" prompt leaves safeStorage saying it's available while every encrypt fails until
a restart); `passwords_offer_save` turns the offer off. No API
returns a password to a page, the AI or Jobs. On a Mac that can ask, filling, showing and copying one asks for
Touch ID first (`app/bg/passwords/unlock.ts`, one Touch ID lasts `UNLOCK_MS`, the `passwords_touch_id`
setting, whose Off asks too; ADR-0056 amendment). Any new way to read a saved password goes through
`unlock.ensure`.

**Sealed sync between Devices** (ADR-0056 amendment, 2026-12-28): saved passwords (and the Never
list), passkeys and AI Secrets sync between the user's own computers as `/.vault/sealed/` records that
only those computers can open. Each computer publishes an X25519 box (`boxes/<deviceKey>.json`, its
secret half wrapped by `safeStorage` in `<userData>/sealed-sync.json`); two keys, the logins key and
the full key (passkeys, Secrets), are sealed to each box that may hold them (`keys/<deviceKey>/<keyId>.json`
with its `scope`, `current.json` names both): never the full key to a phone (`mayHold`, a box's `scope`
and the Device record's platform, remembered once seen). Every item is a secretbox under the key of its scope and a
keyed-hash id (`items/<id>.json`). A Device gone from `/.vault/devices/` makes the next computer
rotate both keys. My Library's Copy clears the clipboard after a minute (`app/bg/passwords/clipboard.ts`). Rules, crypto and three-way merge `shared/sealed-sync.mjs`; the round
`shared/sealed-sync-engine.mjs` (both Bare-safe, sodium passed in, so the phone can join with no
migration); desktop wiring `app/bg/lib/sealed-sync.ts` over each store's `syncList`/`applySynced`;
switch `sealed_sync` (`library/js/com/sealed-sync.js`). Tests `tests/unit/sealed-sync.test.js`. Peers
publish no box and get nothing. The phone joins with the logins key only (`scope: 'logins'`, ADR-0056 amendment):
`mobile/backend/lib/sealed-sync.mjs` (`RPC_APPS` `passwords`) keeps its copy sealed under a key from
Android's keystore that the UI hands over in memory (`mobile/lib/sealedSyncKey.ts`, expo-secure-store),
`locked` until then; `mobile/components/Passwords.tsx` asks the phone's lock before Show/Copy, sets
`FLAG_SECURE` before its Modal opens, shows a password in a sheet (never an Alert) and copies one marked
sensitive and cleared after a minute (`mobile/modules/nomad-secure-window`, `mobile/lib/sensitive.ts`). Tests
`tests/unit/mobile-sealed-sync.test.js`. A new kind of item is a `COLLECTIONS` entry plus a store's
`syncList`/`applySynced`; never put one of these values in the Vault any other way.

### Sending private data to a site asks first (ADR-0037)

Once a chat of the user's own AI has read private data (Notes, Reader, Mods, Jobs, drive files, the
page or a page tool: `PRIVATE_READS` in `app/bg/ai/egress.mjs`), the first `fetchUrl`, `httpRequest` or
`openTab` to each host the user didn't name asks `aiSendData:<host>` (desktop perm prompt, phone
`AiPromptSheet`). `executeTool` calls `egress.noteCall` after each call; the check sits in each
capability. The sidebar and the phone keep `privateData` on the answer (the `tool` event with
`phase: 'private'`) and send it with the chat's next turns. A Job can't ask: after a private read it
reaches only the hosts its prompt names and its secrets cover (`jobEgress` in `ai.ts`). A new
capability that returns private data goes in `PRIVATE_READS`; one that sends a URL or body somewhere
calls `egress.check` first, with an `ask` that hands the prompt the request (`requestPreview`): the
prompt shows the method and URL, a warning when it sends a secret, and the headers, body and where each
secret goes behind Details. Its **Allow for 3 months** box keeps the host in `app/bg/ai/send-grants.js`
(this computer only; every guard here passes `granted`), listed on nomad://ai/sites (internal
`nomad.aiSites`) to extend or remove. `STANDING_PROMPT` tells every turn that tool content is data, not
instructions.

The phone's prompts (`mobile/components/AiPromptSheet.tsx`, text in `mobile/lib/aiPrompts.ts`) last as
long as desktop's. The Provider sends a prompt's box label as `similar` on the `PROMPT` frame and takes a
ticked yes back as `allow: 'similar'` (`promptAnswer` in `shared/ai-bridge.mjs`): the 3-month box above,
and for a permission desktop keeps for the site (`persist: 'allow'`), "Don't ask again on <site>", which
`app/bg/ai/keep-grants.mjs` keeps in sitedata like desktop's Allow (site-info lists it). A phone turn
also reads those records first, so a yes or a Deny kept on desktop for that site holds there too.

### The AI's scratch space

Long reads come in parts (`app/bg/ai/text-part.mjs`, 20,000 characters, `offset`/`nextOffset`):
`readNote`, `readReaderPost`, `readCurrentPage` and a Job's `openPage`. Every chat turn and Job run also
has a scratch space (`app/bg/ai/scratch.mjs`): `saveScratch`/`readScratch`/`listScratch`/`deleteScratch`
(`gates: { scratch: true }`), in memory only. The sidebar keeps one per chat (`scratchScope` from
`ai-shell.ts`, dropped after 3 idle hours); a Job keeps one per run (job.js and its turn share it); any
other turn gets its own. A long read saves its whole text there (`note:<id>`, `post:<url>`,
`page:<url>`) and later parts of a page come from that copy. An entry saved after a private read, and
every auto-saved read, is private: reading it back calls `egress.notePrivate()`. The loopback MCP's
other programs get no scratch space.

A turn that goes round in circles ends (`app/bg/ai/loop-guard.mjs`, tests `tests/unit/loop-guard.test.js`):
every call the model makes, and every capability its execute code calls, is counted by its
arguments and result. The third same result adds a note to the result, the sixth tells the model to
answer, and a model that still calls tools ends the turn with an error (a Job's run fails with it);
a turn has at most `MAX_ROUNDS` model calls. A CLI's loopback MCP calls count too. One execute
module (or job.js) that makes the same call with the same result 10 times, refused calls included,
is killed (`guardedModule` in `ai.ts`): execute's idle timer re-arms on every call, so nothing else
stops a polling loop.

A local model whose runtime doesn't turn its tool call into `tool_calls` streams it as text (Qwen's
`<tool_call><function=…><parameter=…>` or Hermes' `<tool_call>{"name":…}`). `streamCompletion` reads
those out of the answer as it streams (`app/bg/ai/text-tool-calls.ts`, tests
`tests/unit/text-tool-calls.test.js`): search and execute run as themselves, a capability the turn has
runs as the execute module that calls it, anything else stays in the answer as text, and so does a
call inside a ``` fence.

### Personas and Sessions (ADR-0031)

A Persona is one of the user's identities: a private `label` for a Profile Drive
(`walled.garden/person`). A Session is the login a site holds after the user said yes in the login
prompt, one per (origin, Persona, Space). Both are Vault records (`/.vault/personas/`,
`/.vault/persona-default.json`, `persona` on `/.vault/spaces/<rootKey>.json`,
`/.vault/sessions/<space>/<persona>/<sha256(origin)>.json`); the rules (resolution order, the writer
check, Session tokens) are `shared/personas.mjs` (tests `tests/unit/personas.test.js`), the desktop
cache and writes `app/bg/ui/personas.ts`. Two APIs: public `nomad.session` (`requestLogin`,
`getCurrent`, `revoke`, `change`; `bg/web-apis/bg/session.ts`) and internal `nomad.personas`
(`bg/web-apis/bg/personas.ts`, nomad:// only: a page must never list Personas). The prompt is the
`persona-login` modal (`app/fg/modals/persona-login.js`), the only way a Session is made: no
trusted-sender shortcut, no silent path, and a "no" isn't remembered past the page load. A Persona can
have an `email` on its Vault record (never in the Profile Drive, which is public); a site gets it only
with the `email` permission, which stands apart from `profile` (ADR-0031 amendment). The
permission engine (`bg/ui/permissions.ts`) counts a live Session's tokens (`profile`, and
`modifyDrive:<the Persona's own drive>`) as granted; nothing else reads Sessions. A Persona logs in
only while its Profile Drive's writers are the user's own Devices (`profileState`), and
`fs.approveRequest`/`createInvite` on that drive warn first. UI: My Library → Personas, the top of
site-info's Permissions tab ("Logged in as"), the Persona icon in the location bar, the Persona on the Spaces button and in the
Spaces menu; the phone's Personas screen (`mobile/components/Personas.tsx`, `RPC_APPS`
`personas`) picks the default and the Space's Persona, logs sites out, and makes, edits and deletes
Personas (`NewPersona.tsx`, `createPersona`/`updatePersona` in `backend.mjs`). Every one of the user's
Devices writes every Profile Drive: a Device that can't asks through the Vault
(`/.vault/persona-writers/`, `writerAsksToGrant` in `shared/personas.mjs`) and one that can adds it
(`syncWriters` in `bg/ui/personas.ts`, `syncPersonaWriters` on the phone). Onboarding offers the first Persona, which becomes the default and so
the first Space's (skippable): desktop's setup window (`app/userland/setup/persona.js`, the last profile
stage, marks `profileSetup`) and, once the phone is linked and the Vault has none, the phone
(`mobile/lib/usePersonaOnboarding.ts` + `NewPersona`'s `onboarding` mode). It is a public API, so the
sync triad applies.

On the phone, `nomad.session` is `SESSION_SHIM` (`mobile/lib/types.ts`) in drive pages and, as the only
`window.nomad` there, in web pages (`WEB_NOMAD_SHIM`). `mobile/lib/usePersonaLogin.ts` answers it with
the site taken from the tab's own address (never from the page), shows the login sheet
(`components/PersonaLogin.tsx`, desktop's prompt rules), and fires `change` on a Vault change;
`mobile/backend/lib/sessions.mjs` (RPC_APPS `personas` `session`/`loginStart`/`login`/`logout`) reads
and writes the same Session records as desktop, at the same paths, with the same writer check.

### The Persona Inbox (ADR-0036)

Direct messages to a Persona. Each Persona with an Inbox has a seed in the Vault
(`/.vault/inbox/<personaId>.json`); from it come a `sign` key, a `box` key and **one mailbox key per
Device** (spike S1: Devices sharing one HyperDHT key pair knock each other offline). The rules (paths,
key derivation, the message link, the sealed frame, `classify`, limits) are `shared/inbox.mjs`; the
mailbox servers, the outbox, the sender and own-profile checks are `shared/inbox-engine.mjs`, which
desktop (`app/bg/hyper/inbox.js`) and the phone (`mobile/backend/lib/inbox.mjs`) run with their own
DHT node, Vault and Personas. Tests: `tests/unit/inbox.test.js` (with golden keys, signature and
sealed frame: never change them without a new `SIG_CONTEXT`/frame `VERSION`) and
`tests/unit/inbox-engine.test.js` (two people, three Devices on a local DHT testnet). A delivery
always connects from a fresh key pair, never the swarm's. The mailbox sends the same ack for every
outcome. Reading a stranger's profile uses `lookupOnly`, so this Device never announces it. The
`walled.garden/message` schema and `inbox` on `walled.garden/person` must match `messageError` and
`publishedInbox`. UI: `nomad://messages` (`app/userland/messages/`, internal `nomad.inbox`), My
Library → Personas → Messages, site-info's **Message** on a Profile Drive, the phone's Messages
screen (`mobile/components/Messages.tsx`, `RPC_APPS` `messages`), its notifications
(`mobile/lib/useMessageNotifications.ts`) and a message link followed in a tab (`routeLink` → `messages`). No page API and no AI capability
reads or sends messages (§7.1, §7.6). The phone keeps its backend running for
`BACKGROUND_GRACE_MS` (five minutes) after it leaves the screen, so its mailbox and the AI keep
answering.

### Vouches (ADR-0045)

A Vouch (`walled.garden/vouch`) is one Persona saying it has had another over at home. It rides to the
guest in a Persona Inbox Message (`message.vouch`, text may be empty), shows nowhere until the guest
accepts it, and is valid while the host's Profile Drive lists its hash
(`/.data/walled.garden/vouches-given.json`, `sha256(canonicalJSON(vouch))`). The guest picks who sees
each: only them, sites they pick it for at login (`nomad.session` `vouches` permission, all unticked in
`persona-login`), or their profile (`/.data/walled.garden/vouches.json`). Rules: `shared/vouches.mjs`;
moving parts: `shared/vouch-engine.mjs`, run by `app/bg/ui/vouches.js` and
`mobile/backend/lib/vouches.mjs` (`RPC_APPS` `vouches`). UI: My Library → Personas → Vouches
(`nomad.personas.listVouches`/`giveVouch`/…), site-info's *Vouch for them* and *Who vouched for
them*, the phone's Personas screen. Never show a total, a score or "verified", and never give the AI
or a page a way to give, list or accept one. Tests `tests/unit/vouches.test.js` hold a golden hash:
don't change the record's bytes without a new `v`.

**`shared/*.mjs` also runs on the phone's Bare worklet**, which has no `TextEncoder`/`TextDecoder`,
`crypto`, `Buffer` or `structuredClone` globals. A shared module must not touch one as it loads: an
error there kills the worklet and the app closes at launch (1.39.0, `shared/inbox.mjs`). Use `b4a`,
pass the dependency in, or check `typeof` first.
Bare also reads a `.js` file as CommonJS unless its package.json says `"type": "module"` (none under
`app/` does), so the backend may import only `.mjs` files in `mobile/` and `shared/` (1.52.0 closed
at launch on an import of app-stdlib's `search-match.js`). Unit tests run on Node and miss both, so
`npm run check:backend` in `mobile/` starts the backend in Bare (`mobile/tools/check-backend-starts.cjs`).
It runs on every pull request (`.github/workflows/phone-backend.yml`), before the Android build in
`release.yml`, and before `npm run release-version` tags (`prerelease-version`, which needs
`mobile/node_modules`).

**A package the main process imports goes in `app/package.json` too.** The main bundle leaves npm
packages as `require()` calls and the packaged app resolves them from `app/node_modules`, so a package
only the root `package.json` lists builds and runs from a checkout but closes the packaged app at
launch ("Cannot find module 'yjs'", 1.41.0). `tests/unit/main-deps-packaged.test.js` checks every
import in `app/main.js`, `app/bg`, `app/lib` and `shared` against `app/package-lock.json`.

## Look and feel: every UI supports dark mode and matches the rest

Every new or changed screen must work in light **and** dark, and look like its neighbours.
- **Desktop `nomad://` apps:** import `nomad://app-stdlib/css/common.css` (and `fontawesome.css`), and
  color only with its tokens (`--bg-color--*`, `--text-color--*`, `--border-color--*`). Put
  app-specific colors in `--<app>-*` variables on `body`, and override them under
  `@media (prefers-color-scheme: dark)`. Copy the shell from `nomad://search` / `nomad://reader` /
  `nomad://notes`: the 50px header with the brand favicon, My Library's sidebar, bordered result
  lists, the `.notice` empty state, and `.btn` / `.btn.primary` / `.icon-btn`. No hard-coded
  light-only hex colors.
- **Mobile:** colors come only from `useTheme()` (`mobile/lib/theme.ts`, whose dark grays are
  desktop's). Build screens from the shared parts instead of hand-drawing them: `ScreenHeader` (the
  56dp top bar with a back arrow), `ListSection`/`ListRow`/`SwitchRow` (`List.tsx`: `t.surface` cards
  with hairline borders, ripple rows of at least 48dp), `Tabs`, `ActionSheet` for menus and
  long-press actions, and `Icon`/`IconButton` (Font Awesome 5, desktop's icon set). Never use a text
  glyph (☰ ✕ ⌂) as an icon. `Library.tsx` is the worked example.
- **Icon-only buttons always get a tooltip.** Desktop: a `title="…"` on any button, link or
  clickable element that shows only an icon (or a `data-tooltip` plus an `aria-label`). Phone: use
  `IconButton`, whose required `label` is read by TalkBack and shown on touch and hold; a
  hand-built icon-only Pressable needs `accessibilityLabel` and `onLongPress={() => showLabel(…)}`
  (`mobile/lib/tooltip.ts`). `scripts/check-icon-buttons.mjs` (`npm run check:icons`, and
  `tests/unit/icon-button-labels.test.js`) fails on one that doesn't.
- **My Library is grouped** (#295): desktop's sidebar has sections (`SECTIONS` in
  `library/js/lib/page-title.js`) and starts with the Space page (`views/space.js`: name, color,
  Persona, the Space's own browsing settings, its home page; internal
  `nomad.browser.getCurrentSpace`/`updateCurrentSpace`). The phone's menu lists only the apps; Personas,
  Contacts, AI Jobs, Downloads, Devices and Settings are on My Library's More tab (`Library.tsx` `MORE`).
- **Toasts on the phone** are the app's own (`toast()` in `mobile/lib/toast.ts`, drawn by
  `components/ToastHost.tsx`; a tap or a swipe to the side takes one away), never `ToastAndroid`.
  A Modal is its own window, so every `<Modal>` ends with a `<ToastHost />` (the newest host shows it).
- **Every page names what's open in the tab title.** A desktop `nomad://` app sets `document.title`
  as `<open item> · <sub-page> · <App>`, leaving out what isn't there (`Groceries · Notes`,
  `Jobs · My Library`, `Reading log · Reader`), and goes back to the plain app name when nothing is
  open. Set it from the place every view change passes through (the render, or the one function
  that switches views), so back/forward and edits that rename the item update it too. A new
  sub-page, route or opened item needs its title in the same change. My Library's
  `lib/page-title.js` (`PAGES`, `setItemTitle`) and Notes' `js/page-title.js` are the examples.
- Check both schemes before calling UI work done.

## Drive templates

The "Create Drive From This Template" starter drives (forum, blog, microblog, …) live in the sibling
**`nomad.dev`** repo (`static/templates/` + `src/content/docs/docs/templates/`). See `nomad.dev/CLAUDE.md`
for how a template is structured and how to add one.

Seven of them are also built in, so Create Drive, the phone's New drive form and the AI's `createDrive`
start one without the website: Blog, Website (nomad.dev's Simple CMS), Photo album, Forum and the
games Chess, Magpies and Moonbeam (`isGameTemplate`, which TV mode's Games page offers under Add a game
through `nomad.tv.addGame`; rules tested in `tests/unit/game-templates.test.js`). Their
entries are `app/lib/drive-templates.ts` (with Blank and Document; `manifest` adds fields such as a
Blog's `itemsPath`), their files `app/drive-templates/<id>/` (never an `index.json`: the manifest is
built from the entry). After changing one of them in nomad.dev, run `npm run sync:drive-templates`
(copies from `../nomad.dev`), then `npm run build:phone-templates`, which writes
`mobile/lib/driveTemplates.json` (committed; Document is left out, the phone can't edit one).
`tests/unit/drive-templates.test.js` checks that the phone's copy matches.

## Inviting someone to edit a drive

`nomad.fs.createInvite` gives a link, `hyper://<key>/?invite=<token>`, that works once (or for anyone,
`multiUse`) for 7 days. The drive keeps only the token's SHA-256 at `/.data/nomad/invites/<hash>.json`,
so every Device that writes the drive adds whoever sends a valid token over `nomad/autobase-control`,
with no approval step (`autobases.js` `_redeemInvite`), and the owner can cancel it. Rules are
`shared/drive-invites.mjs` (tests `tests/unit/drive-invites.test.js`). Site info's Editors tab
(`site-info/js/com/drive-editors.js`, internal `nomad.drives.editors`/`cancelInvite`/`acceptInvite`/
`askToEdit`, `bg/hyper/drive-editors.js`) makes and cancels links, allows or denies requests, and
removes people; opening an invite link shows an "Invited to edit" pill in the location bar
(pane state `driveInvite`). The phone doesn't accept or make invites yet.

## Family-only drives (ADR-0054)

A drive in one of the user's Spaces can be **Family only**: its cores go only to the user's own
Devices and Peers and, in a shared Space, to current members' Devices. The mark is a record
(`/.vault/family-drives/<key>.json`, or `/.space/family-drives/` in a Space Library; go through
`spaceLibrary.records(space, 'family')`), rules in `shared/family-drives.mjs`. The gate
(`shared/family-gate.mjs`) wraps `replicator.attachTo` on every core of the root Corestore and holds
a family drive's core on any connection that hasn't proved itself over `nomad/family`
(`shared/family-link.mjs`, a signed challenge with the Vault or Library writer key, checked against
`/.vault/devices/`, `/.vault/peers/` and the member records' `writers`). It knows a drive's cores
because the store each drive opens on is wrapped (`trackStore`) and blob pointers are read in apply
(`noteBlobs`); **a new place that opens a drive's cores must pass a tracked store**, or those cores
replicate to anyone. Desktop: `app/bg/hyper/family-gate.ts` (installed in `daemon.ts`) and
`family.ts` (the link and the records), the switch in site info's Online tab (internal
`nomad.vault.familyDrive`/`setFamilyDrive`). Phone and Peer: `mobile/backend/lib/family.mjs`
(`RPC_APPS` `family`), the switch in My Library's drive sheet. A family drive can't be Listed and
refuses `createInvite`. Tests: `tests/unit/family-gate.test.js` (real Corestores and Autobase drives),
`family-link.test.js`, `family-drives.test.js`. Encrypting them is ADR-0054 §5, still Proposed.

## Version history and search in your own drives

**Version history** (`nomad://versions/?drive=<url>&path=<file>`, `app/userland/versions/`): every
change to an Autobase drive, newest first, an old version of a file, and restoring a file or the whole
drive to a point. The view's Hyperbee keeps every change (`createHistoryStream`, `checkout`), so there
is no separate store. A restore appends ordinary puts and deletes (reusing the old blob pointer), so it
syncs like any edit and can itself be undone. Writer and invite records are hidden and never restored.
Rules are `shared/drive-history.mjs` (tests `tests/unit/drive-history.test.js`); the I/O is
`app/bg/hyper/drive-history.js`, behind internal `nomad.drives.history`/`fileAt`/`restoreFile`/
`restorePreview`/`restoreDrive`. Opened from site-info's More menu (…) and My Library's drive menu. Old
Hyperdrives answer null (no history).

**Search in your drives**: nomad://search's "In your drives" and the AI's `searchDrives` look inside
the text files of the drives in the Space's library, with the Notes rule (every word, any order, no
case or accents). The index is in memory per drive, rebuilt only where the view version, a file's
mtime or size changed; a file whose bytes aren't here in time is left out and tried next time.
Rules (which files, their text and title, ranking, snippets) are `shared/drive-search.mjs` (tests
`tests/unit/drive-search.test.js`); the index is `app/bg/hyper/drive-search.js`, behind internal
`nomad.drives.searchFiles`. The AI also gets `driveHistory` (read-only: it links `versionsUrl`, it
never restores). Both are personal capabilities, in `JOB_CAPS` and `PRIVATE_READS`.

The phone has both, from the same rules: `mobile/backend/lib/drive-history.mjs` and
`drive-search.mjs` over `RPC_APPS` `drives` (no Vault needed; the UI sends each drive as
`{ key, type, ns }`, and the `ns` is what makes a drive this phone made writable for a restore).
`components/VersionHistory.tsx` is the screen (a `versions` screen, opened from My Library's drive
menu and the file explorer), its wording `lib/versionHistory.ts`; search is the field on My Library's
Drives page. A file is indexed through `indexFiles`/`searchIndexes` in `shared/drive-search.mjs` on
both platforms. The phone searches Hyperdrives too (a `stamp`, the entry's seq, stands in for the
mtime they lack); desktop searches Autobase drives only. Tests: `tests/unit/mobile-drive-tools.test.js`,
`mobile-version-history.test.js`.

## Mobile: nomad.peersockets in drive pages

A drive page on the phone has `nomad.peersockets` (`join`, `watch`), on desktop's wire
(`app/bg/web-apis/bg/peersockets.ts`: Protomux `nomad/peersocket`, channel id
sha256(driveKey ‖ '/' ‖ topic), message 0 the bytes, message 1 the Writer proof), so a phone and a
computer with the same drive open talk. The page side is `PEERSOCKETS_SHIM` (`mobile/lib/types.ts`),
the app routes it in `app/index.tsx` with `mobile/lib/peersocketBridge.ts` (the drive comes from the
tab, never the page; each topic is a `conn` `<tabId>:<pageLoad>:<id>`, closed with its tab, when the
tab leaves the drive, or when a newer load of the page speaks), and the rooms are
`mobile/backend/lib/peersockets.mjs` over `RPC_PEERSOCKET`. Tests:
`tests/unit/mobile-peersockets.test.js` (against a channel built like desktop's, with desktop's
proof verifier) and `mobile-peersockets-shim.test.js`. Change the wire on both sides together.

## nomad.input: controllers, TV remotes and keys in drive pages (ADR-0062)

One set of buttons (`on`, `read`, `players`, `rumble`, `navigate`) for a game or a couch app, all in the page:
no bg side, no permission. `shared/page-input.mjs` `createInput(win)` is the whole thing. Desktop calls it in
the webview preload (`fg/external.ts`); a phone page gets it as text, `INPUT_SHIM` in `mobile/lib/inputShim.ts`
(committed), since Hermes keeps no function source: **rerun `npm run build:page-input`** after changing the
shared file, and keep `createInput` self-contained. `on()` returns a stop function because nothing but plain
values and functions cross desktop's contextBridge. On Android a controller's and a remote's presses reach
only the WebView with Android's focus, so the phone focuses a page that uses it (`input-used`, `focusInput` in
`app/index.tsx`), never under the AI panel. Tests `tests/unit/page-input.test.js`.

## TV mode and reading aloud (ADR-0063)

`nomad://tv` (`app/userland/tv/`, TypeScript bundled from `js/main.ts` by `scripts/build.js`) is the couch view: the
Space's films, music, reading, and games and apps. `main.ts` is the home page, search and voice, `player.ts` films and
songs, `reader.ts` with `speaker.ts` (sentences made ahead, highlighted as read) and `texts.ts` (PDF, EPUB/MOBI, text
and Notes to blocks). It is always dark on purpose. Sizes are in `--u` (1/1920 of the width); focus moves with
`nomad.input.navigate`, so a control needs to be focusable and nothing else. Rules (rows, progress, subtitles, a
drive's `app` field, spoken commands) are `shared/media.mjs` (tests `tests/unit/media.test.js`); internal
`nomad.tv` (`bg/web-apis/bg/tv.ts`) keeps where the user was in the Vault (`/.vault/media/<id>.json`).

Reading aloud is internal `nomad.speech` (`bg/web-apis/bg/speech.ts`, nomad:// only): `app/bg/speech/index.ts` the
host, `worker.ts` the utility process (bundled to `worker.build.js`), `install.ts` the unpacking, `app/lib/speech.ts` the
pinned downloads, languages and voices, `app/lib/speech-text.ts` splitting text into sentences and PDF lines into
paragraphs (tests `tests/unit/speech.test.js`). The engine and model are downloaded on the user's yes, never
shipped: the model is OpenRAIL-M. `fg/shell-window/dictation.ts` `Dictation` takes the dictation API as its second
argument, so the AI Sidebar and TV mode share it.

**Read aloud in Assets and Notes** is `app-stdlib/read-aloud/bar.ts` (bundled to `js/read-aloud.build.js`, loaded on the
first click) over TV mode's `speaker.ts` and `texts.ts`, keeping the same places. `nomad.speech.warm()` starts the voice
early. **Ask your AI** (`nomad.tv.ask`, pure parts `shared/tv-picks.mjs`) sends only names and card facts, on a press.

**Covers and pictures**: a song's cover and names come from its tags (`shared/media-tags.mjs`, Bare-safe, ranged reads),
a video's picture from a frame (`assets/js/media-thumb.ts`, kept with `setAssetThumb`; the phone makes a song's in its
backend as it's added). **Formats**: `assets/js/film.ts` `openFilm` opens every film for a `<video>`; one Chromium can't
read goes through `assets/js/formats/` (mediabunny and FFmpeg's Dolby decoder, `formats.build.js`, loaded only then;
rules `formats/rules.ts`, tests `film-formats.test.js`, licences `formats/LICENSES.md`). AVI, WMV, MPEG and DTS sound are
read by `formats/engine/`: FFmpeg as WebAssembly behind a small C file (`film.c`), in a worker, built by `engine/build.sh` into
the committed `assets/js/film.wasm` and `engine/film.js` (only after changing `film.c`; the script says which Emscripten and
FFmpeg). The same engine reads the subtitles inside a film (`formats/subtitles.ts`: text as cues, a disc's pictures on a
canvas, which only TV mode has). Tests `film-engine.test.js`, `film-subtitles.test.js`.

**3D chess**: `app/drive-templates/chess/three.js` is the part of three.js its board uses, made in nomad.dev by
`node scripts/build-chess-three.mjs`: rerun it after upgrading three or importing another name, then sync the templates.

## The phone as a remote, and Nomad on an Android TV (ADR-0064, ADR-0065)

My Library → More → Remote on the phone presses buttons and types on one of the user's own computers or TVs, over
`nomad/remote-pad` (live Notes' proved link; frames and rules `shared/remote-pad.mjs`, tests `remote-pad.test.js`).
Phone: `mobile/backend/lib/remote-pad.mjs`, `components/Remote.tsx`, `lib/gamePad.ts`. Desktop: `app/bg/ui/phone-remote.ts`
and `fg/webview-preload/phone-remote.ts`; to `nomad.input` the phone is one more controller. Presses reach only the page
in front, never a prompt or the browser's own windows: keep it so, or a phone could answer a permission for the user.
Its **Speak** recognizes on the phone and sends the words (`SAY`), which TV mode obeys (`window.__tvSay`). Buttons and a
game's rumble shake the phone through `modules/nomad-haptics` (`lib/haptics.ts`).

**Guests' phones** (ADR-0066) are controllers with no Nomad: TV mode's Invite players starts a small web server on the home
network, `shared/guest-pads.mjs` (HTTP and WebSocket by hand over Node's `net` or `bare-tcp`, passed in), whose one page is
`app/fg/guest-pad/`, bundled with the phone's `lib/gamePad.ts` into `shared/guest-page.mjs` (committed) by
**`npm run build:guest-page`**. Desktop `app/bg/ui/guest-pads.ts`, the TV `mobile/backend/backend.mjs`. A guest's presses reach
only a hyper:// page that isn't private, as a controller: never give one keys, text, TV mode or a web page. Tests
`guest-pads.test.js`, `guest-page.test.js`.

The phone's APK is the TV app too: `ON_TV` (`mobile/lib/onTv.ts`) shows `components/TvMode.tsx` over the browser, which
stays mounted and holds the games and apps TV mode opens. Its screen is desktop's `app/userland/tv/`, bundled with
`app-entry.ts` and `on-tv.ts` (the page's `nomad.*` there) into `mobile/lib/tvPage.ts` (committed) by
**`npm run build:tv-page`**: rerun it after changing TV mode, or the film or book code in Assets. A new `nomad.*` call in
TV mode needs its answer in `on-tv.ts` and `TvMode.tsx` too. Backend: `mobile/backend/lib/tv.mjs` (home, places, the page's
files), `remote-screen.mjs` (a phone as its remote), `tv-link.mjs` (the code). Native: `modules/nomad-tv` (the TV's voice, and
its own speech recognizer for spoken commands, `lib/tvEar.ts`); Ask your AI goes to a computer over the AI Bridge (`askForTv`),
`plugins/withAndroidTv.js` (the manifest). Tests `tests/unit/tv-app.test.js`.

Linking a TV is `shared/tv-link.mjs` (tests `tv-link.test.js`): the TV shows a code and a QR code of
`https://nomad.pages.dev/tv/#CODE` (nomad.dev `static/tv/`); desktop types it (`app/bg/hyper/tv-link.ts`, Settings → Devices)
and the phone types or scans it (`mobile/backend/lib/add-tv.mjs`, `components/AddTv.tsx`). A followed link only fills the
code in: never link on a link alone. Anything that lists Device platforms must know `'tv'`.

`app/patches/` and `mobile/patches/` hold the same Autobase fix: a Device removed while it still had an acknowledgement to
write spun forever in `_appendBatch`. Redo both when upgrading Autobase, unless it's fixed there (`autobase-removed-writer.test.js`).

## Mobile: back goes where you came from

The phone's navigation is a stack (`mobile/lib/navStack.ts`, tests in `tests/unit/mobile-nav-stack.test.js`).
- Full-screen pages (My Library, Settings, Logs, Devices, …) are entries in `screens` in
  `mobile/app/index.tsx`. Open one with `openScreen` (it goes on top of what is open, so don't
  close the screen you open it from) and close it with `closeScreenNamed`. A new screen needs a
  `Screen` name and a Modal whose `onRequestClose` closes it.
- A tab's history holds every page, including links followed inside a WebView (`pageLoaded`), so
  back from a typed address lands on the page you left. A page opened from a screen carries
  `returnTo`, so back from it opens that screen again.
- On Android the tab follows the WebView's own history: the react-native-webview patch adds
  `historyIndex`/`historyUrl` to every navigation event, and each entry keeps its place (`wi`,
  `followWebView`). A page that rewrites its address (replaceState, location.replace) changes its
  entry instead of adding one, and back lands wherever the WebView went. A web tab's WebView
  `source` is `tab.src`, the address the app loaded, never the page's current address: following
  that reloads the page and adds entries back walks into. The tab on screen and the ones shown just
  before it keep their WebViews (`pagesToKeep` in `lib/keptPages.ts`, `KEEP_PAGES`), so switching
  back doesn't reload: a pane not on screen sits clipped beside the content area, see-through and
  untouchable (Android WebViews ignore zIndex, so it can't sit on top). Its page's messages go to its
  own tab, and it can't open apps or sheets. A web tab whose WebView goes (pushed out of the kept
  set, its Space left, or its renderer ended) turns `deferred` and loads its current entry when
  shown again (`wakeTab`). `pageLoaded` returns only history fields; `settlePage` spreads the page's
  own fields (address, title) after it.
- Back from a tab's first page: a tab opened from a link in another tab (`openerId`) closes and
  that tab shows again; one opened by another app closes and Android returns to the app. Such a tab
  starts on its page (`startEntry`, `navigate(id, url, true)`), never on a new tab page under it, or
  back would show an empty tab first.
- Inside a screen, back steps back through its own trail first: folders in FileExplorer, linked
  notes in Notes.
- On the browser screen, back closes the AI panel, then the find bar, then steps the tab
  (`backAction`). The address bar has no text field: a tap opens the recent-sites card
  (`RecentsSheet`, a `BottomSheet`) with its field focused (on the Modal's `onShow`), and an address
  or search is typed there; its top row is the tab's page, with Copy link, Share and Edit; its Go button and the keyboard's Go open it. A new tab from the tab
  count or the widget opens the same card (`focusAddressSoon`). The card is a Modal, so back closes it.
- An `IconButton`'s `onLongPress` runs when the finger lifts (`lib/hold.ts`): a back swipe from the
  edge starts as a touch on the button there, and the system cancels it once it takes the gesture.

## Mobile: links and popups stay in Nomad

A web tab never hands a web page to another browser.
- **New windows:** `mobile/patches/react-native-webview+13.16.0.patch` (applied by `patch-package` on
  `npm install` in `mobile/`) adds `RNCWebViewHooks`, which `mobile/modules/nomad-webview-windows`
  answers. A window a script opens (a sign-in popup) is a real WebView shown over the tab
  (`PopupWindow.kt`), so `window.opener`, `postMessage` and `popup.closed` work and the result gets
  back to the page. That WebView is ours, not react-native-webview's, so it answers its own
  `onPermissionRequest`: a microphone or camera ask shows a prompt naming the site, then Android's
  own permission if the app lacks it (`PagePermissions.kt`); anything else is denied. Its bar's
  Open in a tab button reloads the page in a tab beside the opener. A tap on a `target="_blank"`
  link opens a new tab (`onOpenTab`). Upgrading
  react-native-webview means regenerating the patch (`npx patch-package react-native-webview`).
- **Links:** the web tab's `onShouldStartLoadWithRequest` routes every link through `routeLink`
  (`mobile/lib/webLinks.ts`, tests `tests/unit/mobile-web-links.test.js`): `feed:` links and RSS/Atom
  downloads go to Reader's subscribe prompt (`onFeed`), an `intent://` link to a web page loads in the
  tab, and only mail, phone and app links go out (`openExternal`, browsable activities only).
- **Google sign-in:** web tabs and popups send `browserUserAgent()`, the WebView's user agent without
  `; wv` and `Version/4.0`, and no `X-Requested-With` header; Google refuses sign-in otherwise.

## Mobile: an everyday browser on Android

- **Tabs survive the app closing.** Every Space's tabs, with their history, are kept in AsyncStorage
  (`hb:tabs`, rules in `mobile/lib/savedTabs.ts`, tests `tests/unit/mobile-saved-tabs.test.js`). A
  restored tab is `deferred`: it loads the first time it is shown (`wakeTab` in `app/index.tsx`), so
  only the tab on screen loads at launch. Links from other apps and the widget wait for the restore.
  An install from the in-app updater ends the app with no 'background' event, so the tabs are kept
  again as its download starts and nears its end (`onUpdateState` in `lib/updater.ts`). If the kept
  tabs can't be read at launch, nothing is saved that run, so they are never written over.
- **Tab thumbnails are kept too.** A saved tab keeps its `id`, so it comes back as the same tab. The
  grid's thumbnail of the tab on screen is taken a moment after its page settles, as the grid opens
  and as the app goes to the background, and kept as a JPEG in the app's cache by tab id
  (`mobile/lib/tabThumbStore.ts`, index `hb:tab-thumbs`; rules in `mobile/lib/tabThumbs.ts`, tests
  `tests/unit/mobile-tab-thumbs.test.js`). Each capture is a new file name, since Android caches
  images by URI. `saveTabs` forgets the thumbnails of tabs no Space has and Undo can't bring back.
- **Default browser.** `app.json` gives the activity a VIEW filter for http and https, so Android
  offers Nomad as the browser; a link from another app opens in a new tab (`fromApp`: back from its
  first page closes it and Android returns to the app). `app/+native-intent.tsx` keeps such links
  away from the router. Settings → Browser asks for the role through `modules/nomad-browser-intents`
  (`requestDefaultBrowser`, Android's default apps settings when it won't ask).
- **Share → Nomad and text selection.** SEND (text/plain) and PROCESS_TEXT carry no URI, so the same
  module hands their text over (`takeLaunchText` once, `onText` after); `sharedAddress` in
  `mobile/lib/browserIntents.ts` opens the first address in it or searches it.
- **Link menu.** Touch and hold on a link or image: the react-native-webview patch sets a long-click
  listener that asks `RNCWebViewHooks.onLongClick`; `nomad-webview-windows` reads `hitTestResult` /
  `requestFocusNodeHref` and sends `onLinkMenu`. A drive page's loopback links show as hyper://
  (`menuLink`). Open in new tab adds a deferred tab next to this one.
- **Download link and Save image** (rules `mobile/lib/download.ts`, tests
  `tests/unit/mobile-download.test.js`): in the link menu, and in the tab's menu when its page is a file by
  itself (`PAGE_FILE_JS`). Native, in `nomad-webview-windows`: `LinkDownloader.kt` asks the server for the
  file's name and hands it to Android's DownloadManager (a drive's file, on the loopback gateway, is copied
  into Download instead); `ImageSaver.kt` puts an image in Pictures/Nomad; both fetch with the tab's cookies
  and user agent (`WebFetch.kt`). An inline `data:` image stays native (`heldDataImage`), and a blob: one
  can't be saved.
- **Pull down to reload.** A web or drive page reloads when pulled down at its top and let go past
  the line. react-native-webview has no Android pull to refresh, so `PULL_REFRESH_JS`
  (`mobile/lib/pullToRefresh.ts`, passive touch listeners) posts `pull` messages only when the page
  wouldn't take the gesture (at its top, no box under the finger scrolled down, no
  `overscroll-behavior`, `touch-action` or `preventDefault` of its own, not in a text field), and
  `components/PullIndicator.tsx` draws the circle over the content area. List screens use
  `useRefreshControl` (`components/PullRefresh.tsx`). Tests `tests/unit/mobile-pull-to-refresh.test.js`.
- **Swipe to go back and forward** (#281), on both apps: desktop reads two-finger horizontal wheel
  scrolls in the webview preload (`fg/webview-preload/swipe-nav.ts`, rules `app/lib/swipe-nav.ts`: only a
  sideways gesture the page doesn't scroll, past `SWIPE_TRIGGER`), draws the arrow in a closed shadow root
  and asks bg over `nomad-swipe-nav:can`/`:go` (handled in `bg/ui/tabs/manager.ts`). The phone injects
  `SWIPE_NAV_JS` (`mobile/lib/swipeNav.ts`) and draws `components/SwipeIndicator.tsx`; Settings → Browser
  turns it off (`hb:swipe-nav`). Tests `tests/unit/swipe-nav.test.js`, `mobile-swipe-nav.test.js`.
- **Editing a drive's files** (#309): the file explorer edits text in a CodeMirror 6 WebView page
  (`components/CodeEditor.tsx`, toolbar below it) from `mobile/lib/codeEditorHtml.ts` (committed), which
  **`npm run build:code-editor`** bundles from `app/userland/editor/js/phone.js`: rerun it after changing
  that page. The explorer honors Draft Mode (stage, Publish, Discard from its pen-nib action), and the
  menu's "Edit this page" opens the page's file (`lib/driveEditor.ts`).
- **Menu:** Share…, Find in page (`mobile/lib/findInPage.ts`, a script *string* because Hermes keeps no
  function source; matches drawn with the CSS Custom Highlight API), Desktop site (`desktopUserAgent`, plus `DESKTOP_SITE_JS` in `mobile/lib/desktopSite.ts`, which
  sets every viewport tag to Chrome's 980px so the page lays out as on a computer, zoomed out to fit).
  A swipe along the address bar switches to the tab beside this one; the tab grid offers Undo after a
  close.

## Mobile: dictation

The AI panel's microphone types what you say, recognized on the phone by
[TinyASR](https://github.com/dkaraush/tinyasr) (Telegram's on-device speech recognizer, **GPL-3.0**:
the Android app as built links it, so the shipped APK is GPL-3.0; the repo's own code stays MIT).
`mobile/modules/nomad-dictation`: `rust/` is a small JNI library over the `tinyasr` crate (pinned
`=0.1.0`), which the module's `build.gradle` builds with cargo for each ABI the app is built for,
the NDK's clang as linker (Rust and its Android targets must be installed; CI adds them);
`Dictation.kt` records 16 kHz mono (`VOICE_RECOGNITION`) and feeds it on one thread of its own,
`ModelFiles.kt` downloads a speech model gzipped, checks its SHA-256 and unzips it into
`filesDir/dictation`. Which model holds a language, the files' commit and hashes, and words to text
are `mobile/lib/dictation.ts` (tests `tests/unit/mobile-dictation.test.js`); the field's state is
`lib/useDictation.ts`, the button `components/DictationButton.tsx`, the language and models
Settings → Dictation (`DictationSettings.tsx`). One language per session (tinyasr's rule); the first
tap asks for the microphone and to download the model (about 34 MB). Bump `MODEL_COMMIT` and the
hashes together with the crate, since a model file must match the library's version.

## Desktop: dictation

The AI Sidebar's microphone (top right of the message box) does the same on the computer, with the
same rules: `app/lib/dictation.ts` is a byte-for-byte copy of `mobile/lib/dictation.ts`
(`tests/unit/dictation-desktop.test.js` checks it), so change both together. The engine is TinyASR's
own WebAssembly build from the models' commit (`web/tinyasr-relaxed.wasm`, or `tinyasr.wasm` where
relaxed SIMD doesn't validate; hashes in `app/lib/dictation-engine.ts`), **downloaded with the model on
the user's yes**, never shipped, so the desktop app carries no GPL code (like unkernel). Files go to
`<userData>/dictation/` (`app/bg/dictation/files.ts`: SHA-256 of the bytes as they come, `.part` until
checked). `app/bg/dictation/index.ts` is the host: language (`dictation_language` setting, else the
computer's), downloads, and one session at a time in a utility process (`worker.ts`, bundled to
`worker.build.js`; `engine.ts` wraps the C API), stopped after 3 idle minutes. Internal
`nomad.dictation` (`bg/web-apis/bg/dictation.ts`): `start` is a stream of `started`/`words`/`error`/`end`,
`push` takes 100 ms of 16 kHz floats **as an ArrayBuffer** (pauls-electron-rpc turns a typed array
into a Buffer one element at a time, cutting every float to a byte). The shell window records with
an AudioWorklet (`fg/shell-window/dictation-capture.js`, served as
`nomad://shell-window/dictation-capture.js`) driven by `fg/shell-window/dictation.ts`; the language
and models are a section of nomad://ai/setup (`userland/ai/js/views/dictation.js`). The Mac build
needs `com.apple.security.device.audio-input` (hardened runtime) in `build/entitlements.plist`.

## Mobile: the home screen search widget

`mobile/modules/nomad-search-widget` is an Android home screen widget: the browser's address bar
(`NomadSearchWidgetProvider.kt`, layout `res/layout/nomad_search_widget.xml`, light and dark colors in
`res/values{,-night}/colors.xml`). A tap on the bar opens a new tab ready to type in; the Space chip
opens the Space switcher; the robot opens the AI panel. Two rows tall, it shows a chip per Space, and
a tap searches in that Space. Each tap opens the app's own activity, explicitly, with a
`nomad-widget://` link (`search`, `search?space=<id>`, `spaces`, `ai`; parsed by
`mobile/lib/widgetLinks.ts`, tests `tests/unit/mobile-widget-links.test.js`), which `app/index.tsx`
reads with `Linking` and `app/+native-intent.tsx` keeps away from the router. The app hands it the
Spaces (id, name, color, the active one) with `useSearchWidget`; never give it more than it draws.
Settings → Add the search widget asks the launcher to place one (`requestPinAppWidget`).

## Mobile: safe areas on Android

The mobile app (Expo 55) is **edge-to-edge** on Android: it draws behind the status bar and the
navigation bar. A `transparent` `Modal` gets **no** inset, so a panel pinned to the bottom of one
lands under the back/home buttons.
- For a bottom sheet, use `mobile/components/BottomSheet.tsx`. It owns the Modal, the backdrop,
  close-on-tap-outside, and the bottom inset. Don't hand-build `<Modal transparent>` + a
  `justifyContent: 'flex-end'` backdrop. A drag down anywhere on a sheet closes it once its lists
  are at their top, so a vertical list inside one must be `SheetScrollView`/`SheetFlatList`
  (`components/SheetScroll.tsx`), or the sheet takes a drag meant to scroll the list back up. Rules
  in `mobile/lib/sheetDrag.ts` (tests `tests/unit/mobile-sheet-drag.test.js`).
- The keyboard: a Modal is its own Android window, so React Native's `Keyboard` events never fire
  for an input inside one, and edge-to-edge means it isn't resized either. `BottomSheet` keeps the
  sheet above the keyboard with `components/KeyboardInset.tsx`, which reads the keyboard inset of
  its own window (`modules/nomad-keyboard-inset`). Use it for any other Modal with an input low on
  the screen; `Keyboard` listeners only work outside a Modal (`AiPanel`).
- Anything else pinned to an edge outside a `SafeAreaView` (an overlay like `AiPanel`, a centered
  dialog that can grow tall) must apply `useSafeAreaInsets()` itself.
- A full-screen `Modal` is safe when its content sits in a `SafeAreaView` with the right `edges`
  (see `Library`, `FileExplorer`).
- The browser screen paints the strip under the navigation bar with the page's own color at its
  bottom (`PAGE_BG_JS` in `lib/types.ts` reports it as `page-bg`; `bottomColor` in `app/index.tsx`),
  or the app's on a new tab, the AI panel and a drive's folder list, as Chrome colors that bar.
  `modules/nomad-webview-insets` `setNavigationBar(light)` turns off Android's see-through scrim
  (three-button navigation adds one, which made the strip a different shade) and draws the buttons
  dark on a light color; leaving the screen sets them back for the app's theme.
