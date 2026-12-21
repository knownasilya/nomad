// AI Sidebar chat sessions — one list, not one per site: the sidebar's assistant is the user's,
// not a tab's (ADR-0021). Device-private, hosted in hyper://private/ (the current Space's root
// drive) so it syncs across a user's own Devices for free, the same way
// hyper://private/address-book.json already does (app/userland/library/js/lib/contacts.js).
//
// Layout:
//   /.ai-chat/sessions/<sessionId>.json   { id, title, messages, updatedAt, job? }
//   /.ai-chat/last-session.json           { sessionId }
//   /.ai-chat/names.json                  { [sessionId]: name }   names the user gave on the AI page
//
// A session with `job` ({ id, title }) is the chat of a Job run the user watched (job-chat.js): the
// sidebar and the AI page mark it as automated.
//
// A session's `title` is its first message, rewritten on every save. A name the user gives a chat
// (nomad://ai/chats) is kept apart, in names.json, so the sidebar's next save can't overwrite it.
//
// Older builds kept sessions and model preferences per site, in /.ai-chat/<hash of origin>/. Those
// folders are left where they are and not read. The model choice now lives in the settings DB
// (ai_sidebar_prefs, see ai-shell.ts).
//
// Built on the same `fsAPI` facade (bg/web-apis/bg/fs.ts) every other Drive read/write in the app
// goes through — not the lower-level Autobase primitives — so it gets the usual backend dispatch,
// Draft-safety, etc. for free. The caller always passes a trusted `sender` (the shell window's own
// webContents, which is nomad://shell-window and so passes wcTrust) so hyper://private/ access is
// permitted the same way it is for any other privileged nomad:// UI.

import fsAPI from '../web-apis/bg/fs';
import {
  searchWords,
  sessionIdOf,
  sessionRow,
  sortRows,
  cleanName,
  namesOf,
  newSessionId as newId,
  addJobPost,
  isSessionId,
} from '../../../shared/ai-chats.mjs';
import { jobOf } from './job-chat-messages.mjs';

const ROOT = 'hyper://private/.ai-chat';
const SESSIONS = `${ROOT}/sessions`;
const LAST_SESSION = `${ROOT}/last-session.json`;
const NAMES = `${ROOT}/names.json`;
const sessionUrl = (id) => `${SESSIONS}/${id}.json`;

async function readJson(ctx, url) {
  try {
    const v = await fsAPI.readFile.call(ctx, url, 'utf8');
    if (v === null || v === undefined) return null;
    return JSON.parse(typeof v === 'string' ? v : v.toString());
  } catch {
    return null;
  }
}

async function writeJson(ctx, url, data) {
  await fsAPI.writeFile.call(ctx, url, JSON.stringify(data), 'utf8');
}

export function newSessionId() {
  return newId();
}

// Every session, newest first: { id, title, named, updatedAt, messageCount, preview, job }. `title` is
// the user's name for it when they gave one (named: true), else its first message. With `query`,
// only the sessions whose name or messages have every word of it, each with a `snippet` around the
// first match.
export async function listSessions(sender, { query = '' } = {}) {
  const ctx = { sender };
  let entries;
  try {
    entries = await fsAPI.list.call(ctx, SESSIONS, {});
  } catch {
    return [];
  }
  const ids = [];
  for (const e of entries || []) {
    const id = sessionIdOf((e && (e.name ?? e.key ?? e)) || '');
    if (id) ids.push(id);
  }
  // Independent reads — fire them concurrently rather than one Drive round trip at a time, so
  // opening the history panel doesn't cost O(sessions) sequential latency.
  const [sessions, names] = await Promise.all([
    Promise.all(ids.map((id) => readJson(ctx, sessionUrl(id)))),
    readNames(ctx),
  ]);
  const words = searchWords(query);
  return sortRows(
    sessions.map((data, i) => sessionRow(ids[i], data, names, words)),
  );
}

export async function loadSession(sender, sessionId) {
  return readJson({ sender }, sessionUrl(sessionId));
}

export async function saveSession(sender, sessionId, data) {
  const ctx = { sender };
  const { job: _job, ...rest } = data || {};
  const job = jobOf(data);
  await Promise.all([
    writeJson(ctx, sessionUrl(sessionId), {
      ...rest,
      ...(job ? { job } : {}),
      id: sessionId,
      updatedAt: Date.now(),
    }),
    writeJson(ctx, LAST_SESSION, { sessionId }),
  ]);
}

export async function deleteSession(sender, sessionId) {
  try {
    await fsAPI.unlink.call({ sender }, sessionUrl(sessionId));
  } catch {
    /* already gone */
  }
  const ctx = { sender };
  const names = await readNames(ctx);
  if (sessionId in names) {
    delete names[sessionId];
    await writeJson(ctx, NAMES, names).catch(() => {});
  }
}

// Name a session, or with '' go back to its first message as its title. Returns the title shown.
export async function renameSession(sender, sessionId, name) {
  const ctx = { sender };
  const data = await readJson(ctx, sessionUrl(sessionId));
  if (!data) throw new Error('No chat with that id');
  const clean = cleanName(name);
  const names = await readNames(ctx);
  if (clean) names[sessionId] = clean;
  else delete names[sessionId];
  await writeJson(ctx, NAMES, names);
  return clean || data.title || '';
}

// A saved chat's title, or null when it is gone (ADR-0047): what an item the AI made links to. A
// chat is kept in the Root Drive of the Space it was in, `space` (a Space key); without one, the
// sender's own Space (hyper://private/).
export async function findSession(sender, sessionId, space = null) {
  const ctx = { sender };
  const root = space ? `hyper://${space}/.ai-chat` : ROOT;
  const data = await readJson(ctx, `${root}/sessions/${sessionId}.json`);
  if (!data) return null;
  const names = await readJson(ctx, `${root}/names.json`);
  const named = names && typeof names[sessionId] === 'string' ? names[sessionId] : '';
  return { id: sessionId, title: named || data.title || '' };
}

// Adds a Job's post (shared/ai-chats.mjs jobPostMessage) to the end of chat `sessionId`, kept in
// the Root Drive of Space `space` (a key). No page is involved: the Job's runner is the caller.
// Resolves false when the chat is gone (the user deleted it), true once it is saved (or the run
// had already posted).
export async function addPost(space, sessionId, msg) {
  if (!isSessionId(sessionId) || !/^[0-9a-f]{64}$/.test(String(space || ''))) return false;
  const ctx = { sender: undefined };
  const url = `hyper://${space}/.ai-chat/sessions/${sessionId}.json`;
  const data = await readJson(ctx, url);
  if (!data || !Array.isArray(data.messages)) return false;
  const messages = addJobPost(data.messages, msg);
  if (messages === data.messages) return true;
  await writeJson(ctx, url, { ...data, messages, id: sessionId, updatedAt: Date.now() });
  return true;
}

export async function getLastSessionId(sender) {
  const rec = await readJson({ sender }, LAST_SESSION);
  return rec?.sessionId || null;
}

// The user's names for sessions, { [id]: name }.
async function readNames(ctx) {
  return namesOf(await readJson(ctx, NAMES));
}
