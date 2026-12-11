// The Worker that runs a WASI program for the terminal's `wasm` command (builtins/wasm.js). Bundled
// by scripts/build.js to js/lib/wasm-worker.build.js, with @bjorn3/browser_wasi_shim (WASI preview 1
// over files in memory).
//
// In:  { module: WebAssembly.Module, args, env, files: [path, Uint8Array][], dirs: string[] }
//      Paths are under the program's `/` (the terminal's folder), starting with `/`.
// Out: { type: 'out', stream: 'stdout' | 'stderr', text } as the program writes,
//      then { type: 'done', exitCode, truncated, written: [path, Uint8Array][], removed, madeDirs }
//      or { type: 'error', message }.

import { WASI, WASIProcExit, File, Directory, OpenFile, PreopenDirectory, ConsoleStdout } from '@bjorn3/browser_wasi_shim';
import { MAX_OUTPUT_CHARS, treeChanges, type Tree } from '../../../../lib/terminal-tools';

type Entry = File | Directory;

// A folder tree for the shim from flat paths.
function buildTree(files: [string, Uint8Array][], dirs: string[]): Map<string, Entry> {
  type Node = Map<string, Node | Uint8Array>;
  const root: Node = new Map();
  const folder = (parts: string[]): Node => {
    let at = root;
    for (const p of parts) {
      let next = at.get(p);
      if (!(next instanceof Map)) {
        next = new Map();
        at.set(p, next);
      }
      at = next;
    }
    return at;
  };
  for (const d of dirs) folder(d.split('/').filter(Boolean));
  for (const [path, bytes] of files) {
    const parts = path.split('/').filter(Boolean);
    const name = parts.pop();
    if (name) folder(parts).set(name, bytes);
  }
  const make = (node: Node): Map<string, Entry> =>
    new Map(
      [...node].map(([name, v]): [string, Entry] => [name, v instanceof Map ? new Directory(make(v)) : new File(v)])
    );
  return make(root);
}

// Every file and folder under the program's `/` when it ended.
function readTree(contents: Map<string, any>, prefix = '', files: Tree = new Map(), dirs: string[] = []) {
  for (const [name, entry] of contents) {
    const path = `${prefix}/${name}`;
    if (entry instanceof Directory) {
      dirs.push(path);
      readTree(entry.contents as Map<string, any>, path, files, dirs);
    } else if (entry instanceof File) files.set(path, entry.data);
  }
  return { files, dirs };
}

self.onmessage = (e: MessageEvent) => {
  const { module, args, env, files, dirs } = e.data;
  try {
    let chars = 0;
    let truncated = false;
    const decoders = { stdout: new TextDecoder(), stderr: new TextDecoder() };
    const writer = (stream: 'stdout' | 'stderr') =>
      new ConsoleStdout((bytes: Uint8Array) => {
        if (truncated) return;
        let text = decoders[stream].decode(bytes, { stream: true });
        if (chars + text.length > MAX_OUTPUT_CHARS) {
          text = text.slice(0, MAX_OUTPUT_CHARS - chars);
          truncated = true;
        }
        chars += text.length;
        if (text) postMessage({ type: 'out', stream, text });
      });
    const before: Tree = new Map(files);
    const root = new PreopenDirectory('/', buildTree(files, dirs));
    const fds = [new OpenFile(new File(new Uint8Array(0))), writer('stdout'), writer('stderr'), root];
    const wasi = new WASI(args, env, fds);
    const instance = new WebAssembly.Instance(module, { wasi_snapshot_preview1: wasi.wasiImport });
    let exitCode = 0;
    try {
      exitCode = wasi.start(instance as any) ?? 0;
    } catch (err) {
      if (err instanceof WASIProcExit) exitCode = err.code;
      else throw err;
    }
    for (const stream of ['stdout', 'stderr'] as const) {
      const rest = decoders[stream].decode();
      if (rest && !truncated) postMessage({ type: 'out', stream, text: rest });
    }
    const after = readTree(root.dir.contents as Map<string, any>);
    const changes = treeChanges(before, after.files, dirs, after.dirs);
    const written = changes.written.map((p) => [p, after.files.get(p)!] as [string, Uint8Array]);
    postMessage({ type: 'done', exitCode, truncated, written, removed: changes.removed, madeDirs: changes.madeDirs });
  } catch (err: any) {
    const message =
      err instanceof WebAssembly.RuntimeError
        ? `The program crashed: ${err.message}`
        : (err && err.message) || String(err);
    postMessage({ type: 'error', message });
  }
};
