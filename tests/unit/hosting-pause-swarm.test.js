// What pausing hosting does on the wire (app/bg/hyper/drive-keep.ts, autobases.ts and drives.ts
// setHostingPaused / setMirrorsPaused), on a real Hyperswarm over a local hyperdht testnet: a drive
// this computer hosts for someone else is announced twice (drive-keep's server-only join, and the
// open drive's own join). Paused, drive-keep's session is destroyed and the open drive's session is
// refreshed to client only, and then a peer looking the drive up no longer finds this computer.
// Resumed, it does again. A drive the user writes keeps its announce throughout.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createRequire } from 'module';
import path from 'path';

const rq = createRequire(path.join(process.cwd(), 'app', 'package.json'));

let createTestnet, Hyperswarm, DHT, crypto, b4a, testnet, swarm, looker;

beforeAll(async () => {
  createTestnet = rq('hyperdht/testnet');
  Hyperswarm = rq('hyperswarm');
  DHT = rq('hyperdht');
  crypto = rq('hypercore-crypto');
  b4a = rq('b4a');
  testnet = await createTestnet(6, { teardown: () => {} });
  swarm = new Hyperswarm({ bootstrap: testnet.bootstrap });
  looker = new DHT({ bootstrap: testnet.bootstrap, ephemeral: true });
  await looker.fullyBootstrapped();
}, 60000);

afterAll(async () => {
  await swarm?.destroy();
  await looker?.destroy();
  await testnet?.destroy();
});

// Whether a fresh lookup of `topic` finds this computer's swarm.
async function found(topic) {
  const me = b4a.toString(swarm.keyPair.publicKey, 'hex');
  for await (const reply of looker.lookup(topic)) {
    for (const peer of reply.peers) if (b4a.toString(peer.publicKey, 'hex') === me) return true;
  }
  return false;
}

describe('pausing hosting', () => {
  it("stops announcing a drive hosted for others, keeps the user's own, and announces again after", async () => {
    const theirs = crypto.discoveryKey(crypto.randomBytes(32));
    const mine = crypto.discoveryKey(crypto.randomBytes(32));

    // As at start: drive-keep announces every drive server-only; the hosted one is also open.
    const keepTheirs = swarm.join(theirs, { server: true, client: false });
    const openTheirs = swarm.join(theirs); // autobases.ts _joinSwarm: server and client
    swarm.join(mine, { server: true, client: false });
    await swarm.flush();
    expect(await found(theirs)).toBe(true);
    expect(await found(mine)).toBe(true);

    // Only one of the two sessions gone still announces: both must change.
    await keepTheirs.destroy();
    await swarm.flush();
    expect(await found(theirs)).toBe(true);

    await openTheirs.refresh({ client: true, server: false });
    await swarm.flush();
    expect(await found(theirs)).toBe(false);
    expect(await found(mine)).toBe(true);

    // Battery saver off: drive-keep announces it again, and the open drive serves again.
    swarm.join(theirs, { server: true, client: false });
    await openTheirs.refresh({ client: true, server: true });
    await swarm.flush();
    expect(await found(theirs)).toBe(true);
  }, 60000);
});
