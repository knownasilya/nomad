//
// Internal web API: nomad.machines, the experimental Linux machine (bg/machines, ADR-0050).
// nomad:// pages only. Settings turns it on and manages its files; only the drive terminal runs
// commands, in the drive it is in, with that page's own access to the drive.

import { EventEmitter } from 'events';
import emitStream from 'emit-stream';
import * as machines from '../../machines';
import { driveMount, plainText } from '../../machines/rules';
import fsAPI from './fs';
import { createChatStream } from './ai';

function from(ctx: any, re: RegExp, what: string) {
  const url = ctx?.sender?.getURL?.() || '';
  if (!re.test(url)) throw new Error(what);
}

const SETTINGS = /^nomad:\/\/settings(\/|$)/;
const TERMINAL = /^nomad:\/\/webterm(\/|$)/;

export default {
  async status() {
    return machines.status();
  },

  // What the running machine uses: processors, memory and disk over the last 3 minutes
  // (bg/machines/usage.ts). Settings only.
  async usage() {
    from(this, SETTINGS, 'Only Settings can see what the Linux machine uses');
    return machines.usage();
  },

  async setup() {
    from(this, SETTINGS, 'Only Settings can set up the Linux machine');
    await machines.setup();
  },

  async stop() {
    from(this, SETTINGS, 'Only Settings can stop the Linux machine');
    await machines.stop();
  },

  // The containers `docker` started in the machine (ADR-0050 amendment 6) run beside it, in
  // processes of their own: this stops them all.
  async stopContainers() {
    from(this, SETTINGS, 'Only Settings can stop the Linux machine’s containers');
    return machines.stopContainers();
  },

  async reset() {
    from(this, SETTINGS, 'Only Settings can reset the Linux machine');
    await machines.reset();
  },

  // The machine's size (bg/machines/resources.ts): { memoryMiB?, cpus?, diskGiB? }. The disk only grows.
  async resize(next: any) {
    from(this, SETTINGS, 'Only Settings can change the Linux machine’s size');
    const n = next && typeof next === 'object' ? next : {};
    await machines.resize({ memoryMiB: n.memoryMiB, cpus: n.cpus, diskGiB: n.diskGiB });
    return machines.status();
  },

  async removeFiles() {
    from(this, SETTINGS, 'Only Settings can delete the Linux machine’s files');
    await machines.removeFiles();
  },

  run(command: string, opts: any = {}) {
    const ctx = { sender: this.sender };
    return createChatStream(async (emitter: EventEmitter, signal: AbortSignal) => {
      from(ctx, TERMINAL, 'Only the drive terminal can run Linux commands');
      const cwd = typeof opts?.cwd === 'string' ? opts.cwd.slice(0, 4000) : '';
      const place = driveMount(cwd);
      if ('error' in place) throw new Error(place.error);
      const info = await fsAPI.getInfo.call(ctx, `hyper://${place.key}/`).catch(() => null);
      const api: any = {};
      for (const name of [
        'stat',
        'readdir',
        'readFile',
        'writeFile',
        'unlink',
        'rmdir',
        'rename',
      ]) {
        api[name] = (...args: any[]) => (fsAPI as any)[name].call(ctx, ...args);
      }
      const decoders = {
        stdout: new TextDecoder(),
        stderr: new TextDecoder(),
      };
      const result = await machines.run({
        command,
        cwd,
        api,
        writable: !!(info && info.writable),
        signal,
        onData(stream, data) {
          const text = plainText(decoders[stream].decode(data, { stream: true }));
          if (text) emitter.emit('out', { stream, text });
        },
      });
      emitter.emit('done', { ...result, readOnly: !(info && info.writable) });
    });
  },

  // A plain EventEmitter sends nothing over RPC: emit-stream turns its events into the stream's data.
  watch() {
    const emitter = new EventEmitter();
    const changed = () => emitter.emit('changed', {});
    // A new read of what it uses, for Settings (usage()).
    const usage = () => emitter.emit('usage', {});
    machines.events.on('changed', changed);
    machines.events.on('usage', usage);
    const sender = this?.sender;
    const stop = () => {
      machines.events.removeListener('changed', changed);
      machines.events.removeListener('usage', usage);
      if (sender) sender.removeListener('destroyed', stop);
    };
    if (sender) sender.once('destroyed', stop);
    const stream = emitStream(emitter);
    stream.on('close', stop);
    return stream;
  },
};
