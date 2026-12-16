//
// Internal web API: nomad.machines, the experimental Linux machines (bg/machines, ADR-0050).
// nomad:// pages only. Settings turns them on, makes, names and sizes them and manages their files;
// only the drive terminal runs commands, in the drive it is in, with that page's own access to the
// drive. Calls that act on one machine take its id (amendment 7); none is the first, `main`.

import { EventEmitter } from 'events';
import emitStream from 'emit-stream';
import * as machines from '../../machines';
import { driveMount, plainText } from '../../machines/rules';
import fsAPI from './fs';
import * as tabManager from '../../ui/tabs/manager';
import { findWebContentsParentWindow } from '../../lib/electron';

/**
 * The Space a page is in (its tab's, or the shell window's active one), whose pick of Linux machine
 * applies when a run names none (ADR-0050 amendment 7). Undefined when it isn't known.
 */
export function senderSpaceId(sender: any): number | undefined {
  try {
    if (!sender || sender.isDestroyed?.()) return undefined;
    const tab = tabManager.findTab(sender);
    if (tab) return tab.spaceId;
    const win = findWebContentsParentWindow(sender);
    if (!win || win.webContents.getURL() !== 'nomad://shell-window/') return undefined;
    return tabManager.getWindowActiveSpaceId(win);
  } catch {
    return undefined;
  }
}
import { createChatStream } from './ai';

function from(ctx: any, re: RegExp, what: string) {
  const url = ctx?.sender?.getURL?.() || '';
  if (!re.test(url)) throw new Error(what);
}

const SETTINGS = /^nomad:\/\/settings(\/|$)/;
const TERMINAL = /^nomad:\/\/webterm(\/|$)/;

const idOf = (id: unknown) => (typeof id === 'string' && id ? id.slice(0, 32) : machines.MAIN_ID);

export default {
  // With the asking page's Space's pick of machine (spaceDefaultId).
  async status() {
    const sender = (this as any)?.sender;
    return machines.status({ spaceId: sender ? senderSpaceId(sender) : null });
  },

  // What the running machine uses: processors, memory and disk over the last 3 minutes
  // (bg/machines/usage.ts). Settings only.
  async usage(id?: string) {
    from(this, SETTINGS, 'Only Settings can see what the Linux machine uses');
    return machines.usage(idOf(id));
  },

  // A new machine: { name, memoryMiB?, cpus?, diskGiB?, net? } (bg/machines/machine-list.ts).
  async create(args: any) {
    from(this, SETTINGS, 'Only Settings can make a Linux machine');
    const a = args && typeof args === 'object' ? args : {};
    const rec = await machines.create({
      name: a.name,
      net: a.net === true,
      memoryMiB: a.memoryMiB,
      cpus: a.cpus,
      diskGiB: a.diskGiB,
    });
    return rec.id;
  },

  // Rename a machine, switch its internet, or make it the default: { name?, net?, makeDefault? }.
  async update(id: string, change: any) {
    from(this, SETTINGS, 'Only Settings can change a Linux machine');
    const c = change && typeof change === 'object' ? change : {};
    await machines.update(idOf(id), {
      name: typeof c.name === 'string' ? c.name : undefined,
      net: typeof c.net === 'boolean' ? c.net : undefined,
      makeDefault: c.makeDefault === true,
    });
    return machines.status();
  },

  // Delete a machine and its disk (not the first one, which is only reset).
  async remove(id: string) {
    from(this, SETTINGS, 'Only Settings can delete a Linux machine');
    await machines.remove(idOf(id));
  },

  async setup() {
    from(this, SETTINGS, 'Only Settings can set up the Linux machine');
    await machines.setup();
  },

  async stop(id?: string) {
    from(this, SETTINGS, 'Only Settings can stop the Linux machine');
    await machines.stop(idOf(id));
  },

  // The containers `docker` started in the machine (ADR-0050 amendment 6) run beside it, in
  // processes of their own: this stops them all.
  async stopContainers(id?: string) {
    from(this, SETTINGS, 'Only Settings can stop the Linux machine’s containers');
    return machines.stopContainers(idOf(id));
  },

  async reset(id?: string) {
    from(this, SETTINGS, 'Only Settings can reset the Linux machine');
    await machines.reset(idOf(id));
  },

  // The machine's size (bg/machines/resources.ts): { memoryMiB?, cpus?, diskGiB? }. The disk only grows.
  async resize(id: string, next: any) {
    from(this, SETTINGS, 'Only Settings can change the Linux machine’s size');
    const n = next && typeof next === 'object' ? next : {};
    await machines.resize(idOf(id), { memoryMiB: n.memoryMiB, cpus: n.cpus, diskGiB: n.diskGiB });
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
      // The machine the line named (`linux @build …`), or the default one.
      const machine = typeof opts?.machine === 'string' && opts.machine ? opts.machine.slice(0, 64) : null;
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
        machine,
        spaceId: ctx.sender ? senderSpaceId(ctx.sender) : null,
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
    // A new read of what a machine uses, for Settings (usage(id)).
    const usage = (id: string) => emitter.emit('usage', { id });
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
