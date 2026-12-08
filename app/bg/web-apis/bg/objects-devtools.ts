// Backend for the objects devtools page (nomad://objects): lists the objects this Device runs,
// shows one's message log, raw state (now or right after a message), alarms and code, and lets the
// user make a call or fire an alarm by hand. nomad:// only (internalOnly guard in bg.ts). Calls made
// here go through the same path as a page's: this Device appends them, or relays them to a Writer.

import EventEmitter from 'events';
import emitStream from 'emit-stream';
import * as objects from '../../objects/index';

// A drive key from a hyper:// URL or a bare key.
function keyOf(drive: string): string {
  const m = /^(?:hyper:\/\/)?([0-9a-f]{64})(?:[/?#]|$)/i.exec(String(drive || ''));
  if (!m) throw new Error('Not a drive');
  return m[1].toLowerCase();
}

export default {
  async list() {
    return objects.listAll();
  },

  async namesIn(drive: string) {
    try {
      return await objects.namesIn(keyOf(drive));
    } catch {
      return [];
    }
  },

  async inspect(drive: string, name: string, upTo?: string) {
    return objects.inspect(keyOf(drive), String(name), upTo ? String(upTo) : null);
  },

  async call(drive: string, name: string, action: string, argsJson?: string) {
    let args: any = null;
    if (argsJson && argsJson.trim()) {
      try {
        args = JSON.parse(argsJson);
      } catch {
        throw new Error('The arguments aren’t valid JSON');
      }
    }
    return objects.call(keyOf(drive), String(name), String(action), args);
  },

  async fireAlarm(drive: string, name: string, key: string) {
    return objects.fireAlarm(keyOf(drive), String(name), String(key));
  },

  async forget(drive: string, name: string) {
    await objects.forget(keyOf(drive), String(name));
  },

  watch() {
    const em = new EventEmitter();
    const on = (e) => em.emit('changed', e);
    objects.events.on('changed', on);
    const stream = emitStream(em);
    stream.on('close', () => objects.events.removeListener('changed', on));
    return stream;
  },
};
