// The Linux machines' host (ADR-0050, experimental, off until the `linux_machine` setting is on).
// Each machine is unkernel in a utility process of its own (machine-worker.ts), booted on its first
// command and stopped after IDLE_STOP_MS without one. Their disks and the runtime they share are
// files on this computer only (runtime.ts), never in the Vault or a drive.
//
// There can be several (amendment 7, machine-list.ts): `main` is the one there always was, the others
// are named by the user in Settings. A run names its machine, or gets the default. Each has its own
// disk, size, internet switch and docker containers, and they may run at once while their memory
// together fits (makeRoom).
//
// A run names at most one drive, which is mounted for as long as the run lasts and served through
// the fs facade of the page that asked (drive-fs.ts). A machine's network is off unless its switch is
// on, and then reaches public addresses only (rules.ts netVerdict).

import { app, utilityProcess } from 'electron';
import { EventEmitter } from 'events';
import { randomBytes } from 'crypto';
import { promises as fs } from 'fs';
import os from 'os';
import { join } from 'path';
import * as settingsDb from '../dbs/settings';
import * as runtime from './runtime';
import * as docker from './docker';
import { createDriveOps, DriveApi } from './drive-fs';
import {
  DEFAULT_RESOURCES,
  RESOURCE_SETTINGS,
  Resources,
  bootResources,
  diskTarget,
  limitsFor,
  needsRestart,
  resourcesOf,
  settingsChange,
} from './resources';
import {
  MAIN_ID,
  MAX_MACHINES,
  MachineRecord,
  cleanName,
  defaultMachine,
  machineId,
  machineRecords,
  makeRoom,
  memoryBudgetMiB,
  newMachine,
  pickMachine,
  storedRecords,
} from './machine-list';
import {
  HISTORY_MS,
  SAMPLE_COMMAND,
  SAMPLE_MS,
  SAMPLE_TIMEOUT_MS,
  Sample,
  UsagePoint,
  addPoint,
  parseSample,
  usagePoint,
} from './usage';
import {
  DISTRO,
  IDLE_STOP_MS,
  OUTPUT_CAP,
  RUNTIME,
  RUN_TIMEOUT_MS,
  MachineState,
  cleanCommand,
  driveMount,
} from './rules';

export { MAIN_ID } from './machine-list';

export const WORKER = 'bg/machines/machine-worker.build.js';

// 'changed' (a machine's state, or the list), and 'usage' with the machine's id on each new read.
export const events = new EventEmitter();

// The runtime the machines share: downloaded once (runtime.ts).
let downloading = false;
let installError = '';
let progress: { loaded: number; total: number } | null = null;
// Every machine id seen this session, so quitting or turning it off stops their containers.
const knownIds = new Set<string>([MAIN_ID]);

async function isOn(): Promise<boolean> {
  return +(await settingsDb.get('linux_machine')) === 1;
}

/** Every machine, main first (machine-list.ts machineRecords). */
export async function records(): Promise<MachineRecord[]> {
  const list = machineRecords(await settingsDb.get('linux_machines'), {
    net: await settingsDb.get('linux_machine_net'),
    memoryMiB: await settingsDb.get(RESOURCE_SETTINGS.memoryMiB),
    cpus: await settingsDb.get(RESOURCE_SETTINGS.cpus),
    diskGiB: await settingsDb.get(RESOURCE_SETTINGS.diskGiB),
  });
  for (const m of list) knownIds.add(m.id);
  return list;
}

async function defaultId(): Promise<string> {
  return String((await settingsDb.get('linux_machine_default')) || MAIN_ID);
}

async function saveRecords(list: MachineRecord[]): Promise<void> {
  await settingsDb.set('linux_machines', storedRecords(list));
}

async function recordOf(id: string): Promise<MachineRecord> {
  const rec = (await records()).find((m) => m.id === id);
  if (!rec) throw new Error('That Linux machine was deleted');
  return rec;
}

/**
 * The machine a Space uses when a run names none (amendment 7, Ilya's pick): its
 * `linux_machine_space` setting, set on its page in My Library. Null: the computer's default.
 */
export async function spaceMachineId(spaceId?: number | null, list?: MachineRecord[]): Promise<string | null> {
  if (!spaceId) return null;
  const id = await settingsDb.getForSpace(spaceId, 'linux_machine_space').catch(() => '');
  if (!id) return null;
  const all = list || (await records());
  return all.some((m) => m.id === id) ? String(id) : null;
}

/** The machine a run names (by name or id), else its Space's, else the computer's default. */
export async function pick(name?: string | null, spaceId?: number | null): Promise<MachineRecord> {
  const list = await records();
  const fallback = (await spaceMachineId(spaceId, list)) || (await defaultId());
  return pickMachine(list, fallback, name);
}

function hostCpus(): number {
  return typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length;
}

// What this computer can give a machine now (resources.ts limitsFor): its disk grows from its own size.
export async function limits(id: string = MAIN_ID) {
  return limitsFor({
    totalMemBytes: os.totalmem(),
    hostCpus: hostCpus(),
    freeDiskBytes: await runtime.freeBytes(),
    diskBytes: await runtime.diskSize(id),
  });
}

// What a machine's next boot gets: what is set, within what this computer can give.
async function wantedResources(rec: MachineRecord): Promise<Resources> {
  return bootResources(rec, await limits(rec.id));
}

class Machine {
  id: string;
  child: Electron.UtilityProcess | null = null;
  booting: Promise<void> | null = null;
  bootingMiB = 0;
  state: 'stopped' | 'starting' | 'running' | 'error' = 'stopped';
  lastError = '';
  idleTimer: NodeJS.Timeout | null = null;
  runSeq = 0;
  mountSeq = 0;
  lastUsed = 0;
  // What the running machine started with: a change takes a restart once no command is running.
  booted: { net: boolean; resources: Resources; cpus: number } | null = null;
  // What it uses (usage.ts): read every SAMPLE_MS while it runs, the last HISTORY_MS kept for
  // Settings' graphs. Reading never keeps it running: the idle stop counts commands only.
  history: UsagePoint[] = [];
  lastSample: Sample | null = null;
  sampleTimer: NodeJS.Timeout | null = null;
  sampleSeq = 0;
  sampleWaiters = new Map<number, (msg: any) => void>();
  runs = new Map<number, Run>();

  constructor(id: string) {
    this.id = id;
  }

  setState(next: Machine['state'], error = '') {
    this.state = next;
    this.lastError = error;
    events.emit('changed');
  }

  get up(): boolean {
    return !!this.child && this.state === 'running';
  }

  armIdle() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    if (!this.child || this.runs.size) return;
    this.idleTimer = setTimeout(() => {
      if (!this.runs.size) this.stop().catch(() => {});
    }, IDLE_STOP_MS);
    if (this.idleTimer.unref) this.idleTimer.unref();
  }

  onMessage(msg: any) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'out') {
      const run = this.runs.get(msg.id);
      if (run) run.onData(msg.stream === 'stderr' ? 'stderr' : 'stdout', msg.data);
    } else if (msg.type === 'done') {
      const run = this.runs.get(msg.id);
      if (run) run.finish(msg);
    } else if (msg.type === 'sample') {
      const waiter = this.sampleWaiters.get(msg.sampleId);
      if (waiter) {
        this.sampleWaiters.delete(msg.sampleId);
        waiter(msg);
      }
    } else if (msg.type === 'fs') {
      const run = [...this.runs.values()].find((r) => r.mountId === msg.mountId && r.drive);
      const answer = (r: any) =>
        this.child && this.child.postMessage({ type: 'fsResult', callId: msg.callId, ...r });
      if (!run || !run.drive) answer({ ok: false, code: 'EIO', message: 'The drive is gone' });
      else run.drive(msg.op, msg.args).then(answer, () => answer({ ok: false, code: 'EIO' }));
    }
  }

  readUsage(proc: Electron.UtilityProcess): Promise<string | null> {
    const sampleId = ++this.sampleSeq;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.sampleWaiters.delete(sampleId);
        resolve(null);
      }, SAMPLE_TIMEOUT_MS + 1000);
      this.sampleWaiters.set(sampleId, (msg) => {
        clearTimeout(timer);
        resolve(msg.error ? null : String(msg.text || ''));
      });
      try {
        proc.postMessage({ type: 'sample', sampleId, command: SAMPLE_COMMAND, timeout: SAMPLE_TIMEOUT_MS });
      } catch {
        this.sampleWaiters.delete(sampleId);
        clearTimeout(timer);
        resolve(null);
      }
    });
  }

  stopSampling() {
    if (this.sampleTimer) clearTimeout(this.sampleTimer);
    this.sampleTimer = null;
    for (const waiter of this.sampleWaiters.values()) waiter({ error: 'stopped' });
    this.sampleWaiters.clear();
    this.history = [];
    this.lastSample = null;
  }

  startSampling(proc: Electron.UtilityProcess) {
    this.stopSampling();
    const tick = async () => {
      this.sampleTimer = null;
      const started = Date.now();
      const text = await this.readUsage(proc);
      if (this.child !== proc || this.state !== 'running') return;
      if (text != null) {
        const next = parseSample(text, Date.now());
        this.history = addPoint(this.history, usagePoint(this.lastSample, next));
        this.lastSample = next;
        events.emit('usage', this.id);
      }
      this.sampleTimer = setTimeout(tick, Math.max(250, SAMPLE_MS - (Date.now() - started)));
      if (this.sampleTimer.unref) this.sampleTimer.unref();
    };
    this.sampleTimer = setTimeout(tick, 0);
    if (this.sampleTimer.unref) this.sampleTimer.unref();
  }

  usage() {
    const running = this.up && !!this.booted;
    return {
      id: this.id,
      running,
      sampleMs: SAMPLE_MS,
      historyMs: HISTORY_MS,
      cpus: running ? this.booted!.cpus : 0,
      history: running ? this.history : [],
    };
  }

  // Whether the running machine must restart for what is set now (its switch or its size).
  async stale(rec: MachineRecord): Promise<boolean> {
    if (!this.up || !this.booted) return false;
    return this.booted.net !== rec.net || needsRestart(this.booted.resources, await wantedResources(rec));
  }

  async ensureRunning(rec: MachineRecord): Promise<void> {
    if (this.up) return;
    if (this.booting) return this.booting;
    this.booting = (async () => {
      await setup();
      const net = rec.net;
      const resources = await wantedResources(rec);
      // Room in memory beside the machines already running: idle ones stop to make it.
      this.bootingMiB = resources.memoryMiB;
      const others: { m: Machine; name: string }[] = [];
      const list = await records();
      for (const m of machines.values()) {
        if (m === this || (!m.up && !m.booting)) continue;
        others.push({ m, name: list.find((r) => r.id === m.id)?.name || m.id });
      }
      const room = makeRoom(
        others.map(({ m, name }) => ({
          id: m.id,
          name,
          memoryMiB: m.booted ? m.booted.resources.memoryMiB : m.bootingMiB,
          busy: m.runs.size > 0 || !!m.booting,
          lastUsed: m.lastUsed,
        })),
        resources.memoryMiB,
        memoryBudgetMiB(os.totalmem())
      );
      if ('error' in room) throw new Error(room.error);
      for (const id of room.stop) await machines.get(id)?.stop();
      const dockerOpts = await docker.bootOptions(this.id).catch(() => null);
      await fs.mkdir(runtime.machineDir(this.id), { recursive: true });
      this.setState('starting');
      const proc = utilityProcess.fork(join(app.getAppPath(), WORKER), [], {
        serviceName: this.id === MAIN_ID ? 'nomad-linux-machine' : `nomad-linux-machine-${this.id}`,
        stdio: 'ignore',
      });
      this.child = proc;
      let gotCpus = resources.cpus;
      await new Promise<void>((resolve, reject) => {
        let settled = false;
        const done = (fn: () => void) => {
          if (settled) return;
          settled = true;
          fn();
        };
        proc.on('message', (msg: any) => {
          if (msg && msg.type === 'booted') {
            if (typeof msg.cpus === 'number') gotCpus = msg.cpus;
            done(resolve);
          } else if (msg && msg.type === 'boot-error')
            done(() => reject(new Error(msg.error || 'The Linux machine didn’t start')));
          else this.onMessage(msg);
        });
        proc.once('exit', (code) => {
          if (this.child === proc) this.child = null;
          for (const run of this.runs.values()) run.finish({ error: 'The Linux machine stopped' });
          if (this.idleTimer) clearTimeout(this.idleTimer);
          this.idleTimer = null;
          if (!this.child) this.stopSampling();
          done(() => reject(new Error(`The Linux machine didn’t start (${code})`)));
          if (this.state === 'running' || this.state === 'starting') this.setState('stopped');
        });
        proc.once('spawn', () => {
          proc.postMessage({
            type: 'boot',
            entry: runtime.runtimeEntry(),
            disk: runtime.diskPath(this.id),
            distro: runtime.distroPath(),
            memoryMiB: resources.memoryMiB,
            cpus: resources.cpus,
            diskBytes: diskTarget(resources.diskGiB),
            net,
            docker: dockerOpts,
          });
        });
      });
      this.booted = { net, resources, cpus: gotCpus };
      this.setState('running');
      this.startSampling(proc);
      this.armIdle();
    })()
      .catch((err) => {
        try {
          if (this.child) this.child.kill();
        } catch {
          /* gone */
        }
        this.child = null;
        this.setState('error', (err && err.message) || String(err));
        throw err;
      })
      .finally(() => {
        this.booting = null;
        this.bootingMiB = 0;
      });
    return this.booting;
  }

  async run(rec: MachineRecord, opts: RunOptions): Promise<RunResult> {
    const command = cleanCommand(opts.command);
    let mount: { path: string; id: string; readOnly: boolean; draft: boolean } | null = null;
    let cwd = '';
    let drive: Run['drive'] = null;
    if (opts.cwd) {
      const place = driveMount(opts.cwd);
      if ('error' in place) throw new Error(place.error);
      if (!opts.api) throw new Error('No drive access for this run');
      const readOnly = !opts.writable;
      const draft = !!opts.draft;
      mount = { path: place.mount, id: `m${++this.mountSeq}`, readOnly, draft };
      cwd = place.cwd;
      drive = createDriveOps(opts.api, place.key, { readOnly, draft, onChange: opts.onChange });
    }
    // A change of its internet switch or its size takes a new boot, once it is free.
    if (!this.runs.size && (await this.stale(rec))) await this.stop();
    this.lastUsed = Date.now();
    await this.ensureRunning(rec);
    if (!this.child) throw new Error('The Linux machine stopped');
    const proc = this.child;
    const id = ++this.runSeq;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;

    return new Promise<RunResult>((resolve, reject) => {
      let sent = 0;
      let truncated = false;
      let timedOut = false;
      const kill = () => {
        try {
          proc.postMessage({ type: 'kill', id });
        } catch {
          /* gone */
        }
      };
      const timer = setTimeout(() => {
        timedOut = true;
        kill();
      }, opts.timeoutMs || RUN_TIMEOUT_MS);
      const onAbort = () => kill();
      if (opts.signal) {
        if (opts.signal.aborted) kill();
        else opts.signal.addEventListener('abort', onAbort);
      }
      this.runs.set(id, {
        mountId: mount ? mount.id : '',
        drive,
        onData(stream, data) {
          if (truncated) return;
          let bytes = data;
          if (sent + bytes.length > OUTPUT_CAP) {
            bytes = bytes.subarray(0, Math.max(0, OUTPUT_CAP - sent));
            truncated = true;
          }
          sent += bytes.length;
          if (bytes.length && opts.onData) opts.onData(stream, bytes);
        },
        finish: (msg) => {
          if (!this.runs.delete(id)) return;
          clearTimeout(timer);
          if (opts.signal) opts.signal.removeEventListener('abort', onAbort);
          this.lastUsed = Date.now();
          events.emit('changed');
          this.armIdle();
          if (msg.error) reject(new Error(msg.error));
          else
            resolve({
              exitCode: msg.exitCode ?? null,
              signal: msg.signal ?? null,
              killed: !!msg.killed,
              timedOut,
              truncated,
              where: cwd,
              machine: rec.name,
            });
        },
      });
      events.emit('changed');
      proc.postMessage({ type: 'run', id, command, cwd, mount });
    });
  }

  async stop(): Promise<void> {
    const proc = this.child;
    if (!proc) return;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        try {
          proc.kill();
        } catch {
          /* gone */
        }
        resolve();
      }, 5000);
      proc.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
      try {
        proc.postMessage({ type: 'stop' });
      } catch {
        clearTimeout(timer);
        resolve();
      }
    });
    if (this.child === proc) this.child = null;
    this.booted = null;
    if (this.state !== 'error') this.setState('stopped');
  }

  postStop() {
    try {
      if (this.child) this.child.postMessage({ type: 'stop' });
    } catch {
      /* quitting */
    }
  }
}

interface Run {
  onData: (stream: 'stdout' | 'stderr', data: Uint8Array) => void;
  finish: (result: any) => void;
  drive: ReturnType<typeof createDriveOps> | null;
  mountId: string;
}

const machines = new Map<string, Machine>();

function machine(id: string): Machine {
  let m = machines.get(id);
  if (!m) {
    m = new Machine(id);
    machines.set(id, m);
  }
  return m;
}

/**
 * Change a machine's size: Settings, or the user's yes to their AI. Checked against what this
 * computer can give and the disk it has (it only grows). The machine restarts with it once no
 * command is running.
 */
export async function resize(id: string, next: Partial<Resources>): Promise<Resources> {
  const list = await records();
  const rec = list.find((m) => m.id === id);
  if (!rec) throw new Error('That Linux machine was deleted');
  const current = resourcesOf(rec);
  const out = settingsChange(next, current, await limits(id), await runtime.diskSize(id));
  if (id === MAIN_ID) {
    for (const key of ['memoryMiB', 'cpus', 'diskGiB'] as const) {
      if (out[key] !== current[key]) await settingsDb.set(RESOURCE_SETTINGS[key], out[key]);
    }
  } else {
    Object.assign(rec, out);
    await saveRecords(list);
  }
  return out;
}

/** A new machine (Settings): a name, and optionally its size and internet switch. */
export async function create(args: { name?: string; net?: boolean } & Partial<Resources>): Promise<MachineRecord> {
  const list = await records();
  let id = machineId(randomBytes(4));
  while (id === MAIN_ID || list.some((m) => m.id === id)) id = machineId(randomBytes(4));
  const can = limitsFor({
    totalMemBytes: os.totalmem(),
    hostCpus: hostCpus(),
    freeDiskBytes: await runtime.freeBytes(),
    diskBytes: 0,
  });
  const size = settingsChange(
    { memoryMiB: args.memoryMiB, cpus: args.cpus, diskGiB: args.diskGiB },
    DEFAULT_RESOURCES,
    can,
    0
  );
  const rec = newMachine({ ...args, ...size }, list, id);
  await saveRecords([...list, rec]);
  knownIds.add(rec.id);
  events.emit('changed');
  return rec;
}

/** Rename a machine, switch its internet, or make it the default. */
export async function update(
  id: string,
  change: { name?: string; net?: boolean; makeDefault?: boolean }
): Promise<MachineRecord> {
  const list = await records();
  const rec = list.find((m) => m.id === id);
  if (!rec) throw new Error('That Linux machine was deleted');
  let save = false;
  if (change.name != null && change.name !== rec.name) {
    rec.name = cleanName(change.name, list, id);
    save = true;
  }
  if (change.net != null && !!change.net !== rec.net) {
    rec.net = !!change.net;
    if (id === MAIN_ID) await settingsDb.set('linux_machine_net', rec.net ? 1 : 0);
    else save = true;
  }
  if (save) await saveRecords(list);
  if (change.makeDefault) await settingsDb.set('linux_machine_default', id);
  events.emit('changed');
  return rec;
}

/** Delete a machine and its files (not main, which is only reset). */
export async function remove(id: string): Promise<void> {
  if (id === MAIN_ID) throw new Error('The first machine can be reset, not deleted');
  const list = await records();
  if (!list.some((m) => m.id === id)) return;
  const m = machines.get(id);
  if (m) await m.stop();
  machines.delete(id);
  await docker.removeAll(id).catch(() => {});
  await runtime.removeMachine(id);
  await saveRecords(list.filter((r) => r.id !== id));
  if ((await defaultId()) === id) await settingsDb.set('linux_machine_default', MAIN_ID);
  knownIds.delete(id);
  events.emit('changed');
}

function runtimeState(enabled: boolean, installed: boolean): MachineState {
  if (!enabled) return 'off';
  if (downloading) return 'downloading';
  if (installError && !installed) return 'error';
  return installed ? 'stopped' : 'missing';
}

async function machineStatus(rec: MachineRecord, enabled: boolean, shared: MachineState, isDefault: boolean) {
  const m = machines.get(rec.id);
  let shown: MachineState = shared;
  if (shared === 'stopped' && m) shown = m.state;
  const can = await limits(rec.id);
  const wanted = bootResources(rec, can);
  const running = shown === 'running' && m && m.booted ? m : null;
  const dockerRuns = enabled ? docker.running(rec.id) : [];
  return {
    id: rec.id,
    name: rec.name,
    isDefault,
    net: rec.net,
    // Its size: what is set, what this computer can give, what it runs with now (and whether it
    // restarts for a change), and its disk file's length.
    resources: resourcesOf(rec),
    limits: can,
    current: running ? { ...running.booted!.resources, cpus: running.booted!.cpus } : null,
    restartPending:
      !!running && (running.booted!.net !== rec.net || needsRestart(running.booted!.resources, wanted)),
    diskSize: await runtime.diskSize(rec.id),
    state: shown,
    error: shown === 'error' ? (m && m.lastError) || installError : '',
    running: m ? m.runs.size : 0,
    // What its disk and its containers' images and volumes take on this computer.
    diskBytes: (await runtime.fileBytes(runtime.diskPath(rec.id))) + (await docker.bytes(rec.id)),
    // Containers `docker` started (docker.ts): they run beside the machine, not in it.
    containers: dockerRuns.reduce((n, r) => n + r.containers, 0),
    // Their published ports, each on a free port of this computer (docker-rules.ts publishedPorts).
    ports: dockerRuns.flatMap((r) => r.ports),
  };
}

export async function status({ spaceId }: { spaceId?: number | null } = {}) {
  const enabled = await isOn();
  const installed = await runtime.isInstalled();
  const shared = runtimeState(enabled, installed);
  const list = await records();
  const dflt = defaultMachine(list, await defaultId());
  const all = await Promise.all(list.map((rec) => machineStatus(rec, enabled, shared, rec.id === dflt.id)));
  // Everything kept on this computer: the runtime, every disk, every machine's containers.
  let totalBytes = 0;
  if (enabled || installed || all.some((m) => m.diskBytes)) {
    totalBytes = await runtime.diskBytes(runtime.runtimeDir());
    for (const m of all) totalBytes += m.diskBytes;
  }
  return {
    enabled,
    // The runtime the machines share: 'off', 'missing', 'downloading', 'stopped' (here), or 'error'.
    state: shared,
    error: shared === 'error' ? installError : '',
    progress: shared === 'downloading' ? progress : null,
    version: RUNTIME.version,
    distro: DISTRO.name,
    defaultId: dflt.id,
    // The machine the asking page's Space picked, or null for the computer's default.
    spaceDefaultId: await spaceMachineId(spaceId, list),
    maxMachines: MAX_MACHINES,
    // The memory every running machine may take together.
    memoryBudgetMiB: memoryBudgetMiB(os.totalmem()),
    diskBytes: totalBytes,
    machines: all,
  };
}

// Downloads the runtime if it isn't here. Called when the setting is turned on, and before a boot.
export async function setup(): Promise<void> {
  if (!(await isOn())) throw new Error('Turn on the Linux machine in Settings first');
  if (await runtime.isInstalled()) {
    if (installError) {
      installError = '';
      events.emit('changed');
    }
    return;
  }
  progress = { loaded: 0, total: 0 };
  downloading = true;
  installError = '';
  events.emit('changed');
  try {
    let last = 0;
    await runtime.install((p) => {
      progress = p;
      if (Date.now() - last > 250) {
        last = Date.now();
        events.emit('changed');
      }
    });
  } catch (err: any) {
    installError = (err && err.message) || String(err);
    throw err;
  } finally {
    progress = null;
    downloading = false;
    events.emit('changed');
  }
}

/** What a running machine used over the last HISTORY_MS, a point each SAMPLE_MS (usage.ts). */
export function usage(id: string = MAIN_ID) {
  const m = machines.get(id);
  if (m) return m.usage();
  return { id, running: false, sampleMs: SAMPLE_MS, historyMs: HISTORY_MS, cpus: 0, history: [] };
}

export interface RunOptions {
  command: string;
  // The machine, by name or id; none is the Space's (spaceId), or else the computer's default.
  machine?: string | null;
  spaceId?: number | null;
  // The terminal's directory (hyper://<key>/<path>), mounted for this run; none runs in the home folder.
  cwd?: string;
  // The fs facade for the page that asked, and whether that page can write the drive.
  api?: DriveApi;
  writable?: boolean;
  // Writes stage in the drive's Draft, and reads see it (drive-fs.ts). `onChange` hears each path the
  // run changes, once, with its bytes before.
  draft?: boolean;
  onChange?: (path: string, prior: Uint8Array | null) => void;
  onData?: (stream: 'stdout' | 'stderr', data: Uint8Array) => void;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface RunResult {
  exitCode: number | null;
  signal: number | null;
  killed: boolean;
  timedOut: boolean;
  truncated: boolean;
  where: string;
  // The machine's name.
  machine: string;
}

export async function run(opts: RunOptions): Promise<RunResult> {
  if (!(await isOn()))
    throw new Error('The Linux machine is off. Turn it on in Settings, under Experimental.');
  const rec = await pick(opts.machine, opts.spaceId);
  return machine(rec.id).run(rec, opts);
}

/** Stop one machine, or all of them. */
export async function stop(id?: string): Promise<void> {
  if (id) await machines.get(id)?.stop();
  else await Promise.all([...machines.values()].map((m) => m.stop()));
}

// Stops the containers `docker` started in a machine (Settings).
export function stopContainers(id: string = MAIN_ID): number {
  const n = docker.stopAll(id);
  events.emit('changed');
  return n;
}

// Wipes what was installed in a machine (its disk); its next command starts from a clean Alpine.
export async function reset(id: string = MAIN_ID): Promise<void> {
  await recordOf(id);
  await machines.get(id)?.stop();
  await runtime.removeDisk(id);
  events.emit('changed');
}

// Stops them all and deletes everything they downloaded and kept. The machines stay listed.
export async function removeFiles(): Promise<void> {
  await stop();
  for (const rec of await records()) await docker.removeAll(rec.id).catch(() => {});
  await runtime.removeAll();
  installError = '';
  for (const m of machines.values()) if (m.state === 'error') m.setState('stopped');
  events.emit('changed');
}

// After a change of a machine's internet switch or size: an idle running machine restarts now, a
// busy one before its next command.
async function reconcile() {
  const list = await records().catch(() => [] as MachineRecord[]);
  for (const m of machines.values()) {
    const rec = list.find((r) => r.id === m.id);
    if (!rec) await m.stop().catch(() => {});
    else if (!m.runs.size && (await m.stale(rec).catch(() => false))) await m.stop().catch(() => {});
  }
  events.emit('changed');
}

function stopAllContainers() {
  for (const id of knownIds) {
    try {
      docker.stopAll(id);
    } catch {
      /* gone */
    }
  }
}

export function init() {
  records().catch(() => {});
  // Turning the setting off stops every machine; their files stay until the user deletes them.
  settingsDb.on('set:linux_machine', (value: any) => {
    if (+value !== 1) {
      stop().catch(() => {});
      stopAllContainers();
    }
    events.emit('changed');
  });
  for (const key of ['linux_machine_net', 'linux_machines', ...Object.values(RESOURCE_SETTINGS)]) {
    settingsDb.on(`set:${key}`, () => {
      reconcile().catch(() => {});
    });
  }
  settingsDb.on('set:linux_machine_default', () => events.emit('changed'));
  app.on('before-quit', () => {
    for (const m of machines.values()) m.postStop();
    // Containers run in processes of their own: they stop with Nomad.
    stopAllContainers();
  });
}
