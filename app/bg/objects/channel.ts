// The network side of one Nomad object: shared/objects-channel.mjs (the phone runs the same file,
// mobile/backend/lib/objects.mjs), given desktop's Protomux, hashing and Writer proofs.

import Protomux from 'protomux';
import c from 'compact-encoding';
import b4a from 'b4a';
import { createHash, randomBytes } from 'crypto';
import { createObjectChannel as createSharedChannel, channelIdText } from '../../../shared/objects-channel.mjs';
import { makeWriterProof, decodeWriterProof, verifyWriterProof } from '../hyper/writer-proof';

export function channelId(driveKeyHex: string, name: string) {
  return createHash('sha256').update(channelIdText(driveKeyHex, name)).digest();
}

export interface ChannelDeps {
  driveKey: string;
  name: string;
  swarm: any; // connections + 'connection' events
  store: any;
  base: () => any; // the drive's Autobase
  myWriterKey: () => string | null;
  onCall: (action: string, args: any) => Promise<any>; // a visitor's call, appended by this Writer
  onPeersChanged: () => void;
  now?: () => number;
}

const lib = {
  Protomux,
  c,
  b4a,
  sha256: (buf: Uint8Array) => createHash('sha256').update(buf).digest(),
  randomHex: (bytes: number) => randomBytes(bytes).toString('hex'),
  proofs: { makeWriterProof, decodeWriterProof, verifyWriterProof },
};

export function createObjectChannel(deps: ChannelDeps) {
  return createSharedChannel({ ...deps, lib });
}
