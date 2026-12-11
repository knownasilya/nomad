// Which shell commands are "like" one the user allowed: the prefix of each command in a line, its
// program and, for a tool that has them, its subcommand (`git status`, `npm run build`,
// `python3 script.py`). An AI command prompt's "Allow commands that start with …" yes keeps these
// for the chat, and a later line runs without asking only when every command in it has one of them
// (bg/ai/linux-run.ts for runLinux, webterm/js/lib/ai-run.js for `linux` in the drive terminal,
// which loads this as command-prefix.build.js). Tests: tests/unit/command-prefix.test.js.
//
// A line whose commands can't be told apart this way gives null, so it always asks: one that runs
// another command from inside (`$(…)`, backticks, `xargs`, `env`, `sh -c`, `find -exec`), writes a
// file with a redirect, sets variables before its program, or names its program with an expansion.

// Tools whose first word after the program is a subcommand: `git push` is not `git status`.
const SUBCOMMANDS = new Set([
  'apk',
  'apt',
  'apt-get',
  'brew',
  'bun',
  'bundle',
  'cargo',
  'composer',
  'conda',
  'deno',
  'docker',
  'dotnet',
  'gem',
  'gh',
  'git',
  'go',
  'gradle',
  'helm',
  'hg',
  'hugo',
  'jj',
  'kubectl',
  'make',
  'mvn',
  'npm',
  'openssl',
  'pip',
  'pip3',
  'pnpm',
  'podman',
  'poetry',
  'rc-service',
  'rustup',
  'svn',
  'systemctl',
  'terraform',
  'uv',
  'yarn',
]);

// Subcommands that name what they run, so that word is part of the prefix too: `npm run build` is
// not `npm run deploy`. '*' is every subcommand of the tool (`gh pr list` is not `gh pr merge`).
const NAMED: Record<string, Set<string> | '*'> = {
  npm: new Set(['run', 'run-script', 'exec', 'x']),
  pnpm: new Set(['run', 'exec', 'dlx']),
  yarn: new Set(['run', 'exec', 'dlx']),
  bun: new Set(['run', 'x']),
  deno: new Set(['run', 'task']),
  uv: new Set(['run', 'tool']),
  poetry: new Set(['run']),
  go: new Set(['run']),
  docker: new Set(['compose', 'container', 'image', 'volume', 'network', 'buildx']),
  podman: new Set(['compose', 'container', 'image', 'volume', 'network']),
  cargo: new Set(['run']),
  gh: '*',
};

// Programs that run a script or code: the script is part of the prefix (`python3 build.py`), and
// code given on the command line (`-c`, `-e`) never matches.
const INTERPRETERS = new Set([
  'ash',
  'bash',
  'dash',
  'lua',
  'node',
  'perl',
  'php',
  'python',
  'python3',
  'Rscript',
  'ruby',
  'sh',
  'ts-node',
  'tsx',
  'zsh',
]);

// Programs that run the package they name: `npx prettier` is not `npx some-other-package`.
const LAUNCHERS = new Set(['npx', 'pnpx', 'bunx', 'uvx', 'pipx']);

// Programs that run whatever command they are given, so allowing them would allow anything.
const RUNS_ANYTHING = new Set([
  '.',
  'busybox',
  'builtin',
  'chroot',
  'command',
  'doas',
  'env',
  'eval',
  'exec',
  'flock',
  'ionice',
  'nice',
  'nohup',
  'nsenter',
  'parallel',
  'script',
  'setsid',
  'source',
  'stdbuf',
  'strace',
  'su',
  'taskset',
  'time',
  'timeout',
  'unshare',
  'watch',
  'xargs',
]);

// `find` options that run or delete.
const FIND_ACTS = new Set(['-exec', '-execdir', '-ok', '-okdir', '-delete']);

// A program: a name, or a path to one.
const PROGRAM = /^[A-Za-z0-9_.][\w.+-]*$|^[\w.~+-]*\/[\w./+-]*$/;
// A subcommand, script or package word, written plainly (no quotes or expansions).
const PLAIN = /^[A-Za-z0-9_@][\w.:@+/=-]*$/;

interface Word {
  // The word as the shell reads it (quotes and escapes taken off).
  text: string;
  // Whether it was written plainly: no quotes, escapes or `$`.
  plain: boolean;
}

class Unmatchable extends Error {}

const fail = (): never => {
  throw new Unmatchable();
};

/** The commands of a shell line as words, or throws Unmatchable. */
function splitLine(line: string): Word[][] {
  const commands: Word[][] = [];
  let words: Word[] = [];
  let text = '';
  let raw = '';
  let inWord = false;
  const endWord = () => {
    if (inWord) words.push({ text, plain: raw === text && !text.includes('$') });
    text = '';
    raw = '';
    inWord = false;
  };
  const endCommand = () => {
    endWord();
    if (words.length) commands.push(words);
    words = [];
  };
  const s = String(line);
  let i = 0;
  // The word after a redirect, as written.
  const target = () => {
    while (s[i] === ' ' || s[i] === '\t') i++;
    let t = '';
    while (i < s.length && !/[\s;&|<>()]/.test(s[i])) t += s[i++];
    return t;
  };
  while (i < s.length) {
    const c = s[i];
    if (c === '\\') {
      if (s[i + 1] === '\n') {
        i += 2;
        continue;
      }
      if (i + 1 >= s.length) fail();
      raw += c + s[i + 1];
      text += s[i + 1];
      inWord = true;
      i += 2;
      continue;
    }
    if (c === "'") {
      const end = s.indexOf("'", i + 1);
      if (end < 0) fail();
      raw += s.slice(i, end + 1);
      text += s.slice(i + 1, end);
      inWord = true;
      i = end + 1;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      let inner = '';
      while (j < s.length && s[j] !== '"') {
        if (s[j] === '\\' && j + 1 < s.length) {
          inner += s[j + 1];
          j += 2;
          continue;
        }
        // A command run inside the quotes.
        if (s[j] === '`' || (s[j] === '$' && s[j + 1] === '(')) fail();
        inner += s[j++];
      }
      if (j >= s.length) fail();
      raw += s.slice(i, j + 1);
      text += inner;
      inWord = true;
      i = j + 1;
      continue;
    }
    if (c === '`' || (c === '$' && s[i + 1] === '(')) fail();
    if (c === '(' || c === ')') fail();
    if (c === '#' && !inWord) fail();
    if (c === ' ' || c === '\t') {
      endWord();
      i++;
      continue;
    }
    if (c === '\n' || c === ';') {
      endCommand();
      i++;
      continue;
    }
    if (c === '&' && s[i + 1] === '>') {
      // &> and &>>: both streams to a file.
      endWord();
      i += s[i + 2] === '>' ? 3 : 2;
      if (target() !== '/dev/null') fail();
      continue;
    }
    if (c === '|' || c === '&') {
      endCommand();
      i += s[i + 1] === c || (c === '|' && s[i + 1] === '&') ? 2 : 1;
      continue;
    }
    if (c === '>') {
      // A file descriptor written just before it (2>) is part of the redirect.
      if (inWord && /^\d+$/.test(raw)) {
        text = '';
        raw = '';
        inWord = false;
      } else endWord();
      i += s[i + 1] === '>' ? 2 : 1;
      if (s[i] === '(') fail();
      if (s[i] === '&') {
        // 2>&1: one stream into another.
        i++;
        while (/[\d-]/.test(s[i] || '')) i++;
        continue;
      }
      if (target() !== '/dev/null') fail();
      continue;
    }
    if (c === '<') {
      if (inWord && /^\d+$/.test(raw)) {
        text = '';
        raw = '';
        inWord = false;
      } else endWord();
      // A heredoc, a here-string or a process substitution.
      if (s[i + 1] === '<' || s[i + 1] === '(') fail();
      i++;
      if (s[i] === '&') {
        i++;
        while (/[\d-]/.test(s[i] || '')) i++;
        continue;
      }
      if (!target()) fail();
      continue;
    }
    raw += c;
    text += c;
    inWord = true;
    i++;
  }
  endCommand();
  return commands;
}

/** One command's prefix, or throws Unmatchable. */
function prefixOf(words: Word[]): string {
  let at = 0;
  let lead = '';
  if (words[0].text === 'sudo' && words[0].plain) {
    // sudo runs the command after it, which decides the prefix. Its options don't match.
    if (!words[1] || words[1].text.startsWith('-')) fail();
    lead = 'sudo ';
    at = 1;
  }
  const program = words[at];
  // FOO=bar cmd: a variable set for the program (PATH, LD_PRELOAD) can change what it runs.
  if (!program.plain || !PROGRAM.test(program.text) || /^[A-Za-z_]\w*=/.test(program.text)) fail();
  const name = program.text;
  if (RUNS_ANYTHING.has(name)) fail();
  const rest = words.slice(at + 1);
  const first = rest[0];
  const word = (w?: Word) => !!w && w.plain && PLAIN.test(w.text) && !w.text.startsWith('-');
  if (name === 'find') {
    if (rest.some((w) => FIND_ACTS.has(w.text))) fail();
    return lead + name;
  }
  if (SUBCOMMANDS.has(name)) {
    if (!first) return lead + name;
    // Options before the subcommand (git -C dir, git -c alias…) can change what it runs.
    if (!word(first)) fail();
    const named = NAMED[name];
    if (named === '*' || named?.has(first.text)) {
      const second = rest[1];
      if (!second) return `${lead}${name} ${first.text}`;
      if (!word(second)) fail();
      return `${lead}${name} ${first.text} ${second.text}`;
    }
    return `${lead}${name} ${first.text}`;
  }
  if (INTERPRETERS.has(name)) {
    if (!first) return lead + name;
    // python3 -m module runs that module.
    if ((name === 'python' || name === 'python3') && first.text === '-m') {
      if (!word(rest[1])) fail();
      return `${lead}${name} -m ${rest[1].text}`;
    }
    // -c, -e and the rest: code on the command line, or options that change what runs.
    if (!word(first)) fail();
    return `${lead}${name} ${first.text}`;
  }
  if (LAUNCHERS.has(name)) {
    if (!word(first)) fail();
    return `${lead}${name} ${first.text}`;
  }
  return lead + name;
}

/**
 * The prefixes of a shell line's commands, each once, in order: `git status && npm test` gives
 * ['git status', 'npm test']. Null when the line can't be matched this way, so it always asks.
 */
export function commandPrefixes(line: string): string[] | null {
  try {
    const commands = splitLine(String(line ?? ''));
    if (!commands.length) return null;
    const out: string[] = [];
    for (const words of commands) {
      const p = prefixOf(words);
      if (!out.includes(p)) out.push(p);
    }
    return out;
  } catch (err) {
    if (err instanceof Unmatchable) return null;
    throw err;
  }
}

/** Whether every command of a line starts with one of the allowed prefixes. */
export function prefixesAllowed(prefixes: string[] | null, allowed: Iterable<string>): boolean {
  if (!prefixes?.length) return false;
  const set = allowed instanceof Set ? allowed : new Set(allowed);
  return prefixes.every((p) => set.has(p));
}

/** The prefixes for a prompt, in backticks: "`git status`", "`cd` or `npm test`", "`a`, `b` or `c`". */
export function prefixList(prefixes: string[], max = 4): string {
  const shown = prefixes.slice(0, max).map((p) => '`' + p + '`');
  if (prefixes.length > max) return `${shown.join(', ')} and ${prefixes.length - max} more`;
  if (shown.length < 2) return shown.join('');
  return `${shown.slice(0, -1).join(', ')} or ${shown[shown.length - 1]}`;
}
