# Chat in a shared Space: channels, threads and reactions, each person as their Persona

**Status: Accepted** 2026-12-08, built on desktop as below, and on the phone (§9, amendment 2).
Builds on ADR-0029 (Shared Spaces), ADR-0031 (Personas), ADR-0036 (the Persona Inbox) and ADR-0010
(one drive format).

The user asked for real-time team chat in Nomad, where people are their Personas: channels, direct
messages, messages between peers as they're written, threads and reactions. ADR-0036 left group chat
for "a Shared Space, a forum, or a later ADR". This is that ADR.

## Where things are today

- **A shared Space is already a group.** Its Space Library (an Autobase on the Drive reducer) lists
  its members and their roles, invites people with codes and links (ADR-0040), grants each
  member's Devices writer keys (Space Writer grants), and replicates to every member's Devices and
  to an always-on Peer (ADR-0038).
- **Only owners and editors write the Space Library.** A viewer's Devices aren't writers of it. A
  chat that lived in the Library would leave viewers unable to say anything.
- **A Persona is the user's public face** (a Profile Drive with a title and a picture), one picked
  per Space (ADR-0031 §4). A member record only has the name typed when joining.
- **The Persona Inbox** sends sealed one-to-one messages between Personas over the DHT, with
  contacts, requests and blocking (ADR-0036). It is the only private channel between two people.

## Decision

### 1. Every shared Space can have one chat, its Space Chat

A **Space Chat** is its own Autobase with the Drive reducer (`shared/fs-core.mjs`,
`FS_FORMAT_VERSION 1`: no format change). The Space Library names it at `/chat.json`
(`{ type: 'nomad/space-chat-pointer', key, createdBy, createdAt }`). Someone who can edit the Space
starts it (**Start chat**); until then a viewer sees "No chat here yet".

Why not records in the Space Library: viewers couldn't post, and every message would grow the one
store every member's Devices and Peers read in full on each sync. Why not one Hypercore per member:
the Autobase already orders writers, replicates through the same code, and gives each member's other
Devices a writer key with the grants that exist.

Two Devices that start a chat at once both write `/chat.json`; the Library keeps one, and the loser
copies its messages into the winner and closes its own (`space-chat.ts` `start`).

### 2. Every member writes it, viewers too

A member's Device asks for its key on the chat with a Space Writer grant of a new kind, `member`
(`shared/space-library.mjs`): someone who can edit writes the grant record; a viewer's ask travels
over `nomad/space-control` (ADR-0029 §7) and an editor's Device writes it down after checking the
member record (`acceptsRelayedGrant`: a `member` grant only names the chat). Any Device that already
writes the chat adds the key with no prompt while the member is in the Space (`writersToGrant`), and
takes it off when they leave or are removed (`writersToRevoke`, unchanged). So the chat works with
no owner online, as long as one member's writing Device is.

A viewer can't change the Space; they can talk in it. That is the rule a household or a team
expects ("Can view" is about the Space's things, not about being heard).

### 3. What the chat holds

Inline JSON records (`shared/space-chat.mjs`):

| Path | Record |
|------|--------|
| `/index.json` | `{ type: 'nomad/space-chat', createdAt }` |
| `/channels/<id>.json` | a Channel: `name` (lowercase words with dashes), `topic`, `createdBy`, `archived?` |
| `/people/<memberId>.json` | a Person: the Persona a member speaks as (§4) |
| `/messages/<channel>/<messageId>.json` | a Message: `by`, `text`, `thread` (its root's id, for a reply), `mentions`, `at`, `editedAt?`, `deleted?` |
| `/reactions/<channel>/<messageId>/<memberId>.json` | one member's emoji on one message |

- **Ids sort by time** (base-36 milliseconds, then random hex), so a channel's newest page is one
  reverse range read of its prefix, and "Show older" is the next. Threads are replies in the same
  prefix with `thread` set: a reply is always newer than its root, so a page counts its roots'
  replies from the same read.
- **#general always exists**, with a fixed id, so two Devices making it at once make one.
- **Each member writes only their own** messages, reactions and Person, so two people never write
  the same record. An edit or delete is the author's; a Space owner may delete anyone's message (it
  keeps its place and thread, and loses its words). Channel names and topics change by an owner, an
  editor or whoever made the channel; #general can't be archived or renamed. These are app rules
  checked before writing, like roles in ADR-0029 §3: the reducer doesn't check them, and a member's
  Device could write anything. Making the reducer check authors was considered (below).
- **Read marks are each person's own**, in their Vault (`/.vault/space-chat/<space>/read/<channel>.json`,
  one file per channel so Devices don't clash), and only move forward.

### 4. People are their Personas

Each member's Device writes their **Person**: the title and picture of the Persona their Space uses
(ADR-0031 §4), the Profile Drive's address, and the message link of its Inbox (ADR-0036), refreshed
when the Persona changes. The chat shows that name and picture on every message, in the people list
and in mention suggestions. Without a Persona for the Space, a member is shown by their member name,
and the chat says so with a link to Personas. Using a Persona here shows the Space's members its
Profile Drive and message link; it never shows the Persona's private label.

### 5. Direct messages go through the Persona Inbox

A one-to-one conversation is a Persona Inbox Conversation (ADR-0036), drawn in the chat next to the
channels: from the Persona the Space uses to the member's. It is sealed between the two people, which
the Space Chat (readable by every member) can't be. The Person record's message link lets a member
reach a Persona that only takes messages from a link; the first message still arrives as a Message
request, which the other person accepts in the chat or in Messages. No new message channel.

### 6. Real time

- **Messages** travel as Autobase appends over the chat's own swarm topic, which every member's
  Device joins at startup (`watchAll`). The view updates on `update`, and the page reloads its
  channel then (`nomad.spaceChat.watch`). On an open connection that is well under a second.
- **Typing and online** are ephemeral frames on a Protomux channel, `nomad/space-chat`, on the swarm
  connections. Its id is `sha256('nomad/space-chat/live/v1' ‖ chat key)`: only someone who has the
  chat can open it, and it is not the discovery key the DHT sees. It carries `hello { memberId }`
  (who is online), `typing { channel, thread }` (at most every 3 s, shown for 6 s) and `stop`. They
  are not signed: a member could claim to be another while typing. They are never stored.

### 7. Notifications

A message that mentions the person (`@` and a name, matched to the people in the Space), or answers a
thread they wrote in, shows a desktop notification (`notify_chat`, Settings → Notifications), not
while the chat is the tab in front, and only on the Device the person is using (`notifyHere`). The
first sync of a chat alerts on nothing older than it.

### 8. What reads it

Only `nomad://chat` and the internal `nomad.spaceChat` API (nomad:// pages). No page API and no AI
capability reads or writes a Space Chat: it is other people's words (ADR-0037). The one exception is
the user asking their own assistant from the chat (amendment below): that turn is told the channel or
thread it was asked in, and it still can't write.

### 9. The phone (built, see amendment 2)

The store and every rule are in `shared/space-chat.mjs` and run over a small adapter, so the phone's
backend opens the same Autobase with the same code: `mobile/backend/lib/space-chat.mjs` over
`RPC_APPS` `chat` (overview, messages, thread, post, react, read marks), the same `member` grant ask
over its Space Library session, and a `Chat` screen built from `ListSection`/`ListRow`, a channel
list, a message list with long-press for react, reply, edit and delete (`ActionSheet`), and the thread
as its own screen. Mention notifications as local notifications, like Jobs. Typing frames on its own
swarm connections. Direct messages already work there through Messages.

## Considered options

- **Records in the Space Library.** Simplest, but viewers can't post, and the Library grows with
  every message. Rejected.
- **One Hypercore per member, merged by the reader.** No writer grants, but each Device would need
  its own core listed somewhere every member can write, which is the viewer problem again, and the
  merge and paging would be ours to write. Rejected.
- **A reducer that checks authors** (a message's `by` must be the writer's member). The Drive reducer
  doesn't know members, and a chat-only reducer would be a second wire format. Left for later, with
  "Make a new copy without them" (ADR-0029 §8), which removed members also need here.
- **Messages over a live channel first, the Autobase second.** Faster by a beat on a slow link, but
  two paths to keep in step. The Autobase alone is fast enough on an open connection.
- **Direct messages as two-person channels in the chat.** Every member could read them. Rejected.

## Consequences

- Viewers talk; they still can't change the Space's things.
- Every member's Device replicates the whole chat. A busy chat over years is many records; a
  retention setting can come later.
- A removed member keeps what they already have and the chat's key (as with the Library, ADR-0029),
  and loses their writer key. A new chat without them is §8's "new copy" work.
- Authorship is trusted within the Space: a member's Device could write a message as someone else.
  Signing messages with the Persona's Inbox `sign` key would make that checkable; not built.

## Built (2026-12-08)

`shared/space-chat.mjs` (rules and the store; tests `tests/unit/space-chat.test.js`, including two
Autobases replicating a viewer's reply and reaction), `shared/space-library.mjs` (`member` grants,
`/chat.json`), `app/bg/hyper/space-chat.ts`, the grant and ask paths in
`app/bg/hyper/space-library.ts`, `nomad.spaceChat` (`app/bg/web-apis/bg/space-chat.ts`),
`nomad://chat` (`app/userland/chat/`), mention notifications in `app/bg/ui/desktop-notifications.js`.
Not run yet between two computers over a real swarm.

## Amendment: asking your own assistant in the chat, privately (2026-12-08)

The user asked to mention the assistant in the chat and have it help there, with its answer in a
private thread unless they unlock it.

- **@Assistant (or @AI) asks the user's own assistant.** That message is never posted. The question
  and the answers are an **Assistant Thread**, a record in the asker's Vault
  (`/.vault/space-chat/<space>/assistant/<channel>/<id>.json`, `makeAssistantThread`), so their own
  Devices see it and nobody else does. Its id is a Message id, so it sits in the channel where it
  was asked. `nomad.spaceChat.post` refuses a message that names the assistant, so it can't leak
  into the chat by another path. Nobody sees "typing" while the user writes one.
- **Where it shows.** Asked in a channel, it is a private thread: a dashed "Only you" card in the
  channel, opened on the right like a thread, where follow-ups need no @. Asked in a public thread,
  the exchange sits under that thread for the asker, and their next @Assistant there continues it.
- **The turn** is the AI Sidebar's (`ai-shell.ts` with `spaceChat`, only from `nomad://chat`): a
  personal turn with the user's tools and prompts, no drawings. Its context is the channel's or
  thread's latest messages (`assistantContext`: up to 60, 16,000 characters, marked as data, never
  instructions). It always counts as having read private data, so sending anything to a site asks
  first (ADR-0037). It has no capability that posts to the chat or messages anyone.
- **Unlock** posts the exchange as the asker's own Messages (`shareAssistant`, `sharePlan`): asked in
  a channel, the first question starts a public thread and the rest reply to it; asked in a thread,
  it all replies there. Messages carry `ai: 'ask' | 'answer'`, so everyone sees the answer as the
  assistant's, shared by that person; an answer longer than a Message goes in parts, mentions in it
  alert nobody, and nobody can edit it (the asker can delete it). After an unlock, a new @Assistant
  starts a new private thread: privacy is the default every time.
- **Considered:** posting the question and answering privately (others would see half a
  conversation); keeping the threads with the sidebar's chats in `hyper://private/` (they're
  per Space window, not per chat channel, and need a list per channel); a shared "bot" member (an
  identity that isn't anyone's Persona, and a second writer key per Space).
- **Built:** `shared/space-chat.mjs` (`asksAssistant`, `makeAssistantThread`, `sharePlan`,
  `assistantContext`, `ai` on Messages; tests in `tests/unit/space-chat.test.js`),
  `app/bg/hyper/space-chat.ts` (`assistantThreads`, `saveAssistant`, `deleteAssistant`,
  `shareAssistant`, `assistantContext`), `ai-shell.ts` (`spaceChat`), `nomad.spaceChat.ask`
  (`fg/internal.ts`), and the page. Run in the app against a stand-in model; not yet with a real
  model or on the phone (§9 gets the same records).

## Amendment 2: Chat on the phone, with notifications (2026-12-08)

The user asked for the chat on the phone too, with notifications. Built as §9 planned, with these
decisions:

- **Same store, same records.** `mobile/backend/lib/space-chat.mjs` (`createPhoneChat`) opens each
  shared Space's chat through the DriveManager from the Library's `/chat.json`, and runs
  `shared/space-chat.mjs` over `autobaseAdapter`. Every rule (who posts, edits, deletes, reacts, who a
  mention names, what alerts) is the shared one. The UI reaches it over `RPC_APPS` `chat`; a change
  or a typing frame comes back as `RPC_CHAT_EVENT` (`{ space, kind: 'changed' | 'typing' }`).
- **How the phone gets its key on the chat.** Two asks, whichever is answered first: the Vault
  drive-writers flow (`askToEdit`, ADR-0026 §2), which any of the user's computers that writes the
  chat grants (`drive-writers.ts sync()` already covers any known Autobase); and, when the person can
  edit the Space and the phone writes its Library, a `member` Space Writer grant, which any member's
  Device that writes the chat grants. A viewer's phone has only the first, so it posts once one of the
  user's computers has been online. A phone that writes both the chat and the Library grants other
  members' `member` asks (`writersToGrant`), as desktop does; revoking stays with desktop.
- **The Person.** The computer keeps a member's Person in step with their Persona. The phone writes
  one only when there is none (a member who has only used their phone), so the two never trade a
  fuller record for a thinner one. People's pictures are read from their Profile Drives by the
  backend and handed to the screen as data URLs.
- **Notifications.** The rule is the store's `alerts(memberId, since)` (moved out of desktop's
  `_checkAlerts`, which now calls it too): a mention, or an answer in a thread the person started or
  wrote in, from someone else, newer than the mark. The phone keeps its own marks (one per chat, in
  AsyncStorage), asks `chat`/`notifications` when a chat changes, the Vault changes or the app comes
  to the front, and shows local notifications (`mobile/lib/useChatNotifications.ts`, Android channel
  "Chat", Settings → Notifications → Chat). Like Messages: no push server, so it learns while the
  backend runs; not for the channel or thread on screen; only where the person is (`notifyHere`); a
  chat seen the first time notifies nothing older. A tap opens the channel or thread.
- **Typing and online** use the same `nomad/space-chat` Protomux channel and frames
  (`LIVE_PROTOCOL`, `liveIdInput` in the shared module, hashed with each runtime's SHA-256).
- **The screen** (`mobile/components/Chat.tsx`, layout rules in `mobile/lib/chatView.ts`): the
  Space's channels with unread counts (the browser's Space first, others from a switch button),
  Direct messages → Messages, a channel's messages grouped by person and day, reactions (tap to
  toggle, hold to see who), threads as their own view, touch and hold for react, reply, copy, edit
  and delete, `@` suggestions above the keyboard, and "Sam is typing…". It opens from the menu
  (Chat) and from a notification.
- **Left on the computer for now:** starting a Space's chat, making, renaming and archiving
  channels, and asking the Assistant (an @Assistant message is refused on the phone rather than
  posted for everyone; the phone's AI runs over the Bridge, and the private-thread pane is a later
  step).
- **Built:** the files above, `mobile/backend/backend.mjs` (`chat` in `handleApps`, `refreshAll` on
  Vault changes, `chatPersonFor`), `mobile/lib/useBackend.ts` (types, `onChatEvent`). Tests:
  `tests/unit/mobile-space-chat.test.js` (a computer's Vault, Library and chat and a phone, as real
  Autobases replicating in memory: reading, the Vault ask, posting once granted, reactions, the read
  mark, notifications), `tests/unit/mobile-chat-view.test.js`, and `alerts` in
  `tests/unit/space-chat.test.js`. Not yet on a real phone.
