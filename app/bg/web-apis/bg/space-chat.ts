// nomad.spaceChat (internal, nomad:// pages only): nomad://chat. The rules are
// shared/space-chat.mjs; the work is bg/hyper/space-chat.ts (ADR-0051).

import { EventEmitter } from 'events';
import * as chat from '../../hyper/space-chat';
import * as filesystem from '../../filesystem/index';
import * as personas from '../../ui/personas';
import * as tabManager from '../../ui/tabs/manager';
import { findWebContentsParentWindow } from '../../lib/electron';

const str = (v) => String(v ?? '');
const key = (v) => {
  const s = str(v).toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(s)) throw new Error('Not a Space');
  return s;
};
const orNull = (v) => (v == null || v === '' ? null : str(v));

function spaceIdOf(ctx) {
  let id = ctx?.sender ? filesystem.getSpaceIdForWebContents(ctx.sender.id) : null;
  if (!id && ctx?.sender) {
    const win = findWebContentsParentWindow(ctx.sender);
    if (win) id = tabManager.getWindowActiveSpaceId(win);
  }
  return Number(id) || 1;
}

export default {
  async spaces() {
    return chat.spaces();
  },

  async currentSpace() {
    return personas.spaceKeyOf(spaceIdOf(this));
  },

  async overview(space) {
    return chat.overview(key(space));
  },

  async start(space) {
    await chat.start(key(space));
    return chat.overview(key(space));
  },

  async messages(space, channel, o: any = {}) {
    return chat.messages(key(space), str(channel), {
      before: orNull(o?.before),
      limit: Number(o?.limit) || undefined,
    });
  },

  async thread(space, channel, id) {
    return chat.thread(key(space), str(channel), str(id));
  },

  async post(space, o: any = {}) {
    return chat.post(key(space), {
      channel: str(o.channel),
      text: str(o.text),
      thread: orNull(o.thread),
    });
  },

  async edit(space, o: any = {}) {
    return chat.edit(key(space), { channel: str(o.channel), id: str(o.id), text: str(o.text) });
  },

  async remove(space, o: any = {}) {
    return chat.remove(key(space), { channel: str(o.channel), id: str(o.id) });
  },

  async react(space, o: any = {}) {
    return chat.react(key(space), {
      channel: str(o.channel),
      id: str(o.id),
      emoji: str(o.emoji),
      on: o.on == null ? null : !!o.on,
    });
  },

  async createChannel(space, o: any = {}) {
    return chat.createChannel(key(space), { name: str(o.name), topic: str(o.topic) });
  },

  async updateChannel(space, o: any = {}) {
    return chat.updateChannel(key(space), {
      id: str(o.id),
      name: o.name == null ? null : str(o.name),
      topic: o.topic == null ? null : str(o.topic),
      archived: o.archived == null ? null : !!o.archived,
    });
  },

  async markRead(space, channel, id) {
    return chat.markRead(key(space), str(channel), str(id));
  },

  async typing(space, channel, thread) {
    await chat.typing(key(space), orNull(channel), orNull(thread));
  },

  async typingNow(space, channel, thread) {
    return chat.typingNow(key(space), str(channel), orNull(thread));
  },

  async assistantThreads(space, channel) {
    return chat.assistantThreads(key(space), str(channel));
  },

  async saveAssistant(space, o: any = {}) {
    return chat.saveAssistant(key(space), {
      id: str(o.id),
      channel: str(o.channel),
      thread: orNull(o.thread),
      turns: Array.isArray(o.turns) ? o.turns : [],
    });
  },

  async deleteAssistant(space, channel, id) {
    return chat.deleteAssistant(key(space), str(channel), str(id));
  },

  async shareAssistant(space, channel, id) {
    return chat.shareAssistant(key(space), str(channel), str(id));
  },

  watch() {
    const emitter: any = new EventEmitter();
    const changed = (e) => emitter.emit('changed', { space: e?.space || null });
    const typing = (e) => emitter.emit('typing', { space: e?.space || null });
    chat.events.on('changed', changed);
    chat.events.on('typing', typing);
    emitter.close = () => {
      chat.events.removeListener('changed', changed);
      chat.events.removeListener('typing', typing);
    };
    return emitter;
  },
};
