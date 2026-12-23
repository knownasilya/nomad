# Multi-Device Protocol (Vault + Pairing)

Canonical spec shared by the **desktop** app (`nomad/app`, Electron) and the **mobile** app (`nomad/mobile`, Bare/RN) — both now in the one nomad repo.
Both apps must implement these formats identically or replication fails with
`DECODING_ERROR: Unknown wire type`. See ADR-0006 (the Vault) and ADR-0007 (Profile aggregation).

## 1. The Vault

The **Vault** is an Autobase, using the *exact same* shape as every Collaborative Drive in both
apps. As of 2026-07-01 the view-open + reducer (and, since 2026-07-02, the blob/content helpers) are a
single shared module, `nomad/shared/fs-core.mjs` (`createFsCore({ Hyperbee, b4a })` → `{ open, apply }`,
plus `createBlobStore` / `createContentReader` / `makeMetadata`), imported by both
`nomad/app/bg/hyper/autobases.ts` and `nomad/mobile/backend/lib/drive-manager.mjs`
(`openAutobaseDrive`) — so `apply` and the wire format are defined once, not hand-synced (ADR-0010
Phases 0–1).

**Wire format — `FS_FORMAT_VERSION 1`** (ADR-0010 Phase 1; superseded v0's raw-bytes view):

- View: a single Hyperbee — `store.get({ name: 'db' })`, `keyEncoding: 'utf-8'`, **`valueEncoding: 'json'`**.
- `valueEncoding: 'json'` on the Autobase, `ackInterval: 1000`.
- View **record** (the Hyperbee value): `{ metadata: { mtime, ctime, executable? }, blob: { core, blockOffset, blockLength, byteOffset, byteLength } | null, value: <base64> | null }`.
  - `blob` — a Hyperblobs id **plus `core`** (hex key of the owning writer's blobs core, named `'blobs'` in that writer's namespace). File **content** is written there **outside `apply`**; only the pointer is in the oplog. Resolve via `createBlobStore().resolveBlob(store, blob)`.
  - `value` — base64 bytes stored **inline**, for small control records and the writer-records `apply` authors (a pure reducer cannot write a blob). Both `null` = empty file.
  - **Determinism:** `metadata`/`blob` objects are stored verbatim in the signed view, so both apps MUST build them via `makeMetadata()` / the canonical `putBlob()` pointer (fixed key order) or replication fails with `DECODING_ERROR`.
- Op shapes appended to the base (handled by the shared `apply`):
  - `{ op: 'put', path, metadata, blob?, value? }` — exactly one of `blob`/`value` (or neither = empty). `mtime`/`ctime` are stamped by the producer.
  - `{ op: 'del', path }`
  - `{ addWriter, profileUrl? }` — calls `host.addWriter(key, { indexer: true })` and writes
    `/.data/walled.garden/writers/<hexKey>.json` **inline** (`value` = base64 of `{writerKey, profileUrl}`).
  - `{ removeWriter }` — calls `host.removeWriter(key)` and deletes that writers file.

The Vault is **not** a Space and is never browsed as a site. It is the private root of one user's
identity. Every one of the user's Devices is a Writer of the Vault.

### 1.1 Vault records (entries in the Hyperbee view)

Written via ordinary `{ op: 'put' }` ops **as inline control records** (small JSON → the record's
`value`, base64); both apps persist and read them through the shared helpers. The logical JSON payload:

| Path | Payload (JSON, stored inline) |
|------|--------------|
| `/.vault/meta.json` | `{ version: 1, createdAt, profileUrl? }` |
| `/.vault/spaces/<rootDriveKey>.json` | `{ rootDriveKey, name, icon, color, sortOrder, originId?, personal?, createdAt, library?, role?, memberId?, confirmed?, removed? }` (a Shared Space adds the last five, §1.5) |
| `/.vault/devices/<hexDeviceKey>.json` | `{ key, name, platform: 'desktop'\|'mobile', addedAt, lastSeen? }` |
| `/.vault/drive-writers/<driveKey>/<writerKey>.json` | Writer grant (ADR-0026 §2): `{ type: 'nomad/drive-writer', drive, writerKey, device, name, requestedAt, grantedBy?, grantedAt? }`. Rules in `shared/drive-writers.mjs` |

Space records are keyed by `rootDriveKey` (the hex key of the now-Autobase-backed Root Drive), which
is globally stable — **not** by the local space id, which is a per-Device autoincrement and would
collide/diverge across Devices (`originId` is a non-authoritative hint only). A newly-paired Device
reads `/.vault/spaces/*` to discover every Space and the drives to replicate. Desktop marks its
default Personal Space `personal: true` (older records: `originId: 1`).

Spaces are shared, not per Device. A running desktop adds any Space another Device indexes
(`syncSpacesFromVault` on Vault updates). A paired phone has no Spaces of its own
(`mobile/lib/spacesMerge.ts`): its Personal takes the Vault's Personal Root Drive, names and colors
follow the Vault, and Spaces it made before pairing are indexed in the Vault. A desktop that joined
keeps the Personal it made for itself only until it can edit the Vault's: then it merges its own into
the Vault's once (`bg/hyper/personal-merge.ts`, rules `app/lib/personal-merge.ts`: the Space-keyed
records, the Root Drive's files and pins, its copy's tabs), takes the Vault's as Space 1 and restarts.
A Vault with two Personal records (desktops before 1.78) keeps the oldest, the phone's pick; the
other's record becomes a `movedTo` pointer, and every Device folds its copy into the kept one. Device records exist
for human-readable names/management; the Vault's own writer set (autobase oplog) remains the
security boundary.

### 1.2 Reader and Notes records (ADR-0017)

The built-in Reader and Notes keep their data in the Vault, so every linked Device sees it. Paths,
record builders, and the rules for titles, links, conflicts, and read marks live in
`shared/vault-apps.mjs`, which desktop (`app/bg/web-apis/bg/vault-apps.ts`) and mobile
(`mobile/backend/lib/vault-apps.mjs`) both import. Every record is an inline JSON control record,
like §1.1. `<space>` is a Space's Root Drive key: subscriptions are per Space, notes per user.

| Path | Payload (JSON, stored inline) |
|------|--------------|
| `/.vault/reader/<space>/follows/<host>.json` | `{ url: 'hyper://<host>/', addedAt }` — one per subscribed Feed |
| `/.vault/reader/<space>/follows/web-<hash>.json` | `{ url: 'https://…', addedAt, kind: 'web' }` — a subscribed RSS or Atom feed (ADR-0033); `<hash>` is 16 hex from the feed URL (`hashUrl` in `shared/vault-apps.mjs`) |
| `/.vault/reader/<space>/read.json` | `{ read: [postUrl] }` — hyper:// posts marked read, sorted |
| `/.vault/reader/<space>/web-read.json` | `{ read: { [feedUrl]: [itemUrl] } }` — RSS and Atom items marked read, per followed feed. Kept apart from `read.json` because older clients prune that one to hyper:// URLs |
| `/.vault/reader/<space>/post-topics/<id>.json` | `{ type: 'nomad/reader-post-topics', id, url, topics, topicsBy, updatedAt }` — a feed post's topics, from the AI or the user (ADR-0033); `id` is `hashUrl(url)`. `topics: []` means the AI looked and found none |
| `/.vault/reader/<space>/imported.json` | `{ importedAt }` — the Space's old Reader file was copied in |
| `/.vault/reader/<space>/articles/<id>.json` | a saved article (ADR-0033): `{ type: 'nomad/reader-article', id, url, title, site, excerpt, byline?, image?, publishedAt?, words, savedAt, readAt, topics, topicsBy, updatedAt }`; `id` is 16 hex from the URL (`shared/reader-articles.mjs`) |
| `/.vault/reader/<space>/article-text/<id>.json` | `{ id, text }` — the article's readable text, written when it is saved |
| `/.vault/notes/<id>.json` | `{ type: 'nomad/note', id, body, createdAt, updatedAt, conflictOf? }` |
| `/.vault/space-lib/<space>/notes/<id>.json` | the same Note, kept only in that Space (ADR-0029) |

- A Note's body is Markdown; its title is its first line with text, and is never stored. Notes link
  with `[[Title]]`, `[[Title#Heading|text]]`, or `[text](Title.md)`, resolved by title (ignoring
  case), then by id (`makeResolver`). A Note id is a time-sortable `[a-z0-9-]` slug.
- A save sends `baseUpdatedAt`, the version it started from. When the stored Note has moved past it,
  the save becomes a new Note with `conflictOf` (`planNoteSave`). Retitling a Note rewrites the
  links in the others (`linkRenames`).
- `read.json` is one record, so a writer reads it, merges (`mergeReadState`), and writes it back.
- Joining (§2): a Device whose own Vault is **solo** (created here, no other Device) may adopt
  another Vault. It records the old key in its `vault_carry_from` setting and copies
  `/.vault/reader/`, `/.vault/notes/`, `/.vault/names/` (§1.3), `/.vault/highlights/` (§1.4),
  `/.vault/space-lib/`, and `/.drafts/` across once the new Vault is writable. A Space's Root Drive
  moving to a new key moves its `/.vault/reader/<space>/` and `/.vault/space-lib/<space>/` with it.
  Desktop only; the phone never makes a Vault of its own.

### 1.3 Names (ADR-0018)

The user's short names for Drives, app folders and URLs: the user's own, and a Space's own. Rules and
helpers in `shared/names.mjs`; desktop reads and writes them in `app/bg/hyper/names.ts`, the phone in
`mobile/backend/lib/vault-apps.mjs` (each call names the active Space). In a Space the user's own name
wins over the Space's with the same word.

| Path | Payload (JSON, stored inline) |
|------|--------------|
| `/.vault/names/<name>.json` | `{ name, url, title, createdAt, updatedAt }` |
| `/.vault/space-lib/<space>/names/<name>.json` | the same record, a name that works only in that Space's tabs (ADR-0029) |

A name is a lowercase DNS label that isn't a Drive key, a number (`123`, `0x1f`) or reserved, and has
no dot (dots are kept for later; a Device skips a record whose name it can't use). `url` is a `hyper://`, `http(s)://`
or `nomad://` URL; for a page in a Drive it's the page's folder. A solo Vault that joins another
(§1.2) brings `/.vault/names/` along; a name already in the joined Vault wins.

### 1.4 Highlights (ADR-0020)

Text the user marked on a web or hyper:// page, one set per user. Rules and helpers in
`shared/highlights.mjs`; desktop reads and writes them in `app/bg/ui/highlights.ts`.

| Path | Payload (JSON, stored inline) |
|------|--------------|
| `/.vault/highlights/<page>/<id>.json` | `{ type: 'nomad/highlight', id, url, text, quote, title, noteId?, createdAt }` |

`url` is the page's address without its fragment or tracking parameters; `<page>` is a 14-hex hash
of it (`pageKey`). `text` is a text directive, the part of a link after `#:~:text=`. `noteId` names a
Note (§1.2) about the Highlight. A solo Vault that joins another (§1.2) brings `/.vault/highlights/`
along; a record already in the joined Vault wins.

### 1.5 Shared Spaces (ADR-0029)

A Space shared with other people keeps its library in a **Space Library**: its own Autobase, with the
Drive reducer and wire format (`shared/fs-core.mjs`), outside the Vault. Paths, record builders and
role rules are in `shared/space-library.mjs`; desktop reads and writes it in
`app/bg/hyper/space-library.ts`, the phone in `mobile/backend/lib/space-library.mjs` and
`vault-apps.mjs`. Every record is inline JSON.

| Path (in the Space Library) | Payload |
|------|--------------|
| `/index.json` | `{ type: 'nomad/space', name, icon, color, createdAt }` |
| `/drives.json` | `{ drives: [...] }`, the Space's Drive Registry (§5) |
| `/bookmarks/<slug>.json` | a bookmark, as in §5 |
| `/reader/follows/<host>.json` | a follow, as `/.vault/reader/<space>/follows/` (§1.2) |
| `/notes/<id>.json` | a Note, as `/.vault/space-lib/<space>/notes/` (§1.2) |
| `/names/<name>.json` | a name, as `/.vault/space-lib/<space>/names/` (§1.3) |
| `/.space/members/<memberId>.json` | `{ type: 'nomad/space-member', memberId, name, role, profileUrl?, addedBy, addedAt, updatedAt, writers? }` |
| `/.space/writers/<driveKey>/<writerKey>.json` | `{ type: 'nomad/space-writer', drive, writerKey, memberId, device, kind: 'editor'\|'request', note?, requestedAt, grantedBy?, grantedAt? }` |

- **The Vault's Space record** gets `library` (the Space Library key), `role` (`owner`, `editor`,
  `viewer`), `memberId`, `confirmed` (this person's Devices have seen their member record) and
  `removed`. Each of the person's Devices then reads the Space's feeds, Notes, Names, Bookmarks and
  Drive Registry from the Space Library instead of the Vault and the Root Drive. Read marks stay in
  the Vault.
- **Writers.** An owner's and an editor's Devices are Writers of the Space Library; a viewer's aren't.
  A person's other Device asks for its key with a Vault Writer grant (§1.1). A writing Device lists its
  key in its member record's `writers`, so an owner can remove all of a member's keys.
- **Joining** uses blind-pairing (§2) on the Space Library's discovery key, on the same
  `BlindPairing` instance as Device pairing. The candidate's `userData` is `{ memberId, name,
  writerKey, profileUrl? }`; the owner's confirm hands back the Space Library key.
- **A viewer's ask** for one Drive goes over the Protomux channel `nomad/space-control`, keyed by the
  Space Library, as JSON `{ type: 'access-request', grant }`; a Device that writes the Space Library keeps it as
  a `request` record.

### 1.6 Family-only drives (ADR-0054)

A drive marked **Family only** sends its cores only over connections that proved they are one of
the user's Devices (or Peers) or a current member's Device in the drive's shared Space. The mark is
an inline JSON record, kept where the Space's other records are:

| Path | Payload |
|------|--------------|
| `/.vault/family-drives/<driveKey>.json` (Vault, unshared Space) | `{ type: 'nomad/family-drive', drive, space, by, at }` |
| `/.space/family-drives/<driveKey>.json` (Space Library) | the same |

Sharing a Space moves its Vault records into the Space Library. Rules: `shared/family-drives.mjs`.

**The proof** is the Protomux channel `nomad/family` (`shared/family-link.mjs`), opened on every
swarm connection. Frames are JSON objects with `t` naming the frame:

- `HELLO { nonce, tags }` both ways. A tag is `BLAKE2b-256('nomad/family' ‖ scopeKey ‖
  handshakeHash)` for each scope the Device is in: its Vault key, and each shared Space's Library key.
- `PROOF { tag, key, publicKey, sig }` only for a tag both sides sent. `key` is the Device's local
  writer core in that scope, `publicKey` its signer (the core's default manifest gives `key`, or the
  legacy `key === publicKey`), `sig` signs `proofMessage(nonce, handshakeHash, tag)`.
- The Vault scope passes when `key` is in `/.vault/devices/` or `/.vault/peers/`; a Space scope when
  `key` is on the `writers` of a member the Library lists now. Proven connections are checked again
  when the Vault or a Library changes.

**The gate** (`shared/family-gate.mjs`) wraps `replicator.attachTo` on every core of the root
Corestore: a Family-only drive's core attaches only to a muxer proven for one of the drive's scopes
and is held on any other. The cores of each such drive are remembered (`family-cores.json`) so a
stranger's ask by discovery key is held before the drive opens.

## 2. Pairing (blind-pairing)

Uses Holepunch [`blind-pairing`](https://github.com/holepunchto/blind-pairing-core) over the existing
Hyperswarm instance in each app. Roles: the **member** (an existing trusted Device) invites; the
**candidate** (the new Device) joins.

1. **Invite (member).** `BlindPairing.createInvite(vault.key)` → `{ id, invite, publicKey }`.
   The user-facing **invite code** is `z32.encode(invite)`. Shown as text + QR. Single-use by default.
   The member keeps `publicKey` (keyed by invite `id`) to `candidate.open()` incoming requests.
2. **Request (candidate).** The candidate first mints its local writer key **without** the Vault via
   `Autobase.getLocalCore(store)` → `core.key` (autopass pattern). It then decodes the code and calls
   `addCandidate({ invite, userData })` where `userData` is **JSON** (UTF-8 bytes) of
   `{ key, name, platform }` — `key` is the hex local writer key. (Both apps use JSON, not cenc,
   so the encodings match.)
3. **Approval (member).** The member's `onadd` surfaces the candidate `userData` as a **pending
   request** (never auto-accepted — see ADR/grill decision Q8). On user approval the member:
   a. appends `{ addWriter: deviceKey }` to the Vault,
   b. appends `{ op: 'put', path: '/.vault/devices/<deviceKey>.json', data }`,
   c. (no longer) runs writer fan-out (§3),
   d. confirms pairing so the candidate receives the Vault key.
4. The candidate persists the Vault key, replicates the Vault, then replicates and writes each Space
   drive listed in `/.vault/spaces/*`.

### 2.1 Invite code format
`z32`-encoded `blind-pairing` invite blob. `z32` is already a dep in mobile; added to nomad in Phase 0.

### 2.2 Always-on Peers (ADR-0038)
A candidate whose `userData.platform` is `'peer'` is an always-on Peer, not a Device. On approval
the member **skips** 3a–3c: no `addWriter`, no fan-out and no `/.vault/devices/` record. It writes
`/.vault/peers/<peerKey>.json` instead (`shared/peers.mjs` `makePeer`):

```
{ type: 'nomad/peer', key, name, kind: 'own', addedAt, addedBy,
  hold: { vault: true, spaces: 'all' | [rootDriveKey…], drives: 'all' | 'public' | [driveKey…], profiles: true },
  updatedAt }
```

then confirms the pairing as usual, so the Peer gets the Vault key. The Peer reads the Vault and
mirrors what `hold` names (`holdingsOf`); any Device may change `hold` or delete the record, and a
Peer that sees its record gone stops and wipes its store. Code that lists Devices reads
`/.vault/devices/`, so a Peer never shows up in writer fan-out, the Jobs device picker, open tabs,
remote update or the AI Bridge. A Peer's status (version, uptime, how much it holds and has synced,
bytes, free disk) rides on its presence HELLO (`nomad/device-presence`, `status`), so it is never
stored in the Vault.

## 3. Writer fan-out

> **Removed (after 1.43.0).** A Device's `deviceKey` becomes a Writer of the Vault only. It used to be added
> to every Space Root Drive too (on pairing, and for all known Devices when a Space was made), but
> `deviceKey` is that Device's **Vault writer core**: a Root Drive that takes it reads the core's Vault
> ops into its own view (Notes, Reader, Names, Device records), and the core's checkpoints name the
> Vault's system core. Once two such Writers index a Root Drive, Autobase fast-forwards it to that
> system, can't find it, and closes the drive (`Cannot read properties of null (reading 'core')` in
> `_applyFastForward`), which broke making a Space, and Set up a home, on a Vault with two or more
> other Devices. Each Device now asks for every Root Drive with its own key for it (the Writer grants
> below). Removing a Device still takes its `deviceKey` off every Root Drive, for Spaces that got it
> from the old fan-out. Never add a Vault key as a Writer of any drive
> (`tests/unit/vault-key-writers.test.js`).

What the fan-out used to do: for each `rootDriveKey` in `/.vault/spaces/*`, append
`{ addWriter: deviceKey }` to that drive's Autobase.

> ⚠️ **Concurrent-writability limitation (ADR-0010, found 2026-07-02, `app/scripts/spike-shared-local-core.mjs`).**
> `deviceKey` here is the device's single root writer identity — `Autobase.getLocalCore(store)` =
> `store.get({ name:'local', exclusive:true })`. Because that core is **exclusive**, only ONE Autobase
> can hold it at a time. The Vault holds it continuously, so a Device **cannot open a Space Root Drive
> writable on the same corestore while its Vault is open** — the second base deadlocks on `ready()`.
> Consequence: a Device can WRITE to Spaces it **created** (those use a per-drive namespace writer), but
> **not** to Spaces it was merely paired into. The spike shows the fix is a **per-drive device writer key**
> (a distinct keypair per `(device, drive)`, added via fan-out instead of the single `deviceKey`) — that
> opens without deadlock; making it fully writable + updating pairing/fan-out on both apps is a follow-up
> protocol change that needs live-runtime verification. Until then, mobile's `nomad.fs` writes correctly
> reject on paired-into drives rather than hang.
>
> **Desktop (ADR-0029 step 2):** a drive this desktop has never opened opens in `autobase:<key>`
> (`_storeFor` in `app/bg/hyper/autobases.ts`), with a `local` core for that drive alone. The Vault
> stays on the root store. Autobase remembers the writer key of a drive's first open, so a drive
> this desktop created or opened before keeps opening on the root store; such a drive can't be
> granted to a joined desktop yet. The desktop asks for its key with a Writer grant (below): on its
> own for each Space Root Drive it has open, and from **Edit on this device** in the site-info panel
> for any other drive. `app/bg/hyper/drive-writers.ts` grants, and revokes the keys of removed Devices.
>
> **Proposed fix for the phone (ADR-0026):** a phone already opens a drive it didn't create in a
> per-drive namespace with its own `local` core. It asks for that key with a Vault record
> (`/.vault/drive-writers/<driveKey>/<writerKey>.json`), and any of the user's Devices that can write
> the drive appends `addWriter` for it. Grants are on demand, per drive, not fanned out at pairing.

## 4. Profile Drives — aggregation, not Autobase (ADR-0007)

Profile Drives keep their original single-writer `hyper://` URL (it is the social-graph anchor).
Multi-writer is achieved by aggregation over **per-device content drives**:

- Each non-origin Device owns its own profile content drive (a plain Hyperdrive, key persisted as
  the `profile_content_key` setting). It advertises that key during pairing in
  `userData.profileContentKey`; the canonical owner stores it in the Device's Vault record.
- The canonical Profile Drive (single-writer, owned by the origin Device) publishes
  `/.data/walled.garden/writer-keys.json`: `{ type: 'walled.garden/writer-keys', keys: [...] }`,
  listing every Device's content-drive key. Only the canonical owner writes this file (others no-op);
  it is regenerated from the Vault device records on add/remove (`vault.syncWriterKeys`). Schema:
  `nomad/app/lib/schemas/walled.garden/writer-keys.js`.
- **Readers** (drive-template apps in userland) aggregate one identity by reading the canonical
  Profile Drive PLUS every drive key in `writer-keys.json`, merging posts (which carry
  `author.writerKey`). The origin Device's posts live in the canonical drive itself, so it needs no
  entry. Trust flows from the canonical profile's `writer-keys.json`.

## 5. User data in the Space Root Drive (bookmarks, contacts, history)

A Space's Root Drive holds the user data for that Space, so it syncs across Devices via replication.
Root Drives are **Autobase**, so data lives in file **bodies** (the v1 record's inline `value` for
small JSON, or a `blob` for larger content), keyed by path — never in Hyperdrive-style entry
metadata. (v1 records *do* carry `metadata.mtime`/`ctime`, but that is filesystem stat, not a place
for app data.)

- **Bookmarks** — `/bookmarks/<slug>.json`, body `{ type: 'nomad/bookmark', href, title, createdAt }`,
  written as an **inline** control record (both apps use `putInline` / `{ inline: true }`).
  The `slug` only needs to be unique+stable (mobile uses `hash(href)` hex); lookups/dedup are by
  `href`, so Devices don't need an identical slug algorithm. (Legacy nomad used empty `/bookmarks/*.goto`
  files with `{href,title}` in Hyperdrive metadata — that format does NOT round-trip on an Autobase
  Root Drive, so desktop must move to the JSON-body format too. Read both during transition.)
- **Contacts** — entries in the Drive Registry `/drives.json` tagged `["contact"]` (already JSON, so it
  syncs as-is). Read = registry entries whose `tags` include `contact`.
- **History** — device-local SQLite in nomad (`visits` table, `spaceId`-scoped); **not synced**. Mobile
  keeps per-Device local history too. Syncing it would be a deliberate divergence.

## 6. AI Bridge (remote inference) — ADR-0013

A Device with no reachable **AI Runtime** (typically mobile) runs `nomad.ai.chat()` by forwarding
the call to another of the user's Devices — the **AI Provider** — over the **AI Bridge**. The chat
does **not** travel through the Vault (that would bloat the signed oplog and replicate private
chats); it rides a live **Protomux channel** (`nomad/ai-bridge`) on the shared Hyperswarm
connection, the same pattern as the writer-request control channel (§ `nomad/autobase-control`).
The wire format is defined once in the shared module `nomad/shared/ai-bridge.mjs` (deps injected,
like `fs-core.mjs`) and imported by both `nomad/app/bg/hyper/ai-bridge.ts` and (mobile) the Bare
backend. Cross-engine parity is guarded by `tests/unit/ai-bridge.test.js`.

- **Channel id = the Vault key.** Only the user's own Devices know it and open the matching
  `{protocol, id}`, so a random public-Drive peer's mux never pairs the channel.
- **Trust = signature challenge against the Vault Writer set.** A swarm connection's
  `remotePublicKey` is unrelated to a Device's Vault Writer key, so it proves nothing. The Client
  proves membership: Provider sends `challenge{nonce}`; Client replies `auth{deviceKey, signature}`
  where the signature is over the nonce by its Vault writer keypair (the live `base.local.keyPair`
  — the key it registered during pairing); the Provider verifies the signature **and** that
  `deviceKey` is a current Vault Device. A `removeWriter`-revoked Device fails on its next handshake.
- **Frames** (JSON over one `c.buffer` message slot): `hello` → `challenge` → `auth` →
  `ready{model}` | `denied` | `unavailable`, then `request{id, messages, opts}` →
  `chunk` / `tool` / (reverse) `prompt` ↔ `promptResult` → `done` | `error`, plus `cancel`.
  Request-id multiplexed; the Bridge is **stateless** — the Client owns the transcript and ships
  full history per `request`.
- **Provider is opt-in** (`ai_share_provider` setting, default off) and only answers when its own
  AI Runtime is currently reachable, so "channel ready" always means online-and-working.
- **Writes.** The `modifyDrive` consent prompt is relayed to the Client (where the human is) via
  `prompt`/`promptResult`. Writes to **Provider-owned** Drives work; writes to **Client-owned /
  paired-into** Drives are stubbed pending the §3 per-Drive-device-writer-key fix.

## 7. Version parity

`autobase`, `hyperbee`, `corestore`, `hyperswarm`, and now `blind-pairing` must match across both
apps. They live in one repo now but keep separate `node_modules` (`nomad/app` and `nomad/mobile`),
so the pins are still maintained independently (`hypercore`/`hyperdrive` majors already differ and
that is fine). Current pins:
`blind-pairing ^2.3.1`, `z32 ^1.1.0`, `hyperdht ^6.x` (transitive via `hyperswarm ^4.x`).
