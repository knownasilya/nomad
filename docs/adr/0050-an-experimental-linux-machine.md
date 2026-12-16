# An experimental Linux machine in the desktop app

**Status: Experimental** 2026-12-07, built as below and off until the user turns it on. Builds on
ADR-0033 (things kept on this computer only) and ADR-0037 (private data and the network).

The drive terminal runs Nomad's own commands and the AI's `execute` runs JavaScript against
`nomad.*`. Neither runs a real program: no Python, git, pandoc or `sort | uniq -c`. A user who wants
one leaves Nomad for a shell, and the AI can't check or build what it wrote.

[unkernel](https://docs.unkernel.dev/) is a Linux kernel compiled to one WebAssembly module, with an
emulator for unmodified arm64 user programs, shipped as an npm package for Node 24 and browsers with
JSPI. Electron 45's Node has both. A spike (2026-12-07) booted it in Electron's Node in about 0.1 s
(0.7 s to the first command's output with Alpine and a disk), served a custom file system to it and
ran host-controlled commands. Plain computing is far slower than native there: a million-step `awk`
loop took 14 s in the cloud container the spike ran in.

## Decision

1. **One Linux machine per computer, in a utility process.** `app/bg/machines/index.ts` forks
   `machine-worker.build.js`, which boots unkernel with Alpine and a 4 GB sparse ext4 disk. It starts
   on the first command and stops after 10 minutes without one. The kernel is a wasm module in its
   own process: the guest reaches no host file or socket except what the worker hands it.
2. **Off by default, behind `linux_machine`** (Settings → Experimental). Nothing is downloaded and
   no process is forked until it is on.
3. **The runtime is downloaded, not shipped.** The package carries a GPL-2.0 kernel and Nomad is MIT,
   so the installer doesn't include it. Turning the setting on downloads one pinned release from the
   npm registry and its Alpine image from the project's GitHub release, each checked against a hash
   in `rules.ts` (`RUNTIME`, `DISTRO`), into `<userData>/machines/`. Only the files a boot needs are
   unpacked, with the package's licence files beside them. A new version is a new hash in a Nomad
   release.
4. **Its files stay on this computer:** runtime, image and disk. Never in the Vault, a drive or a
   Space. Reset removes the disk; turning the setting off leaves the files until the user deletes
   them.
5. **A run sees one drive, for as long as it runs.** The terminal's drive is mounted at
   `/drives/<first 8 of its key>` over unkernel's 9p server and served by the main process through
   the fs facade bound to the page that asked (`drive-fs.ts`), so the machine can do in a drive what
   that page can and nothing more: read-only when the user can't write it. `hyper://private/`,
   capability URLs and names are refused. `/.data/nomad/` (writers, invites) is hidden. A file is
   read whole on open and written whole on close, up to 64 MB. Writes are live, as the terminal's
   own `write` and `rm` are, and each shows in version history.
6. **No network unless `linux_machine_net` is on,** and then TCP to public addresses only
   (`netVerdict`): never loopback, private, link-local, CGNAT or the machine's own gateway. This is
   coarser than ADR-0037's per-host ask, which is why the AI's use is limited (below).
7. **The door is the drive terminal's `linux {line}`.** The whole line goes to `sh -lc` in the
   machine, so `;`, `&&`, pipes and `>` are the shell's. Output streams as text; escape codes are
   stripped, so full-screen programs don't work. One run is at most 10 minutes and 1 MB of output.
8. **The AI gets it only through the terminal, and always asks.** `linux` is in `CHANGE` in
   `webterm/js/lib/ai-run.js`, so a line the terminal's AI runs with `runTerminalCommand` waits for
   the user's yes with the line shown. The sidebar, Jobs, the phone and page turns have no way in.
   Nomad's capabilities are not reachable from inside the machine.

## Not decided here

- A capability for the sidebar and Jobs (`runLinux`). It needs ADR-0037's per-host asks on the
  machine's connections, a mount counted as a private read, and writes staged in the Draft.
- A machine per Space. One machine means a program installed for one Space is there for all; no
  drive stays mounted between runs, so drives don't leak across.
- A real terminal emulator (xterm.js) for interactive programs.
- A `nomad` command inside the machine (unkernel's host commands) for Secrets and capabilities.
- The phone. Bare has no JSPI.

## Consequences

- unkernel was first published on 2026-11-12. The setting says experimental and the code sits
  behind `bg/machines`, so it can be pinned, swapped or removed.
- A guest holds up to 1 GiB while it runs; the memory comes back when it stops.
- With the network on, a program can send out anything in the drive it runs in. The setting says so.

## Amendment 1 (2026-12-10): the user's own AI runs commands, after a yes for each

Ilya asked for the AI sidebar, the chat and the MCP to reach the machine, and then the phone. The
user's own AI gets a `runLinux` capability (`gates: { personal, linux }`; rules in
`app/bg/ai/linux-run.ts`, tests `tests/unit/linux-run.test.js`, run in `ai.ts`):

- **Who:** the AI Sidebar (and so the Space Chat's @Assistant, which is a sidebar turn), a CLI
  runtime's turn through the loopback MCP, other programs on the loopback MCP (`outside`), and the
  phone's AI panel, whose turn runs on the computer over the AI Bridge and so uses the computer's
  machine. The phone says it can show the prompt (`linuxPrompt` in its REQUEST opts); an older
  phone would show an unknown prompt as a drive edit, so it doesn't get the capability. Never a
  page's `nomad.ai.chat()`, a Job, or the drive terminal's own turn (it keeps `linux` where the
  user sees it). Only while `linux_machine` is on (`linuxTurn`).
- **Every command asks** (`aiLinuxRun:<n>`, not kept), showing the line, the drive and whether it
  can change files, and whether the machine has internet. In a sidebar or phone chat the prompt
  offers "Allow Linux commands for the rest of this chat" (kept in memory per chat). That offer and
  that grant don't hold when the machine has internet and the chat has read private data: the
  machine's connections aren't asked per host (§6), so then each command asks and the prompt warns
  that it could send the data anywhere. This stands in for ADR-0037's per-host asks.
- **A drive only when named:** `drive` mounts it at its folder (`folder`), read-only unless
  `write: true`, which also asks `modifyDrive` once a turn and needs the user to write the drive. A
  drive whose writes stage in a Draft (Draft Mode, every phone turn) mounts read-only: the machine
  writes live. Writes show in version history; they are not in the sidebar's Revert.
- **Private data:** `runLinux` is in `PRIVATE_READS`. Its output can be a drive's files or what an
  earlier run left on the disk, so later requests to sites the user didn't name ask (ADR-0037).
- The model reads the exit code and at most 20,000 characters of output (start and end kept).

Jobs still don't get it: nobody is there to say yes.
- **While it's off** (2026-12-10): a turn that would get `runLinux` is told the machine exists and
  is off (`LINUX_OFF_PROMPT`), so it points the user to Settings → Experimental on the computer
  rather than saying it has no terminal. Ilya hadn't turned it on and the phone's AI just said no.

## Amendment 2 (2026-12-11): a command writes into the Draft

On the phone, the AI made a model in the machine and could bring only its text files into the
drive: the drive staged in a Draft, `write: true` was refused there, and writeDriveFile took text
only, so it sent the PNG and GLB to Assets. Ilya asked for binary files in the Draft.

- A drive whose writes stage in a Draft (Draft Mode, every phone turn) now mounts **as its Draft**
  (`draft` in `drive-fs.ts` `createDriveOps`): reads see the Draft over the published drive, and
  with `write: true` every change stages there, any kind of file. A folder rename moves file by
  file. The run hears each changed path once with its bytes before (`onChange`); `ai.ts` sends a
  `write` event per file (`draft: true`), so the phone's Draft banner and the sidebar's undo have
  them, and drops from the Draft a path with no file in the Draft or the published drive (a
  temporary file made and removed). A Draft mount never shares the machine's mount with a live one.
- writeDriveFile takes `base64` instead of `content` for a binary file
  (`app/bg/ai/drive-write.ts`). A `write` event's `priorContent` is `{ base64 }` for a binary file,
  or `{ size }` alone past 1 MB, which the sidebar's Revert skips.
- A staged file is kept inline in the Vault at about 1.78 times its size, and a Vault block over
  16 MB can't replicate, so `stagePut` (desktop and phone) refuses a file over 8 MB
  (`shared/draft-rules.mjs`). Moving big files into a Draft blob core is the TODO in `drafts.js`.

## Amendment 3 (2026-12-11): allow commands like this one

Ilya asked for the AI's command prompts to "accept for current prompt and others that are similar",
so a chat that runs `git status`, then `git status -s`, then `npm test` doesn't ask each time. The
`aiLinuxRun` prompt now offers three answers in a sidebar or phone chat: only this time, **commands
that start with** this line's prefixes, or all Linux commands (the old box).

- **What "like this" means** (`app/lib/command-prefix.ts`, tests `tests/unit/command-prefix.test.js`):
  each command in the line has a prefix, its program, plus the subcommand of a tool that has them
  (`git status`, `apk add`), what a subcommand runs where it names it (`npm run build`,
  `docker compose up`, `gh pr list`), the script an interpreter runs (`python3 gen.py`,
  `python3 -m pytest`) or the package a launcher runs (`npx prettier`). A later line runs without
  asking only when every one of its commands has a prefix the user allowed, in the same drive with the
  same access (`linuxGrantScope`: none, read, write, or writes staged in its Draft, per drive URL).
- **Lines that never match**, so they always ask and offer only "all": anything that runs another
  command from inside (`$(…)`, backticks, `<(…)`, subshells, `xargs`, `env`, `timeout`, `sudo -u`,
  `sh -c`/`python3 -c`, `find -exec`/`-delete`), output written to a file with `>` (`/dev/null` and
  `2>&1` are fine), heredocs, variables set before the program, a program named by an expansion,
  options before a subcommand (`git -C`), and comments.
- **The prompt** (desktop `perm-prompt`, the phone's `AiPromptSheet`) shows the prefixes as code.
  On the AI Bridge, PROMPT keeps `similar` for the narrower choice and adds `wider` for the second;
  a yes with it is `allow: 'wider'` (`promptAnswer`). An older phone sees only `similar`, the
  narrower one. A line with no prefixes sends "all" as `similar`, as before.
- The rule above still holds: with internet on and private data read, nothing is offered and every
  command asks.
- **The drive terminal's AI** (`?`) gets the same for the commands that change the drive: **Allow
  `rm` for this chat** (key `a`) runs it and keeps the line's keys for that AI chat (`aiLineKeys` in
  `webterm/js/lib/ai-run.js`: each changing command's name, `>` for a write, and `linux` plus the
  shell prefixes, from `command-prefix.ts` bundled as `webterm/js/lib/command-prefix.build.js`).

## Amendment 4 (2026-12-11): a bigger machine, and the AI can ask for one

Ilya asked to "allow expanding linux resources/size, and allow ai to request to do it
automatically". The machine was fixed at 1 GiB of memory, one processor and the 4 GiB disk unkernel
makes from its template, which is too small for a compiler, a big `apk add` or a data set.

- **Three sizes, in Settings → Experimental** (`linux_machine_memory` in MiB, `linux_machine_cpus`,
  `linux_machine_disk` in GiB; rules in `app/bg/machines/resources.ts`, tests
  `tests/unit/machine-resources.test.js`). Memory is 512 MB to 4 GB: the kernel is 32-bit
  WebAssembly, and more takes unkernel's wasm64 build. It is offered up to half of the computer's
  memory. Processors are 1 to 16 (unkernel's `MAX_CPUS`), up to the computer's own; more than one
  loads the SMP kernel the bundle carries (`loadKernelModule(…, { smp: true })`), each processor a
  thread of the utility process. The disk is 4 to 128 GB and only grows: the host makes the file
  longer (it stays sparse) and the guest's `kw-data` grows the ext4 file system into it as it
  boots. It is offered up to the free space beside it, less 2 GB. Reset keeps the size set.
- **A change takes a restart.** The machine restarts with the new size at once when no command is
  running, otherwise before the next command once they end (`needsRestart`, the same path as the
  network switch). What was installed stays. Settings shows "restarts with the new size" while one
  is waiting (`restartPending`), and the size it runs with.
- **The AI asks** with `growLinuxMachine({ memoryGB?, cpus?, diskGB?, reason })`, given to every turn
  that has `runLinux` and to the drive terminal's turn (`linuxGrowTurn`), never a page or a Job. It
  asks for the total it needs; each is rounded up to the next size offered, and an ask past what the
  computer can give is refused with what it can. Every ask is an `aiLinuxGrow` prompt (desktop
  `perm-prompt`, the phone's sheet with `request` kind `linuxGrow`) showing each size from and to,
  the AI's reason, and that a disk can't shrink again. It is not kept for the chat: a bigger machine
  is a lasting change to the computer, and it comes up rarely. The phone says it can show that
  prompt with `linuxGrowPrompt` beside `linuxPrompt`, so an older phone's turn doesn't get it.
- **A run that was too small says so.** `shortOf` reads a run's output and end (no space left on
  device; out of memory, `MemoryError`, a SIGKILL Nomad didn't send), and the result the model reads
  ends with what the machine has and that growLinuxMachine asks for more (or, where the turn can't,
  where in Settings the user can).

## Amendment 5 (2026-12-11): graphs of what it uses

Ilya asked to "show graphs for the current state of resources on the machine", next to the sizes of
amendment 4, so the user can see whether a size is too small before raising it.

- **Read from inside the guest.** unkernel's host stats count JIT work and block reads, not what the
  guest's programs use, so the utility process runs `cat /proc/stat /proc/meminfo; df -kP /data` as
  its own guest process (`vm.exec`, beside the user's commands) every 2 seconds while the machine
  runs. One read takes about 10 ms of the machine's time, so an idle machine shows about 0.2%.
  Parsing and the points are `app/bg/machines/usage.ts` (tests `tests/unit/machine-usage.test.js`):
  processors as the share of busy ticks since the read before (all of them, and each one), memory
  as MemTotal less MemAvailable, the disk as `/data`'s used and total.
- **Three minutes, in memory only.** `index.ts` keeps the last 3 minutes while the machine runs and
  drops them when it stops; reading never counts as a command, so it doesn't keep the machine up.
  Settings asks with `nomad.machines.usage()` (Settings only) and redraws on the `usage` event of
  `nomad.machines.watch()`.
- **Settings → Experimental** draws processors and memory as lines over the 3 minutes (with each
  processor's share now under the processors' line), and the disk as a bar, under the machine's
  status. While it is stopped it says the graphs show while it runs.
- `nomad.machines.watch()` returned a plain EventEmitter, which the RPC layer doesn't carry, so
  Settings never heard `changed`; it is now an `emit-stream`, as other watch APIs are.

## Amendment 6 (2026-12-14): `docker` and `docker compose`, with no daemon

Ilya asked that "we should be able to run docker compose with https://github.com/taeold/unoci
without a docker daemon in the Linux machine".

- **unoci runs beside the machine, not inside it.** [unoci](https://github.com/taeold/unoci)
  (`@unoci/cli`, MIT) is a Docker-compatible CLI that runs each container as its own unkernel VM,
  kept by a detached host process. A container inside our guest would be a VM inside an emulated
  VM, ~50-100x slower again, and the guest has no KVM. So the guest gets `docker` and
  `docker-compose` as unkernel **host commands** (`createKernel({ commands })` in
  `machine-worker.ts`), and each one runs unoci on the computer with Electron's own Node
  (`process.execPath`, `ELECTRON_RUN_AS_NODE=1`). unoci is bundled at build time
  (`scripts/tasks/build/bundle-unoci.js` → `app/bg/machines/unoci/`, gitignored) with
  `unkernel/node` aliased to `docker-unkernel.ts`, which loads the runtime the user already
  downloaded, so no second kernel ships and the GPL-2.0 rule above still holds. `@unoci/cli` is a
  devDependency pinned to 0.1.1.
- **The project folder is a copy.** A host process can't see the guest's files, so before each
  `docker` command the folder it needs (the compose project's folder, found upwards from the
  current one like compose does, or the current folder for `run`/`cp` and `compose -f`) is read
  out of the guest with `tar` (as the user who ran it) and synced into a work copy on the computer
  (`<cache>/work/<hash of the guest path>/<name>`), writing only what changed. A bind mount
  (`./site:/usr/share/nginx/html`) therefore sees the files as they were at the last `docker`
  command, not live; run any `docker` command (`docker compose ps`) to refresh. Absolute `-v`
  sources inside the folder are rewritten to the copy, and output naming the copy's path is
  rewritten back. It refuses `/`, system folders and folders over 200 MB.
- **Ports never take the computer's own.** Ilya asked that "the servers shouldn't clobber local
  ports". unoci listens on the port a command publishes (`8080:80`), which would take a port the
  user's own servers want, and on macOS a listener on 127.0.0.1:8080 can even sit in front of another
  app's `*:8080`. So the bundle edits unoci (`bundle-unoci.js`, checked edits that stop the build if
  unoci's source changes): every published port listens on a free port the OS picks, on loopback only
  (a `0.0.0.0:` bind too), and records the port asked for (`asked` in each `portBindings`, which
  Compose's state now carries as well). Inside the machine, `host.docker.internal` (answered as
  192.168.65.254, because unkernel's netstack answers the 10.0.2.2 gateway itself) reaches a running
  container's published port at the number the command asked for, or at the real one, and nothing
  else (`publishedPorts`, `machineNet` in `docker-command.ts`), even with the machine's internet off.
  The real port shows in `docker ps`, `compose up`'s output and Settings → Experimental, which links
  each. Services in one Compose project reach each other without any of this.
- **The internet switch covers containers.** With `linux_machine_net` off, pulls fail with a
  message saying where to turn it on and containers get no network; with it on, containers reach
  public addresses only (`netVerdict`, as the machine does). Pulls go through the computer's proxy
  settings.
- **Not there:** `build`, `buildx`, `login`/`push`, `network`, `system`/`info` say so (unoci has no
  build); images must be linux/arm64. The rules are `app/bg/machines/docker-rules.ts` (tests
  `tests/unit/machine-docker.test.js`).
- **Containers outlive the command** (that is what `up -d` means), so they don't keep the machine
  up and its 10 idle minutes don't stop them. `docker compose down` stops them, and so do Settings
  → Experimental's "Stop N containers", turning the machine off, Remove files, and quitting Nomad
  (`docker.ts` `stopAll`). Settings counts them and adds their images to the machine's disk use.
  unoci's state is in `<userData>/machines/docker`, or `~/.nomad-docker/<id>` when that path would
  make its sockets longer than macOS allows.
- The AI's `runLinux` description and its prompt say docker is there; `docker compose up` asks like
  any other command, and `docker ps`/`images`/`logs` are matched by `command-prefix.ts` as
  `docker <subcommand>`.

## Amendment 7 (2026-12-16): several machines, and a Space picks its own

Ilya asked "Can we also setup multiple machines?". One machine means a program installed for one
piece of work is there for every other, one size and one internet switch fit all, and a long build
holds the only machine. Asked how to organize them, Ilya picked **named machines, and each Space
picks its default** (over named machines alone, or one machine per Space made automatically).

- **Named machines** (rules `app/bg/machines/machine-list.ts`, tests `tests/unit/machine-list.test.js`).
  The first is `main`, the machine there was: its size and internet are still the `linux_machine_*`
  settings and its disk is still `<machines>/data.img`, so nothing moves. Settings → Experimental
  makes more (**New machine**: a name, memory, processors, disk, internet), up to 8 (`MAX_MACHINES`).
  Each other machine is a record in the global `linux_machines` setting (`{ id, name, net, memoryMiB,
  cpus, diskGiB }`, an 8-hex id) with its files under `<machines>/m/<id>/`: its own disk, and its own
  unoci folder (`docker.ts` `cacheDir(id)`), so `docker ps` in one doesn't list another's containers
  and `host.docker.internal` reaches only its own. They share the runtime (kernel and Alpine), which
  is downloaded once. A name is one word (letters, digits, `-`, `_`, up to 24), unique in any case,
  because the terminal and the AI type it. Main can be renamed and reset but not deleted; any other
  can be deleted with its disk and containers.
- **One utility process each** (`index.ts`, a `Machine` per id). Each boots on its first command and
  stops after 10 idle minutes, as before; several can run at once. Their memory together may not pass
  half of the computer's (`memoryBudgetMiB`), the same bound one machine had: a machine that starts
  stops idle ones, the longest idle first, to make room, and refuses, naming them, when the machines
  holding the memory are running commands (`makeRoom`). Size, internet, Reset, Stop, the graphs and
  the containers button are per machine; the setting `linux_machine` still turns them all on or off.
- **Which machine runs a line.** One the line names, else the **Space's** machine, else the computer's
  default (`linux_machine_default`, main until the user picks another with Make default). A Space picks
  its machine on its page in My Library (the per-Space setting `linux_machine_space`, '' for the
  computer's default), so a household's Space and a work Space keep their programs apart without
  naming a machine each time. The Space is the asking page's (`senderSpaceId` in
  `bg/web-apis/bg/machines.ts`): the terminal's tab, the sidebar's window, the loopback MCP's focused
  tab. A phone turn over the Bridge has none here, so it gets the computer's default.
- **The drive terminal:** `linux @build make` runs one line on build, and `linux @build` alone makes
  build this terminal's machine until it closes (`machineArg`; the page's copy is `linuxMachineArg` in
  `webterm/js/lib/ai-run.js`, tested against it). `linux` alone lists the machines. The terminal's AI
  gets the same, and a line it ran with a yes is kept per machine (`linux @build make`).
- **The user's AI:** `runLinux` and `growLinuxMachine` take an optional `machine` (a name). A turn is
  told every machine with its size and internet, and which is the default for it; with one machine
  it is told what it was before. It can't make, rename or delete machines: only Settings does. The
  `aiLinuxRun` and `aiLinuxGrow` prompts name the machine when there are several (desktop
  `permissions.ts`, the phone's `aiPrompts.ts` from the request's `machine`; an older phone leaves the
  name out and still shows the line). A chat's "commands like this" yes is kept per machine
  (`linuxGrantScope`), since one machine may reach the internet and another not; "all Linux
  commands" covers every machine, and the rule that nothing is kept while a machine with internet
  could send private data still holds for the machine the command runs on.
- `nomad.machines` (internal) gains `create`, `update` (name, internet, make default) and `remove`;
  `stop`, `reset`, `resize`, `usage` and `stopContainers` take a machine's id; `run` takes `machine`;
  `status()` lists `machines` with each one's state and size, and the asking page's `spaceDefaultId`.
