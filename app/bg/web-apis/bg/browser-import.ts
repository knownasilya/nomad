// Internal web API: nomad.browserImport — My Library → Import. Reads Arc's sidebar file on this
// computer and brings its Spaces in (the mapping is shared/arc-import.mjs), and brings saved
// passwords in from Arc or a passwords CSV (bg/passwords/arc.ts, ADR-0056 amendment). The page names
// a file only by a path this API gave it (the one it found, or one the user picked), so no nomad://
// page can make it read anything else; only nomad://library can import. Passwords go straight into
// the password store: the page gets counts, never a password, a site or a username.

import fs from 'fs';
import path from 'path';
import { app, dialog, shell } from 'electron';
import { findWebContentsParentWindow } from '../../lib/electron';
import * as tabManager from '../../ui/tabs/manager';
import * as spacePins from '../../ui/space-pins';
import * as arc from '../../../../shared/arc-import.mjs';
import * as arcPasswords from '../../passwords/arc';
import * as passwordStore from '../../passwords/store';
import { skippedTotal, summarize, type ImportSet } from '../../../lib/password-import';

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

const allowedCsv = new Set<string>();

async function passwordSummary(set: ImportSet<unknown>) {
  const [logins, never] = await Promise.all([passwordStore.list(), passwordStore.neverList()]);
  return summarize(set, logins, never);
}

function csvFile(file) {
  const f = String(file || '');
  if (!allowedCsv.has(f)) throw new Error('Pick the passwords file first');
  return f;
}

async function importSet(set: ImportSet<string>, opts: any) {
  const res = await passwordStore.importLogins(set.logins, set.never, { replace: opts?.replace === true });
  return { ...res, skipped: skippedTotal(set.skipped) };
}

// Every Space on this computer, with `role` 'viewer' for one shared with the user to view only
// (shared/arc-import.mjs leaves those out of where an Arc Space can go).
async function existingSpaces() {
  return (await tabManager.listSpacesWithShare()).map((s) => ({ id: s.id, name: s.name, color: s.color, role: s.role }));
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
    const existing = await existingSpaces();
    return {
      path: file,
      spaces: arc.summarize(parsed, existing),
      targets: arc.targetSpaces(existing),
      skipped: parsed.skipped,
    };
  },

  // opts: { spaces: arcId[], pinTabs?, into?: { [arcId]: spaceId | 'new' }, ownFolder? }. An Arc
  // Space `into` leaves out goes into the Space with its name, else a new one.
  async importArc(file, opts: any = {}) {
    assertLibrary(this);
    const parsed = await readArc(String(file || ''));
    const want = new Set(Array.isArray(opts?.spaces) ? opts.spaces.map(String) : []);
    const into = opts?.into && typeof opts.into === 'object' ? opts.into : {};
    const existing = await existingSpaces();
    const results = [];
    for (const space of parsed.spaces) {
      if (!want.has(space.arcId)) continue;
      const plan = arc.planSpace(space, existing, {
        pinTabs: opts?.pinTabs === true,
        ownFolder: opts?.ownFolder !== false,
        into: Object.prototype.hasOwnProperty.call(into, space.arcId) ? into[space.arcId] : undefined,
      });
      const out: any = { arcId: plan.arcId, title: space.title, name: plan.name, spaceId: plan.spaceId, created: false, pins: 0, bookmarks: 0 };
      try {
        if (!out.spaceId) {
          const made = await tabManager.createSpace({ name: plan.name, color: plan.color }, { waitForDrive: true });
          out.spaceId = made.id;
          out.created = true;
          // A second Arc Space with the same name goes into this one, unless it asks for a new one.
          existing.push({ id: made.id, name: made.name, color: made.color, role: null });
        }
        if (plan.pins.length) {
          await spacePins.pinAll(out.spaceId, plan.pins);
          out.pins = plan.pins.length;
        }
        if (plan.bookmarks.length) out.bookmarks = await spacePins.addBookmarks(out.spaceId, plan.bookmarks);
      } catch (err) {
        out.error = err?.message || String(err);
      }
      results.push(out);
    }
    return { results };
  },

  // Passwords
  // =

  /** What importing Arc's saved passwords would bring in. Reads no password. */
  async previewArcPasswords() {
    const status = await passwordStore.encryptionStatus();
    if (!arcPasswords.canReadArc()) return { supported: false, found: false, status };
    const files = await arcPasswords.arcLoginFiles();
    if (!files.length) return { supported: true, found: false, status };
    const set = await arcPasswords.readArc();
    return { supported: true, found: true, status, profiles: set.profiles, ...(await passwordSummary(set)) };
  },

  /** Imports Arc's saved passwords: macOS asks the user to let Nomad use Arc's keychain key. */
  async importArcPasswords(opts: any = {}) {
    assertLibrary(this);
    if (!arcPasswords.canReadArc()) throw new Error('Import Arc’s passwords from a file it exported instead');
    return importSet(await arcPasswords.openArc(), opts);
  },

  async pickPasswordsCsv() {
    const win = this?.sender ? findWebContentsParentWindow(this.sender) : null;
    const opts: any = {
      title: 'Choose a passwords file',
      buttonLabel: 'Choose',
      filters: [{ name: 'Passwords (CSV)', extensions: ['csv'] }],
      properties: ['openFile'],
      defaultPath: app.getPath('downloads'),
    };
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    this?.sender?.focus?.();
    const file = res.canceled ? null : res.filePaths[0] || null;
    if (file) allowedCsv.add(file);
    return file;
  },

  async previewPasswordsCsv(file) {
    const f = csvFile(file);
    const set = await arcPasswords.readCsv(f);
    return { path: f, status: await passwordStore.encryptionStatus(), ...(await passwordSummary(set)) };
  },

  async importPasswordsCsv(file, opts: any = {}) {
    assertLibrary(this);
    return importSet(await arcPasswords.readCsv(csvFile(file)), opts);
  },

  /** The CSV holds every password in plain text: once they're in, the user can bin it from here. */
  async trashPasswordsCsv(file) {
    assertLibrary(this);
    const f = csvFile(file);
    await shell.trashItem(f);
    allowedCsv.delete(f);
  },
};
