// Hosting pauses while the computer is in battery saver mode (macOS Low Power Mode, Windows Energy
// Saver, Linux's power-saver profile; app/bg/lib/battery-saver.ts) and resumes when it ends.
//
// Hosting here means serving drives this computer keeps for other people: "Host this site" on a
// drive it can't write. While paused, a hosted Hyperdrive stops mirroring (downloading the whole
// drive) and announcing (hyper/drives.ts), an Autobase drive it can't write isn't announced (hyper/
// drive-keep.ts) and, when open, stays joined as a client only (hyper/autobases.ts). Peers already
// connected keep what they have. The user's own drives stay online, so their other Devices and the
// people they share with still sync; a drive opened in a tab still loads.
//
// The phone does the same with its own hosted drives (mobile/backend/backend.mjs).

import * as logLib from '../logger';
import * as batterySaver from '../lib/battery-saver';
import * as drives from './drives';
import * as driveKeep from './drive-keep';
import * as autobases from './autobases';

const logger = logLib
  .get()
  .child({ category: 'hyper', subcategory: 'hosting-pause' });

let paused = false;
let applying: Promise<void> = Promise.resolve();

/** Start watching battery saver. Call once the hyper stack and drive-keep are set up. */
export function setup() {
  const watch = batterySaver.start();
  watch.events.on('change', (on: boolean) => apply(on));
  if (watch.isOn()) apply(true);
}

function apply(on: boolean) {
  // One change at a time, in order: a quick off-on-off ends where the last one says.
  applying = applying.then(async () => {
    if (on === paused) return;
    paused = on;
    logger.info(
      on
        ? 'Battery saver is on: pausing hosting'
        : 'Battery saver is off: hosting again',
    );
    await Promise.allSettled([
      drives.setMirrorsPaused(on),
      driveKeep.setHostingPaused(on),
      autobases.setHostingPaused(on),
    ]);
  });
}

/** Why hosting is paused now, or null while it runs. */
export function pausedFor(): 'battery-saver' | null {
  return paused ? 'battery-saver' : null;
}
