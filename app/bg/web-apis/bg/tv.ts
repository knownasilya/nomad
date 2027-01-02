// Internal web API: nomad.tv, for TV mode (nomad://tv, ADR-0063). nomad:// pages only.
// What it shows is the page's Space: its Assets, the drives in its library, and where the user left
// each film, song and book (their own Vault records, shared/media.mjs).

import * as vault from '../../hyper/vault';
import * as driveKeep from '../../hyper/drive-keep';
import * as spacesDb from '../../dbs/spaces';
import * as filesystem from '../../filesystem/index';
import * as assets from './assets';
import drivesAPI from './drives';
import * as media from '../../../../shared/media.mjs';

// Drives that are records about something, not an app to open on a TV.
const NOT_APPS = /^walled\.garden\/(person|calendar)$/;

export default {
  async home() {
    const ctx = this as any;
    const [list, records, drives] = await Promise.all([
      assets.listAssets(ctx),
      vault.listAppRecords(media.PROGRESS_PREFIX).catch(() => []),
      drivesAPI.list.call(ctx, { includeSystem: false }).catch(() => []),
    ]);
    const spaceId = filesystem.getSpaceIdForWebContents(ctx.sender?.id) || 1;
    const space = await spacesDb.get(spaceId).catch(() => null);
    const mine = new Set(list.assets.map((a) => a.id));
    const progress: Record<string, any> = {};
    for (const p of records)
      if (media.isProgress(p) && (mine.has(p.id) || p.kind === 'read'))
        progress[p.id] = p;
    return {
      spaceName: list.spaceName,
      color: space?.color || '',
      assets: list.assets,
      progress,
      apps: await Promise.all(
        drives
          .filter((d) => !NOT_APPS.test(d.info?.type || ''))
          .map(async (d) => ({
            key: d.key,
            url: d.url,
            title: d.info?.title || 'Untitled',
            description: d.info?.description || '',
            app: (await driveKeep.noteFor(d.key))?.app || null,
          })),
      ),
    };
  },

  async progress(id: unknown) {
    const p = await vault.readAppRecord(media.progressPath(String(id))).catch(() => null);
    return media.isProgress(p) ? p : null;
  },

  async saveProgress(p: any) {
    const rec = media.makeProgress(p || {});
    await vault.putAppRecord(media.progressPath(rec.id), rec);
    return rec;
  },

  async forgetProgress(id: unknown) {
    await vault.delAppRecord(media.progressPath(String(id)));
  },
};
