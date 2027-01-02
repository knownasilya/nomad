// Internal web API: nomad.tv, for TV mode (nomad://tv, ADR-0063). nomad:// pages only.
// What it shows is the page's Space: its Assets, the drives in its library, and where the user left
// each film, song and book (their own Vault records, shared/media.mjs).

import * as vault from '../../hyper/vault';
import * as driveKeep from '../../hyper/drive-keep';
import * as spacesDb from '../../dbs/spaces';
import * as filesystem from '../../filesystem/index';
import * as assets from './assets';
import drivesAPI from './drives';
import * as driveTemplates from '../../hyper/drive-templates';
import fsAPI from './fs';
import { completeText } from './ai';
import { localRuntimeReachable } from '../../hyper/ai-bridge';
import { DRIVE_TEMPLATES, isGameTemplate } from '../../../lib/drive-templates';
import * as guestPads from '../../ui/guest-pads';
import emitStream from 'emit-stream';
import { EventEmitter } from 'events';
import { picksMessages, readPicks } from '../../../../shared/tv-picks.mjs';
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
    const apps = await Promise.all(
      drives
        .filter((d) => !NOT_APPS.test(d.info?.type || ''))
        .map(async (d) => {
          const note = await driveKeep.noteFor(d.key);
          return {
            key: d.key,
            url: d.url,
            title: d.info?.title || 'Untitled',
            description: d.info?.description || '',
            app: note?.app || null,
            type: note?.type || '',
          };
        }),
    );
    const have = new Set(apps.map((d) => d.type));
    return {
      spaceName: list.spaceName,
      color: space?.color || '',
      assets: list.assets,
      canAdd: !!list.canAdd,
      progress,
      // Games to add: the built-in ones this Space's library has no drive of yet.
      games: DRIVE_TEMPLATES.filter((t) => isGameTemplate(t) && !have.has(t.type)).map((t) => ({
        id: t.id,
        title: t.title,
        description: t.description,
        app: media.driveApp(t.manifest),
      })),
      apps,
    };
  },

  // A drive of the user's own with one of the built-in games, in this Space's library.
  async addGame(id: unknown) {
    const t = DRIVE_TEMPLATES.find((x) => x.id === id && isGameTemplate(x));
    if (!t) throw new Error('No such game');
    return fsAPI.createDrive.call(this, { title: t.title, template: t.id, prompt: false });
  },

  // A game's picture before there is a drive to read it from.
  async gameCover(id: unknown) {
    const t = DRIVE_TEMPLATES.find((x) => x.id === id && isGameTemplate(x));
    return t ? driveTemplates.templateText(t, '/cover.svg') : null;
  },

  // Whether this computer has an AI to ask.
  async canAsk() {
    return localRuntimeReachable().catch(() => false);
  },

  // The user's own AI picks from `things` for what they said. -> { picks: [places], why }, or null
  // with no AI here. This computer's AI only, as for topics and names.
  async ask(words: unknown, things: any[], when: unknown) {
    if (!Array.isArray(things) || !things.length) return { picks: [], why: '' };
    const text = await completeText(picksMessages(words, things, String(when || '')), { maxTokens: 300, timeoutMs: 45e3 });
    if (text === null) return null;
    const got = readPicks(text, things.length);
    if (!got) throw new Error('Your AI didn’t give an answer TV mode can use');
    return got;
  },

  // Guests' phones as controllers (ADR-0066). -> { on, url, players: [{ id, name, color, here }] }
  async players() {
    return guestPads.state();
  },

  async invitePlayers() {
    return guestPads.start();
  },

  async stopPlayers() {
    guestPads.stop();
  },

  watchPlayers() {
    const out = new EventEmitter();
    const changed = () => out.emit('changed', {});
    guestPads.events.on('changed', changed);
    const stream = emitStream(out);
    stream.on('close', () => guestPads.events.removeListener('changed', changed));
    return stream;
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
