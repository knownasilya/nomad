// Pure parts of the terminal's `linux` command (builtins/linux.js), so tests/unit/machines.test.js runs them.

// Why the run ended, as a line under its output. Null when it just worked.
export function endLine(result) {
  if (!result) return null;
  if (result.timedOut) return 'Stopped: it ran longer than 10 minutes';
  if (result.killed) return 'Stopped';
  const parts = [];
  if (result.truncated)
    parts.push('The rest of the output was left out (over 1 MB)');
  if (result.signal != null) parts.push(`Ended by signal ${result.signal}`);
  else if (result.exitCode) parts.push(`Exit code ${result.exitCode}`);
  return parts.length ? parts.join('. ') : null;
}
