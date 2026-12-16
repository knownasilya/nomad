// Which terminal commands the AI may run (runTerminalCommand, from `ai` / `?`): ones that only look
// run at once, ones that change the drive wait for the user's yes, and the rest are refused.
// Pure, so tests/unit/webterm.test.js runs it.

import { splitCommands, splitRedirect } from './line.js';

export const LOOK = new Set([
  'ls',
  'tree',
  'pwd',
  'cd',
  'cat',
  'head',
  'tail',
  'stat',
  'wc',
  'readlink',
  'find',
  'grep',
  'search',
  'query',
  'versions',
  'diff',
  'info',
  'echo',
  'help',
]);

// `linux` runs a real program in the Linux machine (experimental), which can change the drive and,
// when the user let it, reach the internet: it always waits for the user's yes.
// `wasm` runs a WASI program that can change the terminal's folder; `http` sends a request (with
// the user's secrets, when it names them): both wait for the yes too.
export const CHANGE = new Set(['write', 'touch', 'mkdir', 'mv', 'cp', 'rm', 'ln', 'meta', 'restore', 'linux', 'wasm', 'http']);

// `./tool.wasm args` (or `tool.wasm args`) is `wasm ./tool.wasm args`, unless a command has that name.
export function wasmLine(input, known = () => false) {
  const m = /^(\s*)(\S+\.wasm)(?=\s|$)/i.exec(String(input || ''));
  if (!m || known(m[2])) return input;
  return `${m[1]}wasm ${String(input).slice(m[1].length)}`;
}

// A `linux` line's machine (ADR-0050 amendment 7): `linux @build make` runs `make` on the machine
// build; `linux @build` alone switches the terminal to it. { machine: 'build' | null, shell }.
// The same rule as app/bg/machines/machine-list.ts machineArg.
export function linuxMachineArg(shell) {
  const text = String(shell || '').trim();
  const m = /^@([^\s]*)(?:\s+([\s\S]*))?$/.exec(text);
  if (!m) return { machine: null, shell: text };
  return { machine: m[1], shell: (m[2] || '').trim() };
}

// Flags that turn a looking command into one that opens something.
const OPENS = { versions: /(^|\s)(-o|--open)(\s|=|$)/ };

// { kind: 'look' | 'change' | 'refuse', reason? }. `expand` turns an alias into its command
// (ll → ls -l); `known` says whether a name is one of the terminal's commands. `readOnlyShell`
// says whether a `linux` line only reads (app/lib/command-prefix.ts readOnlyLine, passed in as this
// page loads it as a bundle): `linux ls -la` or `linux git status` then runs at once (ADR-0055 §5).
export function classifyAiLine(input, { expand = (s) => s, known = () => true, readOnlyShell = () => false } = {}) {
  const text = String(input || '').trim();
  if (!text) return { kind: 'refuse', reason: 'There is no command to run' };
  if (/[\r\n]/.test(text)) return { kind: 'refuse', reason: 'Run one line at a time' };
  let parts;
  try {
    parts = splitCommands(text);
  } catch (err) {
    return { kind: 'refuse', reason: err.message };
  }
  if (!parts.length) return { kind: 'refuse', reason: 'There is no command to run' };
  let change = false;
  for (const part of parts) {
    let one;
    let redirect;
    try {
      ({ line: one, redirect } = splitRedirect(part.line));
    } catch (err) {
      return { kind: 'refuse', reason: err.message };
    }
    const expanded = wasmLine(expand(one.trim()), known);
    const name = expanded.split(/\s+/)[0];
    if (name.startsWith('@')) return { kind: 'refuse', reason: `The page's own commands (${name}) are for the user to run` };
    if (name.startsWith('!')) return { kind: 'refuse', reason: 'History expansion (!) is for the user' };
    if (!known(name)) return { kind: 'refuse', reason: `Command not found: ${name}` };
    const linuxLine = name === 'linux' ? linuxMachineArg(expanded.slice(name.length)) : null;
    if (linuxLine && (!linuxLine.shell || readOnlyShell(linuxLine.shell))) {
      // Only reads, or only picks the terminal's machine: it looks.
    } else if (CHANGE.has(name)) change = true;
    else if (LOOK.has(name)) {
      if (OPENS[name] && OPENS[name].test(expanded)) {
        return { kind: 'refuse', reason: `${name} --open is for the user; link nomad://versions in your answer instead` };
      }
    } else {
      return { kind: 'refuse', reason: `${name} is for the user to run. You can run: ${[...LOOK, ...CHANGE].join(', ')}` };
    }
    if (redirect) change = true;
  }
  return { kind: change ? 'change' : 'look' };
}

// What a line that changes the drive is kept under when the user allows "commands like this" for the
// AI chat: each changing command's name (`rm`, `mv`), `>` for one that writes its output to a file,
// `wasm <file>` for a program, and for `linux` the prefixes of the shell line (`linux git status`, app/lib/command-prefix.ts,
// passed in as `shellPrefixes` because this page loads it as a bundle). Null when the line can't be
// kept that way, so it always asks.
export function aiLineKeys(input, { expand = (s) => s, shellPrefixes = () => null } = {}) {
  let parts;
  try {
    parts = splitCommands(String(input || '').trim());
  } catch {
    return null;
  }
  const keys = [];
  const add = (k) => {
    if (!keys.includes(k)) keys.push(k);
  };
  for (const part of parts) {
    let one;
    let redirect;
    try {
      ({ line: one, redirect } = splitRedirect(part.line));
    } catch {
      return null;
    }
    const expanded = wasmLine(expand(one.trim()));
    const name = expanded.split(/\s+/)[0];
    // A request can carry secrets and send the drive's data anywhere: it asks every time.
    if (name === 'http') return null;
    if (name === 'wasm') {
      const file = expanded.split(/\s+/)[1];
      if (!file) return null;
      add(`wasm ${file}`);
    } else if (name === 'linux') {
      // A yes on one machine isn't one on another: the key names the machine the line picked.
      const { machine, shell } = linuxMachineArg(expanded.slice(name.length));
      const prefixes = shellPrefixes(shell);
      if (!prefixes || !prefixes.length) return null;
      for (const p of prefixes) add(`linux ${machine ? `@${machine} ` : ''}${p}`);
    } else if (CHANGE.has(name)) add(name);
    if (redirect) add('>');
  }
  return keys.length ? keys : null;
}

// Whether every key of a line is one the user allowed for the chat.
export function aiLineAllowed(keys, allowed) {
  return !!keys && keys.length > 0 && !!allowed && keys.every((k) => allowed.has(k));
}
