// The Linux machine (ADR-0050, experimental): the rules with no I/O, so tests/unit/machines.test.js
// runs them. The machine is unkernel (a Linux kernel compiled to WebAssembly) in a utility process;
// index.ts is the host, machine-worker.ts the process, runtime.ts the download.

// The one release this build runs. The package is downloaded the first time the user turns the
// machine on (it carries a GPL-2.0 kernel, so it is not in the installer) and checked against this
// hash; a different version means a new hash here.
export const RUNTIME = {
  name: 'unkernel',
  version: '0.3.0-261207-8a09fc1',
  tarball: 'https://registry.npmjs.org/unkernel/-/unkernel-0.3.0-261207-8a09fc1.tgz',
  integrity:
    'sha512-pXLZpIPHhQfMClvpg0KJagcWKMX9lC5vQh2CfOQX0f9EnUZqjhkfsx5N11qF9SvEcFVOkM4K1dx533p3/ESMCw==',
  // The files a boot needs. The GL, Vulkan and CLI parts of the package are left out.
  files:
    /^package\/(dist\/(node\.mjs|unkernel\.wasm|_chunks\/[\w.-]+\.mjs)|package\.json|LICENSE(-MIT)?|THIRD-PARTY\.md)$/,
};

// The Linux that runs on the kernel: unkernel's Alpine image for that release, pinned the same way.
export const DISTRO = {
  name: 'alpine',
  file: 'alpine.erofs',
  url: 'https://github.com/pithings/unkernel/releases/download/v0.3.0-261207-8a09fc1/alpine.erofs',
  sha256: '8ed3ab20d0e2124f5e77d530c72688c4d2bdd0e092e1febac06e3379dff5cc23',
  bytes: 4046848,
};
export const MEMORY_MIB = 1024;
// The machine stops this long after its last command, and boots again (under a second) on the next.
export const IDLE_STOP_MS = 10 * 60_000;
// One command's limits. Output past the cap is dropped and the run says so.
export const RUN_TIMEOUT_MS = 10 * 60_000;
export const OUTPUT_CAP = 1_000_000;
// A drive file larger than this isn't opened in the machine (it is read whole).
export const MAX_FILE_BYTES = 64 * 1024 * 1024;
export const DRIVES_DIR = '/drives';

export type MachineState =
  | 'off'
  | 'missing'
  | 'downloading'
  | 'stopped'
  | 'starting'
  | 'running'
  | 'error';

const KEY_RE = /^[0-9a-f]{64}$/;

// Where a terminal's directory is in the machine: { key, mount, cwd } for hyper://<key>/<path>, or
// an error. The private drive and capability URLs never go in: the machine can reach the network.
export function driveMount(
  url: string
): { key: string; mount: string; cwd: string } | { error: string } {
  let u: URL;
  try {
    u = new URL(String(url || ''));
  } catch {
    return { error: 'Linux commands need a drive to work in' };
  }
  if (u.protocol !== 'hyper:')
    return { error: 'Linux commands work in a drive (a hyper:// address)' };
  const host = u.hostname.toLowerCase();
  if (host === 'private' || host.endsWith('.cap'))
    return { error: 'The Linux machine can’t open your private drive' };
  if (!KEY_RE.test(host))
    return {
      error: 'Open the drive by its address to use Linux commands in it',
    };
  const mount = `${DRIVES_DIR}/${host.slice(0, 8)}`;
  let path = '';
  try {
    path = decodeURIComponent(u.pathname);
  } catch {
    path = u.pathname;
  }
  const parts = path.split('/').filter((p) => p && p !== '.' && p !== '..');
  return {
    key: host,
    mount,
    cwd: parts.length ? `${mount}/${parts.join('/')}` : mount,
  };
}

// A path the machine names inside a mount, as a drive path. Null for anything that isn't a plain
// absolute path, and for Nomad's own records (writers, invites), which the machine never sees.
export function drivePath(path: string): string | null {
  const p = String(path || '');
  if (!p.startsWith('/') || p.includes('\0')) return null;
  const parts = p.split('/').filter(Boolean);
  if (parts.some((s) => s === '.' || s === '..')) return null;
  if (parts[0] === '.data' && parts[1] === 'nomad') return null;
  return '/' + parts.join('/');
}

export function hiddenInRoot(name: string): boolean {
  return name === '.data';
}

// An address the machine may not connect to: this computer, the home network, link-local and the
// rest of the reserved ranges. The machine's own gateway (10.0.2.x) is in 10/8, so it is refused too.
export function isPrivateAddress(host: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(host || ''));
  if (!m) return true; // not IPv4: nothing else is carried
  const [a, b] = [Number(m[1]), Number(m[2])];
  if ([a, b, Number(m[3]), Number(m[4])].some((n) => n > 255)) return true;
  if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // carrier-grade NAT, tailnets
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  // Addresses kept for documentation: no real site is there, and a private network may use them.
  const c = Number(m[3]);
  if (
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113)
  )
    return true;
  return false;
}

// The network policy: TCP to public addresses, and DNS. Nothing else.
export function netVerdict(info: { transport: string; host: string; port: number }): boolean {
  if (isPrivateAddress(info.host)) return false;
  if (info.transport === 'udp') return info.port === 53 || info.port === 123 || info.port === 443;
  return info.transport === 'tcp';
}

export function cleanCommand(command: unknown): string {
  const text = String(command ?? '').trim();
  if (!text) throw new Error('Type a command after linux, such as: linux ls -la');
  if (text.length > 20_000) throw new Error('That command is too long');
  if (text.includes('\0')) throw new Error('That command has a character a shell can’t take');
  return text;
}

// Escape codes a line-based terminal can't draw (colors, cursor moves), and carriage-return
// progress bars: keep what a reader would see at the end.
// eslint-disable-next-line no-control-regex
const ANSI_CSI = /\x1b\[[0-?]*[ -/]*[@-~]/g;
// eslint-disable-next-line no-control-regex
const ANSI_OSC = /\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g;
// eslint-disable-next-line no-control-regex
const ANSI_OTHER = /\x1b[@-Z\\-_]/g;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\x00-\x08\x0b\x0c\x0e-\x1f]/g;

export function plainText(text: string): string {
  return String(text)
    .replace(ANSI_CSI, '')
    .replace(ANSI_OSC, '')
    .replace(ANSI_OTHER, '')
    .replace(/\r\n/g, '\n')
    .replace(/[^\n]*\r(?!\n)/g, '')
    .replace(CONTROL, '');
}

export function stateText(
  state: MachineState,
  progress?: { loaded?: number; total?: number } | null
): string {
  switch (state) {
    case 'off':
      return 'Off';
    case 'missing':
      return 'Not downloaded yet';
    case 'downloading': {
      const p =
        progress && progress.total
          ? ` (${Math.round(((progress.loaded || 0) / progress.total) * 100)}%)`
          : '';
      return `Downloading${p}`;
    }
    case 'stopped':
      return 'Ready';
    case 'starting':
      return 'Starting';
    case 'running':
      return 'Running';
    default:
      return 'Something went wrong';
  }
}

// Reads a .tar (after gunzip): [{ name, data }] for regular files. Enough for an npm tarball:
// ustar names with the prefix field, and pax or GNU long names.
export function untar(buf: Uint8Array): { name: string; data: Uint8Array }[] {
  const out: { name: string; data: Uint8Array }[] = [];
  const text = (from: number, len: number) => {
    let end = from;
    while (end < from + len && buf[end] !== 0) end++;
    return Buffer.from(buf.subarray(from, end)).toString('utf8');
  };
  let longName = '';
  for (let at = 0; at + 512 <= buf.length; ) {
    if (buf[at] === 0) break;
    const size = parseInt(text(at + 124, 12).trim() || '0', 8);
    if (!Number.isFinite(size) || size < 0) throw new Error('Not a tar file');
    const type = String.fromCharCode(buf[at + 156] || 48);
    const prefix = text(at + 345, 155);
    let name = (prefix ? prefix + '/' : '') + text(at, 100);
    const body = buf.subarray(at + 512, at + 512 + size);
    if (body.length < size) throw new Error('The tar file is cut short');
    if (type === 'L') longName = Buffer.from(body).toString('utf8').split('\0')[0];
    else if (type === 'x') {
      const m = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(Buffer.from(body).toString('utf8'));
      if (m) longName = m[1];
    } else {
      if (longName) name = longName;
      longName = '';
      if (type === '0' || type === '\0') out.push({ name, data: body });
    }
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return out;
}
