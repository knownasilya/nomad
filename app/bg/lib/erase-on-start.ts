// Erasing Nomad's data on a computer the user retired (ADR-0061 §6). The old computer can't delete
// its own files while it runs (its stores and databases are open), so the user's Erase writes a mark
// and restarts Nomad, and the next start deletes everything in the user data folder before anything
// opens it. The mark holds a fixed word, so a stray file of that name doesn't wipe anyone's data.
//
// No Electron here: main.js calls eraseIfMarked(app.getPath('userData')) first thing, and the unit
// test (tests/unit/erase-on-start.test.js) runs it on a temp folder.

import fs from 'fs';
import path from 'path';

export const ERASE_MARK = 'erase-nomad-data';
const WORD = 'erase-everything-v1';

/** Ask the next start to erase `dir`. */
export function markForErase(dir: string): void {
  fs.writeFileSync(path.join(dir, ERASE_MARK), WORD, { mode: 0o600 });
}

/**
 * If `dir` is marked, delete everything in it (links themselves, never what they point to), then the
 * mark. Returns how many entries went, or 0 when there was no mark.
 */
export function eraseIfMarked(dir: string): number {
  const mark = path.join(dir, ERASE_MARK);
  let word = '';
  try {
    word = fs.readFileSync(mark, 'utf8').trim();
  } catch {
    return 0;
  }
  if (word !== WORD) return 0;
  let n = 0;
  for (const name of fs.readdirSync(dir)) {
    if (name === ERASE_MARK) continue;
    try {
      fs.rmSync(path.join(dir, name), { recursive: true, force: true });
      n++;
    } catch {}
  }
  fs.rmSync(mark, { force: true });
  return n;
}
