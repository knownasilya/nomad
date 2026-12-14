// `docker` and `docker compose` in the Linux machine (ADR-0050 amendment 6): the rules with no I/O,
// so tests/unit/machine-docker.test.js runs them.
//
// The containers are not inside the machine. unoci (github.com/taeold/unoci) runs each one as its
// own small unkernel machine, booted from the image's layers, in a process of its own beside the
// Linux machine. The machine has `docker` and `docker-compose` as host commands (unkernel's
// `commands`): a program in the guest that runs one of them calls docker-command.ts in the
// machine's process, which copies the project folder out of the guest and runs unoci's CLI on it.

import { createHash } from 'crypto';

// How the machine reaches a port a container published (on this computer's 127.0.0.1): by the name
// Docker Desktop gives the host, at the address it uses. Only published ports answer there.
export const HOST_NAME = 'host.docker.internal';
export const HOST_ADDRESS = '192.168.65.254';

// The names unoci (like Docker Compose) looks for, in the folder and then its parents.
export const COMPOSE_FILES = ['compose.yaml', 'compose.yml', 'docker-compose.yaml', 'docker-compose.yml'];

// The most a project folder may hold to be copied out of the machine for one command.
export const MAX_PROJECT_BYTES = 200 * 1024 * 1024;

// unoci's commands (its --help). Anything else gets a short answer here instead of its usage text.
const COMMANDS = new Set([
  'pull', 'images', 'rmi', 'run', 'compose', 'ps', 'port', 'wait', 'inspect', 'cp', 'logs', 'exec',
  'stop', 'kill', 'rm', 'volume',
]);

const UNSUPPORTED: Record<string, string> = {
  build:
    'docker build isn’t available here: the Linux machine runs images (linux/arm64), it doesn’t build them. Build and push the image elsewhere, then pull it.',
  buildx: 'docker buildx isn’t available here: the Linux machine runs images, it doesn’t build them.',
  login:
    'docker login isn’t available yet: the Linux machine pulls public images (Docker Hub, GHCR and other public registries).',
  logout: 'docker logout isn’t available: there is nothing to log out of.',
  push: 'docker push isn’t available: the Linux machine runs images, it doesn’t publish them.',
  network: 'docker network isn’t available: a Compose project’s services reach each other by name on their own.',
  system: 'docker system isn’t available. `docker images`, `docker ps -a` and `docker volume ls` show what is kept.',
  info: 'docker info isn’t available. `docker version` says what runs here.',
};

export type FilesNeeded = 'project' | 'cwd' | 'none';

export interface DockerPlan {
  // What unoci is given.
  args: string[];
  // Which files it needs from the machine: the Compose project's folder (found from the guest's
  // folder upwards), the guest's folder, or none.
  files: FilesNeeded;
  // Whether the guest's stdin goes to it.
  stdin: boolean;
  // Answered here, not by unoci: the text, and its exit status.
  answer?: { text: string; code: number };
}

// -i, -it, -ti or --interactive: the guest's stdin goes to the container.
const interactive = (args: string[]) => args.some((a) => a === '--interactive' || /^-[a-zA-Z]*i[a-zA-Z]*$/.test(a));

// What a `docker …` (or `docker-compose …`) line asks unoci for.
export function dockerPlan(name: string, argv: readonly string[], version = ''): DockerPlan {
  let args = argv.map(String);
  if (name === 'docker-compose') args = ['compose', ...args];
  const first = args[0] || '';
  const about = `unoci ${version || ''}`.trim() + ' (Docker-compatible, no daemon) in Nomad’s Linux machine';
  if (!first || first === 'help' || first === '--help' || first === '-h')
    return { args: ['--help'], files: 'none', stdin: false };
  if (first === 'version' || first === '--version' || first === '-v')
    return { args: [], files: 'none', stdin: false, answer: { text: about + '\n', code: 0 } };
  if (first === 'compose' && (args[1] === 'version' || args[1] === '--version'))
    return { args: [], files: 'none', stdin: false, answer: { text: about + '\n', code: 0 } };
  if (UNSUPPORTED[first])
    return { args: [], files: 'none', stdin: false, answer: { text: UNSUPPORTED[first] + '\n', code: 1 } };
  if (!COMMANDS.has(first))
    return {
      args: [],
      files: 'none',
      stdin: false,
      answer: { text: `docker ${first} isn’t one of the commands here. Run \`docker help\` to see them.\n`, code: 1 },
    };
  if (first === 'compose') {
    const sub = composeSub(args.slice(1));
    // An explicit -f names files from the guest's folder; without one, unoci finds the file there or
    // in a parent folder, and that folder is the project.
    const explicit = args.slice(1).some((a) => a === '-f' || a === '--file' || a.startsWith('--file='));
    return { args, files: explicit ? 'cwd' : 'project', stdin: sub === 'exec' || sub === 'run' };
  }
  // A container's files: a bind mount, an env file or a copy names a path in the guest's folder.
  if (first === 'run' || first === 'cp') {
    return { args, files: 'cwd', stdin: first === 'run' && interactive(args) };
  }
  if (first === 'exec') return { args, files: 'none', stdin: interactive(args) };
  return { args, files: 'none', stdin: false };
}

// The compose subcommand: the first word after the compose options that take a value.
const COMPOSE_VALUE_OPTS = new Set(['-f', '--file', '-p', '--project-name', '--env-file', '--profile', '-m', '--memory', '--cpus']);
export function composeSub(args: readonly string[]): string {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (COMPOSE_VALUE_OPTS.has(a)) {
      i++;
      continue;
    }
    if (a.startsWith('-')) continue;
    return a;
  }
  return '';
}

// Where a guest folder's copy lives on this computer: one folder per guest path, named like it, so
// unoci gives a Compose project the same name Docker would (the folder's name).
export function workDir(cacheDir: string, guestDir: string): string {
  const clean = guestPath(guestDir);
  const hash = createHash('sha256').update(clean).digest('hex').slice(0, 12);
  const base = clean === '/' ? 'root' : clean.split('/').pop()!.replace(/[^\w.-]/g, '_') || 'root';
  return `${cacheDir.replace(/\/+$/, '')}/work/${hash}/${base}`;
}

// A plain absolute guest path, or '/'.
export function guestPath(p: string): string {
  const parts = String(p || '/')
    .split('/')
    .filter((s) => s && s !== '.');
  const out: string[] = [];
  for (const s of parts) {
    if (s === '..') out.pop();
    else out.push(s);
  }
  return '/' + out.join('/');
}

// Folders too big or too much the system's to copy for a command.
export function copyableRoot(guestDir: string): string | null {
  const p = guestPath(guestDir);
  if (p === '/' || /^\/(bin|sbin|usr|lib|etc|proc|sys|dev|run|var|tmp)?$/.test(p) || p === '/drives') {
    return `Run docker from your project’s folder, not ${p}: its files are copied out of the machine for each command.`;
  }
  return null;
}

// A guest folder inside the project, as a folder inside its copy.
export function inWork(guestRoot: string, work: string, guestDir: string): string | null {
  const root = guestPath(guestRoot);
  const dir = guestPath(guestDir);
  if (dir === root) return work;
  const prefix = root === '/' ? '/' : root + '/';
  if (!dir.startsWith(prefix)) return null;
  return work + '/' + dir.slice(prefix.length);
}

// `-v /drives/abcd/site:/usr/share/nginx/html`: an absolute guest path inside the project points at
// its copy. Relative paths are already relative to the copy (unoci runs in it).
export function mapVolumeArgs(args: readonly string[], guestRoot: string, work: string): string[] {
  const out = args.slice();
  for (let i = 0; i < out.length; i++) {
    const a = out[i];
    let at = -1;
    let prefix = '';
    if (a === '-v' || a === '--volume') at = i + 1;
    else if (a.startsWith('--volume=')) {
      at = i;
      prefix = '--volume=';
    } else if (/^-v./.test(a)) {
      at = i;
      prefix = '-v';
    }
    if (at < 0 || at >= out.length) continue;
    const spec = out[at].slice(prefix.length);
    if (!spec.startsWith('/')) continue;
    const colon = spec.indexOf(':');
    const src = colon < 0 ? spec : spec.slice(0, colon);
    const mapped = inWork(guestRoot, work, src);
    if (mapped) out[at] = prefix + mapped + (colon < 0 ? '' : spec.slice(colon));
    if (at === i + 1) i++;
  }
  return out;
}

// The guest's environment, for Compose's ${VAR} and `-e VAR`: everything but what belongs to the
// guest's own shell or would change how this computer runs unoci.
const GUEST_ONLY = new Set([
  'PATH', 'HOME', 'PWD', 'OLDPWD', 'SHLVL', 'TERM', 'HOSTNAME', 'USER', 'LOGNAME', 'SHELL', '_', 'TMPDIR',
  'LD_PRELOAD', 'LD_LIBRARY_PATH', 'DYLD_INSERT_LIBRARIES', 'DYLD_LIBRARY_PATH', 'XDG_CACHE_HOME',
]);
export function guestEnv(env: Readonly<Record<string, string>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env || {})) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) || GUEST_ONLY.has(k)) continue;
    if (/^(NOMAD_|ELECTRON_|UNOCI_|NODE_|npm_)/.test(k)) continue;
    out[k] = String(v);
  }
  return out;
}

// What of Nomad's own environment unoci keeps: how this computer reaches the internet (a proxy and
// the certificates it signs with), so image downloads work where Nomad's own do. Node's fetch takes a
// proxy only when told to.
const HOST_KEEP = /^(https?_proxy|no_proxy|HTTPS?_PROXY|NO_PROXY|NODE_EXTRA_CA_CERTS|SSL_CERT_FILE|NODE_USE_ENV_PROXY)$/;
// A certificate file this process can't read is left out (Node warns about it on every command).
export function hostEnv(
  env: Readonly<Record<string, string | undefined>>,
  readable: (file: string) => boolean = () => true
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env || {})) {
    if (!HOST_KEEP.test(k) || !v) continue;
    if ((k === 'NODE_EXTRA_CA_CERTS' || k === 'SSL_CERT_FILE') && !readable(v)) continue;
    out[k] = String(v);
  }
  if (!out.NODE_USE_ENV_PROXY && (out.HTTPS_PROXY || out.https_proxy || out.HTTP_PROXY || out.http_proxy))
    out.NODE_USE_ENV_PROXY = '1';
  return out;
}

// The published ports of what unoci runs, from its state files (Compose projects' `services` rows and
// single containers), as the port the machine asks for at host.docker.internal → the loopback port it
// listens on. A published port never takes the computer's own port of that number: the bundle has unoci
// listen on one the OS picks (bundle-unoci.js) and record the one asked for (`asked` in portBindings).
// So `8080:80` is host.docker.internal:8080 in the machine and some free port on the computer, which
// answers in the machine too. A port asked for twice goes to the newest. Something no longer running
// doesn't count.
export function publishedPorts(states: any[], alive: (pid: number) => boolean): Map<number, number> {
  const out = new Map<number, number>();
  const port = (v: any) => {
    const n = Number(v);
    return Number.isInteger(n) && n > 0 && n < 65536 ? n : 0;
  };
  const add = (row: any) => {
    const bindings = row && row.portBindings && typeof row.portBindings === 'object' ? row.portBindings : null;
    if (bindings && Object.keys(bindings).length) {
      for (const b of Object.values(bindings) as any[]) {
        const real = port(b && b.host);
        if (!real) continue;
        out.set(real, real);
        const asked = port(b && b.asked);
        if (asked) out.set(asked, real);
      }
      return;
    }
    for (const v of Object.values((row && row.ports) || {})) {
      const real = port(v && typeof v === 'object' ? (v as any).host : v);
      if (real) out.set(real, real);
    }
  };
  for (const s of states || []) {
    if (!s || typeof s !== 'object' || !alive(Number(s.pid))) continue;
    if (Array.isArray(s.services)) {
      for (const row of s.services) if (row && row.status !== 'exited') add(row);
    } else if (s.status !== 'exited') add(s);
  }
  return out;
}

// What Settings lists for each published port: the port the machine uses and where it is on the computer.
export function portList(row: any): { asked: number; port: number; container: number }[] {
  const out: { asked: number; port: number; container: number }[] = [];
  const bindings = row && row.portBindings && typeof row.portBindings === 'object' ? row.portBindings : {};
  const ports = row && row.ports && typeof row.ports === 'object' ? row.ports : {};
  const keys = new Set([...Object.keys(bindings), ...Object.keys(ports)]);
  for (const k of keys) {
    const b = bindings[k];
    const port = Number(b && typeof b === 'object' ? b.host : ports[k]);
    if (!Number.isInteger(port) || port <= 0) continue;
    const asked = Number(b && b.asked) || port;
    out.push({ asked, port, container: Number(String(k).replace(/\/.*$/, '')) || 0 });
  }
  return out.sort((a, b) => a.asked - b.asked);
}

// Where unoci keeps images, volumes and its running projects. Its control sockets sit inside, and a
// socket's path must stay under the 104 bytes macOS allows: `containers/<24>/ctl.sock` is 44 more. A
// profile whose own folder is too deep for that keeps them under the home folder instead.
export const SOCKET_ROOM = 44;
export const SOCKET_MAX = 100;
export function cacheDirFor(machinesDir: string, home: string, profileId: string): string {
  const own = `${machinesDir.replace(/\/+$/, '')}/docker`;
  if (own.length + SOCKET_ROOM <= SOCKET_MAX) return own;
  const id = createHash('sha256').update(profileId).digest('hex').slice(0, 8);
  return `${home.replace(/\/+$/, '')}/.nomad-docker/${id}`;
}

// A shell line the guest runs to find a Compose project's folder: the first folder, from `dir` up,
// with one of COMPOSE_FILES. Prints it, or nothing.
export function findProjectLine(dir: string): string {
  const names = COMPOSE_FILES.join(' ');
  return (
    `d=${shellQuote(guestPath(dir))}; while :; do for f in ${names}; do ` +
    `[ -f "$d/$f" ] && { echo "$d"; exit 0; }; done; [ "$d" = / ] && exit 0; d=$(dirname "$d"); done`
  );
}

export function shellQuote(s: string): string {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

// A tar stream from the guest's busybox tar, read whole: folders, files with their mode, and symbolic
// links (named, never followed or made). A name that climbs out (/abs, ..) is refused.
export interface TarEntry {
  path: string;
  type: 'dir' | 'file' | 'symlink';
  mode: number;
  data?: Uint8Array;
}
export function tarEntries(buf: Uint8Array): TarEntry[] {
  const out: TarEntry[] = [];
  const text = (from: number, len: number) => {
    let end = from;
    while (end < from + len && buf[end] !== 0) end++;
    return Buffer.from(buf.subarray(from, end)).toString('utf8');
  };
  let longName = '';
  for (let at = 0; at + 512 <= buf.length; ) {
    if (buf[at] === 0) break;
    const size = parseInt(text(at + 124, 12).trim() || '0', 8);
    if (!Number.isFinite(size) || size < 0) throw new Error('The project’s files came out of the machine broken');
    const type = String.fromCharCode(buf[at + 156] || 48);
    const prefix = text(at + 345, 155);
    let name = (prefix ? prefix + '/' : '') + text(at, 100);
    const mode = parseInt(text(at + 100, 8).trim() || '644', 8) & 0o777;
    const body = buf.subarray(at + 512, at + 512 + size);
    if (body.length < size) throw new Error('The project’s files came out of the machine cut short');
    at += 512 + Math.ceil(size / 512) * 512;
    if (type === 'L') {
      longName = Buffer.from(body).toString('utf8').split('\0')[0];
      continue;
    }
    if (type === 'x') {
      const m = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(Buffer.from(body).toString('utf8'));
      if (m) longName = m[1];
      continue;
    }
    if (longName) name = longName;
    longName = '';
    const path = tarPath(name);
    if (path == null) throw new Error(`The project has a file the copy refuses: ${name}`);
    if (!path) continue; // the folder itself (./)
    if (type === '5') out.push({ path, type: 'dir', mode });
    else if (type === '0' || type === '\0' || type === '7') out.push({ path, type: 'file', mode, data: body });
    else if (type === '2') out.push({ path, type: 'symlink', mode });
    // Hard links, devices and FIFOs are left out.
  }
  return out;
}

// './a/b/' → 'a/b'; '' for the root; null for one that climbs out.
export function tarPath(name: string): string | null {
  const raw = String(name);
  if (raw.startsWith('/') || raw.includes('\0')) return null;
  const parts = raw.split('/').filter((s) => s && s !== '.');
  if (parts.some((s) => s === '..')) return null;
  return parts.join('/');
}

// What to write and remove so `work` holds what the guest's folder held: files whose bytes differ,
// folders it lacks, and whatever the folder no longer has.
export function syncPlan(
  entries: TarEntry[],
  have: Map<string, { type: 'dir' | 'file'; data?: () => Uint8Array }>
): { mkdir: string[]; write: TarEntry[]; remove: string[]; skipped: string[] } {
  const wanted = new Set<string>();
  const mkdir: string[] = [];
  const write: TarEntry[] = [];
  const skipped: string[] = [];
  for (const e of entries) {
    if (e.type === 'symlink') {
      skipped.push(e.path);
      continue;
    }
    // The folders on the way to it are wanted too.
    const parts = e.path.split('/');
    for (let i = 1; i < parts.length; i++) wanted.add(parts.slice(0, i).join('/'));
    wanted.add(e.path);
    const old = have.get(e.path);
    if (e.type === 'dir') {
      if (!old || old.type !== 'dir') mkdir.push(e.path);
    } else if (!old || old.type !== 'file' || !sameBytes(old.data!(), e.data!)) write.push(e);
  }
  const remove = [...have.keys()].filter((p) => !wanted.has(p)).sort((a, b) => b.length - a.length);
  return { mkdir, write, remove, skipped };
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  return Buffer.from(a.buffer, a.byteOffset, a.length).equals(Buffer.from(b.buffer, b.byteOffset, b.length));
}

// unoci names the copy's folder in what it prints; the machine's user knows the folder by its own path.
export function guestOutput(text: string, work: string, guestRoot: string): string {
  if (!work || !text.includes(work)) return text;
  return text.split(work).join(guestPath(guestRoot));
}
