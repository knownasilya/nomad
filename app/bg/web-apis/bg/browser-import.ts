// Internal web API: nomad.browserImport — My Library → Import. Reads Arc's sidebar file on this
// computer and brings its Spaces in, their pinned tabs as tabs (the mapping is
// shared/arc-import.mjs). The page names a file only by a path this API gave it (the one it found,
// or one the user picked), so no nomad:// page can make it read anything else; only
// nomad://library can import.

import fs from 'fs';
import path from 'path';
import { app, dialog } from 'electron';
import { findWebContentsParentWindow } from '../../lib/electron';
import * as tabManager from '../../ui/tabs/manager';
import * as spacesDb from '../../dbs/spaces';
import * as arc from '../../../../shared/arc-import.mjs';

const allowed = new Set<string>();

function assertLibrary(ctx) {
  const url = ctx?.sender?.getURL?.() || '';
  if (!/^nomad:\/\/library\//.test(url)) throw new Error('Only My Library can import');
}

// Where Arc keeps its sidebar: macOS's Application Support, or the Windows app's package folder.
function arcPaths(): string[] {
  const out: string[] = [];
  if (process.platform === 'darwin') out.push(path.join(app.getPath('appData'), 'Arc', arc.ARC_FILE));
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    const packages = path.join(process.env.LOCALAPPDATA, 'Packages');
    try {
      for (const name of fs.readdirSync(packages)) {
        if (name.startsWith('TheBrowserCompany.Arc'))
          out.push(path.join(packages, name, 'LocalCache', 'Local', 'Arc', arc.ARC_FILE));
      }
    } catch {}
  }
  return out;
}

async function readArc(file) {
  if (!allowed.has(file)) throw new Error('Pick Arc’s sidebar file first');
  const stat = await fs.promises.stat(file).catch(() => null);
  if (!stat || !stat.isFile()) throw new Error('Arc’s sidebar file isn’t there anymore');
  if (stat.size > arc.MAX_FILE_BYTES) throw new Error('That file is too big to be Arc’s sidebar');
  return arc.parseArcSidebar(await fs.promises.readFile(file, 'utf8'));
}

async function existingSpaces() {
  return (await spacesDb.list()).map((s) => ({ id: s.id, name: s.name }));
}

export default {
  async findArc() {
    for (const p of arcPaths()) {
      if (fs.existsSync(p)) {
        allowed.add(p);
        return { path: p, found: true };
      }
    }
    return { path: null, found: false };
  },

  async pickArcFile() {
    const win = this?.sender ? findWebContentsParentWindow(this.sender) : null;
    const [first] = arcPaths();
    const opts: any = {
      title: 'Choose Arc’s StorableSidebar.json',
      buttonLabel: 'Choose',
      filters: [{ name: 'Arc sidebar', extensions: ['json'] }],
      properties: ['openFile', 'showHiddenFiles'],
      defaultPath: first ? path.dirname(first) : undefined,
    };
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    this?.sender?.focus?.();
    const file = res.canceled ? null : res.filePaths[0] || null;
    if (file) allowed.add(file);
    return file;
  },

  async previewArc(file) {
    const parsed = await readArc(String(file || ''));
    return { path: file, spaces: arc.summarize(parsed, await existingSpaces()), skipped: parsed.skipped };
  },

  // Opens each chosen Arc Space's pinned tabs in the Nomad Space it goes into, in the window
  // My Library is in (they load when first shown). Favorites stay in Arc.
  async importArc(file, opts: any = {}) {
    assertLibrary(this);
    const parsed = await readArc(String(file || ''));
    const want = new Set(Array.isArray(opts?.spaces) ? opts.spaces.map(String) : []);
    const win = this?.sender ? findWebContentsParentWindow(this.sender) : null;
    if (!win) throw new Error('Open My Library in a window to import');
    const existing = await existingSpaces();
    const results = [];
    for (const space of parsed.spaces) {
      if (!want.has(space.arcId)) continue;
      const plan = arc.planSpace(space, existing);
      const out: any = { arcId: plan.arcId, name: plan.name, spaceId: plan.spaceId, created: false, tabs: 0, groups: 0 };
      try {
        if (!out.spaceId) {
          const made = await tabManager.createSpace({ name: plan.name, color: plan.color }, { waitForDrive: true });
          out.spaceId = made.id;
          out.created = true;
          // A second Arc Space with the same name goes into this one.
          existing.push({ id: made.id, name: made.name });
        }
        const pages = arc.tabsToOpen(plan.tabs, tabManager.openUrlsInSpace(win, out.spaceId));
        Object.assign(out, tabManager.openInSpace(win, out.spaceId, pages));
      } catch (err) {
        out.error = err?.message || String(err);
      }
      results.push(out);
    }
    return { results };
  },
};
