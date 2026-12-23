// One Personal Space across the user's computers (rules: app/lib/personal-merge.ts).
//
// A desktop that paired into a Vault kept the Personal Space it made for itself, and the Vault's
// Personal came in beside it as a second "Personal". This merges the computer's own into the
// Vault's, once, as soon as this computer can edit the Vault's:
//   1. the Space-keyed Vault records (Space-only Notes, Assets, Names, Reader, home page, Sessions)
//      are carried to the Vault's Personal (vault.mergeSpaceRecords), and the own one's Space record,
//      if any, becomes a `movedTo` pointer so the user's other Devices drop their copy;
//   2. the Root Drives merge: drive list, pins, bookmarks and every other file the Vault's lacks
//      (filesystem.adoptPersonalRoot), and the Vault's becomes Space 1 (hyper://private/);
//   3. the local copy of the Vault's Personal hands its tabs to Space 1 and goes (tabs.foldSpace);
//   4. Nomad asks to restart, since the root drive is loaded at start. The start after it carries
//      anything written under the old key in between (finishAfterRestart). Nothing is deleted: the
//      old Root Drive and its records stay where they were.

import { app, dialog, BrowserWindow } from 'electron';
import * as logLib from '../logger';
import * as autobases from './autobases';
import * as vault from './vault';
import * as driveWriters from './drive-writers';
import * as filesystem from '../filesystem/index';
import * as spacesDb from '../dbs/spaces';
import * as settingsDb from '../dbs/settings';
import * as tabs from '../ui/tabs/manager';
import { MERGED_FROM_SETTING, isKey, personalMergePlan } from '../../lib/personal-merge';

const logger = logLib.get().child({ category: 'hyper', subcategory: 'personal-merge' });

const RETRY_MS = 60_000;

let running: Promise<boolean> | null = null;
let merged = false; // this run merged; the restart finishes it
const asked = new Set<string>(); // drives this run asked to edit
let timer: NodeJS.Timeout | null = null;

/** Merge this computer's own Personal into the Vault's if they differ. True once merged. */
export function check(): Promise<boolean> {
  if (!running) running = _check().finally(() => (running = null));
  return running;
}

async function _check(): Promise<boolean> {
  if (merged) return true;
  await finishAfterRestart();
  const sess = await vault.getVault();
  if (!sess?.writable) return false;
  const own = filesystem.getSpaceRootDrive(1)?.keyStr || null;
  const plan = personalMergePlan(await vault.listSpaces(), own, await spacesDb.list());
  if (!plan) return false;

  // The Vault's Personal must be editable here and have its files, or the merge would copy into
  // nothing. Ask for it (another of the user's computers grants it, bg/hyper/drive-writers.ts) and
  // try again when the Vault changes.
  const target = await autobases.getOrLoadCollaborativeDrive(plan.into).catch(() => null);
  if (!target?.writable || autobases.viewEmpty(target)) {
    if (target && !target.writable && !asked.has(plan.into)) {
      asked.add(plan.into);
      await driveWriters.request(plan.into).catch(() => {});
    }
    logger.info('Waiting to merge this computer’s Personal Space into the Vault’s', {
      from: plan.from,
      into: plan.into,
      writable: !!target?.writable,
    });
    return false;
  }

  logger.info('Merging this computer’s Personal Space into the Vault’s', { from: plan.from, into: plan.into });
  await settingsDb.set(MERGED_FROM_SETTING, plan.from);
  await vault.mergeSpaceRecords(plan.from, plan.into);
  await filesystem.adoptPersonalRoot(plan.into, { name: plan.name, color: plan.color, icon: plan.icon });
  for (const id of plan.copies) await tabs.foldSpace(id, 1).catch((e) => logger.warn('Could not fold a Space', { id, error: String(e) }));
  merged = true;
  stop();
  askToRestart();
  return true;
}

// The start after a merge: carry whatever reached the old Personal between the merge and the
// restart (a Note saved in that minute, a new bookmark), then forget it.
async function finishAfterRestart() {
  const from = await settingsDb.get(MERGED_FROM_SETTING).catch(() => null);
  if (!isKey(from)) return;
  const own = filesystem.getSpaceRootDrive(1)?.keyStr || null;
  if (!own || own === from) return; // the restart hasn't happened yet
  const sess = await vault.getVault();
  if (!sess?.writable) return;
  await vault.mergeSpaceRecords(from, own);
  await filesystem.mergeIntoPersonal(from);
  await settingsDb.set(MERGED_FROM_SETTING, '');
  logger.info('Finished merging the old Personal Space', { from, into: own });
}

function askToRestart() {
  const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0];
  const opts = {
    type: 'info' as const,
    buttons: ['Restart Now', 'Later'],
    defaultId: 0,
    cancelId: 1,
    message: 'Your Personal Spaces are now one',
    detail:
      'This computer’s Personal Space and the one your other devices use had different notes, files and bookmarks. They’re merged now, and every device shows the same Personal. Restart Nomad to finish.',
  };
  const shown = win ? dialog.showMessageBox(win, opts) : dialog.showMessageBox(opts);
  shown
    .then(({ response }) => {
      if (response === 0) {
        app.relaunch();
        app.quit();
      }
    })
    .catch(() => {});
}

function stop() {
  if (timer) clearInterval(timer);
  timer = null;
  vault.events.removeListener('spaces-synced', kick);
  vault.events.removeListener('changed', kick);
}

const kick = () => {
  check().catch((e) => logger.warn('Could not merge the Personal Spaces', { error: String(e) }));
};

/** Start watching: at start, when the Vault's Spaces change, and every minute until merged. */
export function watch() {
  if (timer) return;
  kick();
  vault.events.on('spaces-synced', kick);
  vault.events.on('changed', kick);
  timer = setInterval(kick, RETRY_MS);
  timer.unref?.();
}
