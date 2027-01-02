// Guests' phones as game controllers (ADR-0066): the server and its rules are shared/guest-pads.mjs, and
// what they press goes to a game through phone-remote.ts, as one more phone. TV mode starts and stops
// it (bg/web-apis/bg/tv.ts); it also stops by itself and when Nomad quits.

import { EventEmitter } from 'events';
import net from 'net';
import os from 'os';
import { randomBytes } from 'crypto';
import b4a from 'b4a';
import * as logLib from '../logger';
import * as phoneRemote from './phone-remote';
import { createGuestPads } from '../../../shared/guest-pads.mjs';
import { GUEST_PAGE } from '../../../shared/guest-page.mjs';

const logger = logLib.get().child({ category: 'browser', subcategory: 'guest-pads' });

export const events = new EventEmitter(); // 'changed'

const pads = createGuestPads({
  net,
  b4a,
  page: GUEST_PAGE,
  interfaces: () => os.networkInterfaces(),
  random: (n: number) => randomBytes(n).toString('hex'),
  screen: () => os.hostname().replace(/\.local$/, ''),
  emit(e: any) {
    if (e.kind === 'pad') phoneRemote.guestPad(e.id, e.name, e.pad);
    else if (e.kind === 'gone') phoneRemote.guestGone(e.id);
    else events.emit('changed');
  },
});

phoneRemote.setGuests({ rumble: pads.rumble, game: pads.setGame });

export const state = () => pads.state();

export async function start() {
  const s = await pads.start();
  logger.info('Guests can join with their phones');
  return s;
}

export function stop() {
  pads.stop();
}
