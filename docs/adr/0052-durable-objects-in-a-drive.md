# Durable objects in a collaborative drive (nomad.objects)

**Status: Accepted** 2026-12-08, built as below on desktop. Builds on ADR-0010 (the drive API),
ADR-0025 §5 (Writer proofs) and the peersockets rooms. The declarative language that would compile
to it is issue #258, not this ADR.

A drive app that keeps shared state (orders, a booking sheet, a game) has two choices today: every
page edits files and hopes the last write is right, or one person's page acts as a server while it
is open. Neither gives the app what a Cloudflare Durable Object gives a web app: one place where
actions run in order, state that outlives any page, and timers that fire on their own.

A proof of concept (2026-12-05, plain drive files) showed the shape works on Autobase drives: each
Writer appends messages, everyone folds them in one order, and the lowest online Writer runs timers.
It also showed that wall-clock order breaks causality, so messages carry a Lamport `seq`.

## Decision

1. **An object is code plus messages in a drive.** Its code is `/objects/<name>.js`, an ES module
   whose default export has `initial`, `actions` and an optional `view`. Its history is one file per
   message at `/.objects/<name>/<writerKey>/<seq>-<id>.json`. No new Autobase, reducer or wire
   format: the drive's fs reducer carries it, so it replicates, versions and syncs like any file.
2. **Every Device folds the same messages in the same order.** Messages sort by `(seq, at, writer,
   id)`; `seq` is one more than the highest the sender had seen. The first copy of an id wins. A
   message that sorts before what was applied folds the whole history again. Changing the code does
   too: the state is always the current code over all messages.
3. **A message names its real sender.** Each is signed with the writer key of the Device that
   appended it, over `SIG_CONTEXT` + canonical JSON. A message is used only if its signature checks
   against that key's signer and the key is, or was, in the drive's writer set, and its path is the
   one its fields give. `ctx.caller` is that key, or null for a visitor's relayed call or an alarm.
4. **The code runs in QuickJS, not in Node.** The code comes from drives, often other people's, and
   Node's `vm` is not a security boundary. QuickJS compiled to WebAssembly
   (`quickjs-emscripten-core` with the release-sync wasm file) runs it with no I/O, no timers, no
   network and no host objects. Date is the message's time and Math.random is seeded by its id, so
   the fold is deterministic. A call has a budget counted in QuickJS's interrupt checks (so the same
   code stops at the same step on every Device), a 3 s time limit as a last guard, and a 64 MB
   memory limit. A throw, an async action or a blown budget refuses the message everywhere.
5. **Alarms are state, fired by a Writer.** `ctx.schedule(at, action, args, key)` keeps an alarm in
   the fold. When one is due, the host (the lowest Writer key online with the object open, from
   Writer proofs on its `nomad/object` channel) appends a message for it at once; any other Writer
   does after a 30 s grace. The fold applies an alarm message only while that exact alarm is
   pending, so a second copy does nothing and the host election only saves duplicates.
6. **Visitors relay.** A Device that doesn't write the drive sends its call over the object's channel
   to the lowest Writer online, which appends it as `relayed` (30 a minute per peer). With no Writer
   online the call fails.
7. **A Device that writes the drive keeps its objects running.** It lists them in
   `<userData>/objects.json` and opens them at start, so alarms fire and visitors are served with no
   page open.
8. **Pages only, own drive only.** `nomad.objects.get(name)` works on a collaborative drive's own
   pages, like `nomad.peersockets`. No AI capability, and no other drive's objects.

## Not yet

- The phone doesn't run objects (it would need QuickJS in Bare, and a background host).
- Effects beyond alarms (fetch, notify): they need ADR-0037's per-host asks and an at-least-once
  outbox.
- Snapshots: an object folds its whole history when it opens. Fine for thousands of messages, not
  for millions.

## Amendment 1 (2026-12-08): the Objects Inspector

`nomad://objects` is devtools for objects, on the internal `nomad.objectsDevtools` API
(`bg/web-apis/bg/objects-devtools.ts`, nomad:// only). It lists the objects this Device opens or keeps,
and for one shows its raw state (not `view()`'s), every message in fold order with what it did
(applied, refused and why, a stale or duplicate alarm), the pending alarms, the code and its load
error. Clicking a message shows the state right after it: `inspect(upTo)` folds again from the start
on its own copy and never touches the live fold. **Fire now** appends a pending alarm's message at once
(Writers only), and **Call** makes a call as this Device, the same path a page's call takes, so both
are real messages every Device sees. **Stop keeping** removes it from `objects.json`. Site info's Tools
menu on an Autobase drive with `/objects/*.js` opens it on that drive's objects (the one object, if
there is one).

