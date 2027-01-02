// Internal web API: nomad.speech (bg/speech). nomad:// pages only (bg.ts internalOnly).

import { EventEmitter } from 'events';
import emitStream from 'emit-stream';
import * as speech from '../../speech';

export default {
  async status() {
    return speech.status();
  },
  async setVoice(id: unknown) {
    return speech.setVoice(id);
  },
  async setSpeed(v: unknown) {
    return speech.setSpeed(v);
  },
  async prepare() {
    return speech.prepare();
  },
  async stopDownload() {
    speech.stopDownload();
  },
  async remove() {
    return speech.remove();
  },
  async warm() {
    return speech.warm();
  },
  async say(opts: any) {
    return speech.say((this as any).sender, opts || {});
  },
  async hush() {
    speech.hush((this as any).sender);
  },
  watch() {
    const out = new EventEmitter();
    const changed = () => out.emit('changed', {});
    const progress = (p: any) => out.emit('download', p);
    speech.events.on('changed', changed);
    speech.events.on('download', progress);
    const stream = emitStream(out);
    stream.on('close', () => {
      speech.events.removeListener('changed', changed);
      speech.events.removeListener('download', progress);
    });
    return stream;
  },
};
