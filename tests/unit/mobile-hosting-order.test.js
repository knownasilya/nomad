// The phone's hosting calls for one drive run in order (mobile/backend/lib/drive-manager.mjs
// setHosting): Battery Saver or the daily budget can pause hosting right after it started, and the
// drive must end paused, not as whichever call's swarm join flushed last.

import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';
import path from 'path';
import os from 'os';
import fs from 'fs';
import DriveManager from '../../mobile/backend/lib/drive-manager.mjs';

const rq = createRequire(path.join(process.cwd(), 'mobile', 'package.json'));
const Corestore = rq('corestore');

// A swarm whose announcing joins take a while to flush and whose lookups flush at once, like a
// real DHT announce against a lookup that needs nothing.
function slowAnnounce() {
  const joins = [];
  return {
    joins,
    connections: new Set(),
    on() {},
    join: (_topic, opts) => {
      const server = !!opts?.server;
      joins.push(server ? 'announce' : 'lookup');
      return {
        flushed: () => new Promise((r) => setTimeout(r, server ? 60 : 0)),
        destroy() {},
      };
    },
    flush: async () => {},
    destroy: async () => {},
  };
}

describe('hosting a drive on the phone', () => {
  it('ends as the last call says when a pause follows a start at once', async () => {
    const store = new Corestore(fs.mkdtempSync(path.join(os.tmpdir(), 'mho-')));
    const swarm = slowAnnounce();
    const manager = new DriveManager(store, null, { swarm });
    manager.onHostingBytes = () => {}; // the backend meters hosting (its daily budget)
    try {
      const { key } = await manager.createDrive('hyperdrive');
      const keyBuf = Buffer.from(key, 'hex');
      const on = manager.setHosting('hyperdrive', keyBuf, true);
      const off = manager.setHosting('hyperdrive', keyBuf, false);
      await Promise.all([on, off]);
      expect(manager.hostingState('hyperdrive', key).hosted).toBe(false);
      // Nothing of the start is left running: no mirroring on the drive's appends, no metering.
      const entry = manager.drives.get(manager.cacheKey('hyperdrive', key));
      expect(entry._mirrorHook).toBeFalsy();
      expect(entry._meterOff).toBeFalsy();
      expect(swarm.joins.slice(-2)).toEqual(['announce', 'lookup']);

      await manager.setHosting('hyperdrive', keyBuf, true);
      expect(manager.hostingState('hyperdrive', key).hosted).toBe(true);
    } finally {
      await store.close().catch(() => {});
    }
  });
});
