// Internal web API: nomad.aiSites — the AI page's Sites (nomad://ai/sites, ADR-0037 amendment): the
// sites the user let their AI send to for 3 months from the `aiSendData` prompt. Available only to
// nomad:// pages (internalOnly in web-apis/bg.ts), and its changes only to nomad://ai, so no other
// page can allow a site for the user. There is no add: a grant starts only at the prompt.

import { EventEmitter } from 'events';
import * as sendGrants from '../../ai/send-grants';
import { SEND_GRANT_DAYS, grantPlace } from '../../ai/egress.mjs';
import * as drives from '../../hyper/drives';
import * as historyDb from '../../dbs/history';
import * as driveAi from '../../ai/drive-ai';
import { runtimeChoices } from './ai';

function assertAiPage(ctx) {
  const url = ctx?.sender?.getURL?.() || '';
  if (!/^nomad:\/\/ai\//.test(url)) throw new Error('Only the AI page can change these sites');
}

async function existing(host) {
  const h = String(host || '');
  const found = (await sendGrants.list()).find((g) => g.host === h);
  if (!found) throw new Error(`${h || 'That site'} isn't allowed now`);
  return found;
}

async function withPlace(g) {
  const place = grantPlace(g.host);
  let title = '';
  try {
    if (place.kind === 'drive') {
      const info: any = await drives.getDriveInfo(g.host, { onlyCache: true });
      title = String(info?.title || '');
    } else {
      for (const url of [place.url, place.url.replace(/^https:/, 'http:'), place.url.replace('://', '://www.')]) {
        title = await historyDb.getTitle(0, url);
        if (title) break;
      }
    }
  } catch {}
  return { ...g, ...place, title: title.slice(0, 200) };
}

export default {
  // Each grant with where it is (#296): its URL, and a name to show: a drive's title, or the
  // title the site's home page had when last visited ('' when none is known).
  async list() {
    const grants = await sendGrants.list();
    return { grants: await Promise.all(grants.map(withPlace)), days: SEND_GRANT_DAYS };
  },

  // Only a site the user allowed can be extended, so this never adds one.
  async extend(host) {
    assertAiPage(this);
    const found = await existing(host);
    return sendGrants.grant(found.host);
  },

  async remove(host) {
    assertAiPage(this);
    await sendGrants.remove(String(host || ''));
  },

  async driveAi(url) {
    return driveAi.getPick(String(url || ''));
  },

  async setDriveAi(url, pick) {
    const from = this?.sender?.getURL?.() || '';
    if (!/^nomad:\/\/(site-info|ai)\//.test(from)) throw new Error('Only site info and the AI page can change this');
    return driveAi.setPick(String(url || ''), pick || null);
  },

  async runtimes() {
    return runtimeChoices();
  },

  watch() {
    const emitter: any = new EventEmitter();
    const changed = () => emitter.emit('changed', {});
    sendGrants.events.on('changed', changed);
    emitter.close = () => sendGrants.events.removeListener('changed', changed);
    return emitter;
  },
};
