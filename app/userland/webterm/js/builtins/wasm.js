// `wasm {file.wasm} [args…]` (and `./file.wasm [args…]`): runs a WASI command-line program
// (wasm32-wasi, preview 1) in a Worker (js/wasm/worker.ts, bundled to lib/wasm-worker.build.js).
// The folder the terminal is in is the program's `/`: its files are loaded into memory first, and
// what the program wrote, made or removed there goes back to the drive when it ends. It has no
// network and sees nothing else. Rules in app/lib/terminal-tools.ts.

import { html } from 'nomad://app-stdlib/vendor/lit-element/lit-element.js';
import { resolveParse, joinPath } from './util.js';
import {
  wasmCommand,
  programArgv,
  programEnv,
  skipEntry,
  describeModule,
  moduleProblem,
  wasmEndLine,
  MAX_FILES,
  MAX_LOAD_BYTES,
  MAX_WASM_BYTES,
} from '../lib/terminal-tools.build.js';

const icon = (name) => html`<span class="fas fa-${name}" aria-hidden="true"></span>`;
const mb = (n) => `${Math.round(n / (1024 * 1024))} MB`;

// What a binary read gives back over the page's RPC, as bytes.
export function toBytes(v) {
  if (v instanceof Uint8Array) return v;
  if (v instanceof ArrayBuffer) return new Uint8Array(v);
  if (ArrayBuffer.isView(v)) return new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
  if (v && v.type === 'Buffer' && Array.isArray(v.data)) return Uint8Array.from(v.data);
  if (typeof v === 'string') return new TextEncoder().encode(v);
  throw new Error("Couldn't read the file's bytes");
}

function toBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

// The terminal's folder, as [relative path, bytes] files and folders (paths start with `/`).
async function loadFolder(drive, root, signal) {
  const files = [];
  const dirs = [];
  let bytes = 0;
  const visit = async (dir, rel) => {
    const entries = await drive.readdir(dir, { includeStats: true }).catch(() => []);
    for (const e of entries) {
      if (signal && signal.aborted) return;
      const relPath = `${rel}/${e.name}`;
      if (skipEntry(relPath)) continue;
      const path = joinPath(dir, e.name);
      if (e.stat.isDirectory()) {
        dirs.push(relPath);
        await visit(path, relPath);
        continue;
      }
      if (files.length >= MAX_FILES) {
        throw new Error(`This folder has over ${MAX_FILES} files. cd into a smaller one and run it there.`);
      }
      bytes += e.stat.size || 0;
      if (bytes > MAX_LOAD_BYTES) {
        throw new Error(`This folder holds over ${mb(MAX_LOAD_BYTES)}. cd into a smaller one and run it there.`);
      }
      files.push([relPath, toBytes(await drive.readFile(path, 'binary'))]);
    }
  };
  await visit(root, '');
  return { files, dirs };
}

export async function wasm(opts = {}, rest = '') {
  const line = String(rest || '').trim();
  if (!line || line === '--help') {
    const err = new Error('Which program? wasm {file.wasm} [args…]');
    err.tip = html`<a class="link" data-run="help wasm">help wasm</a> says what runs here`;
    throw err;
  }
  const { file, args } = wasmCommand(line);
  const cwd = this.term.cwd();
  if (!/^hyper:\/\//.test(cwd)) throw new Error('wasm runs programs in a drive. Go to one first: cd hyper://…');

  const prog = resolveParse(this.env, file);
  const st = await prog.drive.stat(prog.pathname).catch(() => null);
  if (!st || st.isDirectory()) throw new Error(`No such program: ${file}`);
  if (st.size > MAX_WASM_BYTES) throw new Error(`${file} is over ${mb(MAX_WASM_BYTES)}`);
  const code = toBytes(await prog.drive.readFile(prog.pathname, 'binary'));
  let module;
  try {
    module = await WebAssembly.compile(code);
  } catch (e) {
    throw new Error(`${file} isn't a WebAssembly program (${e.message})`);
  }
  const problem = moduleProblem(describeModule(module));
  if (problem) throw new Error(`${file} can't run here. ${problem}`);

  const here = new URL(cwd);
  const drive = resolveParse(this.env, '.').drive;
  const root = decodeURIComponent(here.pathname);
  const signal = this.term.signal;
  const { files, dirs } = await loadFolder(drive, root, signal);
  if (signal && signal.aborted) return undefined;

  const pre = document.createElement('pre');
  pre.className = 'linux-out';
  let shown = false;
  const collected = [];
  const worker = new Worker(new URL('../lib/wasm-worker.build.js', import.meta.url));

  const result = await new Promise((resolve, reject) => {
    const onAbort = () => {
      worker.terminate();
      resolve({ killed: true });
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    const settle = (fn, value) => {
      if (signal) signal.removeEventListener('abort', onAbort);
      worker.terminate();
      fn(value);
    };
    worker.onmessage = (e) => {
      const m = e.data || {};
      if (m.type === 'out') {
        if (!shown) {
          shown = true;
          this.out(pre);
        }
        const span = document.createElement('span');
        if (m.stream === 'stderr') span.className = 'err';
        span.textContent = m.text;
        pre.appendChild(span);
        collected.push(m.text);
        this.term.update();
      } else if (m.type === 'done') settle(resolve, m);
      else if (m.type === 'error') settle(reject, new Error(m.message));
    };
    worker.onerror = (e) => settle(reject, new Error((e && e.message) || 'The program stopped'));
    worker.postMessage({
      module,
      args: programArgv(file, args),
      env: programEnv(cwd),
      files,
      dirs,
    });
  });

  const end = wasmEndLine(result);
  this.term.collect(collected.join('') + (end ? `\n(${end})` : ''));
  if (end) this.out(html`<div class="faint">${end}</div>`);
  if (result.killed) {
    this.out(html`<div class="faint">Nothing it changed was kept</div>`);
    const err = new Error('Stopped');
    err.shown = true;
    throw err;
  }

  // What it changed in its folder goes back to the drive.
  const at = (rel) => joinPath(root, rel.replace(/^\/+/, ''));
  const written = [];
  for (const [rel, bytes] of result.written || []) {
    const path = at(rel);
    const parts = path.split('/').filter(Boolean);
    for (let i = 1; i < parts.length; i++) {
      const dir = '/' + parts.slice(0, i).join('/');
      if (!(await drive.stat(dir).catch(() => null))) await drive.mkdir(dir).catch(() => {});
    }
    await drive.writeFile(path, toBase64(bytes), 'base64');
    written.push(rel.replace(/^\//, ''));
  }
  const removed = [];
  for (const rel of result.removed || []) {
    await drive.unlink(at(rel)).catch(() => {});
    removed.push(rel.replace(/^\//, ''));
  }
  for (const rel of result.madeDirs || []) {
    const path = at(rel);
    await drive.mkdir(path).catch(() => {});
    if (this.term.madeDirs) this.term.madeDirs.add(here.origin + encodeURI(path.replace(/\/+$/, '')));
  }
  if (written.length || removed.length) {
    const parts = [];
    if (written.length) parts.push(`Wrote ${written.join(', ')}`);
    if (removed.length) parts.push(`Removed ${removed.join(', ')}`);
    this.term.collect(`(${parts.join('. ')})`);
    this.out(html`<div class="notice"><span class="icon">${icon('check')}</span><span>${parts.join(' · ')}</span></div>`);
  }
  if (result.exitCode) {
    const err = new Error(end || 'The program failed');
    err.shown = true;
    throw err;
  }
  return undefined;
}
