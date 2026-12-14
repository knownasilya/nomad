// `docker` and `docker-compose` in the Linux machine (ADR-0050 amendment 6), on the machine's side.
//
// machine-worker.ts gives the guest both names as unkernel host commands. A guest program that runs
// one calls dockerCommand here, in the machine's utility process: the Compose project's folder (or
// the guest's folder) is copied out of the guest with its own tar, into a folder of this computer's
// (docker-rules.ts workDir), and unoci's CLI runs there as a Node process of Nomad's own binary
// (ELECTRON_RUN_AS_NODE), streaming its output back to the guest program. unoci boots every container
// as its own small unkernel machine in a process of its own, so containers keep running after the
// command, and after the Linux machine stops, until `docker compose down` or Nomad quits (docker.ts).
//
// A bind mount is therefore the copy, not the guest's folder: each docker command copies the folder
// again, in place, and what a container writes there stays in the copy. A named volume is the place
// for data that lasts.

import { spawn, ChildProcess } from 'child_process';
import { accessSync, constants as fsConstants, promises as fsp, readdirSync, readFileSync } from 'fs';
import { dirname, join } from 'path';
import {
  HOST_ADDRESS,
  HOST_NAME,
  MAX_PROJECT_BYTES,
  copyableRoot,
  dockerPlan,
  findProjectLine,
  guestEnv,
  guestOutput,
  guestPath,
  hostEnv,
  inWork,
  mapVolumeArgs,
  publishedPorts,
  syncPlan,
  tarEntries,
  workDir,
} from './docker-rules';

export interface DockerHost {
  vm: any;
  // Nomad's own binary (main's process.execPath), which runs as Node with ELECTRON_RUN_AS_NODE.
  nodePath: string;
  // The unoci bundle (scripts/build.js), and the unkernel runtime it boots containers with.
  cli: string;
  entry: string;
  cacheDir: string;
  net: boolean;
  version?: string;
  log?: (text: string) => void;
}

const children = new Set<ChildProcess>();
const syncing = new Map<string, Promise<any>>();

// One folder's copy at a time: two commands from one project don't write it at once.
function inTurn<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const next = (syncing.get(key) || Promise.resolve()).then(fn, fn);
  syncing.set(
    key,
    next.catch(() => {})
  );
  return next;
}

async function readAll(stream: ReadableStream<Uint8Array>, cap: number): Promise<Uint8Array> {
  const reader = stream.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.length;
    if (total > cap) {
      reader.cancel().catch(() => {});
      throw new Error(
        `The project’s folder holds more than ${Math.round(cap / 1048576)} MB, too much to copy out of the machine for each docker command.`
      );
    }
    parts.push(value);
  }
  return Buffer.concat(parts);
}

// Runs a command in the guest, as the user who ran docker: its stdout, or an error with its stderr.
async function guestRun(vm: any, args: string[], opts: { cwd?: string; uid: number; cap: number }) {
  const proc = await vm.spawn(args[0], args.slice(1), { pty: false, cwd: opts.cwd, user: opts.uid });
  proc.stdin.close().catch(() => {});
  const [out, err, end] = await Promise.all([
    readAll(proc.stdout, opts.cap),
    readAll(proc.stderr, 64 * 1024),
    proc.ended,
  ]);
  const code = end && end.type === 'exit' ? end.code : 1;
  if (code !== 0) throw new Error(Buffer.from(err).toString('utf8').trim() || `${args[0]} failed (${code})`);
  return out;
}

async function listWork(dir: string) {
  const have = new Map<string, { type: 'dir' | 'file'; data?: () => Uint8Array }>();
  const walk = async (rel: string) => {
    let entries: import('fs').Dirent[] = [];
    try {
      entries = await fsp.readdir(join(dir, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        have.set(p, { type: 'dir' });
        await walk(p);
      } else if (e.isFile()) {
        have.set(p, { type: 'file', data: () => readFileSync(join(dir, p)) });
      } else {
        // A symbolic link or anything else the copy never makes: it goes.
        have.set(p, { type: 'file', data: () => new Uint8Array(0) });
      }
    }
  };
  await walk('');
  return have;
}

// Copies the guest's folder into `work`, writing only what changed, so a running container's bind
// mount sees the new files and keeps the rest.
async function copyFolder(host: DockerHost, guestDir: string, work: string, uid: number) {
  const tar = await guestRun(host.vm, ['tar', '-c', '-f', '-', '.'], {
    cwd: guestDir,
    uid,
    cap: MAX_PROJECT_BYTES,
  });
  const entries = tarEntries(tar);
  await fsp.mkdir(work, { recursive: true });
  const plan = syncPlan(entries, await listWork(work));
  for (const p of plan.remove) await fsp.rm(join(work, p), { recursive: true, force: true });
  for (const p of plan.mkdir) await fsp.mkdir(join(work, p), { recursive: true });
  for (const e of plan.write) {
    const file = join(work, e.path);
    await fsp.mkdir(dirname(file), { recursive: true });
    await fsp.writeFile(file, e.data!);
    await fsp.chmod(file, e.mode || 0o644).catch(() => {});
  }
  if (plan.skipped.length && host.log) host.log(`docker: left out ${plan.skipped.length} symbolic link(s)`);
}

function readable(file: string): boolean {
  try {
    accessSync(file, fsConstants.R_OK);
    return true;
  } catch {
    return false;
  }
}

async function write(stream: WritableStream<Uint8Array | string>, data: Uint8Array | string) {
  const w = stream.getWriter();
  try {
    await w.write(data);
  } finally {
    w.releaseLock();
  }
}

/** The handler for a guest's `docker …` or `docker-compose …` (an unkernel HostCommand). */
export async function dockerCommand(host: DockerHost, ctx: any): Promise<any> {
  const plan = dockerPlan(ctx.name, ctx.args || [], host.version);
  if (plan.answer) {
    await write(plan.answer.code ? ctx.stderr : ctx.stdout, plan.answer.text);
    return plan.answer.code;
  }
  const guestCwd = guestPath(ctx.cwd || '/');
  let cwd = join(host.cacheDir, 'work');
  let guestRoot = '';
  let work = '';
  let args = plan.args;
  if (plan.files !== 'none') {
    let root = guestCwd;
    if (plan.files === 'project') {
      const found = Buffer.from(
        await guestRun(host.vm, ['sh', '-c', findProjectLine(guestCwd)], { uid: ctx.uid, cap: 4096 })
      )
        .toString('utf8')
        .trim();
      if (found) root = found;
    }
    const refuse = copyableRoot(root);
    if (refuse) {
      await write(ctx.stderr, refuse + '\n');
      return 1;
    }
    guestRoot = root;
    work = workDir(host.cacheDir, root);
    await inTurn(work, () => copyFolder(host, root, work, ctx.uid));
    cwd = inWork(root, work, guestCwd) || work;
    args = mapVolumeArgs(args, root, work);
  }
  await fsp.mkdir(cwd, { recursive: true });

  const color = !!(ctx.isTTY && ctx.isTTY.stdout);
  const child = spawn(host.nodePath, [host.cli, ...args], {
    cwd,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: {
      ...guestEnv(ctx.env || {}),
      ...hostEnv(process.env as Record<string, string>, readable),
      ELECTRON_RUN_AS_NODE: '1',
      PATH: process.env.PATH || '/usr/bin:/bin',
      HOME: process.env.HOME || '',
      TMPDIR: process.env.TMPDIR || '',
      UNOCI_CACHE_DIR: host.cacheDir,
      NOMAD_UNKERNEL_ENTRY: host.entry,
      NOMAD_DOCKER_NET: host.net ? '1' : '0',
      ...(color ? { FORCE_COLOR: '1' } : { NO_COLOR: '1' }),
    },
  });
  children.add(child);

  const forward = (from: NodeJS.ReadableStream | null, to: WritableStream<Uint8Array | string>) =>
    new Promise<void>((resolve) => {
      if (!from) return resolve();
      const w = to.getWriter();
      let chain = Promise.resolve();
      from.on('data', (chunk: Buffer) => {
        // Only text that names the copy is rewritten: anything else (a file a container printed)
        // goes byte for byte.
        const text = guestRoot && chunk.includes(work) ? guestOutput(chunk.toString('utf8'), work, guestRoot) : null;
        (from as any).pause();
        chain = chain
          .then(() => w.write(text != null ? text : new Uint8Array(chunk)))
          .catch(() => {})
          .then(() => {
            (from as any).resume();
          });
      });
      from.on('end', () => chain.then(() => (w.releaseLock(), resolve())));
      from.on('error', () => chain.then(() => (w.releaseLock(), resolve())));
    });

  // The guest's stdin, only for commands that read it (exec, run -i): read here as unoci takes it.
  if (plan.stdin && child.stdin) {
    (async () => {
      const reader = ctx.stdin.getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value && !child.stdin!.write(Buffer.from(value)))
            await new Promise((r) => child.stdin!.once('drain', r));
        }
      } catch {
        /* the guest program is gone */
      }
      child.stdin!.end();
    })();
  } else if (child.stdin) child.stdin.end();

  // Ctrl-C or a killed guest program: unoci gets SIGINT (a foreground `compose up` takes its
  // services down), then SIGKILL if it hasn't gone in 15 s.
  const onAbort = () => {
    try {
      child.kill('SIGINT');
    } catch {
      /* gone */
    }
    const t = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        /* gone */
      }
    }, 15_000);
    if (t.unref) t.unref();
  };
  if (ctx.signal) {
    if (ctx.signal.aborted) onAbort();
    else ctx.signal.addEventListener('abort', onAbort, { once: true });
  }

  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    child.once('error', (err: any) => {
      write(ctx.stderr, `docker couldn’t start: ${err && err.message}\n`).catch(() => {});
      resolve({ code: 127, signal: null });
    });
    child.once('exit', (code, signal) => resolve({ code, signal }));
  });
  const [end] = await Promise.all([exited, forward(child.stdout, ctx.stdout), forward(child.stderr, ctx.stderr)]);
  children.delete(child);
  if (ctx.signal) ctx.signal.removeEventListener('abort', onAbort);
  if (end.signal) return { signal: end.signal };
  return end.code ?? 1;
}

// unoci's state files: a Compose project's (projects/<name>/state.json) and a container's
// (containers/<id>/state.json).
export function readStates(cacheDir: string): any[] {
  const out: any[] = [];
  for (const kind of ['projects', 'containers']) {
    let names: string[] = [];
    try {
      names = readdirSync(join(cacheDir, kind));
    } catch {
      continue;
    }
    for (const name of names) {
      try {
        out.push(JSON.parse(readFileSync(join(cacheDir, kind, name, 'state.json'), 'utf8')));
      } catch {
        /* none, or being written */
      }
    }
  }
  return out;
}

export function isAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: any) {
    return err && err.code === 'EPERM';
  }
}

function refused(ev: any, message: string) {
  queueMicrotask(() => ev.onClose(Object.assign(new Error(message), { code: 'ECONNREFUSED' })));
  return { write() {}, end() {}, destroy() {}, pause() {}, resume() {}, buffered: 0 };
}

// The machine's network: `host.docker.internal` answers on the ports containers published (and
// nothing else of this computer's); everything else goes to `inner`, the machine's own network, or
// is refused while its internet is off.
export function machineNet(sdk: any, cacheDir: string, inner: any | null) {
  const direct = sdk.directBackend();
  return {
    async lookup(name: string) {
      if (String(name).toLowerCase().replace(/\.$/, '') === HOST_NAME) return [HOST_ADDRESS];
      if (inner) return inner.lookup(name);
      throw Object.assign(new Error(`${name}: the Linux machine’s internet is off`), { code: 'ENOTFOUND' });
    },
    connect(info: any, ev: any) {
      if (info && info.host === HOST_ADDRESS) {
        const asked = Number(info.port);
        const port = publishedPorts(readStates(cacheDir), isAlive).get(asked);
        if (!port) return refused(ev, `${HOST_NAME}:${asked}: no container published that port`);
        return direct.connect({ ...info, host: '127.0.0.1', port }, ev);
      }
      if (inner) return inner.connect(info, ev);
      return refused(ev, `${info && info.host}: the Linux machine’s internet is off`);
    },
    udp: inner && inner.udp ? (addr: any, ev: any) => inner.udp(addr, ev) : undefined,
    ping: inner && inner.ping ? (h: string, t: number) => inner.ping(h, t) : undefined,
    close() {
      try {
        if (inner && inner.close) inner.close();
        if (direct.close) direct.close();
      } catch {
        /* closing */
      }
    },
  };
}

// The machine is stopping: unoci commands still running end with it (the containers they started
// keep running; docker.ts stops those).
export function stopCommands() {
  for (const child of children) {
    try {
      child.kill('SIGINT');
    } catch {
      /* gone */
    }
  }
}
