// Internal web API: nomad.passwords — My Library → Passwords (#303, ADR-0056). Available only to
// nomad:// pages; reading a password and every change only to nomad://library. Websites get a
// password only when the user fills one in from the context menu (bg/ui/passwords.ts). No AI turn
// or Job has a way to this.

import { EventEmitter } from 'events';
import * as store from '../../passwords/store';
import * as settingsDb from '../../dbs/settings';
import { hostOf } from '../../../lib/passwords';

function assertLibrary(ctx) {
  const url = ctx?.sender?.getURL?.() || '';
  if (!/^nomad:\/\/library\//.test(url)) throw new Error('Only My Library can do that');
}

export default {
  async getStatus() {
    return store.encryptionStatus();
  },

  async list() {
    return (await store.list()).map((l) => ({ ...l, host: hostOf(l.origin) }));
  },

  async reveal(id) {
    assertLibrary(this);
    return store.reveal(String(id || ''));
  },

  async remove(id) {
    assertLibrary(this);
    await store.remove(String(id || ''));
  },

  async neverList() {
    return store.neverList();
  },

  async setNever(origin, on) {
    assertLibrary(this);
    await store.setNever(String(origin || ''), !!on);
  },

  async getOfferSave() {
    const v = await settingsDb.get('passwords_offer_save').catch(() => 1);
    return v === undefined || v === null || !!Number(v);
  },

  async setOfferSave(on) {
    assertLibrary(this);
    await settingsDb.set('passwords_offer_save', on ? 1 : 0);
  },

  watch() {
    const emitter: any = new EventEmitter();
    const changed = () => emitter.emit('changed', {});
    store.events.on('changed', changed);
    emitter.close = () => store.events.removeListener('changed', changed);
    return emitter;
  },
};
