# Family-only drives: a drive that syncs only to your Devices and the people in its Space

**Status: Accepted** 2026-12-12 for parts 1 to 4 (the switch, the gate, the proof, desktop, the phone
and the Peer). Part 5 (encrypting family-only drives) and part 6 (gating the Vault and Space
Libraries) are Proposed. Builds on ADR-0006 (the Vault), ADR-0010 (one `nomad.fs` over Autobase),
ADR-0014 (Listing), ADR-0029 (Shared Spaces), ADR-0038 (always-on Peers), ADR-0039 (an encrypted
Vault, Proposed) and ADR-0041 (Live Notes, whose signed challenge this reuses).

The user asked whether a drive can be kept to their own Devices and their family's, and never reach
anyone outside. Today the answer is "only while nobody leaks the key". This ADR adds a **Family
only** switch on a drive: its blocks are sent only over connections that prove they are one of the
user's Devices or a current member of the drive's Space. Then it encrypts such drives so a leaked
key gives only ciphertext.

## Where things are today

- **The key is the only lock.** A drive joins the swarm on its discovery key (`daemon.ts`,
  `autobases.ts` `_joinSwarm`; the phone's `drive-manager.mjs`). The DHT sees only that hash, and
  Hypercore's replication capability (`caps.replicate(isInitiator, key, handshakeHash)`) means a peer
  must know the real key before any block is sent. Nothing else is checked: every swarm connection
  gets `store.replicate(conn)`, and Corestore attaches any core the other side asks for by discovery
  key (`_attachMaybe`) if this Device has it.
- **The key is in every link.** `hyper://<key>/…` carries it. A link pasted into a chat, a
  screenshot of the location bar, or a member forwarding it gives read access for good.
- **A drive is unlisted unless the user lists it** (ADR-0014, `discovery.js`). That is the whole
  privacy story today, and it holds only while the key stays inside the family.
- **Nothing is encrypted.** `AUTOBASE_OPTS` (`shared/fs-core.mjs`) passes no `encryptionKey`.
  ADR-0039 (an encrypted Vault) is Proposed and leaves Space drives out.
- **Family is already a shared Space** (ADR-0029). Its Space Library lists the members, their roles
  and each member's writer keys on that Library (`writers` on the member record: the Device that
  joined, and every Device of an editor). Every member gets the key of every drive in the Space's
  Drive Registry.
- **Removing someone stops their writes, not their reads** (ADR-0029 §8). A removed member keeps
  every drive key and can keep syncing, including what is added later.
- **The pieces for a proof exist.** Live Notes (ADR-0041) has each side sign
  `proofMessage(nonce, handshakeHash)` with its Vault writer key, and the shared-Space link checks a
  Library writer key against the members who can edit (`shared/note-live-spaces.mjs`).

## Decision

### 1. Words

- A **Family-only drive** syncs only with its **family**: the user's own Devices and always-on
  Peers, and, when the drive is in a shared Space, every current member of that Space.
- The **gate** is what keeps a Family-only drive's cores off every other connection.
- A **proof** is a connection showing, once, that the other end is one of the user's Devices or a
  current member's Device. A proven connection is **family** for that scope; any other is a
  **stranger**.

### 2. The switch

**Family only** is a switch on a drive, in site info's Online tab and the phone's drive sheet. It
needs a drive in one of the user's Spaces (a drive in no library has no family to name).

- **Where it is kept.** A drive in an unshared Space: a Vault record,
  `/.vault/family-drives/<driveKey>.json`. A drive in a shared Space: a Space Library record,
  `/.space/family-drives/<driveKey>.json`, so every member's Devices see it too. The record is
  `{ type: 'nomad/family-drive', drive, space, by, at }` (rules in `shared/family-drives.mjs`).
  Sharing a Space moves its Vault records into the new Space Library, like its Notes.
- **Who can flip it.** In an unshared Space, any of the user's Devices. In a shared Space, an owner
  or an editor (someone who writes the Library). Viewers see it and can't change it.
- **What goes with it.** A Family-only drive can't be Listed (ADR-0014): turning the switch on turns
  Listing off, and `configure({ indexable: true })` refuses. Invite links (`createInvite`) are
  refused: someone outside the family couldn't sync the drive anyway. To let someone in, add them to
  the Space.
- **Every drive type that matters.** The gate covers Autobase drives (every drive since ADR-0010).
  An old single-writer Hyperdrive can't be switched on.

### 3. The gate

Each runtime installs one gate on its root Corestore (`shared/family-gate.mjs`, desktop
`app/bg/hyper/family.ts`, the phone's `mobile/backend/lib/family.mjs`).

- **One choke point.** Corestore sends a core over a connection only through
  `core.replicator.attachTo(muxer)`: for its own opens (`streamTracker.attachAll`), for new
  connections (`replicate`), and for the other side's asks (`_attachMaybe`). The gate watches every
  core the store opens (`store.watch`) and wraps that one method. A core that is not a Family-only
  drive's core attaches as before. A Family-only core attaches only to a muxer proven for one of the
  drive's scopes; on any other muxer the attach is held, and runs if the connection proves itself
  later.
- **Which cores are a drive's.** An Autobase drive is many cores: the bootstrap, every writer's
  core, the system and encryption views, the Hyperbee view, and each writer's blobs core. The store
  a drive opens on is wrapped (`trackStore`), so every core Autobase or fs-core opens through it is
  recorded for that drive: one opened by key or manifest at once, one opened by name once it is
  ready. While a name-opened core is not yet ready, the gate holds any core it can't place, so a new
  core is never sent before it is known. Blob cores read through the root store are recorded the
  same way (`readContent` gets the drive's tracked store).
- **Remembered.** The cores of each Family-only drive are kept in `<userData>/family-cores.json`
  (the phone: its storage folder), so after a restart a stranger who asks for a core by its
  discovery key is held before the drive is even opened.
- **Turning it on cuts strangers off.** The gate detaches every core of the drive from every muxer
  that isn't proven (closing their channels). Turning it off attaches what it held.
- **The drive still announces** on its discovery key, so the family finds it. A stranger who knows
  the key can still connect; they get no blocks.

### 4. The proof: `nomad/family`

One Protomux channel per connection, protocol `nomad/family` (`shared/family-link.mjs`). Frames are
JSON:

- `HELLO { nonce, tags }` both ways on open. Each **tag** is `hash('nomad/family' ‖ scopeKey ‖
  handshakeHash)` for each scope this Device is in: its Vault key, and each shared Space's Library
  key. A stranger can't tell which Vault or Space a tag is for, and a tag is useless on another
  connection.
- `PROOF { tag, key, publicKey, sig }` for each tag both sides share: `key` is this Device's writer
  key in that scope (its Vault local core, or its Library local core), `sig` is over
  `proofMessage(nonce, handshakeHash, tag)`. A connection never sends a proof for a scope the other
  side didn't show it knows, so a stranger never learns a Device's keys.
- **Checked.** `publicKey` must give `key` (the core's default manifest, or the legacy key) and the
  signature must check. For the Vault scope, `key` must be a Device in `/.vault/devices/` or a Peer
  in `/.vault/peers/`. For a Space scope, `key` must be on the `writers` of a member the Library
  lists now. A Device that answers no proof stays a stranger.
- **Kept current.** When the Vault or a Library changes (a Device removed, a member removed), every
  proven connection is checked again, and a connection that no longer passes loses the scope and the
  cores it held.

### 5. Encrypting Family-only drives (Proposed)

The gate stops strangers who have the key. It doesn't stop a Device that holds blocks from handing
them out, and the blocks sit in plain bytes on disk and on a Blind Peer. So:

- **A new Family-only drive is encrypted.** It is made with an Autobase `encryptionKey`, kept in its
  family record (§2). Every family Device reads the key there.
- **An existing drive can't be encrypted in place.** Turning the switch on offers **Make a private
  copy**: a new encrypted drive with the same files and the same Space, the old one left as it is to
  remove. Removing a member offers the same, so new writes go to a key they never saw.
- **Depends on part 6.** The key lives in the Vault or the Space Library, so it is only as safe as
  they are. Until part 6, a removed member who still syncs the Library can read the key.

### 6. Gating the Vault and Space Libraries (Proposed)

The same gate, with the Vault as a Family-only base for its own Devices and each Space Library for
its members. It needs every Device of the user (and every member's) on a version that proves itself,
so it waits for a version check like ADR-0039 §7.

### 7. What this doesn't do

- A family member can still copy a file out, screenshot it, or give their own copy to someone.
- A Device that had blocks before the switch keeps them.
- A member's other Devices that aren't on their member record (a viewer's second phone) get the
  drive from that member's own Devices, which prove themselves to each other with their own Vault.
  They can't fetch it from anyone else's Devices.
- A Device on an older Nomad can't prove itself, so it stops syncing the drive until it updates.
  Site info says so on the switch.

## Considered options

- **A separate Corestore and swarm for family drives, with a Hyperswarm firewall.** Cleaner at the
  wire, but moving an existing drive means copying every core into a store with the same primary key,
  the firewall is per swarm (not per drive), and it doubles DHT traffic. Rejected.
- **Encryption only.** It needs key delivery and a copy for every existing drive before anything
  improves, and it doesn't stop a stranger from finding who holds the drive. Kept as part 5, on top
  of the gate.
- **Trusting a member id.** `nomad/space-control` takes a `memberId` without a signature for a
  viewer's ask. Anyone who once had the Library key could claim a member's id. A proof with a listed
  key is needed here.
- **Proving with the Profile Drive's writers.** Every member Device writes its Persona's Profile
  Drive, so it would cover a viewer's second phone. But a member needn't have a Persona, and the
  check would wait on a stranger's drive replicating. Left for later.

## Consequences

- New shared modules: `shared/family-drives.mjs` (records and rules), `shared/family-gate.mjs` (the
  gate), `shared/family-link.mjs` (the proof). Tests: `tests/unit/family-drives.test.js`,
  `family-gate.test.js` (with real Corestores: a stranger with the key gets nothing, family gets
  everything, a held attach runs after a late proof, turning it on cuts a stranger off),
  `family-link.test.js`.
- Desktop: `app/bg/hyper/family-gate.ts` (the gate on the daemon's Corestore, its cores kept in
  `<userData>/family-cores.json`) and `app/bg/hyper/family.ts` (the link, the records, the checks), the switch in site info's Online tab over internal `nomad.vault.familyDrive` and
  `setFamilyDrive`, and refusals in `configure` and `createInvite`.
- The phone and the Peer: `mobile/backend/lib/family.mjs` with the same modules, and the switch in
  My Library's drive sheet over `RPC_APPS` `family` (`status`, `set`).
- `docs/multi-device-protocol.md` gains the `nomad/family` channel and the two records.
