# AI Jobs run on a computer, and their results notify the phone through the Vault

**Status: Accepted.** 2026-10-30.

The user wants to tell the AI Sidebar "every morning at 8, sum up my unread Reader posts and send it
to my phone" and have that happen. A **Job** is a saved prompt that the user's AI runs by itself, by
hand or on a schedule. Each run's answer is kept, and a run can **notify** the user's phone. The
rules are in `shared/jobs.mjs`; the desktop side is `app/bg/ai/jobs.js` (store, scheduler, runner),
`runJobTurn` in `app/bg/web-apis/bg/ai.ts`, and My Library → Jobs; the phone side is
`mobile/backend/lib/vault-apps.mjs`, `mobile/components/Jobs.tsx` and
`mobile/lib/useJobNotifications.ts`.

## Decision

1. **Jobs and their runs are Vault records.**
   `/.vault/jobs/<id>.json` `{ type: 'nomad/job', id, title, prompt, source?, schedule, notify, enabled, device, space, createdAt, updatedAt, scheduleFrom }`
   and `/.vault/job-runs/<jobId>/<runId>.json`
   `{ type: 'nomad/job-run', id, jobId, title, device, trigger, startedAt, finishedAt, status, output, error?, notification }`.
   Every linked Device sees them, like Notes and Mods. A run's answer is the user's own content,
   the same as a Note, and it is capped (8,000 characters, the newest 10 runs per Job) so the Vault's
   log stays small. (Amended below: a Job keeps a longer history, and the user can clear it.) ADR-0013 keeps live chat off the Vault; a Job's run is a finished result, not a
   stream, so it belongs there.
2. **One Device runs a Job on its schedule.** `device` names it: the computer it was made on, until
   the user moves it ("Run it on this computer instead"). Two desktops never run the same Job twice.
   Any computer with an AI Runtime can run a Job by hand. The phone has no Runtime, so its "Run now"
   writes `/.vault/job-requests/<jobId>.json`; the Job's computer runs it when it sees the request and
   deletes the record. That works without AI sharing turned on and waits out a sleeping laptop,
   which a call over the AI Bridge would not.
3. **Schedules are local, and say what people say.** By hand; every N minutes (15 at least),
   optionally only between two times and on some weekdays; at one or more times of day on some
   weekdays; on days of the month (the last day too) at one or more times; once, at a date and
   time; or a five-field cron expression. All in the running computer's time zone.
   `normalizeSchedule` also reads phrases ("weekdays 9:00 and 17:00", "every 30 minutes from 9:00 to
   17:00", "last day of the month 18:00", "tomorrow 9:00", "in 2 hours", "0 8 * * 1-5"), so the AI
   can pass what the user said; My Library has a form per kind plus a "type it" box, and shows the
   schedule in words with its next three runs (`previewSchedule`). A schedule counts from when it
   was set (`scheduleFrom`), so a new or edited schedule never fires for a time already past. A
   time missed while the computer slept runs once when it wakes, not once per missed time. A
   one-time Job runs once at its time, however often it was run by hand before.
4. **A run is a turn on a new `job` stage** (ADR-0021): the user's own AI, with no tab and nobody
   watching. Of the personal capabilities it gets only listNotes, readNote, listReaderPosts,
   readReaderPost and notify (`JOB_CAPS`), plus the drive readers and fetchUrl, and it changes only
   what the Job was given (item 9). It asks no permission: `jobPermitFor` says yes to the Notes and
   Reader reads, which making the Job granted (through the `jobsWrite` permission or in My
   Library), and to the Job's own write grants, and no to everything else. A page's text a Job
   reads can talk it into calling only what it was given. It runs on this computer's Runtime only,
   never another Device's over the Bridge, and stops after its time limit (amendment below).
5. **Notifications.** `notify` on the Job is `always` (each run notifies with the start of its
   answer), `auto` (only when the run calls the `notify` capability, for "tell me if…" Jobs) or
   `never`. A failed run notifies too, once per streak of failures. The run record carries the
   notification it sends, so a notification is just data in the Vault.
6. **The phone shows what it hasn't shown.** On every Vault change, and when the app comes back,
   the phone asks for runs that finished after its mark (the newest `finishedAt` it handled, a
   desktop time, never the phone's clock) and posts a system notification for each
   (`expo-notifications`, local only). The first look starts from the newest run, so linking a
   phone doesn't replay old runs. Tapping one opens that run in the phone's AI Jobs screen. The
   phone asks for the notification permission once it sees a Job that notifies.
7. **The AI makes them.** `listJobs`, `saveJob`, `runJob` and `deleteJob` are personal capabilities
   behind two new permissions, `jobsRead` and `jobsWrite` (dangerous: a Job runs by itself and
   reads Notes and Reader). So the AI Sidebar, the phone's AI panel and the loopback MCP can all
   make one. A Job made from the phone runs on the computer that answered it.

8. **A Job can come from a drive.** `source` names a folder with `job.md` (a prompt) and/or
   `job.js` (a module in the `execute` format: `import { nomad } from 'nomad:runtime'` and a
   default-exported `main(params)`), or one of those files and the one next to it
   (`shared/jobs.mjs` `sourceFiles`). The module runs first, in the `execute` sandbox with the
   Job's capabilities (reads, plus `notify`), and gets `{ job, prompt, lastRun }`. With a prompt,
   the AI gets the module's result with `job.md` and the Job's own `prompt`; without one, the
   result is the run's answer and no AI runs, so a module-only Job works without an AI Runtime.
   - A source in a drive this Device can write (the user's own) is **live**: each run reads the
     files as they are then, so editing the drive edits the Job.
   - Anyone else's drive is **copied** into the Job record when it's added (`module`, `prompt`,
     `hash`, `copiedAt`), because a Job runs unattended with the user's Notes and Reader, and the
     drive's owner shouldn't be able to change what runs. Autobase drives have no version-pinned
     reads, so a copy is the pin. Each run also reads the drive and, when its hash differs, notes
     it on the Job (`changed`). My Library shows that version's files; "Use this version" saves
     exactly what the user looked at. The AI can add a source but can't take a newer version of
     a copy.

9. **A Job changes only what it was given (`writes`).** A Job may carry
   `writes: { drives: [{ url, draft }], notes, reader }` (`shared/jobs.mjs` `normalizeWrites`):
   - `drives`: up to 10 drives by key, each one this computer can write (`resolveJobWrites` resolves
     the user's names and checks `writable`). A drive grant turns on `writeDriveFile` and grants
     `modifyDrive:<key>` for exactly those keys. With `draft`, its writes stage in the drive's Draft
     (ADR-0012) for the user to publish; without, they go live. This is how a Job "updates a web
     page": the page is a hyper:// site, and the Job writes its files.
   - `notes` adds `writeNote` (`notesWrite`); `reader` adds `followFeed`, `unfollowFeed` and
     `markPostsRead` (`readerWrite`) (`WRITE_CAPS`).

   The grants are chosen when the Job is made or edited, never at run time. In My Library the
   user picks them in the editor ("What it can change"), so that is their yes. When the AI's
   `saveJob` adds a grant (a new drive, a drive moved from its Draft to live, Notes or Reader;
   `addedWrites`), the user is asked each time with the `jobWrites` permission, which names the Job
   and lists what it may change; a no saves nothing. The same grants bound a `job.js` module.
   Each run records what it changed (`changes`: the files it wrote, and each Note or Reader change),
   kept even when the run fails partway, and My Library and the phone show them under the run.
   Clicking and typing on web pages (ADR-0028) stayed out at first, since it needs a tab and the
   user watching. ADR-0038 adds it: the user watches one run (Run with me) and allows each site.

## Consequences

- **No push server.** The phone learns about a run when its Vault syncs: while the app is open, or
  in the background as long as Android keeps it running. Otherwise the notification shows the next
  time the app opens. A real push (FCM/APNs) needs a relay outside the user's Devices, or a
  periodic background task that wakes the Bare backend to sync; either can feed the same records.
- **The computer must be awake.** A Job is due on a laptop that sleeps through 8:00 runs when it
  wakes. `ai_keep_awake` (ADR-0013 amendment) is the only thing that holds it awake, and only while
  AI sharing is on.
- A Job with a live drive grant changes that drive with nobody watching, and replicates the change
  to the drive's readers. A Draft grant is the safer default; the editor starts a new drive there.
- Writing to an http(s) service needs credentials, which Jobs don't have yet. A secrets store can
  add that as another grant of the same shape.
- The run's prompt has no chat history, so the AI writes it as a complete instruction (the
  `saveJob` description and `PERSONAL_PROMPT` say so).
- A copied source makes the Job record as big as its files (32,000 characters of module and 8,000
  of prompt at most). Live sources store only their URL.

## Amendment: run history (2026-11)

The user wants to see a Job's last result and its errors over time, and to clear that log.

- **A Job keeps its newest 50 runs** (`KEEP_HISTORY`). The newest 10 (`KEEP_RUNS`) keep their whole
  answer; an older run is rewritten **trimmed** (`trimRun`): `output` becomes `''`, a 300-character
  `summary` of it stays, with `trimmed: true`. Its status, times, error, changes and notification
  stay, so the log still says when it ran and why it failed. `afterRun` in `shared/jobs.mjs` works out
  what to keep, trim and delete after each run; the Vault's log grows by small records only.
- **Clearing the history** (`clearHistory`) deletes every run of the Job, from any Device that can
  write the Vault (My Library's **Clear history**, the phone's **Clear**). The Job record gains
  `cleared: { at, lastRunAt }`: `dueAt` counts from `lastRunAt` when no run is newer, so a cleared
  Job doesn't run again at once for a time it already ran, and a one-time Job doesn't run twice.
  `makeJob` keeps the field on later edits. A failed run after a cleared history notifies, as the
  first failure of a streak does.
- My Library and the phone show the history with a count of runs and failures, an All / Failed
  switch, a search over answers and errors (the shared search rule of Notes and Reader), each run's
  duration and Device, and a failing Job's last error on its row in the list. The phone's search
  sits in a full-screen Modal, so it pads the page by the keyboard's inset (`KeyboardInset`).

## Amendment: time limit (2026-11)

A run used to stop after 10 minutes, which cut off long Jobs (a big site update, many pages) and
runs the user was watching live.

- **A Job has a time limit**, `timeLimit` in minutes on its record: 1 to 480, default 30
  (`DEFAULT_TIME_LIMIT`, stored only when it differs, so older Jobs get the default).
  `normalizeTimeLimit` and `timeLimitOf` in `shared/jobs.mjs` check and read it. My Library's
  editor offers 10 minutes to 8 hours; the AI's `saveJob` takes `timeLimit` too.
- **It counts only while nobody watches.** Jobs run one at a time, so a run that never ends would
  hold up every other Job; a run the user watches is one they can stop. While a window follows the
  run in its AI Sidebar (Run with me, or Watch on a run going on), `job-chat.js` calls `onWatch(true)`
  and `jobs.js` holds the limit off. When the last such window closes, the limit starts again from
  then. The Jobs page's live view says which applies.
- A run that hits it fails with an error naming the limit and the two ways around it.

## Amendment: suggested Jobs and secrets, and Jobs that post in a chat (2026-12)

The user wants the assistant to offer a Job or a secret when one would help, and a Job to report
in a particular chat rather than only in its history and a notification.

- **The assistant suggests; the user makes it.** In the AI Sidebar the model has `suggestJob` and
  `suggestSecret` (`gates: { personal, suggest }`, `suggest` only on a turn that draws GenUI, never a
  Job, a page, the phone or another program over the loopback MCP). Neither saves anything or asks
  a permission: `app/bg/ai/suggest-tools.ts` checks the suggestion as it would be saved (rules
  `app/lib/ai-suggestions.ts`), resolves drive names and a channel, and sends a `suggest` tool
  event; the sidebar draws a card under the answer and keeps it on the message (`suggestions`, each
  with its card `state`), so a saved chat shows it again.
  - A Job card shows the schedule, notifications, everything `writes` lets it change, the secrets it
    may use and where it posts. **Create Job** (`aiShell.acceptSuggestion`) checks it again and saves
    it with no prompt: the click is the user's yes to what the card shows. Secrets it names that the
    user has are let to the Job (`setJobGrant`).
  - A secret card's **Add secret** opens My Library → Secrets with the name, hosts and where it goes
    filled in (`secretFormUrl`, `?new=1&name=…&hosts=…&in=…&field=…&format=…&job=…`). The user pastes
    the value there; it never passes through the chat, the sidebar or the model. The card turns to
    "Saved in Secrets" once the name exists (`aiShell.secretStatus`, names only).
  - `saveJob` stays for a Job the user asks for, and still asks.
- **A Job can post each run** (`postTo` on the record, `normalizePostTo`; which runs post is
  `postsRun`: every good run, or only notifying ones for `notify: 'auto'`, a failure once a streak,
  nothing the user stopped). `app/bg/ai/job-posts.ts` posts after the run is saved.
  - In an **AI chat** (`postTo.chat: { id, space, title }`): the answer is appended to the chat's
    file in its Space's Root Drive as `{ role: 'assistant', content, jobPost }`
    (`shared/ai-chats.mjs`), and every sidebar is told (`ai-chats-changed` with `posted`), so one
    showing the chat adds it and saves it, after the answer it is writing if any. The model reads it
    with a line saying it's the Job's (`historyContent`). The AI ties a Job to the chat it is in with
    `saveJob({ chat: 'this' })`, or a card's "Posts each run in this chat".
  - In a **Space Chat channel** (`postTo.channel: { space, id, name, spaceName }`): the run is the
    user's message there with `ai: 'job'` and `job: { id, title }` (`shared/space-chat.mjs`,
    `space-chat.ts postFromJob`), mentioning nobody. This changes ADR-0051's "the AI never posts in
    the chat" for one case: only **the user** picks the channel, in My Library's Jobs editor
    (`nomad.vault.jobChannels`) or with a click on a card that names it. The AI's `saveJob` can't set
    or change a channel.
  - A post that fails is logged; the run's answer is in its history either way.
