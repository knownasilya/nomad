# Moving to a new computer

**Status: Accepted** 2026-12-22, built as below. Builds on ADR-0006 (the Vault), ADR-0010 (`nomad.fs`
and per-drive writers), ADR-0033 (secrets), ADR-0049 (passkeys), ADR-0056 (saved passwords) and
ADR-0030 (Jobs).

A user replacing a computer wants everything on the new one and the old one out of the picture.
Pairing (Settings → Devices) already brings the Vault, but not the rest: the new computer can't edit
the drives the old one edits until each is asked for (only Root Drives and Space Libraries were),
nothing makes sure every file is here before the old one goes, secrets, passwords and passkeys are
kept on the computer that saved them, Jobs keep running on the old one, and removing the old Device
leaves its key on every drive.

## Options

- **An export file** (everything, keys included, imported on the new computer). The new computer
  would write with the old computer's keys. If the old one ever runs again, every drive forks for
  good. The file holds every key and secret in one place and is stale the moment it's written.
- **Take over through pairing.** The new computer joins like any Device, gets its own key on every
  drive, copies everything, is handed the computer-only things sealed to it, and then retires the
  old one. Nothing ever writes with another computer's key.

The user chose taking over (2026-12-22). A backup file for a computer that is already gone is a
separate, later question.

## Decision

1. **A move is Vault records**, one writer each, under `/.vault/device-moves/<from>/`:
   `move.json` (the new computer's: `from`, `to`, names, `box`, `state` copying → retiring →
   retired, `received`, `skipItems`), `drives.json` (the old computer's list of every drive it keeps:
   the Vault, each Space's Root Drive with `personal` on its Personal one, Space Libraries, the
   registry's drives and Personas' Profile Drives, with its own writer key on each it edits),
   `handover.json` and the sealed `items` file (the old computer's). Rules are
   `app/lib/device-move.ts` (tests `tests/unit/device-move.test.js`); the engine is
   `app/bg/hyper/device-move.ts`, started from `main.js` (`watch()`, a tick every 4 s and on Vault
   changes).
2. **Only a computer starts it, from Settings → Devices** (`nomad.vault.startMove`, internal, only
   nomad://settings). Phones and Peers can't take over or be taken over.
3. **Edit rights through the existing writer grants.** The new computer asks
   (`drive-writers.request`) for every Autobase drive the old one edits, and the old one's
   `drive-writers` sync adds it, as for any of the user's Devices. A drive this computer opened
   before each drive had its own key (`legacy`) and an old single-writer Hyperdrive can't take a
   second writer: it is copied and stays **read-only** on the new computer (the page says so and
   suggests Fork). Handing over a Hyperdrive's secret key was rejected for the same reason as the
   export file.
4. **Copy everything before retiring.** Each drive's bootstrap and writer cores are downloaded and
   every file is read once after the view last changed (`passed`, `missing`), three drives at a time.
   Retire stays off until every drive is copied, every edit right is in, the handover is received
   (or skipped) and the old computer is connected (`canRetire`). **Retire anyway** exists for a
   stuck drive and says what may be lost.
5. **The computer-only things are sealed to the new computer.** The new computer makes an X25519
   box key for each run of Nomad, in memory only, and puts its public half in `move.json`. On the old
   computer's **Hand over** click, it exports secrets, saved passwords (and its never-save list),
   passkeys, `perm:*` site permissions, the AI's send grants, and settings that belong to the user
   (not `STAYS_SETTINGS`/`STAYS_PREFIXES`: Vault keys, local Space ids, Linux machines, the move's own
   marks), seals them (ECDH + HKDF-SHA256 + AES-256-GCM, `app/lib/device-move-seal.ts`) and writes
   them into the Vault. The new computer opens them, keeps each in its own keychain (it never
   replaces one it already has), records the counts and deletes the file. A new run of Nomad on the
   new computer makes a new box, so a copy sealed to an old one can't be opened by anything.
6. **Retiring** (the new computer's click): its Jobs move (`device` set to this one), the old
   computer's writer key comes off every drive this computer can write, and then off the Vault
   (`removeDevice`, last). An Autobase indexer can only be removed with the old one's own ack, so the
   move stays `retiring` until the old computer has confirmed each (checked through the linearizer's
   indexers; tests `tests/unit/device-move-autobase.test.js` with real Corestores), then `retired`.
   The old computer's **Personal Space** becomes this computer's: when it is the Vault's Personal,
   `filesystem.adoptPersonalRoot` makes it hyper://private/ here (after copying in what this
   computer's own Personal had), the duplicate Space is dropped (keeping Sessions), and Nomad asks
   for a restart (`device_move_restart`, cleared on the next start). Otherwise its files are merged
   into this one's.
7. **Erasing the old computer.** A retired computer shows only its card and **Erase Nomad's data on
   this computer**: it writes a mark and restarts, and the next start deletes everything in the user
   data folder before anything opens it (`app/bg/lib/erase-on-start.ts`; links are removed, never
   followed). Keychain entries stay; they can't be read without the files.

## Not moved

Browsing history, open tabs (each Device publishes its own), downloads, Linux machines and their
disks, and picked capabilities (`capabilities.json`, the user's shares to sites).

## Consequences

- Both computers must be on at once. A dead old computer can't be taken over; its drives are still
  on the user's other Devices, which can grant the new computer as before.
- The Vault isn't encrypted yet (ADR-0039 proposed), so the sealed handover is the only part of a
  move that a Peer or another reader of the Vault can't read, which is why the computer-only things
  are sealed and the file is deleted once opened.
