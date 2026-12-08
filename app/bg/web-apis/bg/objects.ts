// nomad.objects (public): a page works with the durable objects of its own drive (shared/objects.mjs,
// bg/objects/). Only the page's own drive: the drive's code is the object's code, and a call is
// written with this Device's key for that drive, as the page's own nomad.fs writes are.
//
//   read(name)                 the state as the object's view() gives it to this Device
//   call(name, action, args)   append a call (or relay it to a Writer online, when this Device
//                              doesn't write the drive); resolves once it is folded
//   info(name)                 ready, host, Writers online, pending alarms, refused messages
//   'change' event             the state changed (here, replicated in, or an alarm fired)

import emitStream from 'emit-stream';
import { EventEmitter } from 'events';
import { PermissionsError } from 'beaker-error-constants';
import * as objects from '../../objects/index';

function driveOf(ctx): string {
  let url = '';
  try {
    url = ctx.sender.getURL();
  } catch {}
  const m = /^hyper:\/\/([0-9a-f]{64})(?:[/?#]|$)/i.exec(url);
  if (!m) throw new PermissionsError('nomad.objects is only available on a collaborative drive’s own pages');
  return m[1].toLowerCase();
}

export default {
  async read(name) {
    return objects.read(driveOf(this), String(name));
  },

  async call(name, action, args) {
    return objects.call(driveOf(this), String(name), String(action), args === undefined ? null : args);
  },

  async info(name) {
    return objects.info(driveOf(this), String(name));
  },

  createEventStream(name) {
    const drive = driveOf(this);
    const n = String(name);
    const sender = this.sender;
    const emitter = new EventEmitter();
    const on = (e) => {
      if (e.drive !== drive || e.name !== n || sender.isDestroyed()) return;
      objects
        .read(drive, n)
        .then((r) => emitter.emit('change', { version: r.version }))
        .catch(() => {});
    };
    objects.events.on('changed', on);
    objects.get(drive, n).catch(() => {});
    const stop = () => {
      objects.events.removeListener('changed', on);
      sender.removeListener('did-navigate', stop);
      sender.removeListener('destroyed', stop);
    };
    sender.once('did-navigate', stop);
    sender.once('destroyed', stop);
    const stream = emitStream(emitter);
    stream.on('close', stop);
    return stream;
  },
};
