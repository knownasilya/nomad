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
