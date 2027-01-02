// Adds a TV from the short code on its screen (ADR-0065): meets it on the DHT, hands it an ordinary
// invite, and approves the one Device that showed the code. The rules are shared/tv-link.mjs; the TV's
// side is the phone app's backend (mobile/backend/lib/tv-link.mjs).

import Protomux from 'protomux';
import c from 'compact-encoding';
import b4a from 'b4a';
import sodium from 'sodium-universal';
import * as logLib from '../logger';
import * as daemon from './daemon';
import * as pairing from './device-pairing';
import { addTv as link } from '../../../shared/tv-link.mjs';

const logger = logLib.get().child({ category: 'hyper', subcategory: 'tv-link' });

let busy = false;

/** `invite()` makes an invite code. -> { name } once the TV is one of the user's Devices. */
export async function addTv(typed: unknown, invite: () => Promise<string>): Promise<{ name: string }> {
  if (busy) throw new Error('Already looking for a TV');
  const swarm = daemon.getSwarm();
  if (!swarm) throw new Error('Nomad isn’t connected yet. Try again in a moment.');
  busy = true;
  try {
    const added = await link(typed, {
      swarm,
      lib: { Protomux, c, b4a, sodium },
      invite,
      expect: pairing.expectDevice,
      forget: pairing.forgetExpected,
    });
    logger.info('Added a TV');
    return added;
  } finally {
    busy = false;
  }
}
