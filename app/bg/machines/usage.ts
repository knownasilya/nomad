// What the running Linux machine is using (ADR-0050 amendment 5): processors, memory and disk,
// read from the guest's own /proc and df every SAMPLE_MS while it runs, for Settings' graphs. Pure:
// machine-worker.ts runs SAMPLE_COMMAND, index.ts keeps the history.

/** How often the running machine is read. */
export const SAMPLE_MS = 2000;
/** How long a read may take before it is skipped (a busy machine answers late). */
export const SAMPLE_TIMEOUT_MS = 4000;
/** How much history is kept: 3 minutes. */
export const HISTORY_MS = 3 * 60_000;
export const HISTORY_POINTS = Math.ceil(HISTORY_MS / SAMPLE_MS) + 1;

/** One read of the guest: three files and one df, in one process (about 10 ms in the machine). */
export const SAMPLE_COMMAND = 'cat /proc/stat /proc/meminfo; df -kP /data';

/** Processor time so far, in the guest's ticks: busy and all of it. */
export interface CpuTicks {
  busy: number;
  total: number;
}

export interface Sample {
  at: number;
  cpu: CpuTicks | null;
  cpus: CpuTicks[];
  memory: { totalKiB: number; availableKiB: number } | null;
  disk: { totalKiB: number; usedKiB: number } | null;
}

/** One point of a graph: the processors' use since the read before, memory and disk now. */
export interface UsagePoint {
  at: number;
  /** Percent of all the processors together, 0-100; null for the first read. */
  cpu: number | null;
  /** Percent of each processor. */
  cpus: number[];
  memoryUsedMiB: number | null;
  memoryTotalMiB: number | null;
  diskUsedMiB: number | null;
  diskTotalMiB: number | null;
}

// A /proc/stat cpu line: user nice system idle iowait irq softirq steal (guest time is in user).
function ticks(fields: string[]): CpuTicks | null {
  const n = fields.slice(0, 8).map((f) => Number(f));
  if (n.length < 4 || n.some((v) => !Number.isFinite(v) || v < 0)) return null;
  const idle = n[3] + (n[4] || 0);
  const total = n.reduce((a, b) => a + b, 0);
  return { busy: total - idle, total };
}

/** Reads SAMPLE_COMMAND's output. A part it can't read is null. */
export function parseSample(text: string, at: number): Sample {
  const out: Sample = { at, cpu: null, cpus: [], memory: null, disk: null };
  const mem: Record<string, number> = {};
  let dfHeader = false;
  for (const raw of String(text || '').split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const parts = line.split(/\s+/);
    const cpu = /^cpu(\d*)$/.exec(parts[0]);
    if (cpu) {
      const t = ticks(parts.slice(1));
      if (!t) continue;
      if (cpu[1] === '') out.cpu = t;
      else out.cpus[Number(cpu[1])] = t;
      continue;
    }
    const m = /^(\w+(?:\([\w]+\))?):\s+(\d+)\s*kB$/.exec(line);
    if (m) {
      mem[m[1]] = Number(m[2]);
      continue;
    }
    if (/^Filesystem\s/.test(line)) {
      dfHeader = true;
      continue;
    }
    // df -kP: Filesystem 1024-blocks Used Available Capacity Mounted-on
    if (dfHeader && parts.length >= 6 && parts[parts.length - 1] === '/data') {
      const total = Number(parts[1]);
      const used = Number(parts[2]);
      if (Number.isFinite(total) && Number.isFinite(used) && total > 0)
        out.disk = { totalKiB: total, usedKiB: Math.min(used, total) };
    }
  }
  out.cpus = out.cpus.filter(Boolean);
  if (mem.MemTotal > 0) {
    // MemAvailable is what programs could still get (free memory plus what the kernel can drop).
    const available = Number.isFinite(mem.MemAvailable) ? mem.MemAvailable : mem.MemFree || 0;
    out.memory = { totalKiB: mem.MemTotal, availableKiB: Math.min(available, mem.MemTotal) };
  }
  return out;
}

function percent(prev: CpuTicks | null | undefined, next: CpuTicks | null | undefined): number | null {
  if (!prev || !next) return null;
  const total = next.total - prev.total;
  const busy = next.busy - prev.busy;
  if (total <= 0 || busy < 0) return null;
  return Math.round(Math.min(100, Math.max(0, (busy / total) * 100)) * 10) / 10;
}

const mib = (kib: number) => Math.round((kib / 1024) * 10) / 10;

/** A graph point from a read and the one before it (null for the first). */
export function usagePoint(prev: Sample | null, next: Sample): UsagePoint {
  return {
    at: next.at,
    cpu: prev ? percent(prev.cpu, next.cpu) : null,
    cpus: prev ? next.cpus.map((t, i) => percent(prev.cpus[i], t) ?? 0) : [],
    memoryUsedMiB: next.memory ? mib(next.memory.totalKiB - next.memory.availableKiB) : null,
    memoryTotalMiB: next.memory ? mib(next.memory.totalKiB) : null,
    diskUsedMiB: next.disk ? mib(next.disk.usedKiB) : null,
    diskTotalMiB: next.disk ? mib(next.disk.totalKiB) : null,
  };
}

/** Adds a point and drops what is older than HISTORY_MS (and more than HISTORY_POINTS). */
export function addPoint(history: UsagePoint[], point: UsagePoint): UsagePoint[] {
  const since = point.at - HISTORY_MS;
  const kept = history.filter((p) => p.at >= since && p.at < point.at);
  kept.push(point);
  return kept.slice(-HISTORY_POINTS);
}
