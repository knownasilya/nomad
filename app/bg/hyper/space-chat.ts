//
// Chat in a shared Space on desktop (ADR-0051): channels, threads and reactions for everyone in the
// Space, each person shown as the Persona they use there. The chat is its own Autobase (the Space
// Chat), named by the Space Library's /chat.json; every member's Devices write it, viewers too,
// with a Space Writer grant of kind 'member' (bg/hyper/space-library.ts grants and asks).
//
// This module opens each shared Space's chat so it replicates, runs the store from
// shared/space-chat.mjs over it, keeps this member's Person record in step with their Persona,
// carries "typing" and "online" over the `nomad/space-chat` channel on the swarm connections, and
// tells desktop-notifications about mentions and answers. Read marks are the person's own, in their
// Vault. nomad://chat reads all of it through nomad.spaceChat (bg/web-apis/bg/space-chat.ts).

import Protomux from 'protomux';
import c from 'compact-encoding';
import b4a from 'b4a';
import { createHash } from 'crypto';
import { EventEmitter } from 'events';
import * as logLib from '../logger';
import * as daemon from './daemon';
import * as autobases from './autobases';
import * as vault from './vault';
import * as spaceLibrary from './space-library';
import * as inbox from './inbox';
import * as personas from '../ui/personas';
import * as settingsDb from '../dbs/settings';
import * as sc from '../../../shared/space-chat.mjs';
import * as sl from '../../../shared/space-library.mjs';

const logger = logLib.get().child({ category: 'hyper', subcategory: 'space-chat' });

// 'changed' { space }: a Space Chat's records changed (here or replicated in).
// 'typing' { space }: who is typing, or who is online, changed.
// 'alert' { space, name, channel, channelName, id, thread, by, text, mention }: a message for this
//   person (a mention, or an answer in a thread they wrote in) arrived from someone else.
export const events = new EventEmitter();

// The newest message id this Device has checked for alerts, per chat: { [chatKey]: id }.
const ALERT_SINCE = 'space_chat_alert_since';

const hex = (buf) => (buf ? b4a.toString(buf, 'hex') : null);

interface OpenChat {
  space: string;
  key: string;
  sess: any;
  store: ReturnType<typeof sc.createChatStore>;
}

const _open = new Map<string, OpenChat>(); // space -> its open chat
const _opening = new Map<string, Promise<OpenChat | null>>();

// Opening
// =

// The open Space Chat of a shared Space, or null when the Space isn't shared or has no chat yet.
export async function chatFor(space: string): Promise<OpenChat | null> {
  if (!sl.isKey(space)) return null;
  const pointer = await spaceLibrary.chatPointer(space).catch(() => null);
  if (!pointer) return null;
  const cur = _open.get(space);
  if (cur && cur.key === pointer.key) return cur;
  if (_opening.has(space)) return _opening.get(space);
  const p = (async () => {
    const sess = await autobases.getOrLoadCollaborativeDrive(pointer.key);
    if (!sess) return null;
    const chat: OpenChat = {
      space,
      key: pointer.key,
      sess,
      store: sc.createChatStore(sc.autobaseAdapter(sess.base, b4a)),
    };
    _open.set(space, chat);
    _attach(chat);
    return chat;
  })();
  _opening.set(space, p);
  try {
    return await p;
  } finally {
    _opening.delete(space);
  }
}

// Start the Space's chat: someone who can edit the Space makes its Autobase and names it in the
// Library. When two Devices start one at once, the Library keeps one; this Device copies what it
// wrote into that one when it can.
export async function start(space: string) {
  const existing = await chatFor(space);
  if (existing) return existing;
  const lib = await spaceLibrary.forSpace(space);
  if (!lib) throw new Error('Chat is for shared Spaces. Share this Space first');
  if (!lib.writable || !sl.canEdit(lib.role))
    throw new Error('Someone who can edit this Space starts its chat');
  const sess = await autobases.createCollaborativeDrive({});
  await autobases.putInline(sess, sc.CHAT_INDEX, JSON.stringify(sc.makeIndex()));
  const kept = await spaceLibrary.setChatPointer(space, sess.keyStr);
  if (kept && kept.key !== sess.keyStr) {
    logger.info('Another device started this space’s chat first', { space });
    const other = await chatFor(space);
    if (other?.sess.writable) {
      await autobases
        .copyFiles(sess, sc.MESSAGES_PREFIX, other.sess, sc.MESSAGES_PREFIX)
        .catch(() => {});
    }
    autobases.unloadCollaborativeDrive(sess.keyStr);
    return other;
  }
  logger.info('Started a space’s chat', { space, chat: sess.keyStr });
  spaceLibrary.events.emit('changed', { space });
  return chatFor(space);
}

// Open every shared Space's chat at startup, so messages replicate (and alert) with no page open.
export async function watchAll() {
  spaceLibrary.events.on('changed', ({ space } = {} as any) => {
    if (space) _refresh(space).catch(() => {});
  });
  personas.events.on('changed', () => {
    for (const chat of _open.values()) _keepPerson(chat).catch(() => {});
  });
  for (const s of await vault.listSpaces()) {
    if (!sl.isShared(s) || s.movedTo) continue;
    _refresh(s.rootDriveKey).catch((e) =>
      logger.warn('Could not open a space’s chat', { space: s.rootDriveKey, error: e.toString() })
    );
  }
}

// After the Library changes: open its chat when one was named, ask for this Device's key on it,
// and keep this member's Person.
async function _refresh(space: string) {
  const chat = await chatFor(space);
  if (!chat) return;
  await _askForKey(chat);
  await _keepPerson(chat);
}

async function _askForKey(chat: OpenChat) {
  if (chat.sess.writable) return;
  const writerKey = hex(chat.sess.base.local?.key);
  if (!writerKey) return;
  const own = await vault.getVault().catch(() => null);
  await spaceLibrary.askForChat(chat.space, chat.key, writerKey, {
    device: hex(own?.base?.local?.key),
  });
}

// This member's Person: the Persona the Space uses (its public title and picture), and the link
// that reaches its Inbox. Without a Persona, the member's own name in the Space.
async function _keepPerson(chat: OpenChat) {
  if (!chat.sess.writable) return;
  const me = await _me(chat.space);
  if (!me) return;
  const fields = await _personFields(chat.space, me);
  await chat.store.setPerson(fields);
}

async function _personFields(space: string, me) {
  const view = personas.viewForSpaceKey(space);
  const members = await spaceLibrary.members(space);
  const member = members.find((m) => m.memberId === me.memberId);
  let messageLink = null;
  if (view?.id) messageLink = await Promise.resolve(inbox.linkFor(view.id)).catch(() => null);
  const thumb =
    view?.thumbUrl &&
    view.profileUrl &&
    view.thumbUrl.startsWith(view.profileUrl.replace(/\/$/, ''))
      ? view.thumbUrl.slice(view.profileUrl.replace(/\/$/, '').length)
      : null;
  return {
    memberId: me.memberId,
    name: view?.title || member?.name || 'Someone',
    profileUrl: view?.profileUrl || null,
    thumb,
    messageLink,
  };
}

async function _me(space: string) {
  const i = await spaceLibrary.info(space);
  if (!i.shared || !sl.isMemberId(i.memberId)) return null;
  return { memberId: i.memberId, role: i.role };
}

const _timers = new Map<string, any>();
const _alertTimers = new Map<string, any>();

function _attach(chat: OpenChat) {
  chat.sess.base.on('update', () => {
    clearTimeout(_timers.get(chat.space));
    _timers.set(
      chat.space,
      setTimeout(() => events.emit('changed', { space: chat.space }), 100)
    );
    clearTimeout(_alertTimers.get(chat.space));
    _alertTimers.set(
      chat.space,
      setTimeout(() => {
        _checkAlerts(chat).catch((e) =>
          logger.warn('Chat alerts failed', { space: chat.space, error: e.toString() })
        );
      }, 1000)
    );
  });
  _ensureLive();
  const swarm = daemon.getSwarm();
  if (swarm) for (const conn of swarm.connections) _openLive(conn, chat);
  _checkAlerts(chat).catch(() => {});
}

// Reading
// =

async function _need(space: string) {
  const chat = await chatFor(space);
  if (!chat) throw new Error('This Space has no chat yet');
  return chat;
}

async function _needMe(space: string) {
  const me = await _me(space);
  if (!me) throw new Error('This Space doesn’t know you yet. Try again in a moment');
  return me;
}

async function _needWritable(chat: OpenChat) {
  if (chat.sess.writable) return;
  await _askForKey(chat).catch(() => {});
  throw new Error(
    'This device can’t post here yet. It asks to on its own, and someone in the Space lets it in when one of their devices is online'
  );
}

// This person's read mark in each channel (their Vault), channel id -> message id.
async function _readMarks(space: string, channels: { id: string }[]) {
  const out = new Map<string, string>();
  for (const ch of channels) {
    const r = await vault.readAppRecord(sc.readPath(space, ch.id)).catch(() => null);
    if (r && sc.isMessageId(r.last)) out.set(ch.id, r.last);
  }
  return out;
}

// The shared Spaces this person is in, each with its unread count, for the chat's Space list.
export async function spaces() {
  const out = [];
  for (const s of await vault.listSpaces()) {
    if (!sl.isShared(s) || s.movedTo || s.removed) continue;
    let unread = 0;
    let hasChat = false;
    const chat = await chatFor(s.rootDriveKey).catch(() => null);
    if (chat) {
      hasChat = true;
      const me = await _me(s.rootDriveKey);
      const list = await chat.store.channels();
      const marks = await _readMarks(s.rootDriveKey, list);
      for (const ch of list)
        unread += await chat.store.unread(ch.id, marks.get(ch.id) || null, me?.memberId);
    }
    out.push({
      space: s.rootDriveKey,
      name: s.name || 'Space',
      color: s.color || null,
      role: s.role || 'viewer',
      hasChat,
      unread: Math.min(unread, sc.MAX_UNREAD + 1),
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

// Everything the chat's sidebar shows for one Space.
export async function overview(space: string) {
  const lib = await spaceLibrary.forSpace(space).catch(() => null);
  const rec = (await vault.listSpaces()).find((s) => s.rootDriveKey === space);
  const base = {
    space,
    name: rec?.name || 'Space',
    color: rec?.color || null,
    shared: !!lib,
    role: lib?.role || null,
    memberId: lib?.memberId || null,
  };
  if (!lib) return { ...base, state: 'unshared' };
  const chat = await chatFor(space);
  const view = personas.viewForSpaceKey(space);
  const persona = view
    ? {
        id: view.id,
        title: view.title || '',
        thumbUrl: view.thumbUrl || '',
        label: view.label || '',
        usable: view.state === 'usable',
      }
    : null;
  if (!chat) {
    return {
      ...base,
      state: 'none',
      canStart: !!lib.writable && sl.canEdit(lib.role),
      persona,
    };
  }
  const me = await _me(space);
  const all = await chat.store.channels({ archived: true });
  const marks = await _readMarks(space, all);
  const channels = [];
  for (const ch of all) {
    channels.push({
      ...ch,
      unread: ch.archived
        ? 0
        : await chat.store.unread(ch.id, marks.get(ch.id) || null, me?.memberId),
      read: marks.get(ch.id) || null,
      canChange: sc.canChangeChannel(ch, me),
      canArchive: sc.canArchiveChannel(ch, me),
    });
  }
  const members = await spaceLibrary.members(space);
  const online = _onlineIn(chat);
  const people = sc
    .directory(members, await chat.store.people())
    .map((p) => ({ ...p, online: p.memberId === me?.memberId || online.has(p.memberId) }));
  return {
    ...base,
    state: 'ready',
    chat: chat.key,
    canPost: !!chat.sess.writable,
    quickReactions: sc.QUICK_REACTIONS,
    persona,
    channels,
    people,
  };
}

// Each message gets `runs`: its text split into plain text, mentions and links (sc.textRuns), so
// the page draws it without parsing anything itself.
async function _withRuns(chat: OpenChat, space: string, list: any[]) {
  const members = await spaceLibrary.members(space);
  const dir = sc.directory(members, await chat.store.people());
  return list.map((m) => ({ ...m, author: sc.authorName(m, dir), runs: sc.textRuns(m.text, dir) }));
}

export async function messages(
  space: string,
  channel: string,
  { before = null, limit = sc.PAGE_SIZE } = {}
) {
  const chat = await _need(space);
  const me = await _me(space);
  const page = await chat.store.page(channel, {
    before,
    limit: Math.max(1, Math.min(200, Number(limit) || sc.PAGE_SIZE)),
    myMemberId: me?.memberId || null,
  });
  return { ...page, messages: await _withRuns(chat, space, page.messages) };
}

export async function thread(space: string, channel: string, id: string) {
  const chat = await _need(space);
  const me = await _me(space);
  const t = await chat.store.thread(channel, id, { myMemberId: me?.memberId || null });
  if (!t) return null;
  const [root, ...replies] = await _withRuns(chat, space, [t.root, ...t.replies]);
  return { root, replies };
}

// Writing
// =

async function _writeCtx(space: string) {
  const chat = await _need(space);
  await _needWritable(chat);
  const me = await _needMe(space);
  const members = await spaceLibrary.members(space);
  const dir = sc.directory(members, await chat.store.people());
  return { chat, me, members, dir };
}

export async function post(space: string, { channel, text, thread: root = null }) {
  const { chat, me, members, dir } = await _writeCtx(space);
  // A message for the assistant is never posted (askAssistant keeps it in the Vault).
  if (sc.asksAssistant(text, dir))
    throw new Error('A message to the Assistant stays private: ask it from the chat');
  await _keepPerson(chat).catch(() => {});
  const name = dir.find((p) => p.memberId === me.memberId)?.name || '';
  const msg = await chat.store.post({
    me,
    members,
    channel,
    text,
    thread: root,
    name,
    people: dir,
  });
  await markRead(space, channel, msg.id).catch(() => {});
  _sendTyping(chat, null); // stop showing "typing"
  return msg;
}

export async function edit(space: string, { channel, id, text }) {
  const { chat, me, dir } = await _writeCtx(space);
  return chat.store.edit({ me, channel, id, text, people: dir });
}

export async function remove(space: string, { channel, id }) {
  const { chat, me } = await _writeCtx(space);
  return chat.store.remove({ me, channel, id });
}

export async function react(space: string, { channel, id, emoji, on = null }) {
  const { chat, me, members } = await _writeCtx(space);
  return chat.store.react({ me, members, channel, id, emoji, on });
}

export async function createChannel(space: string, { name, topic = '' }) {
  const { chat, me, members } = await _writeCtx(space);
  return chat.store.createChannel({ me, members, name, topic });
}

export async function updateChannel(
  space: string,
  { id, name = null, topic = null, archived = null }
) {
  const { chat, me, members } = await _writeCtx(space);
  return chat.store.updateChannel({ me, members, id, name, topic, archived });
}

// Move this person's read mark in one channel forward to `id`, on every one of their Devices.
export async function markRead(space: string, channel: string, id: string) {
  if (!sc.isMessageId(id) || !sc.isChannelId(channel)) return false;
  const path = sc.readPath(space, channel);
  const prev = await vault.readAppRecord(path).catch(() => null);
  const next = sc.laterMark(prev, id);
  if (!next || next === prev?.last) return false;
  await vault.putAppRecord(path, sc.makeReadMark(next));
  events.emit('changed', { space });
  return true;
}

// The assistant (ADR-0051 amendment)
// =
//
// A question to @Assistant and its answers are an Assistant Thread in this person's Vault: their
// own Devices see it, nobody else does. The turn itself runs in bg/web-apis/bg/ai-shell.ts
// (`spaceChat`), told about the channel or thread by assistantContext(). shareAssistant() posts it.

// This person's Assistant Threads in one channel, oldest first.
export async function assistantThreads(space: string, channel: string) {
  const rows = await vault.listAppRecords(sc.assistantPrefix(space, channel)).catch(() => []);
  return (rows || [])
    .map((r: any) => (r && r.value !== undefined ? r.value : r))
    .filter(sc.isAssistantThread)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export async function assistantThread(space: string, channel: string, id: string) {
  const rec = await vault.readAppRecord(sc.assistantPath(space, channel, id)).catch(() => null);
  return sc.isAssistantThread(rec) ? rec : null;
}

// Keep an Assistant Thread (the page saves it after each question and answer). Its `shared`
// stays as it was: only shareAssistant() sets it.
export async function saveAssistant(space: string, { id, channel, thread = null, turns = [] }) {
  await _need(space);
  const prev = await assistantThread(space, channel, id);
  if (prev && (prev.thread || null) !== (thread || null))
    throw new Error('That assistant thread belongs somewhere else');
  const rec = sc.makeAssistantThread({ id, channel, thread, turns, shared: prev?.shared || null });
  await vault.putAppRecord(sc.assistantPath(space, channel, id), rec);
  events.emit('changed', { space });
  return rec;
}

export async function deleteAssistant(space: string, channel: string, id: string) {
  await vault.delAppRecord(sc.assistantPath(space, channel, id)).catch(() => {});
  events.emit('changed', { space });
  return true;
}

// Unlock: post the thread's questions and answers to the chat as this person's messages (`ai`
// 'ask' and 'answer'), as a new public thread or under the thread it was asked in. Asked again
// after that, the new turns are posted only when unlocked again. → { thread }
// A run of one of the user's Jobs, posted in `channel` because the user told the Job to post there
// (shared/jobs.mjs postTo, ADR-0030 amendment): the user's message, marked as the Job's. It
// mentions nobody, as the assistant's shared answers don't, and never asks the Assistant.
export async function postFromJob(space: string, { channel, text, job }) {
  const { chat, me, members, dir } = await _writeCtx(space);
  await _keepPerson(chat).catch(() => {});
  const name = dir.find((p) => p.memberId === me.memberId)?.name || '';
  const msg = await chat.store.post({
    me,
    members,
    channel,
    text: String(text || '').slice(0, sc.MAX_TEXT),
    name,
    mentions: [],
    people: dir,
    ai: 'job',
    job: { id: job?.id, title: job?.title || '' },
  });
  events.emit('changed', { space });
  return msg;
}

// The channel named `name` in the chat of Space `space` (a key), for a Job to post in, or null: {
// id, name }. The Device must be able to write the chat.
export async function channelNamed(space: string, name: string) {
  const chat = await chatFor(space).catch(() => null);
  if (!chat) return null;
  const want = String(name || '').trim().replace(/^#/, '').toLowerCase();
  if (!want) return null;
  const list = await chat.store.channels();
  const ch = list.find((c) => c.id === want || String(c.name || '').toLowerCase() === want);
  return ch ? { id: ch.id, name: ch.name, writable: !!chat.sess.writable } : null;
}

// The channels a Job may post in, per shared Space this Device can write the chat of (the Jobs
// editor in My Library): [{ space, spaceName, channels: [{ id, name }] }].
export async function jobChannels() {
  const out = [];
  for (const s of await vault.listSpaces()) {
    if (!sl.isShared(s) || s.movedTo || s.removed) continue;
    const chat = await chatFor(s.rootDriveKey).catch(() => null);
    if (!chat || !chat.sess.writable) continue;
    const list = await chat.store.channels().catch(() => []);
    out.push({
      space: s.rootDriveKey,
      spaceName: s.name || 'Space',
      channels: list.map((c) => ({ id: c.id, name: c.name })),
    });
  }
  return out.sort((a, b) => a.spaceName.localeCompare(b.spaceName));
}

export async function shareAssistant(space: string, channel: string, id: string) {
  const rec = await assistantThread(space, channel, id);
  if (!rec) throw new Error('That assistant thread is gone');
  const { chat, me, members, dir } = await _writeCtx(space);
  await _keepPerson(chat).catch(() => {});
  const plan = sc.sharePlan(rec);
  const name = dir.find((p) => p.memberId === me.memberId)?.name || '';
  let first: string | null = rec.shared?.thread || null;
  let last: any = null;
  for (const step of plan) {
    const root = step.root === 'first' ? first : step.root;
    last = await chat.store.post({
      me,
      members,
      channel,
      text: step.text,
      thread: root,
      name,
      // The assistant's words mention nobody; the asker's question alerts whom it names.
      mentions: step.ai === 'answer' ? [] : null,
      people: dir,
      ai: step.ai,
    });
    if (!first) first = last.id;
  }
  const thread = rec.thread || first;
  const next = sc.makeAssistantThread({
    id: rec.id,
    channel,
    thread: rec.thread,
    turns: rec.turns,
    shared: { thread, at: new Date().toISOString(), turns: rec.turns.length },
  });
  await vault.putAppRecord(sc.assistantPath(space, channel, id), next);
  if (last) await markRead(space, channel, last.id).catch(() => {});
  events.emit('changed', { space });
  return { thread };
}

// What the assistant is told when asked in `channel` (or in thread `root`): where, and the latest
// messages there.
export async function assistantContext(space: string, channel: string, root: string | null = null) {
  const chat = await _need(space);
  const me = await _me(space);
  const ch = await chat.store.channel(channel);
  if (!ch) throw new Error('That channel is gone');
  const members = await spaceLibrary.members(space);
  const people = sc.directory(members, await chat.store.people());
  let messages: any[] = [];
  if (root) {
    const t = await chat.store.thread(channel, root, { myMemberId: me?.memberId || null });
    messages = t ? [t.root, ...t.replies] : [];
  } else {
    messages = (await chat.store.page(channel, { limit: sc.CONTEXT_MESSAGES })).messages;
  }
  const rec = (await vault.listSpaces()).find((s) => s.rootDriveKey === space);
  return sc.assistantContext({
    spaceName: rec?.name || 'Space',
    channel: ch,
    messages,
    people,
    me,
    inThread: !!root,
  });
}

// Alerts (mentions and answers)
// =

const _rootAuthors = new Map<string, Map<string, string>>(); // chat key -> '<channel>/<root>' -> memberId

async function _checkAlerts(chat: OpenChat) {
  const me = await _me(chat.space);
  if (!me) return;
  let marks: Record<string, string> = {};
  try {
    marks = JSON.parse((await settingsDb.get(ALERT_SINCE)) || '{}') || {};
  } catch {}
  const since = marks[chat.key] ?? null;
  if (!_rootAuthors.has(chat.key)) _rootAuthors.set(chat.key, new Map());
  // Never looked: it starts from the newest, so a first sync doesn't alert on old messages.
  const { alerts, since: next } = await chat.store.alerts(me.memberId, since, {
    rootAuthors: _rootAuthors.get(chat.key),
  });
  const channels = await chat.store.channels();
  if (next && next !== since) {
    marks[chat.key] = next;
    await settingsDb.set(ALERT_SINCE, JSON.stringify(marks)).catch(() => {});
  }
  if (!alerts.length) return;
  const rec = (await vault.listSpaces()).find((s) => s.rootDriveKey === chat.space);
  const members = await spaceLibrary.members(chat.space);
  const dir = sc.directory(members, await chat.store.people());
  for (const a of alerts.slice(-5)) {
    events.emit('alert', {
      space: chat.space,
      name: rec?.name || 'Space',
      channel: a.channel,
      channelName: channels.find((c) => c.id === a.channel)?.name || 'general',
      id: a.id,
      thread: a.thread || null,
      by: sc.authorName(a, dir),
      text: a.text,
      mention: (a.mentions || []).includes(me.memberId),
    });
  }
}

// Typing and online (nomad/space-chat)
// =
// A Protomux channel on the swarm connections, one per Space Chat, keyed by a hash of the chat's
// key (never the key, and never its discovery key, which the DHT sees): only someone who has the
// chat can open it. It carries `hello` (who this is) and `typing` frames, never messages.

const LIVE_PROTOCOL = sc.LIVE_PROTOCOL;
const _peers = new Map<string, Map<string, { send: (b: any) => void; memberId: string | null }>>();
const _typing = new Map<string, Map<string, any>>(); // chat key -> memberId -> frame + seen
let _liveListening = false;

function _liveId(chatKey: string) {
  return createHash('sha256').update(sc.liveIdInput(chatKey, b4a)).digest();
}

function _ensureLive() {
  if (_liveListening) return;
  const swarm = daemon.getSwarm();
  if (!swarm) return;
  _liveListening = true;
  swarm.on('connection', (conn) => {
    for (const chat of _open.values()) _openLive(conn, chat);
  });
}

function _openLive(conn, chat: OpenChat) {
  const peerId = hex(conn.remotePublicKey);
  if (!peerId) return;
  if (!_peers.has(chat.key)) _peers.set(chat.key, new Map());
  const peers = _peers.get(chat.key);
  if (peers.has(peerId)) return;
  let mux;
  try {
    mux = Protomux.from(conn);
  } catch {
    return;
  }
  const entry = { send: (_b: any) => {}, memberId: null as string | null };
  const channel = mux.createChannel({
    protocol: LIVE_PROTOCOL,
    id: _liveId(chat.key),
    messages: [
      {
        encoding: c.buffer,
        onmessage(data) {
          let msg;
          try {
            msg = JSON.parse(b4a.toString(data));
          } catch {
            return;
          }
          if (msg?.type === 'hello' && sl.isMemberId(msg.memberId)) {
            entry.memberId = msg.memberId;
            events.emit('typing', { space: chat.space });
          } else if (msg?.type === 'typing') {
            const t = sc.parseTyping(msg);
            if (!t) return;
            if (!_typing.has(chat.key)) _typing.set(chat.key, new Map());
            _typing.get(chat.key).set(t.memberId, { ...t, seen: Date.now() });
            events.emit('typing', { space: chat.space });
          } else if (msg?.type === 'stop' && sl.isMemberId(msg.memberId)) {
            _typing.get(chat.key)?.delete(msg.memberId);
            events.emit('typing', { space: chat.space });
          }
        },
      },
    ],
    async onopen() {
      const me = await _me(chat.space).catch(() => null);
      if (me) entry.send(b4a.from(JSON.stringify({ type: 'hello', memberId: me.memberId })));
    },
    onclose() {
      peers.delete(peerId);
      events.emit('typing', { space: chat.space });
    },
  });
  if (!channel) return;
  entry.send = (b) => {
    try {
      channel.messages[0].send(b);
    } catch {}
  };
  peers.set(peerId, entry);
  channel.open();
}

function _onlineIn(chat: OpenChat) {
  const out = new Set<string>();
  for (const p of _peers.get(chat.key)?.values() || []) if (p.memberId) out.add(p.memberId);
  return out;
}

const _lastTyping = new Map<string, number>();

// This person is typing in `channel` (or a thread in it): tell the others, at most every 3 s.
// `channel` null says they stopped (they sent, or cleared the box).
export async function typing(space: string, channel: string | null, root: string | null = null) {
  const chat = await chatFor(space);
  if (!chat) return;
  _sendTyping(chat, channel, root);
}

async function _sendTyping(chat: OpenChat, channel: string | null, root: string | null = null) {
  const me = await _me(chat.space).catch(() => null);
  if (!me) return;
  let frame;
  if (channel) {
    const k = `${chat.key}/${channel}/${root || ''}`;
    if (Date.now() - (_lastTyping.get(k) || 0) < 3000) return;
    _lastTyping.set(k, Date.now());
    frame = sc.makeTyping({ memberId: me.memberId, channel, thread: root });
    if (!frame) return;
  } else {
    for (const k of _lastTyping.keys()) if (k.startsWith(chat.key)) _lastTyping.delete(k);
    frame = { type: 'stop', memberId: me.memberId };
  }
  const buf = b4a.from(JSON.stringify(frame));
  for (const p of _peers.get(chat.key)?.values() || []) p.send(buf);
}

// Who is typing in one channel or thread of a Space, by name, and who is online.
export async function typingNow(space: string, channel: string, root: string | null = null) {
  const chat = await chatFor(space);
  if (!chat) return { names: [], line: '', online: [] };
  const me = await _me(space);
  const entries = [...(_typing.get(chat.key)?.values() || [])];
  const ids = sc.typingIn(entries, { channel, thread: root, me: me?.memberId || null });
  const members = await spaceLibrary.members(space);
  const dir = sc.directory(members, await chat.store.people());
  const names = ids.map((id) => dir.find((p) => p.memberId === id)?.name || 'Someone');
  return { names, line: sc.typingLine(names), online: [..._onlineIn(chat)] };
}
