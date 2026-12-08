// One Nomad object open on this Device: shared/objects-runtime.mjs, which the phone runs too
// (mobile/backend/lib/objects.mjs). bg/objects/index.ts gives it the drive, keys and network.

import { createObject as createSharedObject } from '../../../shared/objects-runtime.mjs';
import type { Sandbox } from './sandbox';

export interface ObjectIO {
  readCode(): Promise<string | null>; // the code's text, or null when there is none
  listMessages(): Promise<Array<{ path: string; text: string }>>; // every message file
  put(path: string, text: string): Promise<void>; // write one of this Device's messages
  writerKey(): string | null; // this Device's writer key (hex) while it writes the drive, else null
  sign(text: string): string; // signature (hex) by this Device's writer key
  verify(msg: any): Promise<boolean>; // a real signature by a key that writes or wrote the drive
  onUpdate(fn: () => void): () => void; // the drive changed (here or replicated in)
}

export interface ObjectDeps {
  name: string;
  io: ObjectIO;
  createSandbox: (source: string, filename: string) => Promise<Sandbox>;
  isHost?: () => boolean; // this Device is the object's host now (bg/objects/channel.ts)
  onChange?: () => void;
  now?: () => number;
  randomId?: () => string; // 32 hex characters
}

export interface ObjectInfo {
  name: string;
  ready: boolean;
  error: string | null; // why the code didn't load
  writable: boolean;
  host: boolean;
  messages: number;
  applied: number;
  alarms: Array<{ key: string; at: number; action: string }>;
  rejected: Array<{ id: string; error: string }>;
}

export const createObject = (deps: ObjectDeps) => createSharedObject(deps);

export type NomadObject = ReturnType<typeof createSharedObject>;
