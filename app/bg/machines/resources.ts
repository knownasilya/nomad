// How big the Linux machine is (ADR-0050 amendment 4): its memory, processors and disk, with no I/O,
// so tests/unit/machine-resources.test.js runs them. The user sets them in Settings → Experimental;
// the user's AI can ask for more with growLinuxMachine (bg/ai/linux-run.ts), which the user approves.
//
// Memory and processors take effect on the machine's next start: it restarts when no command is
// running. The disk only grows: the file is made longer (it stays sparse, so it holds only what was
// written) and the machine grows its file system into it as it starts. Reset makes it the size set
// here again, from a clean Alpine.

// The kernel is 32-bit WebAssembly: its memory can't pass 4 GiB.
export const MAX_MEMORY_MIB = 4096;
export const MEMORY_CHOICES_MIB = [512, 1024, 2048, 3072, 4096];
// unkernel's MAX_CPUS. Each processor is a thread of its own.
export const MAX_CPUS = 16;
export const CPU_CHOICES = [1, 2, 4, 6, 8, 12, 16];
// The disk unkernel makes from its template is 4 GiB.
export const MIN_DISK_GIB = 4;
export const DISK_CHOICES_GIB = [4, 8, 16, 32, 64, 128];
export const MAX_DISK_GIB = 128;

export const GIB = 1024 * 1024 * 1024;
export const MIB = 1024 * 1024;

export const DEFAULT_RESOURCES = { memoryMiB: 1024, cpus: 1, diskGiB: MIN_DISK_GIB };

export interface Resources {
  memoryMiB: number;
  cpus: number;
  diskGiB: number;
}

export interface Limits {
  maxMemoryMiB: number;
  maxCpus: number;
  maxDiskGiB: number;
}

// The settings that keep them (bg/dbs/settings.ts).
export const RESOURCE_SETTINGS = {
  memoryMiB: 'linux_machine_memory',
  cpus: 'linux_machine_cpus',
  diskGiB: 'linux_machine_disk',
} as const;

/**
 * What this computer can give the machine: half its memory (up to the kernel's 4 GiB), its
 * processors (up to 16), and the disk sizes that fit in the free space beside the machine's own
 * disk (`diskBytes`, what that file says it holds now, which is already counted as used).
 */
export function limitsFor({
  totalMemBytes,
  hostCpus,
  freeDiskBytes = Infinity,
  diskBytes = 0,
}: {
  totalMemBytes: number;
  hostCpus: number;
  freeDiskBytes?: number;
  diskBytes?: number;
}): Limits {
  const halfMiB = Math.floor((Number(totalMemBytes) || 0) / MIB / 2);
  const memory = MEMORY_CHOICES_MIB.filter((m) => m <= Math.min(MAX_MEMORY_MIB, halfMiB));
  const cpus = Math.max(1, Math.min(MAX_CPUS, Math.floor(Number(hostCpus) || 1)));
  // The disk file is sparse: growing it takes no space at once, but the machine can fill it, so it
  // may grow by what is free on this computer, less a 2 GiB margin for everything else.
  const room = Math.max(0, (Number(freeDiskBytes) || 0) - 2 * GIB);
  const reach = Math.floor((Math.max(0, Number(diskBytes) || 0) + room) / GIB);
  const disk = DISK_CHOICES_GIB.filter((g) => g <= Math.min(MAX_DISK_GIB, reach));
  return {
    maxMemoryMiB: memory.length ? memory[memory.length - 1] : MEMORY_CHOICES_MIB[0],
    maxCpus: cpus,
    maxDiskGiB: Math.max(MIN_DISK_GIB, disk.length ? disk[disk.length - 1] : MIN_DISK_GIB),
  };
}

/** The settings as stored (strings or numbers, or missing), as sizes the machine can take. */
export function resourcesOf(raw: { memoryMiB?: unknown; cpus?: unknown; diskGiB?: unknown } = {}): Resources {
  const pick = (v: unknown, choices: number[], dflt: number) => {
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) return dflt;
    // A value between two choices (from an older version, or typed by hand) goes up to the next.
    return choices.find((c) => c >= n) ?? choices[choices.length - 1];
  };
  return {
    memoryMiB: pick(raw.memoryMiB, MEMORY_CHOICES_MIB, DEFAULT_RESOURCES.memoryMiB),
    cpus: pick(raw.cpus, CPU_CHOICES, DEFAULT_RESOURCES.cpus),
    diskGiB: pick(raw.diskGiB, DISK_CHOICES_GIB, DEFAULT_RESOURCES.diskGiB),
  };
}

/** What the machine boots with: what is set, within what this computer can give it now. */
export function bootResources(set: Resources, limits: Limits): Resources {
  return {
    memoryMiB: Math.min(set.memoryMiB, limits.maxMemoryMiB),
    cpus: Math.min(set.cpus, limits.maxCpus),
    // The disk never shrinks, so it is what is set even past what fits now.
    diskGiB: set.diskGiB,
  };
}

/** Whether a machine started with `booted` must restart to have `wanted`. A larger disk does too. */
export function needsRestart(booted: Resources | null, wanted: Resources): boolean {
  if (!booted) return false;
  return (
    booted.memoryMiB !== wanted.memoryMiB || booted.cpus !== wanted.cpus || booted.diskGiB < wanted.diskGiB
  );
}

/** The disk the machine is given, in bytes: what is set, never less than the file is already. */
export function diskTarget(diskGiB: number, currentBytes = 0): number {
  return Math.max(diskGiB * GIB, Math.max(0, Number(currentBytes) || 0));
}

/**
 * A change the user makes in Settings, checked: memory and processors within what this computer
 * can give, and a disk no smaller than it is now. Throws with what to fix.
 */
export function settingsChange(
  next: Partial<Resources>,
  current: Resources,
  limits: Limits,
  diskBytes = 0
): Resources {
  const out = { ...current };
  if (next.memoryMiB != null) {
    const m = Number(next.memoryMiB);
    if (!MEMORY_CHOICES_MIB.includes(m)) throw new Error('Pick one of the memory sizes listed');
    if (m > limits.maxMemoryMiB) throw new Error(`This computer can give it at most ${memoryText(limits.maxMemoryMiB)}`);
    out.memoryMiB = m;
  }
  if (next.cpus != null) {
    const c = Number(next.cpus);
    if (!CPU_CHOICES.includes(c)) throw new Error('Pick one of the processor counts listed');
    if (c > limits.maxCpus) throw new Error(`This computer has ${limits.maxCpus} processor${limits.maxCpus === 1 ? '' : 's'}`);
    out.cpus = c;
  }
  if (next.diskGiB != null) {
    const d = Number(next.diskGiB);
    if (!DISK_CHOICES_GIB.includes(d)) throw new Error('Pick one of the disk sizes listed');
    const now = Math.max(current.diskGiB, Math.ceil((Number(diskBytes) || 0) / GIB));
    if (d < now) throw new Error('The disk can’t shrink. Reset the machine to start again from 4 GB.');
    if (d > current.diskGiB && d > limits.maxDiskGiB) {
      throw new Error(`There is room on this computer for at most ${diskText(limits.maxDiskGiB)}`);
    }
    out.diskGiB = d;
  }
  return out;
}

export interface GrowRequest {
  // The new sizes, each larger than now, or the same where the AI didn't ask.
  next: Resources;
  // What changes, for the prompt and the answer: [what, from, to].
  changes: { what: 'memory' | 'cpus' | 'disk'; from: string; to: string }[];
  reason: string;
}

export const REASON_MAX = 300;

/**
 * The AI's growLinuxMachine arguments, checked against what the machine has and what this computer
 * can give: `memoryGB`, `cpus` and `diskGB`, each only larger, rounded up to the next size offered.
 * Throws with what to fix, or with what can't be had.
 */
export function growRequest(args: any, current: Resources, limits: Limits): GrowRequest {
  const a = args && typeof args === 'object' ? args : {};
  const reason = String(a.reason ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, REASON_MAX);
  if (!reason) throw new Error('Pass `reason`: one sentence the user reads, saying what needs more room');
  const asked = (v: unknown, name: string) => {
    if (v == null || v === '') return null;
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) throw new Error(`\`${name}\` is a number larger than 0`);
    return n;
  };
  const memGB = asked(a.memoryGB, 'memoryGB');
  const cpus = asked(a.cpus, 'cpus');
  const diskGB = asked(a.diskGB, 'diskGB');
  if (memGB == null && cpus == null && diskGB == null) {
    throw new Error('Pass at least one of `memoryGB`, `cpus` or `diskGB`: the size the machine needs');
  }
  const next = { ...current };
  const changes: GrowRequest['changes'] = [];
  const unavailable: string[] = [];
  if (memGB != null) {
    const want = MEMORY_CHOICES_MIB.find((m) => m >= Math.ceil(memGB * 1024));
    if (want == null || want > limits.maxMemoryMiB) {
      unavailable.push(`memory: at most ${memoryText(limits.maxMemoryMiB)} on this computer`);
    } else if (want > current.memoryMiB) {
      next.memoryMiB = want;
      changes.push({ what: 'memory', from: memoryText(current.memoryMiB), to: memoryText(want) });
    }
  }
  if (cpus != null) {
    const want = CPU_CHOICES.find((c) => c >= Math.ceil(cpus));
    if (want == null || want > limits.maxCpus) {
      unavailable.push(`processors: at most ${limits.maxCpus} on this computer`);
    } else if (want > current.cpus) {
      next.cpus = want;
      changes.push({ what: 'cpus', from: cpuText(current.cpus), to: cpuText(want) });
    }
  }
  if (diskGB != null) {
    const want = DISK_CHOICES_GIB.find((d) => d >= Math.ceil(diskGB));
    if (want == null || want > limits.maxDiskGiB) {
      unavailable.push(`disk: at most ${diskText(Math.max(limits.maxDiskGiB, current.diskGiB))} fits on this computer`);
    } else if (want > current.diskGiB) {
      next.diskGiB = want;
      changes.push({ what: 'disk', from: diskText(current.diskGiB), to: diskText(want) });
    }
  }
  if (unavailable.length) {
    throw new Error(
      `The machine can't grow that much (${unavailable.join('; ')}). It has ${resourcesText(current)} now. ` +
        'Ask for what fits, or tell the user.'
    );
  }
  if (!changes.length) {
    throw new Error(`The machine already has that: ${resourcesText(current)}. Nothing to ask for.`);
  }
  return { next, changes, reason };
}

export function memoryText(mib: number): string {
  return mib < 1024 ? `${mib} MB` : `${+(mib / 1024).toFixed(1)} GB`;
}

export function cpuText(n: number): string {
  return `${n} processor${n === 1 ? '' : 's'}`;
}

export function diskText(gib: number): string {
  return `${gib} GB`;
}

/** "1 GB memory, 1 processor, 4 GB disk" */
export function resourcesText(r: Resources): string {
  return `${memoryText(r.memoryMiB)} memory, ${cpuText(r.cpus)}, ${diskText(r.diskGiB)} disk`;
}

/**
 * What a run's output says about the machine being too small: 'disk' when it ran out of space,
 * 'memory' when a program was killed for memory or couldn't get any. Null otherwise.
 */
export function shortOf(output: string, result: { exitCode?: number | null; signal?: number | null; killed?: boolean }):
  | 'disk'
  | 'memory'
  | null {
  const text = String(output || '');
  if (/No space left on device|ENOSPC|Disk quota exceeded|disk full/i.test(text)) return 'disk';
  if (
    /Out of memory|Cannot allocate memory|ENOMEM|MemoryError|std::bad_alloc|memory allocation of \d+ bytes failed|JavaScript heap out of memory|fatal error: runtime: out of memory/i.test(
      text
    )
  ) {
    return 'memory';
  }
  // Killed (SIGKILL) when Nomad didn't stop it: the kernel's out-of-memory killer. The shell itself,
  // or a program in it, which the shell reports as "Killed" and exit code 137.
  if (result.killed) return null;
  if (result.signal === 9) return 'memory';
  if (result.exitCode === 137 && /(^|\n)\s*Killed\b/.test(text)) return 'memory';
  return null;
}
