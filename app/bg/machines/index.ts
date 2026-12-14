// The Linux machine's host (ADR-0050, experimental, off until the `linux_machine` setting is on).
// One machine per computer: unkernel in a utility process (machine-worker.ts), booted on the first
// command and stopped after IDLE_STOP_MS without one. Its disk and runtime are files on this
// computer only (runtime.ts), never in the Vault or a drive.
//
// A run names at most one drive, which is mounted for as long as the run lasts and served through
// the fs facade of the page that asked (drive-fs.ts). The network is off unless
// `linux_machine_net` is on, and then reaches public addresses only (rules.ts netVerdict).

import { app, utilityProcess } from 'electron';
import { EventEmitter } from 'events';
import os from 'os';
import { join } from 'path';
import * as settingsDb from '../dbs/settings';
import * as runtime from './runtime';
import * as docker from './docker';
import { createDriveOps, DriveApi } from './drive-fs';
import {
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

export const WORKER = 'bg/machines/machine-worker.build.js';

export const events = new EventEmitter();

let child: Electron.UtilityProcess | null = null;
let booting: Promise<void> | null = null;
let state: MachineState = 'off';
let lastError = '';
let progress: { loaded: number; total: number } | null = null;
let idleTimer: NodeJS.Timeout | null = null;
let runSeq = 0;
let mountSeq = 0;
// What the running machine started with: a change takes a restart once no command is running.
let booted: { net: boolean; resources: Resources; cpus: number } | null = null;

// What it uses (usage.ts): read every SAMPLE_MS while it runs, the last HISTORY_MS kept for
// Settings' graphs. Reading never keeps it running: the idle stop counts commands only.
let history: UsagePoint[] = [];
let lastSample: Sample | null = null;
let sampleTimer: NodeJS.Timeout | null = null;
let sampleSeq = 0;
const sampleWaiters = new Map<number, (msg: any) => void>();

interface Run {
  onData: (stream: 'stdout' | 'stderr', data: Uint8Array) => void;
  finish: (result: any) => void;
  drive: ReturnType<typeof createDriveOps> | null;
  mountId: string;
}
const runs = new Map<number, Run>();

function setState(next: MachineState, error = '') {
  state = next;
  lastError = error;
  events.emit('changed');
}

async function isOn(): Promise<boolean> {
  return +(await settingsDb.get('linux_machine')) === 1;
}

async function netOn(): Promise<boolean> {
  return +(await settingsDb.get('linux_machine_net')) === 1;
}

// The size the user set (Settings → Experimental, or a yes to their AI's growLinuxMachine).
export async function setResources(): Promise<Resources> {
  return resourcesOf({
    memoryMiB: await settingsDb.get(RESOURCE_SETTINGS.memoryMiB),
    cpus: await settingsDb.get(RESOURCE_SETTINGS.cpus),
    diskGiB: await settingsDb.get(RESOURCE_SETTINGS.diskGiB),
  });
}

// What this computer can give the machine now (resources.ts limitsFor).
export async function limits() {
  return limitsFor({
    totalMemBytes: os.totalmem(),
    hostCpus: typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length,
    freeDiskBytes: await runtime.freeBytes(),
    diskBytes: await runtime.diskSize(),
  });
}

// What the next boot gets: what is set, within what this computer can give.
async function wantedResources(): Promise<Resources> {
  return bootResources(await setResources(), await limits());
}

/**
 * Change the machine's size: Settings, or the user's yes to their AI. Checked against what this
 * computer can give and the disk it has (it only grows). The machine restarts with it once no
 * command is running.
 */
export async function resize(next: Partial<Resources>): Promise<Resources> {
  const current = await setResources();
  const out = settingsChange(next, current, await limits(), await runtime.diskSize());
  for (const key of ['memoryMiB', 'cpus', 'diskGiB'] as const) {
    if (out[key] !== current[key]) await settingsDb.set(RESOURCE_SETTINGS[key], out[key]);
  }
  return out;
}

export async function status() {
  const enabled = await isOn();
  const installed = await runtime.isInstalled();
  let shown: MachineState = state;
  if (!enabled) shown = 'off';
  else if (state === 'off' || state === 'missing' || state === 'stopped')
    shown = installed ? 'stopped' : 'missing';
  const set = await setResources();
  const can = await limits();
  const wanted = bootResources(set, can);
  const running = shown === 'running' && booted;
  const dockerRuns = enabled ? docker.running() : [];
  return {
    enabled,
    net: await netOn(),
    // Its size: what is set, what this computer can give, what it runs with now (and whether it
    // restarts for a change), and its disk file's length.
    resources: set,
    limits: can,
    current: running ? { ...booted!.resources, cpus: booted!.cpus } : null,
    restartPending: !!running && (booted!.net !== (await netOn()) || needsRestart(booted!.resources, wanted)),
    diskSize: await runtime.diskSize(),
    state: shown,
    error: shown === 'error' ? lastError : '',
    progress: shown === 'downloading' ? progress : null,
    version: RUNTIME.version,
    distro: DISTRO.name,
    running: runs.size,
    diskBytes: enabled || installed ? (await runtime.diskBytes()) + (await docker.outsideBytes()) : 0,
    // Containers `docker` started (docker.ts): they run beside the machine, not in it.
    containers: enabled ? dockerRuns.reduce((n, r) => n + r.containers, 0) : 0,
    // Their published ports, each on a free port of this computer (docker-rules.ts publishedPorts).
    ports: enabled ? dockerRuns.flatMap((r) => r.ports) : [],
  };
}

// Downloads the runtime if it isn't here. Called when the setting is turned on, and before a boot.
export async function setup(): Promise<void> {
  if (!(await isOn())) throw new Error('Turn on the Linux machine in Settings first');
  if (await runtime.isInstalled()) {
    if (state === 'off' || state === 'missing' || state === 'error') setState('stopped');
    return;
  }
  progress = { loaded: 0, total: 0 };
  setState('downloading');
  try {
    let last = 0;
    await runtime.install((p) => {
      progress = p;
      if (Date.now() - last > 250) {
        last = Date.now();
        events.emit('changed');
      }
    });
    progress = null;
    setState('stopped');
  } catch (err: any) {
    progress = null;
    setState('error', (err && err.message) || String(err));
    throw err;
  }
}

function armIdle() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = null;
  if (!child || runs.size) return;
  idleTimer = setTimeout(() => {
    if (!runs.size) stop().catch(() => {});
  }, IDLE_STOP_MS);
  if (idleTimer.unref) idleTimer.unref();
}

function onMessage(msg: any) {
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'out') {
    const run = runs.get(msg.id);
    if (run) run.onData(msg.stream === 'stderr' ? 'stderr' : 'stdout', msg.data);
  } else if (msg.type === 'done') {
    const run = runs.get(msg.id);
    if (run) run.finish(msg);
  } else if (msg.type === 'sample') {
    const waiter = sampleWaiters.get(msg.sampleId);
    if (waiter) {
      sampleWaiters.delete(msg.sampleId);
      waiter(msg);
    }
  } else if (msg.type === 'fs') {
    const run = [...runs.values()].find((r) => r.mountId === msg.mountId && r.drive);
    const answer = (r: any) =>
      child && child.postMessage({ type: 'fsResult', callId: msg.callId, ...r });
    if (!run || !run.drive) answer({ ok: false, code: 'EIO', message: 'The drive is gone' });
    else run.drive(msg.op, msg.args).then(answer, () => answer({ ok: false, code: 'EIO' }));
  }
}

function readUsage(proc: Electron.UtilityProcess): Promise<string | null> {
  const sampleId = ++sampleSeq;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      sampleWaiters.delete(sampleId);
      resolve(null);
    }, SAMPLE_TIMEOUT_MS + 1000);
    sampleWaiters.set(sampleId, (msg) => {
      clearTimeout(timer);
      resolve(msg.error ? null : String(msg.text || ''));
    });
    try {
      proc.postMessage({ type: 'sample', sampleId, command: SAMPLE_COMMAND, timeout: SAMPLE_TIMEOUT_MS });
    } catch {
      sampleWaiters.delete(sampleId);
      clearTimeout(timer);
      resolve(null);
    }
  });
}

function stopSampling() {
  if (sampleTimer) clearTimeout(sampleTimer);
  sampleTimer = null;
  for (const waiter of sampleWaiters.values()) waiter({ error: 'stopped' });
  sampleWaiters.clear();
  history = [];
  lastSample = null;
}

function startSampling(proc: Electron.UtilityProcess) {
  stopSampling();
  const tick = async () => {
    sampleTimer = null;
    const started = Date.now();
    const text = await readUsage(proc);
    if (child !== proc || state !== 'running') return;
    if (text != null) {
      const next = parseSample(text, Date.now());
      history = addPoint(history, usagePoint(lastSample, next));
      lastSample = next;
      events.emit('usage');
    }
    sampleTimer = setTimeout(tick, Math.max(250, SAMPLE_MS - (Date.now() - started)));
    if (sampleTimer.unref) sampleTimer.unref();
  };
  sampleTimer = setTimeout(tick, 0);
  if (sampleTimer.unref) sampleTimer.unref();
}

/** What the running machine used over the last HISTORY_MS, a point each SAMPLE_MS (usage.ts). */
export function usage() {
  const running = state === 'running' && !!child && !!booted;
  return {
    running,
    sampleMs: SAMPLE_MS,
    historyMs: HISTORY_MS,
    cpus: running ? booted!.cpus : 0,
    history: running ? history : [],
  };
}

async function ensureRunning(): Promise<void> {
  if (child && state === 'running') return;
  if (booting) return booting;
  booting = (async () => {
    await setup();
    const net = await netOn();
    const resources = await wantedResources();
    const dockerOpts = await docker.bootOptions().catch(() => null);
    setState('starting');
    const proc = utilityProcess.fork(join(app.getAppPath(), WORKER), [], {
      serviceName: 'nomad-linux-machine',
      stdio: 'ignore',
    });
    child = proc;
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
        }
        else if (msg && msg.type === 'boot-error')
          done(() => reject(new Error(msg.error || 'The Linux machine didn’t start')));
        else onMessage(msg);
      });
      proc.once('exit', (code) => {
        if (child === proc) child = null;
        for (const run of runs.values()) run.finish({ error: 'The Linux machine stopped' });
        if (idleTimer) clearTimeout(idleTimer);
        idleTimer = null;
        if (!child) stopSampling();
        done(() => reject(new Error(`The Linux machine didn’t start (${code})`)));
        if (state === 'running' || state === 'starting' || state === 'downloading')
          setState('stopped');
      });
      proc.once('spawn', () => {
        proc.postMessage({
          type: 'boot',
          entry: runtime.runtimeEntry(),
          disk: runtime.diskPath(),
          distro: runtime.distroPath(),
          memoryMiB: resources.memoryMiB,
          cpus: resources.cpus,
          diskBytes: diskTarget(resources.diskGiB),
          net,
          docker: dockerOpts,
        });
      });
    });
    booted = { net, resources, cpus: gotCpus };
    progress = null;
    setState('running');
    startSampling(proc);
    armIdle();
  })()
    .catch((err) => {
      try {
        if (child) child.kill();
      } catch {
        /* gone */
      }
      child = null;
      setState('error', (err && err.message) || String(err));
      throw err;
    })
    .finally(() => {
      booting = null;
    });
  return booting;
}

export interface RunOptions {
  command: string;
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
}

export async function run(opts: RunOptions): Promise<RunResult> {
  if (!(await isOn()))
    throw new Error('The Linux machine is off. Turn it on in Settings, under Experimental.');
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
    mount = { path: place.mount, id: `m${++mountSeq}`, readOnly, draft };
    cwd = place.cwd;
    drive = createDriveOps(opts.api, place.key, { readOnly, draft, onChange: opts.onChange });
  }
  // A change of the network setting or the machine's size takes a new boot, once it is free.
  if (child && state === 'running' && !runs.size && booted) {
    if (booted.net !== (await netOn()) || needsRestart(booted.resources, await wantedResources())) await stop();
  }
  await ensureRunning();
  if (!child) throw new Error('The Linux machine stopped');
  const proc = child;
  const id = ++runSeq;
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = null;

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
    runs.set(id, {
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
      finish(msg) {
        if (!runs.delete(id)) return;
        clearTimeout(timer);
        if (opts.signal) opts.signal.removeEventListener('abort', onAbort);
        events.emit('changed');
        armIdle();
        if (msg.error) reject(new Error(msg.error));
        else
          resolve({
            exitCode: msg.exitCode ?? null,
            signal: msg.signal ?? null,
            killed: !!msg.killed,
            timedOut,
            truncated,
            where: cwd,
          });
      },
    });
    events.emit('changed');
    proc.postMessage({ type: 'run', id, command, cwd, mount });
  });
}

export async function stop(): Promise<void> {
  const proc = child;
  if (!proc) return;
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = null;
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
  if (child === proc) child = null;
  if (state !== 'error') setState('stopped');
}

// Stops the containers `docker` started (Settings).
export function stopContainers(): number {
  const n = docker.stopAll();
  events.emit('changed');
  return n;
}

// Wipes what was installed in the machine (its disk); the next command starts from a clean Alpine.
export async function reset(): Promise<void> {
  await stop();
  await runtime.removeDisk();
  events.emit('changed');
}

// Stops it and deletes everything it downloaded and kept.
export async function removeFiles(): Promise<void> {
  await stop();
  await docker.removeAll().catch(() => {});
  await runtime.removeAll();
  setState('off');
}

export function init() {
  // Turning the setting off stops the machine; its files stay until the user deletes them.
  settingsDb.on('set:linux_machine', (value: any) => {
    if (+value !== 1) {
      stop().catch(() => {});
      docker.stopAll();
    }
    events.emit('changed');
  });
  // The network or the machine's size: a new boot, now if no command is running, else before the
  // next command once they end.
  for (const key of ['linux_machine_net', ...Object.values(RESOURCE_SETTINGS)]) {
    settingsDb.on(`set:${key}`, () => {
      if (!runs.size) stop().catch(() => {});
      events.emit('changed');
    });
  }
  app.on('before-quit', () => {
    try {
      if (child) child.postMessage({ type: 'stop' });
    } catch {
      /* quitting */
    }
    // Containers run in processes of their own: they stop with Nomad.
    try {
      docker.stopAll();
    } catch {
      /* quitting */
    }
  });
}
