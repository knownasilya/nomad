import hyper from '../../hyper/index';
import * as drives from '../../hyper/drives';
import * as archivesDb from '../../dbs/archives';
import {
  listDrives,
  listDrivesForSpace,
  configDrive,
  configDriveForSpace,
  removeDrive,
  removeDriveForSpace,
  getDriveIdent,
} from '../../filesystem/index';
import { findTab } from '../../ui/tabs/manager';
import * as filesystem from '../../filesystem/index';
import * as trash from '../../filesystem/trash';
import * as driveEditors from '../../hyper/drive-editors';
import * as driveHistory from '../../hyper/drive-history';
import * as driveSearch from '../../hyper/drive-search';
import * as drafts from '../../hyper/drafts';
import * as personas from '../../ui/personas';
import * as tabManager from '../../ui/tabs/manager';
import { findWebContentsParentWindow } from '../../lib/electron';
import autobaseAPI from './autobase';

// The profile of the Persona of the Space the sender's window shows (site-info isn't a tab), so the
// people who can edit a drive see who is asking.
function senderProfileUrl(sender) {
  let id = getSenderSpaceId(sender);
  if (!id && sender) {
    const win = findWebContentsParentWindow(sender);
    if (win) id = tabManager.getWindowActiveSpaceId(win);
  }
  return personas.personaForSpaceId(Number(id) || 1)?.profileUrl || null;
}

// The Space a drive call is about: the caller's tab's Space, or — for the shell window, which isn't
// a tab (its sidebar's Drives view) — the Space its window shows.
function getSenderSpaceId(sender) {
  let id = findTab(sender)?.spaceId ?? filesystem.getSpaceIdForWebContents(sender?.id);
  if (!id && sender) {
    const win = findWebContentsParentWindow(sender);
    if (win) id = tabManager.getWindowActiveSpaceId(win);
  }
  return id;
}

// exported api
// =

export default {
  async get(key) {
    key = await drives.fromURLToKey(key, true);
    const spaceId = getSenderSpaceId(this.sender);
    const drivesList = await listDrivesForSpace(spaceId);
    var drive = drivesList.find((d) => d.key === key);
    var info = await drives.getDriveInfo(key, { onlyCache: true }).catch((e) => ({}));
    var url = `hyper://${key}/`;
    var ident = getDriveIdent(url);
    return {
      key,
      url,
      info,
      saved: !!drive,
      forkOf: drive ? drive.forkOf : undefined,
      ident,
    };
  },

  // Who can edit the drive, the requests waiting and its open invite links (site-info's Editors tab).
  async editors(url) {
    return driveEditors.editors(await drives.fromURLToKey(url, true));
  },

  async cancelInvite(url, id) {
    return driveEditors.cancelInvite(await drives.fromURLToKey(url, true), id);
  },

  // Accept an invite link (`hyper://<key>/?invite=<token>`) as the window's Persona.
  async acceptInvite(inviteUrl) {
    return autobaseAPI.claimInvite.call(this, inviteUrl, { profileUrl: senderProfileUrl(this.sender) });
  },

  // Ask the people who can edit a collaborative drive to let this device edit it too.
  async askToEdit(url) {
    return autobaseAPI.requestAccess.call(this, url, { profileUrl: senderProfileUrl(this.sender) });
  },

  // Version history (nomad://versions, app/bg/hyper/drive-history.js).
  async history(url, opts = {}) {
    return driveHistory.history(await drives.fromURLToKey(url, true), opts);
  },

  async fileAt(url, path, version) {
    return driveHistory.fileAt(await drives.fromURLToKey(url, true), String(path), Number(version));
  },

  async restoreFile(url, path, version) {
    return driveHistory.restoreFile(await drives.fromURLToKey(url, true), String(path), Number(version));
  },

  async restorePreview(url, version) {
    return driveHistory.restorePreview(await drives.fromURLToKey(url, true), Number(version));
  },

  async restoreDrive(url, version) {
    return driveHistory.restoreDrive(await drives.fromURLToKey(url, true), Number(version));
  },

  // The paths of a drive that skip its Draft (#292): the editor's files panel sets them.
  async draftLivePaths(url) {
    return drafts.getLivePaths(await drives.fromURLToKey(url, true));
  },

  async setDraftLivePaths(url, paths) {
    return drafts.setLivePaths(await drives.fromURLToKey(url, true), Array.isArray(paths) ? paths : []);
  },

  // Search the files of the drives in this page's Space (nomad://search, app/bg/hyper/drive-search.js).
  // `drive` keeps it to one drive (the terminal's `search`).
  async searchFiles(query, opts: any = {}) {
    const driveKeys = opts.drive ? [await drives.fromURLToKey(String(opts.drive), true)] : null;
    return driveSearch.search(String(query || ''), {
      spaceId: getSenderSpaceId(this.sender) || 1,
      driveKeys,
      limit: Math.min(Math.max(Number(opts.limit) || 30, 1), 100),
    });
  },

  async list(opts) {
    const spaceId = getSenderSpaceId(this.sender);
    return assembleRecords(await listDrivesForSpace(spaceId, opts));
  },

  async getForks(key) {
    key = await drives.fromURLToKey(key, true);
    const spaceId = getSenderSpaceId(this.sender);
    var drivesList = await listDrivesForSpace(spaceId);
    var rootDrive = drivesList.find((drive) => drive.key === key);
    if (!rootDrive) return assembleRecords([{ key }]);

    // find root of the tree
    var seenKeys = new Set(); // used to break cycles
    while (
      rootDrive &&
      rootDrive.forkOf &&
      rootDrive.forkOf.key &&
      !seenKeys.has(rootDrive.forkOf.key)
    ) {
      seenKeys.add(rootDrive.key);
      rootDrive = drivesList.find((drive2) => drive2.key === rootDrive.forkOf.key);
    }
    if (!rootDrive) return [];

    // build the tree
    var forks = [];
    function addForksOf(drive) {
      if (forks.includes(drive)) return; // cycle
      forks.push(drive);
      for (let drive2 of drivesList) {
        if (drive2.forkOf && drive2.forkOf.key === drive.key) {
          addForksOf(drive2);
        }
      }
    }
    addForksOf(rootDrive);

    return assembleRecords(forks);
  },

  async configure(key, opts) {
    const spaceId = getSenderSpaceId(this.sender);
    return configDriveForSpace(key, opts, spaceId);
  },

  async remove(key) {
    const spaceId = getSenderSpaceId(this.sender);
    return removeDriveForSpace(key, spaceId);
  },

  async collectTrash() {
    return trash.collect({ olderThan: 0 });
  },

  async delete(url) {
    // TODO
    // var drive = await drives.getOrLoadDrive(url)
    // assertDriveDeletable(drive.key)
    // await datLibrary.configureDrive(drive, {isSaved: false})
    // await drives.unloadDrive(drive.key)
    // var bytes = await archivesDb.deleteArchive(drive.key)
    // return {bytes}
  },

  async touch(key, timeVar, value) {
    return archivesDb.touch(key, timeVar, value);
  },

  async clearFileCache(url) {
    return drives.clearFileCache(await drives.fromURLToKey(url, true));
  },

  clearDnsCache() {
    (hyper.dns as any).flushCache();
  },

  createEventStream() {
    return drives.createEventStream();
  },

  getDebugLog(key) {
    return drives.getDebugLog(key);
  },

  createDebugStream() {
    // TODO: debug streams removed in v11 stack
    const { EventEmitter } = require('events');
    return new EventEmitter();
  },
};

// internal methods
// =

async function assembleRecords(drivesList) {
  var records = [];
  for (let drive of drivesList) {
    let url = `hyper://${drive.key}/`;
    let ident = getDriveIdent(url);
    records.push({
      key: drive.key,
      url,
      tags: drive.tags || [],
      info: await drives.getDriveInfo(drive.key, { onlyCache: true }),
      saved: true,
      forkOf: drive ? drive.forkOf : undefined,
      ident,
    });
  }
  return records;
}
