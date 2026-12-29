// Internal web API: nomad.passwords — My Library → Passwords (#303, ADR-0056), and their sync
// with the user's other computers (getSync/setSync, ADR-0056 amendment). Available only to
// nomad:// pages; reading a password and every change only to nomad://library. Websites get a
// password only when the user fills one in from the context menu (bg/ui/passwords.ts). No AI turn
// or Job has a way to this.

import { EventEmitter } from 'events';
import { copyForAMinute } from '../../passwords/clipboard';
import * as store from '../../passwords/store';
import * as unlock from '../../passwords/unlock';
import * as passwordSync from '../../lib/sealed-sync';
import * as settingsDb from '../../dbs/settings';
import { hostOf } from '../../../lib/passwords';

function assertLibrary(ctx) {
  const url = ctx?.sender?.getURL?.() || '';
  if (!/^nomad:\/\/library\//.test(url)) throw new Error('Only My Library can do that');
}

async function loginFor(id) {
  const login = (await store.list()).find((l) => l.id === String(id || ''));
  if (!login) throw new Error('That password is gone');
  return login;
}

export default {
  async getStatus() {
    return store.encryptionStatus();
  },

  async list() {
    return (await store.list()).map((l) => ({ ...l, host: hostOf(l.origin) }));
  },

  // My Library's Show: after Touch ID, on a Mac that asks (passwords/unlock.ts).
  async reveal(id) {
    assertLibrary(this);
    const login = await loginFor(id);
    await unlock.ensure('show', hostOf(login.origin));
    return store.reveal(login.id);
  },

  // My Library's Copy, done here: the page may have lost focus to the Touch ID sheet, and then it
  // couldn't write the clipboard itself. The clipboard lets go of it after a minute.
  async copy(id) {
    assertLibrary(this);
    const login = await loginFor(id);
    await unlock.ensure('copy', hostOf(login.origin));
    await copyForAMinute(await store.reveal(login.id));
  },

  // My Library's Edit: { site, username, password } (an empty password keeps the saved one). It
  // shows no password, so it doesn't ask for Touch ID; a moved one asks when it's filled, naming
  // its new site.
  async update(id, edit) {
    assertLibrary(this);
    const e = edit && typeof edit === 'object' ? edit : {};
    const rec = await store.update(String(id || ''), {
      site: String(e.site ?? ''),
      username: String(e.username ?? ''),
      password: typeof e.password === 'string' ? e.password : null,
    });
    return { ...rec, host: hostOf(rec.origin) };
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

  // -> { mac, available, on }: Touch ID before a password is filled, shown or copied.
  async getTouchId() {
    return unlock.status();
  },

  async setTouchId(on) {
    assertLibrary(this);
    await unlock.setOn(!!on);
  },

  // -> { on, state, computers, at }: syncing with the user's other computers (lib/sealed-sync.ts).
  async getSync() {
    return passwordSync.getStatus();
  },

  async setSync(on) {
    assertLibrary(this);
    await passwordSync.setOn(!!on);
    return passwordSync.getStatus();
  },

  watch() {
    const emitter: any = new EventEmitter();
    const changed = () => emitter.emit('changed', {});
    store.events.on('changed', changed);
    passwordSync.events.on('changed', changed);
    emitter.close = () => {
      store.events.removeListener('changed', changed);
      passwordSync.events.removeListener('changed', changed);
    };
    return emitter;
  },
};
