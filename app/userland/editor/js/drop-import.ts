// Files dropped into the editor (the files panel or the code) go into the drive through
// nomad.fs, so they land in the drive's real backend and stage into its Draft when Draft Mode is
// on. Rules (paths, names, replacing) are ./file-drop.ts.

import { addedMessage, clashPrompt, planDrop, resolveDrop, type ClashChoice, type ClashPrompt } from './file-drop';
import { parentOf, joinTreePath } from './file-tree';

export type DroppedFile = { rel: string; file: File };
export type Dropped = { files: DroppedFile[]; hadFolder: boolean };

/**
 * Read what was dropped: files, and folders with everything in them. Must be called from the
 * drop event itself; the DataTransfer empties once the handler returns, though the entries
 * taken from it here stay readable.
 */
export function readDrop(dt: DataTransfer): Promise<Dropped> {
  const entries: any[] = [];
  const loose: File[] = [];
  for (const item of Array.from(dt.items || [])) {
    if (item.kind !== 'file') continue;
    const entry = (item as any).webkitGetAsEntry?.();
    if (entry) entries.push(entry);
    else {
      const f = item.getAsFile();
      if (f) loose.push(f);
    }
  }
  if (!entries.length && !loose.length) loose.push(...Array.from(dt.files || []));
  return (async () => {
    const files: DroppedFile[] = loose.map((file) => ({ rel: file.name, file }));
    let hadFolder = false;
    for (const entry of entries) {
      if (entry.isDirectory) hadFolder = true;
      await walk(entry, '', files);
    }
    return { files, hadFolder };
  })();
}

async function walk(entry: any, prefix: string, out: DroppedFile[]) {
  const rel = prefix + entry.name;
  if (entry.isFile) {
    const file: File = await new Promise((resolve, reject) => entry.file(resolve, reject));
    out.push({ rel, file });
  } else if (entry.isDirectory) {
    const reader = entry.createReader();
    // readEntries gives a batch at a time (100 in Chromium) until it gives an empty one
    for (;;) {
      const batch: any[] = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
      if (!batch.length) break;
      for (const child of batch) await walk(child, rel + '/', out);
    }
  }
}

function toBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] || '');
    r.onerror = () => reject(r.error || new Error('Could not read ' + file.name));
    r.readAsDataURL(file);
  });
}

export type ImportResult = {
  written: string[];
  replaced: string[];
  failed: { path: string; error: string }[];
  message: string;
  cancelled?: boolean;
};

/**
 * Write dropped files into `folder` of `drive` (a nomad.fs drive handle). When some are already
 * there, `ask` decides: replace them, keep both (the new one gets a free name beside it), skip
 * them, or cancel the drop.
 */
export async function importDropped(
  drive: any,
  folder: string,
  dropped: Dropped,
  ask: (prompt: ClashPrompt) => Promise<ClashChoice>
): Promise<ImportResult> {
  const byRel = new Map(dropped.files.map((f) => [f.rel, f.file]));
  const existing = new Set<string>();
  // Only the paths a drop would write need checking; stat them all at once.
  const firstPlan = planDrop(folder, [...byRel.keys()], () => false);
  await Promise.all(
    firstPlan.writes.map(async (w) => {
      const st = await drive.stat(w.path).catch(() => null);
      if (st && !(typeof st.isDirectory === 'function' && st.isDirectory())) existing.add(w.path);
    })
  );
  const plan = planDrop(folder, [...byRel.keys()], (p) => existing.has(p));
  let writes = plan.writes;
  if (plan.replaces.length) {
    const choice = await ask(clashPrompt(plan.replaces, { adding: plan.writes.length }));
    if (choice === 'cancel') return { written: [], replaced: [], failed: [], message: 'Nothing added', cancelled: true };
    const taken = choice === 'keep' ? await namesIn(drive, plan.replaces.map(parentOf)) : new Set<string>();
    writes = resolveDrop(plan, choice, (p) => taken.has(p.toLowerCase()));
  }
  const replacing = new Set(plan.replaces);
  const written: string[] = [];
  const failed: { path: string; error: string }[] = [];
  for (const w of writes) {
    try {
      const b64 = await toBase64(byRel.get(w.rel)!);
      await drive.writeFile(w.path, b64, { encoding: 'base64' });
      written.push(w.path);
    } catch (e: any) {
      failed.push({ path: w.path, error: e?.message || String(e) });
    }
  }
  const message = failed.length
    ? `Couldn’t add ${failed[0].path.split('/').pop()}: ${failed[0].error}` +
      (failed.length > 1 ? ` (and ${failed.length - 1} more)` : '')
    : addedMessage(written.length, folder);
  const replaced = written.filter((p) => replacing.has(p));
  return { written, replaced, failed, message };
}

/** Every path in `folders` (lowercased), so "Keep both" picks a name nothing has. */
async function namesIn(drive: any, folders: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  await Promise.all(
    [...new Set(folders)].map(async (dir) => {
      const names: any[] = await drive.readdir(dir).catch(() => []);
      for (const n of names) {
        const name = typeof n === 'string' ? n : n?.name;
        if (name) out.add(joinTreePath(dir, name).toLowerCase());
      }
    })
  );
  return out;
}
