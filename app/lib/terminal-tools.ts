// Pure rules for two drive-terminal commands (app/userland/webterm), bundled for the page as
// webterm/js/lib/terminal-tools.build.js by scripts/build.js (the terminal is unbundled):
//
// - `wasm <file.wasm> [args…]` (and `./file.wasm [args…]`) runs a WASI command-line program
//   (wasm32-wasi, preview 1) in a Worker (wasm-worker.ts). The folder the terminal is in is the
//   program's `/`, loaded into memory up to MAX_FILES / MAX_LOAD_BYTES; what it writes there goes
//   back to the drive when it ends.
// - `http [METHOD] URL [ITEM…] [--secret NAME]…` sends one request, in HTTPie's syntax (Header:value,
//   field=value, field:=json, param==value), through nomad.secrets.request (bg/web-apis/bg/secrets.ts),
//   which adds the named secrets in the main process (ADR-0033) and takes their values back out of
//   what comes back. The page never holds a value.
//
// Tests: tests/unit/terminal-tools.test.js.

// ---- words ----

// A line split like a shell would: spaces separate words, '…' and "…" keep spaces, and \ escapes
// the next character (outside single quotes).
export function splitWords(text: string): string[] {
  const s = String(text || '');
  const words: string[] = [];
  let cur = '';
  let inWord = false;
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) {
      if (c === quote) quote = null;
      else if (c === '\\' && quote === '"' && i + 1 < s.length && /["\\$`]/.test(s[i + 1])) cur += s[++i];
      else cur += c;
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      inWord = true;
    } else if (c === '\\' && i + 1 < s.length) {
      cur += s[++i];
      inWord = true;
    } else if (/\s/.test(c)) {
      if (inWord) words.push(cur);
      cur = '';
      inWord = false;
    } else {
      cur += c;
      inWord = true;
    }
  }
  if (quote) throw new Error(`A ${quote === '"' ? 'double' : 'single'} quote isn't closed`);
  if (inWord) words.push(cur);
  return words;
}

// ---- wasm ----

export const MAX_FILES = 2000;
export const MAX_LOAD_BYTES = 64 * 1024 * 1024;
export const MAX_WASM_BYTES = 64 * 1024 * 1024;
export const MAX_OUTPUT_CHARS = 1_000_000;

export function isWasmName(name: string): boolean {
  return /\.wasm$/i.test(String(name || ''));
}

export interface WasmCommand {
  file: string;
  args: string[];
}

// What follows `wasm`: the program and its arguments, passed to it as they are (its own flags too).
export function wasmCommand(rest: string): WasmCommand {
  const words = splitWords(rest);
  if (!words.length) throw new Error('Which program? wasm {file.wasm} [args…]');
  const [file, ...args] = words;
  if (!isWasmName(file)) throw new Error(`${file} isn't a .wasm file`);
  return { file, args };
}

// argv as the program sees it: its own name, then the arguments.
export function programArgv(file: string, args: string[]): string[] {
  const name = String(file).split('/').filter(Boolean).pop() || 'program.wasm';
  return [name, ...args];
}

// The environment a program starts with. The folder the terminal is in is its `/`.
export function programEnv(cwd: string): string[] {
  return ['PWD=/', 'HOME=/', 'TERM=dumb', `NOMAD_CWD=${cwd}`];
}

// A folder the program doesn't get: Nomad's own records in a drive.
export function skipEntry(relPath: string): boolean {
  const p = String(relPath || '').replace(/^\/+/, '');
  return p === '.data' || p.startsWith('.data/');
}

// Whether the program is a WASI command (has _start) and what it imports, from its module.
export function describeModule(module: WebAssembly.Module): { command: boolean; wasi: boolean; other: string[] } {
  const exports = WebAssembly.Module.exports(module).map((e) => e.name);
  const imports = WebAssembly.Module.imports(module);
  const other = [...new Set(imports.map((i) => i.module).filter((m) => m !== 'wasi_snapshot_preview1'))];
  return {
    command: exports.includes('_start'),
    wasi: imports.some((i) => i.module === 'wasi_snapshot_preview1'),
    other,
  };
}

// Why a module can't run here, or null when it can.
export function moduleProblem(d: { command: boolean; wasi: boolean; other: string[] }): string | null {
  if (d.other.length) {
    return `It needs imports Nomad doesn't have (${d.other.join(', ')}). Only WASI (wasm32-wasi) programs run here.`;
  }
  if (!d.command) {
    return "It isn't a WASI command (it has no _start). Build it for wasm32-wasi as a program, not a library.";
  }
  return null;
}

export type Tree = Map<string, Uint8Array>;

export interface TreeChanges {
  written: string[];
  removed: string[];
  madeDirs: string[];
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

// What the program changed in its folder: files it wrote or made, files it removed, and folders it
// made that have no file in them (a drive keeps no empty folder, so the terminal remembers them).
export function treeChanges(
  before: Tree,
  after: Tree,
  dirsBefore: Iterable<string> = [],
  dirsAfter: Iterable<string> = []
): TreeChanges {
  const written: string[] = [];
  const removed: string[] = [];
  for (const [path, bytes] of after) {
    const old = before.get(path);
    if (!old || !sameBytes(old, bytes)) written.push(path);
  }
  for (const path of before.keys()) if (!after.has(path)) removed.push(path);
  const had = new Set(dirsBefore);
  const filled = new Set<string>();
  for (const path of after.keys()) {
    const parts = path.split('/').filter(Boolean);
    for (let i = 1; i < parts.length; i++) filled.add('/' + parts.slice(0, i).join('/'));
  }
  const madeDirs = [...dirsAfter].filter((d) => !had.has(d) && !filled.has(d));
  return { written: written.sort(), removed: removed.sort(), madeDirs: madeDirs.sort() };
}

// The line under a program's output: how it ended. Null when it exited 0.
export function wasmEndLine(r: { exitCode?: number | null; killed?: boolean; truncated?: boolean }): string | null {
  const parts: string[] = [];
  if (r.killed) return 'Stopped';
  if (r.truncated) parts.push('The rest of the output was left out (over 1 MB)');
  if (r.exitCode) parts.push(`Exit code ${r.exitCode}`);
  return parts.length ? parts.join('. ') : null;
}

// ---- http ----

// Modelled on HTTPie (https://httpie.io/docs/cli): `http [METHOD] URL [ITEM…]`, where an item is
//   Name:value    a header
//   field=value   a JSON string field (a form field with --form)
//   field:=json   a raw JSON field: field:=3, tags:='["a","b"]'
//   param==value  a query string parameter
// With data the method is POST, else GET. Differences from HTTPie: a URL without a scheme is
// https:// (a secret never goes out in the clear by accident), and `--secret NAME` adds a saved
// secret where the user set it to go (My Library → Secrets), to that secret's hosts only.

export const HTTP_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'];

// What to show, as HTTPie's --print letters: H request headers, B request body, h response
// headers, b response body.
export type PrintSpec = string;

export interface HttpRequest {
  method: string;
  url: string | null;
  headers: Record<string, string>;
  secrets: string[];
  body?: string;
  json?: unknown;
  form?: Record<string, string>;
}

export interface HttpCommand {
  request: HttpRequest;
  print: PrintSpec;
  offline: boolean;
}

export type HttpItem =
  | { kind: 'header'; name: string; value: string }
  | { kind: 'query'; name: string; value: string }
  | { kind: 'field'; name: string; value: string }
  | { kind: 'json'; name: string; value: unknown };

const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

// One request item, by its first separator (so `url=https://x` is a field and `X-Id:a=b` a header).
export function parseItem(word: string): HttpItem | null {
  const s = String(word);
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c !== '=' && c !== ':' && c !== '@') continue;
    const name = s.slice(0, i);
    if (c === '@' || s.startsWith('=@', i) || s.startsWith(':=@', i)) {
      throw new Error(`“${s}”: reading a file into a request isn't supported here`);
    }
    if (s.startsWith('==', i)) return { kind: 'query', name, value: s.slice(i + 2) };
    if (s.startsWith(':=', i)) {
      const raw = s.slice(i + 2);
      try {
        return { kind: 'json', name, value: JSON.parse(raw) };
      } catch {
        throw new Error(`${name}:= needs JSON, and “${raw}” isn't. Quote it: '${name}:=${raw}'`);
      }
    }
    if (c === '=') return { kind: 'field', name, value: s.slice(i + 1) };
    if (!name || !HEADER_NAME.test(name)) return null;
    return { kind: 'header', name, value: s.slice(i + 1).trim() };
  }
  return null;
}

// HTTPie's URL shorthands (`:3000/x` is localhost), and https:// when no scheme is given.
export function httpUrl(raw: string): string {
  let u = String(raw || '');
  if (/^:\d*(\/|$)/.test(u)) u = 'localhost' + u.replace(/^:(\/|$)/, '$1');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(u)) u = 'https://' + u;
  if (!/^https?:\/\//i.test(u)) throw new Error('http sends http:// and https:// requests');
  try {
    new URL(u);
  } catch {
    throw new Error(`“${raw}” isn't an address`);
  }
  return u;
}

const VALUE_FLAGS: Record<string, string> = {
  '-s': 'secret',
  '--secret': 'secret',
  '-p': 'print',
  '--print': 'print',
  '--raw': 'raw',
};
const BOOL_FLAGS: Record<string, string> = {
  '-f': 'form',
  '--form': 'form',
  '-j': 'json',
  '--json': 'json',
  '-h': 'headers',
  '--headers': 'headers',
  '-b': 'body',
  '--body': 'body',
  '-v': 'verbose',
  '--verbose': 'verbose',
  '--offline': 'offline',
  '-F': 'follow',
  '--follow': 'follow',
};

// What follows `http`: the request nomad.secrets.request sends and what to show.
export function httpCommand(rest: string): HttpCommand {
  const words = splitWords(rest);
  const positional: string[] = [];
  const secrets: string[] = [];
  const flags = new Set<string>();
  let print: string | null = null;
  let raw: string | undefined;
  let onlyPositional = false;
  for (let i = 0; i < words.length; i++) {
    let w = words[i];
    if (onlyPositional || !w.startsWith('-') || w === '-') {
      positional.push(w);
      continue;
    }
    if (w === '--') {
      onlyPositional = true;
      continue;
    }
    let value: string | undefined;
    const eq = /^(--[a-z-]+)=(.*)$/s.exec(w);
    if (eq) {
      w = eq[1];
      value = eq[2];
    }
    if (VALUE_FLAGS[w]) {
      if (value === undefined) {
        if (i + 1 >= words.length) throw new Error(`${w} needs a value`);
        value = words[++i];
      }
      const kind = VALUE_FLAGS[w];
      if (kind === 'secret') secrets.push(...value.split(',').map((n) => n.trim()).filter(Boolean));
      else if (kind === 'print') {
        if (!/^[HBhb]+$/.test(value)) throw new Error('--print takes the letters H, B, h and b');
        print = value;
      } else raw = value;
    } else if (BOOL_FLAGS[w] && value === undefined) flags.add(BOOL_FLAGS[w]);
    else if (w === '-a' || w === '--auth') {
      throw new Error('Save the password as a secret (My Library → Secrets) and pass --secret NAME instead');
    } else throw new Error(`Unknown option ${w}. help http lists them.`);
  }

  let method: string | null = null;
  if (positional.length > 1 && /^[a-z]+$/i.test(positional[0])) {
    if (HTTP_METHODS.includes(positional[0].toUpperCase())) method = positional.shift()!.toUpperCase();
    else if (/^[A-Z]+$/.test(positional[0])) throw new Error(`${positional[0]} isn't a method http sends (${HTTP_METHODS.join(', ')})`);
  }
  if (!positional.length && !secrets.length) throw new Error('Which address? http [METHOD] {url} [items…]');
  // A secret can be the whole address (one saved with “goes in: the URL”); then there is none here.
  const first = positional[0];
  const urlIsItem = secrets.length > 0 && first !== undefined && /^[^/?:=]+(=|:=|==)/.test(first);
  let url: string | null = null;
  if (first !== undefined && !urlIsItem) url = httpUrl(positional.shift()!);

  const headers: Record<string, string> = {};
  const query: [string, string][] = [];
  const data: Record<string, unknown> = {};
  let hasData = false;
  for (const w of positional) {
    const item = parseItem(w);
    if (!item) throw new Error(`“${w}” isn't a request item (Name:value, field=value, field:=json or param==value)`);
    if (item.kind === 'header') headers[item.name] = item.value;
    else if (item.kind === 'query') query.push([item.name, item.value]);
    else {
      if (!item.name) throw new Error(`“${w}” needs a field name`);
      data[item.name] = item.value;
      hasData = true;
      if (item.kind === 'json' && flags.has('form')) throw new Error(`${item.name}:= is JSON, which a --form request can't carry`);
    }
  }
  if (query.length) {
    if (!url) throw new Error('A query parameter needs an address');
    const u = new URL(url);
    for (const [k, v] of query) u.searchParams.append(k, v);
    url = u.toString();
  }
  if (raw !== undefined && hasData) throw new Error('Pass --raw or fields, not both');

  const request: HttpRequest = {
    method: method || (hasData || raw !== undefined ? 'POST' : 'GET'),
    url,
    headers,
    secrets: [...new Set(secrets)],
  };
  if (raw !== undefined) request.body = raw;
  else if (hasData && flags.has('form')) request.form = data as Record<string, string>;
  else if (hasData) request.json = data;
  if ((hasData || raw !== undefined) && (request.method === 'GET' || request.method === 'HEAD')) {
    throw new Error(`A ${request.method} request has no body. Leave out the method (it's POST with data) or name another.`);
  }

  const offline = flags.has('offline');
  let spec = print;
  if (!spec) {
    if (flags.has('verbose')) spec = 'HBhb';
    else if (offline) spec = 'HB';
    else if (flags.has('headers') && !flags.has('body')) spec = 'h';
    else if (flags.has('body') && !flags.has('headers')) spec = 'b';
    else spec = 'hb';
  }
  return { request, print: spec, offline };
}

// ---- http output ----

export interface HttpResponse {
  status: number;
  statusText?: string;
  url?: string;
  headers?: Record<string, string>;
  body?: string;
  note?: string;
  redirects?: number;
  usedSecrets?: string[];
}

// One line of output, for the page to color: `kind` says which part it is.
export interface OutLine {
  kind: 'request' | 'status' | 'header' | 'body' | 'blank' | 'note';
  text: string;
  name?: string; // a header's name
  value?: string; // a header's value
  ok?: boolean; // a status line: 2xx/3xx
}

function requestBodyText(req: HttpRequest): string {
  if (req.json !== undefined) return JSON.stringify(req.json, null, 4);
  if (req.form) return new URLSearchParams(req.form).toString();
  return req.body ?? '';
}

// What the request looks like on the wire, as far as the page knows it: each secret shows where it
// goes only as its name.
export function requestLines(req: HttpRequest, print: PrintSpec): OutLine[] {
  const out: OutLine[] = [];
  if (print.includes('H')) {
    const u = req.url ? new URL(req.url) : null;
    out.push({ kind: 'request', text: `${req.method} ${u ? u.pathname + u.search : '(the URL secret)'} HTTP/1.1` });
    const hs: [string, string][] = [];
    if (u) hs.push(['Host', u.host]);
    if (req.json !== undefined) hs.push(['Content-Type', 'application/json']);
    else if (req.form) hs.push(['Content-Type', 'application/x-www-form-urlencoded']);
    for (const [k, v] of Object.entries(req.headers)) hs.push([k, v]);
    for (const [name, value] of hs) out.push({ kind: 'header', name, value, text: `${name}: ${value}` });
    for (const s of req.secrets) out.push({ kind: 'note', text: `(secret ${s} added where you set it to go)` });
    out.push({ kind: 'blank', text: '' });
  }
  if (print.includes('B')) {
    const body = requestBodyText(req);
    if (body) {
      for (const l of body.split('\n')) out.push({ kind: 'body', text: l });
      out.push({ kind: 'blank', text: '' });
    }
  }
  return out;
}

export function responseLines(res: HttpResponse, print: PrintSpec): OutLine[] {
  const out: OutLine[] = [];
  if (print.includes('h')) {
    const text = `HTTP/1.1 ${res.status}${res.statusText ? ' ' + res.statusText : ''}`;
    out.push({ kind: 'status', text, ok: res.status < 400 });
    for (const [name, value] of Object.entries(res.headers || {})) {
      out.push({ kind: 'header', name, value, text: `${name}: ${value}` });
    }
    if (res.note) out.push({ kind: 'note', text: `(${res.note})` });
    if (print.includes('b')) out.push({ kind: 'blank', text: '' });
  }
  if (print.includes('b')) {
    const body = responseBody(res);
    if (body) for (const l of body.split('\n')) out.push({ kind: 'body', text: l });
  }
  return out;
}

// The response body, JSON indented as HTTPie does (4 spaces).
export function responseBody(res: HttpResponse): string {
  const body = String(res.body ?? '');
  const type = String((res.headers && res.headers['content-type']) || '');
  if (!/json/i.test(type) || !body.trim()) return body;
  try {
    return JSON.stringify(JSON.parse(body), null, 4);
  } catch {
    return body;
  }
}

export const linesText = (lines: OutLine[]) => lines.map((l) => l.text).join('\n').replace(/\n+$/, '');

export type JsonToken = { t: 'key' | 'string' | 'number' | 'literal' | 'punct' | 'space'; v: string };

// A line of indented JSON in pieces, for coloring.
export function jsonTokens(line: string): JsonToken[] {
  const out: JsonToken[] = [];
  const re = /("(?:[^"\\]|\\.)*")(\s*:)?|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|(true|false|null)|([{}[\],:])|(\s+)|(.)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(line))) {
    if (m[1] !== undefined) {
      out.push({ t: m[2] ? 'key' : 'string', v: m[1] });
      if (m[2]) out.push({ t: 'punct', v: m[2] });
    } else if (m[3] !== undefined) out.push({ t: 'number', v: m[3] });
    else if (m[4] !== undefined) out.push({ t: 'literal', v: m[4] });
    else if (m[5] !== undefined) out.push({ t: 'punct', v: m[5] });
    else if (m[6] !== undefined) out.push({ t: 'space', v: m[6] });
    else out.push({ t: 'punct', v: m[7] });
  }
  return out;
}

export const isJsonResponse = (res: HttpResponse) => /json/i.test(String((res.headers && res.headers['content-type']) || ''));
