// Several Linux machines on one computer (ADR-0050 amendment 7): the rules with no I/O, so
// tests/unit/machine-list.test.js runs them. index.ts keeps the machines and runs each in its own
// utility process; this says what a machine is, what it may be called, where its files are, how the
// terminal and the AI name one, and which running machines make room when another starts.
//
// The first machine is `main`, the one there was before: its size and internet switch are still the
// `linux_machine_*` settings, its disk is still `<machines>/data.img`. Every other machine is a record
// in the `linux_machines` setting, with its files under `<machines>/m/<id>/`. They share the runtime
// (kernel and Alpine image), which is downloaded once.

import { DEFAULT_RESOURCES, MIB, resourcesOf, type Resources } from './resources';

export const MAIN_ID = 'main';
export const MAIN_NAME = 'main';
// How many machines one computer keeps. Each has a disk of its own.
export const MAX_MACHINES = 8;
// A name is a word the terminal and the AI can type: `linux @build make`, runLinux `machine: "build"`.
export const NAME_MAX = 24;
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const ID_RE = /^[0-9a-f]{8}$/;

export interface MachineRecord extends Resources {
  id: string;
  name: string;
  // The machine reaches public addresses (rules.ts netVerdict); off for a new one.
  net: boolean;
}

/** A name the user typed, checked against the others (case doesn't make two names different). */
export function cleanName(name: unknown, others: { id: string; name: string }[] = [], selfId = ''): string {
  const n = String(name ?? '').trim();
  if (!n) throw new Error('Give the machine a name, such as build');
  if (n.length > NAME_MAX) throw new Error(`A machine’s name is at most ${NAME_MAX} characters`);
  if (!NAME_RE.test(n)) {
    throw new Error('A machine’s name is one word: letters, digits, - and _, starting with a letter or digit');
  }
  const lower = n.toLowerCase();
  if (others.some((m) => m.id !== selfId && m.name.toLowerCase() === lower)) {
    throw new Error(`There is already a machine called ${n}`);
  }
  return n;
}

/**
 * Every machine, `main` first, from the settings: the old `linux_machine_*` ones for main and the
 * `linux_machines` records for the rest (a record with id `main` only renames it). Records that
 * don't parse, repeat an id or a name, or pass MAX_MACHINES are left out.
 */
export function machineRecords(
  raw: unknown,
  main: { net?: unknown; memoryMiB?: unknown; cpus?: unknown; diskGiB?: unknown } = {}
): MachineRecord[] {
  const list = Array.isArray(raw) ? raw : [];
  const mainRec = list.find((r) => r && typeof r === 'object' && r.id === MAIN_ID);
  let mainName = MAIN_NAME;
  try {
    if (mainRec) mainName = cleanName(mainRec.name);
  } catch {
    /* keep main */
  }
  const out: MachineRecord[] = [
    { id: MAIN_ID, name: mainName, net: +(main.net as any) === 1 || main.net === true, ...resourcesOf(main) },
  ];
  for (const r of list) {
    if (out.length >= MAX_MACHINES) break;
    if (!r || typeof r !== 'object' || r.id === MAIN_ID || !ID_RE.test(String(r.id))) continue;
    if (out.some((m) => m.id === r.id)) continue;
    let name: string;
    try {
      name = cleanName(r.name, out);
    } catch {
      continue;
    }
    out.push({ id: r.id, name, net: r.net === true, ...resourcesOf(r) });
  }
  return out;
}

/** What `linux_machines` keeps: every machine but main's size and switch, and main's name if changed. */
export function storedRecords(list: MachineRecord[]): any[] {
  const out: any[] = [];
  for (const m of list) {
    if (m.id === MAIN_ID) {
      if (m.name !== MAIN_NAME) out.push({ id: MAIN_ID, name: m.name });
    } else {
      out.push({ id: m.id, name: m.name, net: !!m.net, memoryMiB: m.memoryMiB, cpus: m.cpus, diskGiB: m.diskGiB });
    }
  }
  return out;
}

/** A new machine, checked: a name no other has, the default size, no internet unless asked. */
export function newMachine(
  args: { name?: unknown; net?: unknown } & Partial<Resources>,
  list: MachineRecord[],
  id: string
): MachineRecord {
  if (list.length >= MAX_MACHINES) {
    throw new Error(`This computer keeps at most ${MAX_MACHINES} Linux machines. Delete one first.`);
  }
  if (!ID_RE.test(id) || list.some((m) => m.id === id)) throw new Error('Couldn’t make an id for the machine');
  const name = cleanName(args.name, list);
  return {
    id,
    name,
    net: args.net === true,
    ...resourcesOf({
      memoryMiB: args.memoryMiB ?? DEFAULT_RESOURCES.memoryMiB,
      cpus: args.cpus ?? DEFAULT_RESOURCES.cpus,
      diskGiB: args.diskGiB ?? DEFAULT_RESOURCES.diskGiB,
    }),
  };
}

/** A machine by its name (any case) or id. Null when there is none. */
export function findMachine<T extends { id: string; name: string }>(list: T[], nameOrId: unknown): T | null {
  const key = String(nameOrId ?? '').trim().replace(/^@/, '');
  if (!key) return null;
  const lower = key.toLowerCase();
  return list.find((m) => m.id === key) || list.find((m) => m.name.toLowerCase() === lower) || null;
}

/** The default machine: the one the setting names, or main. */
export function defaultMachine(list: MachineRecord[], defaultId: unknown): MachineRecord {
  return list.find((m) => m.id === defaultId) || list.find((m) => m.id === MAIN_ID) || list[0];
}

/**
 * The machine a run asked for, by name, or the default when it named none. Throws, naming the
 * machines there are, for a name that isn't one.
 */
export function pickMachine(list: MachineRecord[], defaultId: unknown, name?: unknown): MachineRecord {
  if (name == null || String(name).trim() === '') return defaultMachine(list, defaultId);
  const m = findMachine(list, name);
  if (m) return m;
  throw new Error(`There is no Linux machine called ${String(name).trim()}. The machines are ${namesText(list)}.`);
}

/** "main, build and sandbox" */
export function namesText(list: { name: string }[]): string {
  const names = list.map((m) => m.name);
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0] || '';
}

/**
 * The terminal's `linux` line: `@name` first picks a machine for that line (`linux @build make`), and
 * `@name` alone switches the terminal to it. `machine` is null when the line names none.
 */
export function machineArg(line: string): { machine: string | null; command: string } {
  const text = String(line ?? '').trim();
  const m = /^@([^\s]*)(?:\s+([\s\S]*))?$/.exec(text);
  if (!m) return { machine: null, command: text };
  return { machine: m[1], command: (m[2] || '').trim() };
}

/** Where a machine's own files are: its disk, and the folder unoci keeps its containers in. */
export function machineDir(machinesDir: string, id: string): string {
  const root = String(machinesDir).replace(/\/+$/, '');
  return id === MAIN_ID ? root : `${root}/m/${id}`;
}

export function machineDisk(machinesDir: string, id: string): string {
  return `${machineDir(machinesDir, id)}/data.img`;
}

/** A fresh id for a machine: 8 hex characters from `random` (crypto.randomBytes(4)). */
export function machineId(random: Uint8Array): string {
  return Array.from(random.subarray(0, 4), (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * The memory every running machine may take together: half of this computer's, as one machine may.
 * Several machines can run at once, but not so many they take the computer's memory.
 */
export function memoryBudgetMiB(totalMemBytes: number): number {
  return Math.max(512, Math.floor((Number(totalMemBytes) || 0) / MIB / 2));
}

export interface RunningMachine {
  id: string;
  name: string;
  memoryMiB: number;
  // A command is running in it.
  busy: boolean;
  // When it last ran a command (ms).
  lastUsed: number;
}

/**
 * What has to stop for a machine of `wantMiB` to start while `running` run: the idle ones, the
 * longest idle first, until the memory fits. When even that isn't enough (busy machines hold it),
 * an error naming them.
 */
export function makeRoom(
  running: RunningMachine[],
  wantMiB: number,
  budgetMiB: number
): { stop: string[] } | { error: string } {
  let used = running.reduce((n, m) => n + m.memoryMiB, 0);
  if (used + wantMiB <= budgetMiB) return { stop: [] };
  const stop: string[] = [];
  for (const m of [...running].filter((r) => !r.busy).sort((a, b) => a.lastUsed - b.lastUsed)) {
    stop.push(m.id);
    used -= m.memoryMiB;
    if (used + wantMiB <= budgetMiB) return { stop };
  }
  const busy = running.filter((r) => r.busy).map((r) => r.name);
  return {
    error:
      `Not enough memory to start this machine while ${namesText(busy.map((name) => ({ name })))} ` +
      `${busy.length === 1 ? 'is' : 'are'} running a command. Wait for ${busy.length === 1 ? 'it' : 'them'}, ` +
      'or give a machine less memory in Settings → Experimental.',
  };
}
