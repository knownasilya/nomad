# Auto mode: the assistant asks only before data leaves, and every prompt says what it is doing

**Status: Accepted** 2026-12-12. Builds on ADR-0019 (the AI and Notes and Reader), ADR-0021 (the
assistant is not tied to a tab), ADR-0028 (page control), ADR-0030 (Jobs), ADR-0033 (secrets),
ADR-0037 (sending private data asks first) and ADR-0050 amendment 1 (Linux commands).

The user asked for "auto mode in assistant with minimal prompts, only if sending data out", and for
the AI's prompts to "say what they are doing (very minimal like one sentence or less)".

## Where things were

The user's own assistant (the AI Sidebar, the phone's AI panel) asks a permission prompt the first
time it touches each kind of thing: reading Notes, writing Notes, Reader, the calendar, contacts,
Assets, the home page, Mods, Jobs, memories, each drive it writes, making a drive, clicking on a
site, each Linux command. Most of them keep a yes for the site in the tab (`persist: 'allow'`), but
the site changes as the user moves between tabs, and several are asked every chat (`aiCreateDrive`,
`assetsWrite`) or every time (`aiLinuxRun`). A chat that does real work asks a handful of times, and
most of those asks are about the user's own things on their own Devices.

The asks that protect the user from a page talking the assistant into something are fewer:
ADR-0037's `aiSendData` (a request to a host the user didn't name, once the chat read private data),
`aiSecretUse` (a secret goes to a site), the click confirms that buy, send, post or delete
(`aiPageAction`, `aiPagePlan`), and a Linux command while the machine has internet.

A prompt said what the assistant wanted (the permission) but not what for. "Let the AI assistant
read your Notes" doesn't say whether that is the packing list the user asked about.

## Decision

### 1. Auto mode is a switch on the sidebar and the phone panel

An **Auto** chip in the sidebar's composer (`app/fg/shell-window/ai-sidebar.js`, saved in
`ai_sidebar_prefs` as `auto`) and in the phone panel's (`mobile/components/AiPanel.tsx`, saved on
the phone as `hb:ai-auto`). It is off until the user turns it on, and stays as they leave it. Each
turn sends `auto`; `autoModeFor` (`app/bg/ai/auto-mode.ts`) honors it only on the `sidebar` and
`phone` stages. A page's `nomad.ai.chat()`, a Job, the loopback MCP's other programs, the drive
terminal (which has its own ask list, `webterm/js/lib/ai-run.js`) and the Space Chat's @Assistant
never run in auto mode. A phone turn says `auto` in its REQUEST; the Provider takes it only on a
personal turn, as it takes `privateData` (the Bridge admits only the user's own Devices).

### 2. What auto mode answers by itself, and what still asks

`runChat` wraps the turn's permission function with `autoPermit`. A permission in `AUTO_ALLOWS` is
answered `'auto'` without a prompt; everything else goes to the prompt as before. The list is
explicit, so a permission added later asks until someone puts it there on purpose.

Answered by auto mode (the user's own things on their own Devices):
`notesRead`, `notesWrite`, `readerRead`, `readerWrite`, `calendarRead`, `contactsRead`,
`assetsWrite`, `dashboardRead`, `dashboardWrite`, `modsRead`, `jobsRead`, `memoryWrite`,
`aiCreateDrive`, `modifyDrive:<key>`, `aiPageControl`, `aiLinuxGrow`, and `aiLinuxRun` while the
Linux machine has no internet.

Still asked in auto mode:

- `aiSendData`: a request that could carry what the chat read to a site (ADR-0037). Unchanged: it
  asks only after a private read, only for a host the user didn't name or allow for 3 months.
- `aiSecretUse`: a request with one of the user's secrets. The secret goes to a site, and the egress
  guard lets a secret's own hosts through, so this is the ask that covers what such a request sends.
- `aiPageAction`, `aiPagePlan`: a click that buys, sends, posts or deletes.
- `aiLinuxRun` while the machine has internet: a command can send anything on its disk or in a
  mounted drive. The prompt's "commands like this" and "all commands for this chat" still apply.
- `jobsWrite`, `jobWrites`: a Job runs later with nobody watching, and after a private read it can
  reach any host its prompt names. A yes outlives the chat.
- `modsWrite`: a Mod's script runs on every page of its site and can send what is there anywhere.
- `webmcpTools:<origin>`: a page's tools hand their arguments to that site's code. Asked once per
  origin before the turn, as before (it isn't routed through the turn's permission function).

A no the user set for good on the site (site settings, `0` in sitedata) still holds: auto mode
answers false there.

Auto mode keeps nothing. Its yes is for the turn: the engine never sees it, so no `persist: 'allow'`
grant is written, and page control doesn't store its 30-day site grant for an `'auto'` yes
(`bg/ui/page-control.js`). Turning auto mode off brings every prompt back.

Writes to the user's own drives and to their shared Spaces count as staying on their Devices: a
drive's peers, and a Space's members, already get what is written there whether the user or the
assistant writes it. A drive the user published is the exception this leaves open; see below.

### 3. Following a feed goes through the egress check

`followFeed` makes this Device, and the user's others, fetch the feed's URL from then on. A feed URL
can carry data in its query, so `runVaultTool` now calls the turn's egress check (`checkSend`)
before following one: after a private read, a host the user didn't name asks `aiSendData` first.
This holds in both modes.

### 4. Every prompt says what the assistant is doing

`execute` takes `doing`: a few plain words on what the step does for the user ("Checking tomorrow's
weather in Lisbon"). The standing prompt and the tool schema ask for it. `runChat` keeps the step's
`doing` (`activity`, set by `whileDoing` while the module runs) and `withDoing` adds it to every
prompt the step raises, as `opts.doing`; without one, it is what the code calls ("Running code to
fetch a web page", `tool-summary.mjs`). `doingOf` makes it one line of at most 120 characters with
no control or bidi characters. The step list in the sidebar and the phone shows it too.

Desktop's prompt (`app/fg/perm-prompt/index.js`) shows it first, with a robot icon, and a prompt with
a `doing` reads as the assistant's ("The AI assistant wants to:"), not the tab's site. The phone's
sheet (`AiPromptSheet.tsx`) shows it the same way; the Bridge's PROMPT frame carries it as `doing`.

`doing` is the model's own words, so it can be wrong or, after a hostile page, a lie. It sits above
the prompt, never in place of what the prompt says will happen (the host, the request, the command),
and never changes what is allowed.

### 5. A Linux line that only reads never asks

Asked the same day: "readonly commands in the current drive shouldn't even give a prompt if read
access was already granted (and especially write access)". The AI reads any of the user's drives
with `readDriveFile` without asking, so a Linux line that can only read is no more than that.
`readOnlyLine` (`app/lib/command-prefix.ts`) says a line only reads when every command in it is a
reading program (`ls`, `cat`, `head`, `grep`, `rg`, `find`, `wc`, `du`, `stat`, `tree`, `sort`,
`jq`, `git status|log|diff|show|ls-files|blame`, …) with none of the options that make one write or
run something (`sort -o`, `find -exec|-delete|-fprint`, `rg --pre`, `git --output`, `date -s`), no
redirect into a file, nothing run from inside (`$(…)`, backticks), no `sudo` and no variables set
before the program. Such a line can't change a drive, run another program or reach the network.

`runLinux` runs it without asking, in both modes and whatever the network setting, with its drive
mounted read-only even when the model asked for `write`. The drive terminal's AI runs `linux` with
such a line at once, as it does `ls` (`classifyAiLine`'s `readOnlyShell`). Anything else asks as
before.

One way around it stays: a program an earlier, allowed command replaced (`cp x /usr/bin/cat`) runs
under the reading name. The machine is the user's, and a command that does that was allowed by them
(or by auto mode while the machine had no internet); turning the internet on is the user's step.

## Consequences

- A chat that reads and edits the user's Notes, drives and home page runs with no prompts in auto
  mode; one that then sends something to a site the user didn't name still stops and asks.
- A hostile page can make an auto-mode assistant change the user's own things without a prompt
  (write a Note, overwrite a drive file, remember something). Those changes stay on the user's
  Devices and are visible in the chat's steps; drive edits can be reverted in the sidebar and in
  Version history. It still can't send what it read to a host the user didn't name, use a secret,
  submit a form, or set up a Job or a Mod without the user's yes.
- **Open:** a drive the user published (Listed, ADR-0014, or one whose key they gave out) is written
  without asking in auto mode, so what the assistant writes there reaches its readers. A later
  amendment can ask for `modifyDrive` on a Listed drive, or on any drive after a private read when
  the drive isn't the one the chat read from.
