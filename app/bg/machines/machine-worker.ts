// The Linux machine's process (ADR-0050): a utility process that boots unkernel and runs commands
// in it. index.ts forks machine-worker.build.js (scripts/build.js bundles this file) and is the only
// thing it talks to: boot and run come in, output and the drive's file calls go out.
//
// The kernel is a WebAssembly module, so nothing in the guest reaches this process's files or
// sockets except through what is handed to it here: one drive per mount (served by the parent over
// nomad.fs) and, when the user turned the network on, TCP to public addresses.

import { pathToFileURL } from 'url';
import { promises as fsp } from 'fs';
import { MAX_FILE_BYTES, drivePath, hiddenInRoot, netVerdict } from './rules';
import { DockerHost, dockerCommand, machineNet, stopCommands } from './docker-command';

type Msg = Record<string, any>;

const parent: any = (process as any).parentPort;
const post = (msg: Msg) => parent.postMessage(msg);

let sdk: any = null;
let vm: any = null;
let callSeq = 0;
const calls = new Map<number, { resolve: (v: any) => void; reject: (e: any) => void }>();
const runs = new Map<number, { proc: any; killed: boolean }>();
const mounts = new Map<string, { handle: any; refs: number; readOnly: boolean; draft: boolean }>();

function fsError(code: string, message?: string) {
  const E = sdk && sdk.FsError;
  if (E) return new E(code, message);
  const err: any = new Error(message || code);
  err.code = code;
  return err;
}

// One call to the parent for a drive's files. A failure comes back as an errno name.
function driveCall(mountId: string, op: string, args: any[]): Promise<any> {
  const callId = ++callSeq;
  return new Promise((resolve, reject) => {
    calls.set(callId, { resolve, reject });
    post({ type: 'fs', callId, mountId, op, args });
  });
}

// A drive as the machine's file system. A file is read whole when it is opened and written back
// whole when it is closed (or fsynced): drive files are small, and a drive has no partial writes.
function driveFs(mountId: string, readOnly: boolean) {
  const at = (path: string) => {
    const p = drivePath(path);
    if (p == null) throw fsError('ENOENT');
    return p;
  };
  const attr = (st: any) => ({
    type: st.dir ? 'dir' : 'file',
    size: st.dir ? 0 : st.size,
    mtimeMs: st.mtime || 0,
    ctimeMs: st.ctime || st.mtime || 0,
    mode: st.dir ? 0o755 : 0o644,
  });
  const openFile = (path: string, bytes: Uint8Array, mtime: number) => {
    let data = bytes;
    let dirty = false;
    let when = mtime;
    const flush = async () => {
      if (!dirty) return;
      dirty = false;
      await driveCall(mountId, 'write', [path, data]);
      when = Date.now();
    };
    const file: any = {
      read: (offset: number, length: number) => data.subarray(offset, offset + length),
      getattr: () => ({
        type: 'file',
        size: data.length,
        mtimeMs: when,
        ctimeMs: when,
        mode: 0o644,
      }),
      fsync: flush,
      close: flush,
    };
    if (!readOnly) {
      file.write = (offset: number, chunk: Uint8Array) => {
        const end = offset + chunk.length;
        if (end > MAX_FILE_BYTES) throw fsError('EFBIG');
        if (end > data.length) {
          const next = new Uint8Array(end);
          next.set(data);
          data = next;
        }
        data.set(chunk, offset);
        dirty = true;
        return chunk.length;
      };
      file.setattr = (a: any) => {
        if (typeof a.size === 'number' && a.size !== data.length) {
          const next = new Uint8Array(a.size);
          next.set(data.subarray(0, a.size));
          data = next;
          dirty = true;
        }
      };
    }
    return file;
  };
  const fs: any = {
    getattr: async (path: string) => attr(await driveCall(mountId, 'stat', [at(path)])),
    readdir: async (path: string) => {
      const p = at(path);
      const list = await driveCall(mountId, 'readdir', [p]);
      return list
        .filter((e: any) => !(p === '/' && hiddenInRoot(e.name)))
        .map((e: any) => ({ name: e.name, type: e.dir ? 'dir' : 'file' }));
    },
    open: async (path: string, flags: any) => {
      const p = at(path);
      if (flags.write && readOnly) throw fsError('EROFS');
      const st = await driveCall(mountId, 'stat', [p]);
      if (st.dir) throw fsError('EISDIR');
      if (st.size > MAX_FILE_BYTES) throw fsError('EFBIG');
      const bytes = flags.truncate ? new Uint8Array(0) : await driveCall(mountId, 'read', [p]);
      const file = openFile(p, bytes, st.mtime || 0);
      if (flags.truncate) await driveCall(mountId, 'write', [p, bytes]);
      return file;
    },
    statfs: () => ({
      bsize: 4096,
      blocks: 1 << 20,
      bfree: 1 << 19,
      files: 1 << 20,
      ffree: 1 << 19,
    }),
  };
  if (!readOnly) {
    fs.create = async (path: string) => {
      const p = at(path);
      await driveCall(mountId, 'create', [p]);
      return openFile(p, new Uint8Array(0), Date.now());
    };
    fs.mkdir = (path: string) => driveCall(mountId, 'mkdir', [at(path)]);
    fs.remove = (path: string, dir: boolean) => driveCall(mountId, 'remove', [at(path), dir]);
    fs.rename = (from: string, to: string) => driveCall(mountId, 'rename', [at(from), at(to)]);
    fs.setattr = async (path: string, a: any) => {
      if (typeof a.size !== 'number') return;
      const p = at(path);
      const old: Uint8Array = a.size ? await driveCall(mountId, 'read', [p]) : new Uint8Array(0);
      const next = new Uint8Array(a.size);
      next.set(old.subarray(0, a.size));
      await driveCall(mountId, 'write', [p, next]);
    };
  }
  return fs;
}

async function boot(msg: Msg) {
  sdk = await import(/* @vite-ignore */ pathToFileURL(msg.entry).href);
  // More than one processor takes the SMP kernel, which the bundle carries as a patch.
  const cpus = Math.max(1, Number(msg.cpus) || 1);
  const kernel = await sdk.loadKernelModule(sdk.bundledKernelUrl, cpus > 1 ? { smp: true } : undefined);
  let made = false;
  try {
    await fsp.access(msg.disk);
  } catch {
    const template = sdk.bundledBoot(kernel).datadisk;
    if (!template) throw new Error('This runtime has no disk template');
    await sdk.createImageFromKwsparse(msg.disk, template);
    made = true;
  }
  // A larger disk (resources.ts): the file grows, sparse, and the machine grows its file system
  // into it as it starts. It never shrinks.
  const want = Number(msg.diskBytes) || 0;
  if (want > 0 && (await fsp.stat(msg.disk)).size < want) await fsp.truncate(msg.disk, want);
  const inner = msg.net
    ? sdk.policyBackend(sdk.directBackend(), (info: any) => netVerdict(info))
    : null;
  // `docker` and `docker-compose` (docker-command.ts, ADR-0050 amendment 6), and the network that
  // reaches what their containers publish. Without the unoci bundle the machine is as it was.
  const docker: DockerHost | null = msg.docker
    ? {
        vm: null,
        nodePath: msg.docker.nodePath,
        cli: msg.docker.cli,
        entry: msg.entry,
        cacheDir: msg.docker.cacheDir,
        net: !!msg.net,
        version: msg.docker.version,
        log: (text: string) => post({ type: 'log', text }),
      }
    : null;
  const net = docker ? machineNet(sdk, docker.cacheDir, inner) : inner || undefined;
  const commands = docker
    ? {
        docker: (ctx: any) => dockerCommand(docker, ctx),
        'docker-compose': (ctx: any) => dockerCommand(docker, ctx),
      }
    : undefined;
  vm = await sdk.createKernel({
    kernel,
    distro: msg.distro,
    disks: [await sdk.openDisk(msg.disk)],
    memoryMiB: msg.memoryMiB,
    cpus,
    net,
    commands,
    log: (...args: any[]) => post({ type: 'log', text: args.map(String).join(' ') }),
  });
  if (docker) docker.vm = vm;
  vm.exited.then((r: any) => {
    post({
      type: 'exited',
      code: r && r.code,
      kind: r && r.kind,
      reason: r && r.reason,
    });
    process.exit(0);
  });
  // How many processors it got: fewer than asked where this computer can't start their threads.
  let gotCpus = cpus;
  try {
    const st = vm.stats ? await vm.stats() : null;
    if (st && typeof st.cpus === 'number') gotCpus = st.cpus;
  } catch {
    /* not reported */
  }
  post({ type: 'booted', madeDisk: made, cpus: gotCpus });
}

// Mounting and unmounting one path happen in turn, so a run that starts as another ends waits for
// the old mount to go before it makes its own.
const mountQueue = new Map<string, Promise<any>>();
function inTurn<T>(path: string, fn: () => Promise<T>): Promise<T> {
  const next = (mountQueue.get(path) || Promise.resolve()).then(fn, fn);
  mountQueue.set(
    path,
    next.catch(() => {})
  );
  return next;
}

function mount(spec: { path: string; id: string; readOnly: boolean; draft?: boolean }) {
  const draft = !!spec.draft;
  return inTurn(spec.path, async () => {
    const have = mounts.get(spec.path);
    if (have && have.readOnly === spec.readOnly && have.draft === draft) {
      have.refs++;
      return;
    }
    // A writable run on a drive that is mounted read-only (or the reverse), or one that stages in
    // the drive's Draft beside one that doesn't, can't share the mount.
    if (have)
      throw new Error('That drive is in use by another Linux command. Try again when it ends.');
    const handle = await vm.mount(spec.path, driveFs(spec.id, spec.readOnly), {
      readOnly: spec.readOnly,
    });
    mounts.set(spec.path, { handle, refs: 1, readOnly: spec.readOnly, draft });
  });
}

function unmount(path: string) {
  return inTurn(path, async () => {
    const have = mounts.get(path);
    if (!have || --have.refs > 0) return;
    try {
      await have.handle.unmount({ timeout: 5000 });
    } catch (err: any) {
      post({ type: 'log', text: `unmount ${path}: ${err && err.message}` });
    }
    mounts.delete(path);
  });
}

async function pump(stream: ReadableStream<Uint8Array>, id: number, name: string) {
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    if (value && value.length) post({ type: 'out', id, stream: name, data: value });
  }
}

async function run(msg: Msg) {
  const id = msg.id;
  let mounted = false;
  try {
    if (msg.mount) {
      await mount(msg.mount);
      mounted = true;
    }
    const proc = await vm.spawn('sh', ['-lc', msg.command], {
      pty: false,
      cwd: msg.cwd || undefined,
      env: msg.env || undefined,
    });
    const entry = { proc, killed: false };
    runs.set(id, entry);
    proc.stdin.close().catch(() => {});
    const [end] = await Promise.all([
      proc.ended,
      pump(proc.stdout, id, 'stdout'),
      pump(proc.stderr, id, 'stderr'),
    ]);
    post({
      type: 'done',
      id,
      exitCode: end && end.type === 'exit' ? end.code : null,
      signal: end && end.type === 'signal' ? end.signal : null,
      killed: entry.killed,
    });
  } catch (err: any) {
    post({ type: 'done', id, error: (err && err.message) || String(err) });
  } finally {
    runs.delete(id);
    if (mounted) await unmount(msg.mount.path);
  }
}

// One read of what the machine uses (usage.ts): its own process beside the user's commands.
async function sample(msg: Msg) {
  try {
    if (!vm) throw new Error('not running');
    const r = await vm.exec('sh', ['-c', String(msg.command)], {
      signal: AbortSignal.timeout(Number(msg.timeout) || 4000),
      maxBuffer: 256 * 1024,
    });
    post({ type: 'sample', sampleId: msg.sampleId, text: String((r && r.stdout) || '') });
  } catch (err: any) {
    post({ type: 'sample', sampleId: msg.sampleId, error: (err && err.message) || String(err) });
  }
}

async function stop() {
  stopCommands();
  for (const r of runs.values()) {
    try {
      r.proc.kill('KILL');
    } catch {
      /* gone */
    }
  }
  try {
    if (vm) {
      await vm.sync();
      await vm.stop();
    }
  } catch {
    /* stopping anyway */
  }
  process.exit(0);
}

parent.on('message', (event: any) => {
  const msg: Msg = event && event.data !== undefined ? event.data : event;
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'boot') {
    boot(msg).catch((err) => {
      post({ type: 'boot-error', error: (err && err.message) || String(err) });
      process.exit(1);
    });
  } else if (msg.type === 'run') {
    run(msg);
  } else if (msg.type === 'sample') {
    sample(msg);
  } else if (msg.type === 'kill') {
    const r = runs.get(msg.id);
    if (r) {
      r.killed = true;
      try {
        r.proc.kill('KILL');
      } catch {
        /* gone */
      }
    }
  } else if (msg.type === 'fsResult') {
    const waiter = calls.get(msg.callId);
    if (!waiter) return;
    calls.delete(msg.callId);
    if (msg.ok) waiter.resolve(msg.value);
    else waiter.reject(fsError(msg.code || 'EIO', msg.message));
  } else if (msg.type === 'stop') {
    stop();
  }
});
