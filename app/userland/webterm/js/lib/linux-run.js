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

// A machine by its name (any case) or id, from nomad.machines.status().machines. Null when none.
export function findMachine(list, nameOrId) {
  const key = String(nameOrId ?? '').trim().replace(/^@/, '');
  if (!key || !Array.isArray(list)) return null;
  const lower = key.toLowerCase();
  return list.find((m) => m.id === key) || list.find((m) => String(m.name).toLowerCase() === lower) || null;
}

// "The machines are main (the default) and build." for a notice.
export function machinesLine(list) {
  const names = (list || []).map((m) => `${m.name}${m.isDefault ? ' (the default)' : ''}`);
  if (!names.length) return '';
  if (names.length === 1) return `The only machine is ${names[0]}.`;
  return `The machines are ${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}.`;
}
