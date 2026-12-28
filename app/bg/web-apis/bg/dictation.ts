// Internal web API: nomad.dictation (bg/dictation). nomad:// pages only (bg.ts internalOnly); a
// session's audio and its end come only from the page that started it.

import { EventEmitter } from 'events';
import emitStream from 'emit-stream';
import * as dictation from '../../dictation';
import { createChatStream } from './ai';

const idOf = (id: unknown) => {
  if (typeof id !== 'string' || !/^[\w-]{1,64}$/.test(id)) throw new Error('Bad dictation session');
  return id;
};
const senderOf = (ctx: any) => ctx?.sender;

export default {
  async status() {
    return dictation.status();
  },
  async setLanguage(code: unknown) {
    return dictation.setLanguage(typeof code === 'string' ? code.slice(0, 32) : '');
  },
  async prepare(lang?: unknown) {
    return dictation.prepare(typeof lang === 'string' ? lang.slice(0, 32) : undefined);
  },
  async stopDownload() {
    dictation.stopDownload();
  },
  async removePack(id: unknown) {
    return dictation.removePack(typeof id === 'string' ? id.slice(0, 64) : '');
  },
  async microphone() {
    return dictation.microphone();
  },
  watch() {
    const out = new EventEmitter();
    const changed = () => out.emit('changed', {});
    const progress = (p: any) => out.emit('download', p);
    dictation.events.on('changed', changed);
    dictation.events.on('download', progress);
    const stream = emitStream(out);
    stream.on('close', () => {
      dictation.events.removeListener('changed', changed);
      dictation.events.removeListener('download', progress);
    });
    return stream;
  },
  start(id: unknown, lang?: unknown) {
    const sender = senderOf(this);
    return createChatStream(async (emitter: EventEmitter, signal: AbortSignal) => {
      const i = idOf(id);
      // The page closed the stream: end its session.
      signal.addEventListener('abort', () => dictation.cancel(i));
      await dictation.start(sender, i, typeof lang === 'string' ? lang.slice(0, 32) : undefined, emitter);
    });
  },
  async push(id: unknown, pcm: unknown) {
    return dictation.push(senderOf(this), idOf(id), pcm);
  },
  async stop(id: unknown) {
    const i = idOf(id);
    if (dictation.ownedBy(i, senderOf(this))) dictation.stop(i);
  },
  async cancel(id: unknown) {
    const i = idOf(id);
    if (dictation.ownedBy(i, senderOf(this))) dictation.cancel(i);
  },
};
