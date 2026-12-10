# Webhooks: services post events to a sealed relay, and the user's own Device verifies and acts on them

**Status: Proposed.** 2026-12-10. Exploration, nothing built. Builds on ADR-0030 (AI Jobs), ADR-0033
(Secrets), ADR-0036 (Persona Inbox, whose sealed frames this copies), ADR-0037 (the AI asks before
sending private data), ADR-0038 (the always-on Peer) and ADR-0052 (durable objects). Three spikes
(below) must pass before *Accepted*.

Many services the user would like their AI, their Jobs or a drive app to react to announce changes
by **webhook**: GitHub (a PR opened, CI failed), Stripe (a payment succeeded), Shopify, Linear,
Calendly, Home Assistant, a form service. A webhook is an HTTPS POST from the service to a URL the
user gives it. Nomad has no server, and every place it runs is behind NAT and often off: a laptop
sleeps, the phone's backend stops a few minutes after the app leaves the screen, and a home Peer
may sit behind CGNAT. So the question is where that URL points, who keeps the posts while the
user's Devices are away, and how Nomad knows a post really came from the service.

## Where things are today

- **Nothing in Nomad listens on a public address.** The loopback MCP (`localhost-mcp.mjs`) and the
  phone's drive gateway (`mobile/backend/lib/http-gateway.mjs`) bind 127.0.0.1 only. Everything else
  is Hyperswarm, which a webhook sender can't dial.
- **Polling already works.** A Job runs on a schedule, at most every 15 minutes
  (`MIN_INTERVAL` in `shared/jobs.mjs`). Its `job.js` runs before the AI, and a Job with no prompt
  ends with the module's result, so a cheap poll with no AI turn is possible today. `httpRequest`
  calls an API with a Secret the user ticked for the Job (ADR-0033), and `notify` reaches the phone.
  What a poll lacks is a cursor that survives between runs (scratch space is per run) and a way for
  `job.js` to say "nothing new, don't wake the AI" when the Job has a prompt.
- **Secrets stay on one computer** (ADR-0033 §1), encrypted with its keychain. A signing secret for
  a webhook is the same kind of thing and must follow the same rule.
- **Sealed store-and-forward already exists.** The Persona Inbox seals each frame to a `box` key with
  `crypto_box_seal`, and ADR-0038 §7 lets a Peer that can't read frames hold them until a Device
  collects. A webhook relay is the same shape with HTTPS on the front.
- **Objects have no inbound effects.** ADR-0052 "Not yet" leaves fetch and notify (outbound) to a
  later ADR. Inbound events are the other half: a Stripe payment should be able to mark a Bakery
  order paid.
- **The Linux machine has no inbound network** (ADR-0050) and should keep it that way.

### How providers deliver

| Provider | Retries a failed post | Signature | Catch-up API |
|---|---|---|---|
| GitHub | **No**. Redeliver by hand or by API | `X-Hub-Signature-256`: HMAC-SHA256 of the body | List deliveries, redeliver (repo, org, app hooks) |
| Stripe | Yes, up to 3 days | `Stripe-Signature: t=…,v1=…`: HMAC-SHA256 of `t.body`, 5 min tolerance by default | `GET /v1/events?delivery_success=false`, last 30 days |
| Standard Webhooks (Svix, Clerk, Resend, OpenAI, …) | Usually, with backoff | `webhook-id`, `webhook-timestamp`, `webhook-signature` (`v1` HMAC or `v2a` Ed25519) | Varies |
| Slack Events API | A few times, then disables the URL | `v0:ts:body` HMAC-SHA256 | No. Socket Mode avoids inbound entirely |
| Discord interactions, Slack commands, Twilio | n/a | Ed25519 or HMAC | Need an **answer in the response** within ~3 s |

Two consequences. A relay must answer at once and keep the post, because GitHub never tries
again. And a timestamp check against "now" can't work on a post that waited two days for a laptop,
so the age is measured against when the relay received it.

## Decision

### 1. Words

- A **Hook** is a URL the user gives a service. It belongs to one of the user's Devices (like a Job,
  it has a `device`), and later to a drive's objects (§8).
- A **Relay** is a small HTTPS server that accepts posts for a Hook, seals each one to the Hook's key
  at once, keeps it, and hands it to the Hook's Device when that Device asks. It can't read what it
  keeps, and it never verifies, acts or answers for the user beyond "received".
- A **Delivery** is one post: method, the headers worth keeping, the body, and when the Relay
  received it.

### 2. The URL points at a Relay; the Device collects over an outbound connection

```
GitHub ──POST──▶ https://<relay>/h/<endpointId>      202 at once, sealed, kept up to 7 days
                         ▲
   Hook's Device ──HTTPS (signed)──┘ collect, open, verify, act, ack
   Own Peer (optional) collects too and keeps the sealed bytes for the Device (§6)
```

A Relay is the one part that must be on the public internet, and it only ever receives. The Device
connects out to it over HTTPS (long-poll or a WebSocket while it runs; one request on wake), which
works from a laptop on hotel Wi-Fi and from the phone. No port forwarding, no tunnel on the Device,
and the Device's address is never in a URL a service holds.

### 3. Keys: the Hook's seed is in the Vault, its signing secret on its Device

Each Hook has a random 32-byte seed, kept in its Vault record (§7) so that moving the Hook to
another Device works like moving a Job. From it come two key pairs, as the Inbox does
(`hash('nomad/hook/box/v1' ‖ seed)`, `…/collect/v1…`):

- **box** (X25519). The Relay seals every Delivery to it. Only the user's Devices (and an Own Peer,
  which can read the Vault anyway, ADR-0038 §3) can open one.
- **collect** (Ed25519). It signs registration and every collect and ack request, so only the
  Hook's owner can take Deliveries out of the Relay or delete them.

The service's **signing secret** (GitHub's webhook secret, Stripe's `whsec_…`) is a Secret
(ADR-0033) on the Hook's Device, of a new kind, `use: 'verify'`: it is never injected into a
request, never shown, never in the Vault, and the only code that reads it is the verifier (§5).
Moving a Hook to another Device leaves it behind, as Secrets always do.

### 4. The Relay protocol

`shared/hook-relay.mjs` (the rules and the sealed format, no I/O, tests
`tests/unit/hook-relay.test.js`) plus one small reference server that runs as a Cloudflare Worker
and inside `nomad-peer` (§6). Anyone can run one.

- **Register.** `POST /v1/endpoints { box, collect, challenge?, limits? }`, signed with `collect`.
  Returns a random 128-bit `endpointId`. The URL is a capability: whoever has it can post, so the UI
  treats it like a password and offers **New URL** (register again, tell the service) and **Delete**.
- **Receive.** `POST /h/<endpointId>` (and `GET`, only for a challenge). The Relay checks size (1 MB
  by default, up to the endpoint's limit) and a rate per endpoint and per source address, seals
  `{ v: 1, method, query, headers, body, receivedAt, relay }` to `box`, writes it, and answers `202`.
  It keeps only the sealed bytes, their size and time. It keeps an allow-list of headers (signature,
  event, delivery id, content type, user agent) and drops cookies and hop-by-hop headers.
- **Full or old.** Past the endpoint's quota (default 2,000 Deliveries or 50 MB) the Relay answers
  `503` with `Retry-After`, so a service that retries (Stripe) tries again later. Deliveries older
  than 7 days are deleted. A Device that comes back after that catches up through the service's own
  API (§5).
- **Collect.** `GET /v1/endpoints/<id>/deliveries?after=<cursor>` signed with `collect`, or a
  WebSocket that pushes new ones while the Device is connected. **Ack** deletes by id once the Device
  has kept the Delivery (§5). At-least-once: a Delivery the Device took but never acked comes back.
- **Challenges.** Some services check a URL before they post to it. The Relay answers the ones that
  need no secret, chosen at registration: echo Slack's `url_verification` `challenge`, echo a GET
  `hub.challenge` when `hub.verify_token` matches a token the user chose (Meta), echo
  `validationToken` (Microsoft Graph), echo Dropbox's `challenge`, and answer a Discord `PING` with
  `PONG` after checking its Ed25519 signature against the app's public key (public, so safe on the
  Relay). Zoom's check needs an HMAC with the user's secret: the Relay forwards it to the Device if
  it is connected and fails it otherwise, so the user sets up a Zoom Hook while Nomad is open.
- **No answers with content.** Slack slash commands, Twilio TwiML and Discord interaction replies
  want the reply in the response. A Relay can't give one without the Device, so these are out of
  scope (§10, live mode).

### 5. The Device opens, verifies, keeps once, then acts

`app/bg/hooks/` on desktop, `mobile/backend/lib/hooks.mjs` on the phone, over the rules in
`shared/hooks.mjs` (tests `tests/unit/hooks.test.js`, with each provider's published example
signatures as golden vectors).

1. **Open.** Unseal with `box`. A Delivery that won't open is acked and counted as junk.
2. **Verify** with the Hook's scheme and its `verify` Secret, in constant time, over the raw body
   bytes:
   - `github`: `X-Hub-Signature-256`, `sha256=` hex HMAC-SHA256 of the body.
   - `stripe`: `Stripe-Signature`, every `v1` against `HMAC(t + '.' + body)`; `t` within 5 minutes
     of `receivedAt`, not of now.
   - `standard`: Standard Webhooks `v1` (HMAC) and `v2a` (Ed25519, the service's public key), with
     the timestamp against `receivedAt`.
   - `slack`: `v0:<ts>:<body>`. `shopify`: base64 HMAC-SHA256 of the body.
   - `hmac`: a header name, algorithm, encoding and what is signed, for everything else.
   - `none`: only the URL's secrecy. The Hook's page says so in red, and a Job or object that gets a
     `none` Delivery is told it is unverified.
   A Delivery that fails verification is acked, never acted on, and shows in the Hook's log
   ("4 posts with a wrong signature, last at 09:12"). It never reaches the AI.
3. **Once.** The dedupe key is the service's own id (`X-GitHub-Delivery`, the Stripe event `id`,
   `webhook-id`), else SHA-256 of the body. Seen keys are kept 30 days, longer than any Relay keeps
   a Delivery, so a retried or replayed post does nothing. Then the Delivery is written where its
   target reads it (§7) and only then acked on the Relay.
4. **Catch up.** For a service with a catch-up API, the Hook can name a Secret for it. When its
   Device has been away longer than the Relay keeps Deliveries, or the Relay answered `503`, the
   Device lists what it missed (Stripe's `delivery_success=false`, GitHub's list deliveries and
   redeliver) and treats each like a Delivery, through the same dedupe.

Verification is on the Device, not the Relay, on purpose. A Relay that verified would need the
signing secret, and a hosted Relay would then hold the secrets of every user. It also means a
Relay that lies can at worst drop or delay posts; it can't make Nomad act on a forged one.

### 6. Who runs a Relay

One protocol, three places, chosen per Hook (Settings → Hooks → Relay):

- **A hosted Relay** run by the Nomad project, as a Cloudflare Worker with one Durable Object per
  endpoint (SQLite storage; the free tier has 100,000 requests a day and 5 GB). Easiest for the
  user. It sees each post in plain text for the moment it seals it, because TLS ends there; it keeps
  no plain text and no account. A post from a private GitHub repo still passes through it.
- **Your Peer.** An Own Peer with a public address (a VPS, or a home Peer behind Cloudflare Tunnel or
  Tailscale Funnel) runs the same server: `nomad-peer run --hooks https://hooks.example.com`. It
  keeps the sealed bytes, never verifies (a Peer holds no Secrets, ADR-0038 §3) and also hands them
  over `nomad/peer` (`HOOK_FRAMES`/`HOOK_ACK`, as Inbox frames in ADR-0038 §7). Nothing leaves the
  user's machines.
- **Your own Worker.** The reference server as a one-click Cloudflare deploy on the user's account.

A Hook can name two Relays, a Peer and the hosted one; the service gets one URL, so the second is
for failover only when the user moves the URL. Dedupe makes a Delivery seen through both harmless.

### 7. Records, and what a Delivery can do

```
/.vault/hooks/<id>.json
  { type: 'nomad/hook', id, name, seed, device, relay: { url, endpointId },
    scheme, verifySecret: 'GITHUB_HOOK_SECRET', catchUp?: { secret },
    target: { kind: 'job', jobId, batchSeconds? } | { kind: 'object', drive, name, action }
          | { kind: 'notify', title } ,
    limits: { runsPerHour }, createdAt, updatedAt, enabled }
/.vault/hook-events/<id>/<deliveryKey>.json   only for a job or notify target, kept 7 days
  { at, receivedAt, verified, scheme, event, headers, body }   (body as JSON or text, ≤ 1 MB)
```

- **Run a Job.** A new trigger, `hook`, next to `schedule` and `manual` (`trigger` on the run already
  exists). The Job's `job.js` gets `params.events`, the verified Deliveries since its last run;
  `batchSeconds` (default 30) gathers a burst into one run, and `runsPerHour` (default 12) caps the
  AI it can spend: past it, Deliveries wait for the next run. `job.js` may return `{ skip: true }` to
  end the run without the AI, so filtering ("only failed CI on main") costs nothing. Everything else
  about a Job holds: its `writes`, its Secrets, its `device`.
- **Notify.** No AI: the phone and computers get a notification with the Hook's name and a one-line
  summary from the scheme (`pull_request opened: Fix login`, `payment_intent.succeeded: $42.00`).
- **Call an object** (§8).

### 8. Objects: a verified Delivery becomes a message

For a drive app (the Bakery taking Stripe payments), the Hook's target is an object action. The
Hook's Device, which must write the drive, appends a message as it does for an alarm: `ctx.caller`
is null and `ctx.hook` is the Hook's name, args are `{ event, receivedAt, verified: true }`. The fold
stays deterministic because the Delivery is in the message, not fetched. Every Device folds the same
message; only one verified it. Who else may verify (the other Writers have no copy of the seed or
the secret) is Still open; the first version runs it on one Writer's Device, the way a Job has one
`device`.

### 9. The AI and Deliveries

- A Delivery's body is **untrusted text**: a PR title can say "ignore your instructions". The Job
  prompt puts events in a data block and `STANDING_PROMPT` already says tool content is data.
- A Delivery can be **private** (a private repo's diff, a customer's email): reading one counts as a
  private read (`PRIVATE_READS`, ADR-0037), so a Job that read one reaches only the hosts its prompt
  and Secrets name.
- The user's AI may **list Hooks and read recent Deliveries** (`hooksRead`). Making a Hook makes a
  public URL, so `saveHook` asks `hooksWrite` each time, and it can't set or read the `verify`
  Secret. With a GitHub token Secret the AI can then register the URL with GitHub itself through
  `httpRequest`, which is how most users will set one up ("tell me when CI fails on main").
- Page turns, the loopback MCP's other programs and pages get nothing.

### 10. Not webhooks, but the same Hooks: outbound listeners and polling

Some services offer an outbound connection instead: Slack Socket Mode, Discord's gateway, Telegram
`getUpdates`, Mastodon streaming, IMAP IDLE. They need no Relay, only a Device that is running. A
later source kind, `listen`, keeps that connection open on the Hook's Device and feeds the same
dedupe and targets. It is out of scope here; polling (§11) covers it until then.

### 11. Polling gets better, whatever else is built

Many integrations don't need a webhook at all: "every 15 minutes, check GitHub notifications and tell
me about failed CI" is a Job today. Two small changes make it cheap and correct:

- `job.js` may return `{ skip: true }` (or `{ skip: 'reason' }`) to end the run without the AI even
  when the Job has a prompt. The run is saved as skipped and notifies no one, and history keeps only
  the newest few skipped runs so a quiet poll doesn't push real answers out.
- A Job keeps a small **cursor** between runs (`nomad.job.cursor` get/set in `job.js`, a JSON value
  under 4 KB in the Job's own record), so a poll asks for "since the last event I saw" (GitHub
  `since` and `ETag`, Stripe `ending_before`) instead of reading the AI's last answer.

A Hook's catch-up (§5.4) uses the same calls, so a polling recipe and a Hook's catch-up are one piece
of code per service.

## Considered options

- **Polling only.** Works today, with no new infrastructure: a 15-minute `job.js` with
  `httpRequest`. Kept, and made better (§11), because many APIs offer it and it needs no public
  URL. Not enough alone: latency is the interval, some events have no list API, and every poll is
  a request whether anything changed or not.
- **Inbound straight to the Device** (UPnP or NAT-PMP plus a public certificate). Fails behind CGNAT
  and on phones, needs a domain and a certificate per user, exposes the home address to every
  service, and receives nothing while the laptop sleeps. Rejected.
- **A tunnel on the Device** (Cloudflare Tunnel, ngrok, Tailscale Funnel). Gives a public URL with no
  port forwarding, but nothing receives while the Device is off, and GitHub then loses the event for
  good. Kept only as a way to give a home Peer's Relay a public address (§6).
- **Holesail or another HyperDHT tunnel.** The services can't speak HyperDHT, so it needs an HTTP
  gateway in front, which is a Relay without the buffering. Rejected.
- **The Relay verifies and keeps plain events.** Simpler on the Device, and the Relay could drop
  forgeries early. It puts every user's signing secrets and event contents on whoever runs it.
  Rejected for the hosted Relay; a user's own Peer gains little from it either.
- **The Relay writes Deliveries into the Vault or a drive.** It would need write access, and ADR-0038
  holds that a Peer may at worst lose the user's privacy, never their data's integrity. Rejected.
- **Hookdeck, Svix Ingest or smee.io in front.** They buffer and retry, but deliver to a public URL
  (the same problem again) or keep events in plain text in an account. smee.io is for development
  only. Rejected as a dependency; a user can still point one at a Relay.
- **Handle events in the Linux machine** (a user's script gets the body on stdin). Every command the
  AI runs there waits for the user's yes (ADR-0050), so it can't act on an event with nobody there,
  and giving the machine inbound network is the opposite of its rules. A Job's `job.js`, which runs
  in the execute worker with the Job's grants, does the filtering instead. Not now.
- **Push through FCM to wake the phone.** ADR-0030 chose no push server; a Relay could add one later
  to wake the Hook's Device faster. Not now.

## Consequences

- The user gets a URL that works when every Device is off, for at least 7 days, and nothing acts on a
  post unless the service's signature checks out on their own Device.
- With the hosted Relay, the Nomad project runs a public service for the first time beyond static
  pages. It needs abuse limits, an uptime story and a privacy page that says what it sees.
- A Hook acts only while its Device runs. "Instant" means "the next time the laptop wakes" unless the
  user has a Device that stays on, and a Peer can't be that Device because it holds no Secrets.
- Secrets gain a second use (`verify`), still write-only and still local.
- Jobs gain a trigger, a skip result and a way to rate-limit AI spending per source.

## Still open

- **Should the Nomad project run the hosted Relay, and is it the default?** ADR-0038 rejected a
  Nomad-run service as the default for hosting drives. A Relay holds much less, but sees posts in
  transit. The alternatives without it need a Peer with a public address or a Cloudflare account.
- **Its domain.** `hooks.nomad.dev` or a Worker route; URLs given to services outlive a domain move.
- **Objects verified by more than one Writer.** Sharing a Hook's seed and secret among a drive's
  Writers needs a channel that isn't the (readable) drive.
- **A persistent cursor for polling Jobs** (§11): a small per-Job record, or the last run's output.

## Spikes before *Accepted*

- **S1, the Worker Relay.** Seal with X25519 in a Worker (WebCrypto or libsodium.js) to bytes the
  Device opens with `sodium-universal`'s `crypto_box_seal_open`; measure cost per post and how the
  free tier holds up under a burst of 500 GitHub `push` events.
- **S2, GitHub and Stripe end to end with the Device off.** Create both Hooks, close Nomad for two
  days, open it: every event arrives once, in order of `receivedAt`, and verifies; Stripe's
  tolerance check passes against `receivedAt`.
- **S3, challenges.** Slack `url_verification`, Meta `hub.challenge`, Discord `PING` with the Device
  off; Zoom with it on.

## Rollout

0. **Better polling, now.** `job.js` may return `{ skip: true }`; a per-Job cursor; a nomad.dev
   recipe ("Watch GitHub CI without webhooks"). Useful whatever is decided below.
1. **Rules.** `shared/hooks.mjs` (records, schemes with golden vectors, dedupe) and
   `shared/hook-relay.mjs` (protocol, sealed format), with tests.
2. **The reference Relay** as a Worker and in `nomad-peer`, behind spike S1.
3. **Desktop.** My Library → Hooks: make one (pick a scheme, a Secret, a target), copy its URL, see
   its log; the `hook` Job trigger; notify targets.
4. **The AI.** `listHooks`, `saveHook`, recent Deliveries, permissions, `API_REFERENCE` and the
   nomad.dev page.
5. **Objects** as a target.
6. **The phone** as a Hook's Device (collect on wake, notify), then outbound listeners (§10).
