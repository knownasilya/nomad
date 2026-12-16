// The user's own AI running a command in the experimental Linux machine (bg/machines, ADR-0050
// amendment 1): the rules, with no I/O. ai.ts runs the `runLinux` capability with them (the AI
// Sidebar, the Space Chat's @Assistant and the loopback MCP); tests/unit/linux-run.test.js.
//
// Every command asks the user first (`aiLinuxRun`, the line shown). In a sidebar chat the prompt
// offers to allow, for the rest of that chat, commands like this one (the same programs and
// subcommands, with the same drive access: app/lib/command-prefix.ts) or every Linux command, except
// when the machine can reach the internet and the chat has read the user's private data: the
// machine's connections aren't asked per host (ADR-0037), so then every command asks, and the prompt
// says why.

import { commandPrefixes, prefixesAllowed, prefixList } from '../../lib/command-prefix';
import {
  cpuText,
  diskText,
  memoryText,
  resourcesText,
  type GrowRequest,
  type Limits,
  type Resources,
} from '../machines/resources';
import { findMachine, namesText } from '../machines/machine-list';

/** A Linux machine as a turn sees it (bg/machines status): several since ADR-0050 amendment 7. */
export interface LinuxMachineInfo {
  id: string;
  name: string;
  isDefault: boolean;
  net: boolean;
  resources: Resources;
  limits: Limits;
}

/**
 * The machine a call names (`machine`, by name), or the default one. Throws, naming the machines
 * there are, for a name that isn't one.
 */
export function pickLinuxMachine(list: LinuxMachineInfo[], name?: unknown): LinuxMachineInfo {
  if (!list.length) throw new Error('The Linux machine is off. The user turns it on in Settings → Experimental.');
  if (name == null || String(name).trim() === '') return list.find((m) => m.isDefault) || list[0];
  const found = findMachine(list, name);
  if (found) return found;
  throw new Error(
    `There is no Linux machine called ${String(name).trim()}. The user's machines are ${namesText(list)}; ` +
      'leave out `machine` for the default one. Only the user makes new machines, in Settings → Experimental.'
  );
}

export const LINUX_RUN_PERM = 'aiLinuxRun';
// The AI asking to make the machine bigger (growLinuxMachine, ADR-0050 amendment 4). Asked each time.
export const LINUX_GROW_PERM = 'aiLinuxGrow';
export const DEFAULT_TIMEOUT_S = 120;
export const MAX_TIMEOUT_S = 600;
// What the model reads of one run's output: the start and the end, with the middle cut.
export const MODEL_OUTPUT_MAX = 20_000;
const OUTPUT_HEAD = 4_000;
// How much of the command the prompt shows.
export const PROMPT_COMMAND_MAX = 2_000;
export const CHAT_GRANT_LABEL = 'Allow all Linux commands for the rest of this chat';

/** "Allow commands that start with `git status` (in Drive) for the rest of this chat". */
export function similarCommandsLabel(prefixes: string[], drive = '', machine = ''): string {
  const where = [machine ? ` on ${machine}` : '', drive ? ` in ${drive}` : ''].join('');
  return `Allow commands that start with ${prefixList(prefixes)}${where} for the rest of this chat`;
}

/**
 * What a yes for commands like this one is kept under: the machine (a yes on one isn't one on
 * another, which may reach the internet), the drive, whether it could write there, and whether those
 * writes stage in its Draft (a yes for Draft writes isn't one for live writes).
 */
export function linuxGrantScope({
  machine = '',
  drive = '',
  write = false,
  draft = false,
}: {
  machine?: string | null;
  drive?: string | null;
  write?: boolean;
  draft?: boolean;
}): string {
  const on = machine ? `${machine}|` : '';
  if (!drive) return `${on}none`;
  return `${on}${write ? (draft ? 'draft' : 'write') : 'read'}:${drive}`;
}

/** The prefixes a command is matched on (app/lib/command-prefix.ts); null: it always asks. */
export const linuxCommandPrefixes = commandPrefixes;

/**
 * Whether a turn may run Linux commands, when the machine is on: the user's own AI, as the AI
 * Sidebar (the Space Chat's @Assistant is one), another program over the loopback MCP, or the
 * phone's AI panel, whose turn runs here over the AI Bridge. The phone has to say it can show the
 * prompt (`linuxPrompt`): an older phone would show it as a drive-edit prompt. Never a page's turn,
 * a Job, or the drive terminal's, which runs `linux` where the user sees it.
 */
export function linuxTurn({
  stage,
  terminal = false,
  linuxPrompt = false,
}: {
  stage?: string;
  terminal?: boolean;
  linuxPrompt?: boolean;
}): boolean {
  if (terminal) return false;
  if (stage === 'sidebar' || stage === 'outside') return true;
  return stage === 'phone' && linuxPrompt === true;
}

/**
 * Whether a turn may ask to make the Linux machine bigger (growLinuxMachine), when it is on: every
 * turn that runs Linux commands, and the drive terminal's, whose `linux` lines need the room too.
 * The phone says it can show that prompt as well (`linuxGrowPrompt`).
 */
export function linuxGrowTurn({
  stage,
  terminal = false,
  linuxPrompt = false,
  linuxGrowPrompt = false,
}: {
  stage?: string;
  terminal?: boolean;
  linuxPrompt?: boolean;
  linuxGrowPrompt?: boolean;
}): boolean {
  if (terminal) return stage === 'sidebar';
  if (stage === 'phone') return linuxPrompt === true && linuxGrowPrompt === true;
  return linuxTurn({ stage });
}

export interface LinuxRunArgs {
  command: string;
  // The machine's name; null is the default one.
  machine: string | null;
  drive: string | null;
  folder: string;
  write: boolean;
  timeoutMs: number;
}

/** The model's arguments, checked. Throws with what to fix. */
export function linuxRunArgs(args: any): LinuxRunArgs {
  const a = args && typeof args === 'object' ? args : {};
  const command = String(a.command ?? '').trim();
  if (!command) {
    throw new Error('Pass `command`: the shell line to run, e.g. "ls -la" or "python3 script.py"');
  }
  if (command.length > 20_000) throw new Error('That command is too long');
  if (command.includes('\0')) throw new Error('That command has a character a shell can’t take');
  const drive = typeof a.drive === 'string' && a.drive.trim() ? a.drive.trim() : null;
  const machine = typeof a.machine === 'string' && a.machine.trim() ? a.machine.trim().slice(0, 64) : null;
  const folder = cleanFolder(a.folder);
  if (folder && !drive) throw new Error('`folder` is a folder in `drive`: pass `drive` too');
  const write = a.write === true;
  if (write && !drive) {
    throw new Error('`write` lets the command change files in `drive`: pass `drive` too');
  }
  let secs = Number(a.timeoutSeconds);
  if (!Number.isFinite(secs) || secs <= 0) secs = DEFAULT_TIMEOUT_S;
  secs = Math.min(MAX_TIMEOUT_S, Math.max(1, Math.round(secs)));
  return { command, machine, drive, folder, write, timeoutMs: secs * 1000 };
}

/** A folder inside a drive, as `a/b` with no leading or trailing slash. Refuses `..`. */
export function cleanFolder(folder: unknown): string {
  if (folder == null) return '';
  const parts = String(folder)
    .split('/')
    .filter((p) => p && p !== '.');
  if (parts.some((p) => p === '..')) throw new Error('`folder` can’t go above the drive with ..');
  if (parts.some((p) => p.includes('\0'))) throw new Error('That folder has a character a path can’t take');
  return parts.join('/');
}

/** The hyper:// URL the machine mounts: the drive's root URL and the folder to work in. */
export function mountUrl(base: string, folder: string): string {
  const root = String(base).replace(/\/*$/, '/');
  if (!folder) return root;
  return root + folder.split('/').map(encodeURIComponent).join('/') + '/';
}

interface GrantState {
  // The user allowed every Linux command for the rest of this chat.
  chatAllowed?: boolean;
  // The user allowed commands like this one (the same prefixes and drive access) for the chat.
  commandsAllowed?: boolean;
  // The machine can reach the internet (`linux_machine_net`).
  net?: boolean;
  // The chat has read the user's private data (egress.mjs).
  holdsPrivate?: boolean;
}

/** Whether a command runs without asking. */
export function runsWithoutAsking({ chatAllowed, commandsAllowed, net, holdsPrivate }: GrantState): boolean {
  return (!!chatAllowed || !!commandsAllowed) && !(net && holdsPrivate);
}

/** Whether the prompt offers to allow Linux commands for the rest of the chat. */
export function offersChatGrant({ chat, net, holdsPrivate }: { chat?: string | null } & GrantState): boolean {
  return !!chat && !(net && holdsPrivate);
}

/** What the `aiLinuxRun` prompt shows: plain strings and booleans only. */
export function linuxPromptOpts({
  command,
  machine = '',
  drive = '',
  write = false,
  net = false,
  holdsPrivate = false,
  chat = null,
  prefixes = commandPrefixes(command),
}: {
  command: string;
  // The machine's name, when the user has more than one (else '').
  machine?: string;
  drive?: string;
  write?: boolean;
  net?: boolean;
  holdsPrivate?: boolean;
  chat?: string | null;
  // The command's prefixes (commandPrefixes): offered as "commands like this". Null: only all.
  prefixes?: string[] | null;
}) {
  const text = String(command);
  const shown = {
    command: text.slice(0, PROMPT_COMMAND_MAX),
    commandLength: text.length,
    machine: String(machine || ''),
    drive: String(drive || ''),
    write: !!drive && !!write,
    net: !!net,
    privateData: !!net && !!holdsPrivate,
  };
  return {
    ...shown,
    // The phone's prompt gets the same over the AI Bridge, as the PROMPT frame's `request`
    // (mobile/lib/aiPrompts.ts).
    request: { kind: 'linux', ...shown },
    ...grantChoices({
      offered: offersChatGrant({ chat, net, holdsPrivate }),
      prefixes,
      drive: shown.drive,
      machine: shown.machine,
    }),
  };
}

// The prompt's longer yeses. `similar` is the first (a box, or the middle of three choices), and
// `wider` the second: a Client that knows only `similar` (an older phone) offers just that one.
// Commands like this one come first, as the narrower; a line with no prefixes offers only all.
function grantChoices({
  offered,
  prefixes,
  drive,
  machine,
}: {
  offered: boolean;
  prefixes: string[] | null;
  drive: string;
  machine: string;
}) {
  if (!offered) return {};
  if (!prefixes?.length) return { similar: CHAT_GRANT_LABEL };
  return { similar: similarCommandsLabel(prefixes, drive, machine), wider: CHAT_GRANT_LABEL };
}

/**
 * What a yes to the prompt keeps for the chat: 'commands' (commands like this one), 'all', or
 * nothing. `prefixes` are the ones the prompt was made with: with none, its `similar` was all.
 */
export function linuxGrantOf(answer: unknown, prefixes: string[] | null): 'commands' | 'all' | null {
  if (answer === 'wider') return prefixes?.length ? 'all' : null;
  if (answer === 'similar') return prefixes?.length ? 'commands' : 'all';
  return null;
}

/** One run's output for the model: the start and the end, the middle cut. */
export function modelOutput(text: string, max = MODEL_OUTPUT_MAX): string {
  const s = String(text ?? '');
  if (s.length <= max) return s;
  const head = Math.min(OUTPUT_HEAD, Math.floor(max / 4));
  const tail = max - head;
  return `${s.slice(0, head)}\n… [${s.length - max} characters cut] …\n${s.slice(s.length - tail)}`;
}

/** A run's output as it arrives, keeping its start and its end; the middle is counted, not kept. */
export function createOutputBuffer(headMax = 50_000, tailMax = 150_000) {
  let head = '';
  let tail = '';
  let cut = 0;
  return {
    add(text: string) {
      if (!text) return;
      if (head.length < headMax) {
        head += text;
        if (head.length <= headMax) return;
        text = head.slice(headMax);
        head = head.slice(0, headMax);
      }
      tail += text;
      if (tail.length > tailMax) {
        cut += tail.length - tailMax;
        tail = tail.slice(tail.length - tailMax);
      }
    },
    text(): string {
      return cut ? `${head}\n… [${cut} characters cut] …\n${tail}` : head + tail;
    },
  };
}

export interface LinuxRunResult {
  exitCode: number | null;
  signal: number | null;
  killed?: boolean;
  timedOut?: boolean;
  truncated?: boolean;
  where?: string;
}

/** What the model reads back after a run. */
export function linuxResultText({
  output,
  result,
  timeoutMs,
  mounted = null,
}: {
  output: string;
  result: LinuxRunResult;
  timeoutMs: number;
  // The drive the run had: where, whether it could change files there, whether it was the drive's
  // Draft, and the files the run staged there.
  mounted?: { where: string; writable: boolean; url: string; draft?: boolean; staged?: string[] } | null;
}): string {
  const lines: string[] = [];
  if (result.timedOut) lines.push(`Stopped after ${Math.round(timeoutMs / 1000)} s (the time limit).`);
  else if (result.killed) lines.push('Stopped.');
  else if (result.signal != null) lines.push(`Ended by signal ${result.signal}.`);
  else lines.push(`Exit code ${result.exitCode ?? 'unknown'}.`);
  if (mounted) lines.push(mountedText(mounted));
  if (result.truncated) lines.push('The output passed 1 MB; the rest was dropped.');
  const out = String(output ?? '');
  lines.push(out.trim() ? `Output:\n${modelOutput(out)}` : 'No output.');
  return lines.join('\n');
}

const MAX_STAGED_LISTED = 30;

function mountedText(m: { where: string; writable: boolean; url: string; draft?: boolean; staged?: string[] }): string {
  if (!m.writable) {
    return m.draft
      ? `Ran in ${m.where}, the drive ${m.url}, read-only. It saw the drive's Draft: your staged files too.`
      : `Ran in ${m.where}, the drive ${m.url}, read-only.`;
  }
  if (!m.draft) {
    return `Ran in ${m.where}, the drive ${m.url}. Changes there are live; each is in the drive's version history.`;
  }
  const staged = m.staged || [];
  const head =
    `Ran in ${m.where}, the drive ${m.url}. Its changes, any kind of file, are staged in the drive's Draft, not live: ` +
    'the user previews the Draft, then publishes or discards it.';
  if (!staged.length) return `${head} It changed no files there.`;
  const shown = staged.slice(0, MAX_STAGED_LISTED);
  const more = staged.length > shown.length ? ` and ${staged.length - shown.length} more` : '';
  return `${head} Staged: ${shown.join(', ')}${more}. Link each as ${m.url.replace(/\/+$/, '')}<path>.`;
}

/** What the `aiLinuxGrow` prompt shows: plain strings only. The phone gets it as `request`. */
export function growPromptOpts(req: GrowRequest, machine = '') {
  const shown = {
    // The machine's name, when the user has more than one (else '').
    machine: String(machine || ''),
    changes: req.changes.map((c) => ({ what: GROW_WHAT[c.what], from: c.from, to: c.to })),
    reason: req.reason,
    disk: req.changes.some((c) => c.what === 'disk'),
  };
  return { ...shown, request: { kind: 'linuxGrow', ...shown } };
}

const GROW_WHAT = { memory: 'Memory', cpus: 'Processors', disk: 'Disk' } as const;

/** What the model reads after the user's yes. */
export function growResultText(
  req: GrowRequest,
  { busy = false, machine = '' }: { busy?: boolean; machine?: string } = {}
): string {
  const changed = req.changes.map((c) => `${GROW_WHAT[c.what].toLowerCase()} ${c.from} → ${c.to}`).join(', ');
  return (
    `The user said yes: ${changed}. The machine${machine ? ` ${machine}` : ''} now has ${resourcesText(req.next)}. ` +
    (busy
      ? 'It restarts with them once the commands running in it end; '
      : 'It restarts with them on the next command; ') +
    'what was installed in it stays. Run the command again.'
  );
}

/** What a run's result adds when the machine looks too small for it (resources.ts shortOf). */
export function shortHint(
  kind: 'disk' | 'memory' | null,
  resources: Resources,
  canGrow: boolean,
  machine = ''
): string {
  if (!kind) return '';
  const has = kind === 'disk' ? `a ${diskText(resources.diskGiB)} disk` : `${memoryText(resources.memoryMiB)} of memory`;
  const what = kind === 'disk' ? 'out of disk space' : 'out of memory';
  const it = machine ? `the machine ${machine}` : 'the machine';
  return canGrow
    ? `It looks like ${it} ran ${what} (it has ${has}). growLinuxMachine${machine ? ` with machine "${machine}"` : ''} asks the user to make it bigger; then run the command again.`
    : `It looks like ${it} ran ${what} (it has ${has}). The user can make it bigger in Settings → Experimental → Linux machine.`;
}

/** The machine's size, for the turn's prompt. */
export function sizeText(r: Resources): string {
  return `${memoryText(r.memoryMiB)} of memory, ${cpuText(r.cpus)} and a ${diskText(r.diskGiB)} disk`;
}

/** What a turn that may run Linux commands is told: its machines, whether each reaches the internet. */
export function linuxPromptText(machines: LinuxMachineInfo[], canGrow = false): string {
  const list = machines.length ? machines : [];
  const one = list.length <= 1 ? list[0] : null;
  const anyNet = list.some((m) => m.net);
  const intro =
    'The user turned on the experimental Linux machine: runLinux runs a shell line in a small Alpine ' +
    'Linux (arm64, busybox tools) on this computer. It sees no drive unless you pass `drive`, which ' +
    'becomes its working folder (read-only unless `write: true`). A drive whose changes stage in its Draft stays ' +
    'staged: with `write: true` what the command writes there, pictures and other binary files too, waits in the ' +
    'Draft for the user to publish. The user approves each command, so put ' +
    'the work in one line with && or a script. It keeps what you install between runs, and it is slow at ' +
    'heavy computing. `docker` and `docker compose` work in it (each container is its own small machine beside ' +
    "it; linux/arm64 images only, no `docker build`): run them from the compose file's folder with `-d`, and " +
    'reach a published port at host.docker.internal:<port> inside it or http://localhost:<port> in a tab. ';
  let machinesText: string;
  if (one) {
    machinesText =
      (one.net
        ? 'It can reach the internet: `sudo apk add python3` installs a program, and docker pulls images.'
        : 'It has no internet, so it can’t install programs or pull docker images; the user can allow that in Settings → Experimental.') +
      ` It has ${sizeText(one.resources)}.`;
  } else {
    const dflt = list.find((m) => m.isDefault) || list[0];
    machinesText =
      `The user has ${list.length} Linux machines, each with its own disk, programs, size and containers. ` +
      `Pass \`machine\` (its name) to pick one; without it, runLinux uses ${dflt?.name}. ` +
      `Use the machine the user names, and keep to one machine for one piece of work. ` +
      list
        .map(
          (m) =>
            `${m.name}${m.isDefault ? ' (the default)' : ''}: ${sizeText(m.resources)}, ` +
            (m.net ? 'with internet' : 'no internet')
        )
        .join('; ') +
      '. ' +
      (anyNet
        ? 'On a machine with internet, `sudo apk add python3` installs a program and docker pulls images. '
        : '') +
      'A machine with no internet can’t install programs or pull images; the user can allow that in Settings → Experimental.';
  }
  return (
    intro +
    machinesText +
    (canGrow
      ? ' When a command needs more (a big build, a large download, many jobs at once), growLinuxMachine asks the ' +
        'user to make it bigger; ask only for what the work needs.'
      : '')
  );
}

/**
 * What a turn that would get runLinux is told while the machine is off, so it says how to turn it on
 * instead of that it has no terminal. The phone's AI uses the computer's machine, so it's there.
 */
export const LINUX_OFF_PROMPT =
  'Nomad has an experimental Linux machine for running shell commands and Linux programs, but it is off ' +
  'on this computer, so you have no runLinux tool now. When the user asks for something that needs a ' +
  'shell or a terminal (running or installing a program, a command line), say so in a sentence: they ' +
  'can turn it on in Nomad on their computer, in Settings → Experimental → Linux machine, and then you ' +
  'can run commands after their yes. Don’t offer it for things your other tools already do.';

/**
 * Chats where the user allowed Linux commands, in memory, the newest `max`: every command
 * (`allow`), or commands that start with prefixes they allowed, kept per scope (linuxGrantScope).
 */
export function createChatGrants(max = 50) {
  const chats = new Map<string, { all: boolean; commands: Map<string, Set<string>> }>();
  const entry = (chat: string) => {
    const e = chats.get(chat) || { all: false, commands: new Map() };
    chats.delete(chat);
    chats.set(chat, e);
    while (chats.size > max) chats.delete(chats.keys().next().value as string);
    return e;
  };
  return {
    /** Whether every command in the chat runs without asking. */
    has(chat: string | null | undefined): boolean {
      return !!chat && !!chats.get(chat)?.all;
    },
    allow(chat: string | null | undefined) {
      if (!chat) return;
      entry(chat).all = true;
    },
    /** Keep commands that start with these prefixes, in this scope, for the chat. */
    allowCommands(chat: string | null | undefined, scope: string, prefixes: string[] | null) {
      if (!chat || !prefixes?.length) return;
      const e = entry(chat);
      const set = e.commands.get(scope) || new Set<string>();
      for (const p of prefixes) set.add(p);
      e.commands.set(scope, set);
    },
    /** Whether every command of a line starts with a prefix the chat allowed in this scope. */
    covers(chat: string | null | undefined, scope: string, prefixes: string[] | null): boolean {
      if (!chat) return false;
      const set = chats.get(chat)?.commands.get(scope);
      return !!set && prefixesAllowed(prefixes, set);
    },
  };
}
