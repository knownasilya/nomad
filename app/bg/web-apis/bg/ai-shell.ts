// Backend for the shell-chrome AI sidebar (app/fg/shell-window/ai-sidebar.js). Unlike
// manifests/external/ai.ts (called by a content page about itself), every call here originates
// from the shell window's own renderer.
//
// The sidebar's assistant is the user's, not a tab's (ADR-0021): one conversation across tabs. A
// turn is the 'sidebar' stage. It has no Drive of its own; each tool call looks up the tab the user
// is on at that moment (currentTabOf). That tab's own webContents is the call's sender, so a
// permission prompt is for the tab's site (ADR-0019 §4). For nomad://editor and nomad://explorer,
// the tab's own URL is the app, not the Drive it has open, so resolveActiveDrive() asks the app
// itself (via window.__nomadAiHost) which Drive it shows.
//
// Session storage (chat-store.js) is a separate exception: it targets hyper://private/, which is
// gated to trusted senders, so it deliberately uses `this.sender` (the shell window itself, always
// nomad://shell-window and so trusted) rather than the active tab's (usually untrusted) webContents.

import * as machines from '../../machines';
import { sizeText } from '../../ai/linux-run';
import { findWebContentsParentWindow } from '../../lib/electron';
import { getActive, findTab } from '../../ui/tabs/manager';
import {
  callAgentHost,
  isAgentHostApp,
  notifyAgentHostOfWrite,
  resolveActiveDrive,
} from '../../ai/active-tab.mjs';
import aiAPI, { routeChat, createChatStream } from './ai';
import { getActiveRuntime } from '../../ai/active-runtime.mjs';
import * as chatStore from '../../ai/chat-store';
import * as vaultApps from './vault-apps';
import * as jobChat from '../../ai/job-chat';
import * as homeLayout from '../../ui/home-layout';
import * as homeLive from './home-live';
import * as settingsDb from '../../dbs/settings';
import * as spaceChat from '../../hyper/space-chat';
import { createSteering } from '../../ai/steering.mjs';
import * as jobs from '../../ai/jobs';
import * as secretStore from '../../ai/secret-store';
import { cleanSuggestion, jobFields } from '../../../lib/ai-suggestions';
import { jobLink } from '../../../../shared/item-links.mjs';

// The sidebar's one model choice, on this device (ADR-0021).
const PREFS_SETTING = 'ai_sidebar_prefs';

// The running turns the user can steer, by shell window and the turn id the sidebar picked. A
// message sent with steer() waits here until the turn's loop reads it (steering.mjs).
const steerings = new Map();
const steerKey = (shell, turnId) => `${shell?.id}:${turnId}`;

function activePane(sender) {
  const win = findWebContentsParentWindow(sender);
  const tab = win && getActive(win);
  return tab?.primaryPane || null;
}

// The drive terminal (nomad://webterm) asks from a pane of its own: its turn is about the page the
// terminal is attached to, in the same tab, whichever tab is in front.
function terminalPane(sender) {
  const tab = findTab(sender);
  const own = tab?.findPane?.(sender);
  return own?.attachedPane || tab?.primaryPane || activePane(sender) || own || null;
}

// nomad://chat asks about its own channel (ADR-0051 amendment): the turn's tab is the chat's own.
function ownPane(sender) {
  const tab = findTab(sender);
  return tab?.findPane?.(sender) || tab?.primaryPane || activePane(sender) || null;
}

const HEX64 = /^[0-9a-f]{64}$/;
const MSG_ID = /^[0-9a-z]{9}-[0-9a-f]{8}$/;
const CHANNEL_ID = /^(general|[0-9a-f]{16})$/;

// { space, channel, thread } from the chat page, checked, or null.
function spaceChatOf(o) {
  if (!o || typeof o !== 'object') return null;
  const space = String(o.space || '').toLowerCase();
  const channel = String(o.channel || '');
  const thread = o.thread == null || o.thread === '' ? null : String(o.thread);
  if (!HEX64.test(space) || !CHANNEL_ID.test(channel) || (thread && !MSG_ID.test(thread))) return null;
  return { space, channel, thread };
}

// Commands the AI runs in the drive terminal (runTerminalCommand), waiting for the terminal's
// answer, by the terminal's webContents and the run's id. The terminal shows each one and asks the
// user before one that changes the drive (webterm/js/lib/ai-run.js).
const terminalRuns = new Map();
let terminalRunIds = 0;
const TERMINAL_OUTPUT_MAX = 20000;

function makeTerminalRun(shell, emitter) {
  return (command, signal) =>
    new Promise((resolve, reject) => {
      const id = `run${++terminalRunIds}`;
      const key = `${shell.id}:${id}`;
      const onAbort = () => {
        terminalRuns.delete(key);
        reject(new Error('Stopped'));
      };
      if (signal?.aborted) return onAbort();
      signal?.addEventListener?.('abort', onAbort, { once: true });
      terminalRuns.set(key, (result) => {
        terminalRuns.delete(key);
        signal?.removeEventListener?.('abort', onAbort);
        resolve(terminalRunText(command, result));
      });
      emitter.emit('terminal', { id, command });
    });
}

// What the model reads back: the output as the terminal printed it, or why it didn't run.
function terminalRunText(command, result: any = {}) {
  if (result?.refused) return `The terminal didn't run \`${command}\`: ${String(result.refused).slice(0, 500)}`;
  if (result?.declined) return `The user said no to \`${command}\`. Don't run it again unless they ask.`;
  let out = typeof result?.output === 'string' ? result.output : '';
  if (out.length > TERMINAL_OUTPUT_MAX) {
    out = out.slice(0, TERMINAL_OUTPUT_MAX) + `\n… (${out.length - TERMINAL_OUTPUT_MAX} more characters; narrow the command)`;
  }
  const failed = result?.ok === false ? '\n(It failed.)' : '';
  return `$ ${command}\n${out || '(no output)'}${failed}`;
}

// The tab the user is on in the sidebar's window, right now — or null.
async function currentTabOf(shell, paneOf = activePane) {
  const pane = paneOf(shell);
  const wc = pane?.webContents;
  if (!wc || (typeof wc.isDestroyed === 'function' && wc.isDestroyed())) return null;
  const drive = await resolveActiveDrive(pane);
  return { sender: wc, url: pane.url || '', title: pane.title || '', drive: drive.url ? drive : null };
}

// What the user is looking at when they send. The model can ask currentTab again later, since the
// user may change tabs while it works.
function describeTab(pane, drive) {
  const title = pane.title ? ` ("${pane.title}")` : '';
  const where =
    drive.url && drive.url.startsWith('hyper://')
      ? `${pane.url}${title}. The Nomad Drive in it is ${drive.url}${drive.writable ? ', which they can write' : ''}`
      : `${pane.url || 'a new tab'}${title}, a regular web page, not a Nomad Drive`;
  return (
    "You are the user's own assistant in Nomad's AI sidebar. You are not tied to one tab. When they " +
    `sent this message, the user was looking at ${where}. currentTab gives the tab they are on now. ` +
    "readCurrentPage and screenshotCurrentPage read that tab's rendered page; for a Drive, readDriveFile " +
    'and listDriveFiles read its files. To write a file, name its drive (`drive`). When they ask you to do ' +
    'something on the page, snapshotPage and the page actions click and type on it.'
  );
}

// The same assistant, answering in the drive terminal under the page. The terminal shows plain text
// and Markdown, so no drawings; it can undo a change with `restore`.
// What the terminal's AI is told about the Linux machine (bg/machines): only when it is on and the
// terminal is in a drive it could run in.
async function linuxFor(drive) {
  if (!drive || !drive.url || !drive.url.startsWith('hyper://')) return null;
  const st = await machines.status().catch(() => null);
  if (!st || !st.enabled || !st.machines?.length) return null;
  const dflt = st.machines.find((m) => m.isDefault) || st.machines[0];
  return {
    on: true,
    net: !!dflt.net,
    size: sizeText(dflt.resources),
    // Every machine, when there are several (ADR-0050 amendment 7): `linux @name …` picks one.
    others:
      st.machines.length > 1
        ? st.machines.map(
            (m) =>
              `${m.name}${m.isDefault ? ' (the default)' : ''}: ${sizeText(m.resources)}, ${m.net ? 'with internet' : 'no internet'}`
          )
        : [],
  };
}

function describeTerminal(
  pane,
  drive,
  cwd,
  linux: { on: boolean; net: boolean; size?: string; others?: string[] } | null = null
) {
  const title = pane.title ? ` ("${pane.title}")` : '';
  const page =
    drive.url && drive.url.startsWith('hyper://')
      ? `${pane.url}${title}, whose Nomad Drive is ${drive.url}${drive.writable ? ', which they can write' : ', which they can only read'}`
      : `${pane.url || 'a new tab'}${title}, a regular web page, not a Nomad Drive`;
  const where = cwd ? ` Its current directory is ${cwd}.` : '';
  return (
    "You are the user's own assistant, answering in Nomad's drive terminal: a command line the user " +
    `opened under ${page}.${where} Work in that terminal with runTerminalCommand: run its own commands ` +
    '(ls, tree, cat, find, grep, search, versions, diff, and write, mv, cp, rm, mkdir, restore, and ' +
    '`wasm ./tool.wasm args` for a WASI program in the drive) yourself ' +
    'instead of asking the user to. They see every command; one that changes the drive waits for their yes. ' +
    'Use writeDriveFile for a whole file\'s new content (name its `drive`). Answer for a terminal: short, ' +
    'plain Markdown, code in fenced blocks, no openui-lang drawings, no wide tables. A change can be undone ' +
    'with `versions <file>` then `restore <file> <version>`; say so after you change something.' +
    (linux && linux.on
      ? ' The user turned on the experimental Linux machine: `linux <shell line>` runs a real program ' +
        '(a small Alpine Linux, busybox tools; this drive is its working folder and the only thing it sees), ' +
        'and the whole line goes to its shell, so pipes, && and > work there. Every `linux` line waits for ' +
        'their yes, so put the work in one line. It is slow at heavy computing. ' +
        (linux.others && linux.others.length
          ? `The user has ${linux.others.length} machines, each with its own disk and programs: ` +
            `${linux.others.join('; ')}. \`linux <line>\` runs on the terminal's machine (the default until the ` +
            'user switches it with `linux @name`), and `linux @name <line>` runs one line on another. On a machine ' +
            'with internet, `linux sudo apk add python3` installs a program. Pass `machine` to growLinuxMachine for ' +
            'one that isn\'t the default.'
          : (linux.net
              ? 'It can reach the internet (`linux sudo apk add python3` installs a program).'
              : 'It has no internet, so it can’t install programs; the user can allow that in Settings → Experimental.') +
            (linux.size ? ` It has ${linux.size}.` : '')) +
        ' When a line runs out of memory or disk, or needs more processors, growLinuxMachine asks the user to ' +
        'make it bigger; then run the line again.'
      : '')
  );
}

function cleanPrefs(prefs: any = {}) {
  const vision = {};
  for (const [model, on] of Object.entries(prefs?.vision || {})) {
    if (typeof model === 'string' && model && typeof on === 'boolean') vision[model] = on;
  }
  return {
    model: typeof prefs?.model === 'string' ? prefs.model : '',
    think: prefs?.think !== false,
    effort: typeof prefs?.effort === 'string' ? prefs.effort : '',
    // The user's "this model can see images", per model id.
    vision,
    // Auto mode (ADR-0055): ask only before sending data off this device.
    auto: prefs?.auto === true,
  };
}

export default {
  // opts: { model, think, effort, allowVision, auto, turnId, chatId, privateData } — the sidebar's own choices, the
  // id it steers this turn by, and the chat (session) it's in. The rest of a turn's options are set here: the stage, the tab lookup and
  // the context.
  chat(messages, opts: any = {}) {
    const shell = this.sender;
    const turnId = typeof opts.turnId === 'string' && opts.turnId ? opts.turnId : null;
    const chatId = typeof opts.chatId === 'string' && opts.chatId ? opts.chatId : null;
    // Asked from the drive terminal (nomad://webterm `ai`), not the sidebar.
    const terminal = opts.terminal && typeof opts.terminal === 'object' ? opts.terminal : null;
    const cwd = terminal && typeof terminal.cwd === 'string' ? terminal.cwd.slice(0, 2000) : '';
    // Asked with @Assistant in nomad://chat: a private answer about that channel or thread. Only
    // the chat page itself may ask this way.
    const inChat = opts.spaceChat ? spaceChatOf(opts.spaceChat) : null;
    if (opts.spaceChat && (!inChat || !/^nomad:\/\/chat(\/|$)/.test(shell?.getURL?.() || ''))) {
      return createChatStream(async () => {
        throw new Error('The assistant is asked from nomad://chat');
      });
    }
    const paneOf = terminal ? terminalPane : inChat ? ownPane : activePane;
    const pane = paneOf(shell);
    if (!pane) {
      return createChatStream(async () => {
        throw new Error('No active tab');
      });
    }

    return createChatStream(async (emitter, signal) => {
      const steering = createSteering();
      const key = turnId ? steerKey(shell, turnId) : null;
      if (key) steerings.set(key, steering);
      try {
        await runSidebarTurn(emitter, signal, steering);
      } finally {
        steering.close();
        if (key && steerings.get(key) === steering) steerings.delete(key);
      }
    });

    async function runSidebarTurn(emitter, signal, steering) {
      // An editor or explorer that shows the drive the AI wrote to reloads that file.
      emitter.on('tool', (e) => {
        if (e?.phase === 'write') notifyAgentHostOfWrite(paneOf(shell), e.drive, e.path);
      });

      const drive = await resolveActiveDrive(pane);
      let context = inChat
        ? await spaceChat.assistantContext(inChat.space, inChat.channel, inChat.thread)
        : terminal
          ? describeTerminal(pane, drive, cwd, await linuxFor(drive))
          : describeTab(pane, drive);
      if (isAgentHostApp(pane.url)) {
        const hostCtx = await callAgentHost(
          pane,
          'window.__nomadAiHost && window.__nomadAiHost.getAgentContext && window.__nomadAiHost.getAgentContext()'
        );
        if (hostCtx) context += `\n\nThe app in that tab says:\n${hostCtx}`;
        const ok = await callAgentHost(
          pane,
          'window.__nomadAiHost && window.__nomadAiHost.prepareForAgentRun ? window.__nomadAiHost.prepareForAgentRun() : true'
        );
        if (ok === false) throw new Error('Save your changes before running the assistant.');
      }

      await routeChat(messages, pane.webContents, emitter, {
        model: opts.model,
        think: opts.think,
        effort: opts.effort,
        allowVision: opts.allowVision,
        stage: 'sidebar',
        // Auto mode (ADR-0055), the sidebar's switch: what stays on the user's Devices is allowed
        // without asking. Not for the drive terminal, which has its own ask list, or the Space Chat.
        auto: opts.auto === true && !terminal && !inChat,
        // The sidebar renders charts, maps and other UI the model writes in openui-lang; the
        // terminal shows text.
        genUi: !terminal && !inChat,
        currentTab: () => currentTabOf(shell, paneOf),
        context,
        signal,
        steering,
        // Page control remembers "allow similar" per chat, in this window.
        pageChat: chatId ? `${shell.id}:${chatId}` : null,
        // What the AI saves with saveScratch stays for the chat's later turns (scratch.mjs).
        scratchScope: chatId
          ? `${terminal ? 'terminal' : inChat ? 'space-chat' : 'sidebar'}:${shell.id}:${chatId}`
          : null,
        // An earlier answer in this chat read the user's private data (ADR-0037). In the Space's
        // chat it always has: the context is the Space's messages.
        privateData: opts.privateData === true || !!inChat,
        // runTerminalCommand: the terminal runs the AI's commands where the user sees them.
        terminalRun: terminal ? makeTerminalRun(shell, emitter) : undefined,
        // What the AI makes or changes links back to this chat (ADR-0047). A chat is kept in
        // hyper://private/ of the window's Space (chat-store.js), so the Space goes with it.
        origin: chatId && !inChat
          ? { chat: chatId, space: await vaultApps.spaceKey({ sender: shell }).catch(() => undefined) }
          : null,
      });
    }
  },

  // The drive terminal's answer to a command the AI ran there (makeTerminalRun): { ok, output },
  // { declined } or { refused }. Only the terminal that was asked can answer.
  async terminalResult(id, result) {
    const done = terminalRuns.get(`${this.sender?.id}:${id}`);
    if (!done) return false;
    done(result && typeof result === 'object' ? result : {});
    return true;
  },

  // A message the user sent while turn `turnId` runs. true when the turn will read it at its next
  // step; false when it can't (it ended, it runs on another Device): the sidebar then sends it as
  // the next turn. A `steer` event on the chat stream says when the model got it.
  async steer(turnId, id, text) {
    const steering = steerings.get(steerKey(this.sender, turnId));
    return steering ? steering.push(id, text) : false;
  },

  // Sends a waiting message now: the model call in flight stops, and the turn reads the message
  // before its next one (steering.mjs now()). false when the turn already read it.
  async steerNow(turnId, id) {
    const steering = steerings.get(steerKey(this.sender, turnId));
    return steering ? steering.now(id) : false;
  },

  // Takes back a message the turn hasn't read yet. false when it already has.
  async unsteer(turnId, id) {
    const steering = steerings.get(steerKey(this.sender, turnId));
    return steering ? steering.remove(id) : false;
  },

  async listModels() {
    return aiAPI.listModels();
  },

  // nomad.ai.modelInfo, plus `images`: whether the model can see pictures the user attaches
  // (true, false, or null when this computer can't tell; the sidebar's Vision switch decides then).
  // '' is the default model.
  async modelInfo(model) {
    const info = await aiAPI.modelInfo(model);
    const { runtime, model: fallback } = await getActiveRuntime();
    if (runtime?.kind === 'claude' || runtime?.kind === 'cursor') return { ...info, images: true };
    const probe = model ? info : fallback ? await aiAPI.modelInfo(fallback) : null;
    return { ...info, images: probe?.probed ? probe.vision === true : null };
  },

  async listTools(opts: any = {}) {
    const pane = activePane(this.sender);
    return aiAPI.listTools.call({ sender: pane?.webContents }, opts);
  },

  // { url, writable } for the Drive the active tab is really about — lets the sidebar start a Draft
  // for it, and find the editor/explorer's Drive, not those tabs' own nomad://editor URL.
  async getActiveDriveInfo() {
    const pane = activePane(this.sender);
    if (!pane) return { url: null, writable: false };
    return resolveActiveDrive(pane);
  },

  // Mirrors the 'tool'/'write' event tap in chat() above, for writes that happen OUTSIDE a chat
  // turn — specifically the sidebar's "Revert this turn" button, which writes directly via
  // nomad.fs rather than through executeTool, so there's no tool event for chat() to tap.
  async notifyAgentWroteFile(path, drive) {
    await notifyAgentHostOfWrite(activePane(this.sender), drive, path);
  },

  // `running` marks the chat of a Job run that is going on now (job-chat.js).
  async listSessions() {
    const rows = await chatStore.listSessions(this.sender);
    return rows.map((r) => ({ ...r, running: jobChat.isLive(r.id) }));
  },

  async loadSession(sessionId) {
    const data = await chatStore.loadSession(this.sender, sessionId);
    return data ? { ...data, running: jobChat.isLive(sessionId) } : data;
  },

  // A Job run the user watches, as it happens (job-chat.js): the same events as chat(), from the
  // run's start. Closing it stops following, not the run; stopJob() stops the run.
  followJob(sessionId) {
    return createChatStream((emitter, signal) => jobChat.follow(String(sessionId || ''), emitter, signal));
  },

  async stopJob(sessionId) {
    return jobChat.stop(String(sessionId || ''));
  },

  newSession() {
    return chatStore.newSessionId();
  },

  async saveSession(sessionId, data) {
    return chatStore.saveSession(this.sender, sessionId, data);
  },

  async deleteSession(sessionId) {
    return chatStore.deleteSession(this.sender, sessionId);
  },

  async getLastSessionId() {
    return chatStore.getLastSessionId(this.sender);
  },

  // Pin to Home under a drawing (ADR-0048): the program becomes a card on the home page of the
  // window's Space, linked back to the chat it was drawn in. Returns { id, title }.
  async pinToHome(opts: any = {}) {
    const space = await vaultApps.spaceKey({ sender: this.sender }).catch(() => null);
    const chatId = typeof opts.chatId === 'string' && opts.chatId ? opts.chatId : null;
    const card = await homeLayout.pinCard(
      space,
      { source: opts.source, title: typeof opts.title === 'string' ? opts.title : undefined },
      chatId ? { stage: 'sidebar', chat: chatId, space: space || undefined } : null
    );
    return { id: card.id, title: card.title };
  },

  // A Query in a drawing (live cards, shared/home-live.mjs), answered from the window's Space as
  // the home page would, so a live card shows its data before it is pinned. The data goes to the
  // sidebar's screen only; the model never sees it.
  async liveQuery(source, args = {}) {
    return homeLive.query({ sender: this.sender }, String(source), args);
  },

  // Create Job on a Job the assistant suggested (app/lib/ai-suggestions.ts): the user's click is
  // their yes to all the card showed, so it is saved as it is, with no prompt. It runs on this
  // computer and reads the window's Space; posts to this chat when the card said so. The secrets
  // the card named that the user has are let to the Job. Returns { id, title, url, missing }:
  // `missing` are the secrets it named that the user doesn't have yet.
  async acceptSuggestion(suggestion, opts: any = {}) {
    const s = cleanSuggestion(suggestion);
    if (!s || s.kind !== 'job') throw new Error('That isn’t a Job to make');
    const space = await vaultApps.spaceKey({ sender: this.sender }).catch(() => null);
    const chatId = typeof opts.chatId === 'string' && opts.chatId ? opts.chatId : null;
    const chat =
      s.postHere && chatId && space
        ? { id: chatId, space, title: (await chatStore.findSession(this.sender, chatId).catch(() => null))?.title || '' }
        : null;
    if (s.postHere && !chat) throw new Error('This chat isn’t saved yet, so a Job can’t post in it. Send a message first.');
    const rec: any = await jobs.save(jobFields(s, { chat, space }));
    const missing = [];
    for (const name of s.secrets) {
      if (await secretStore.get(name).catch(() => null)) await secretStore.setJobGrant(name, rec.id, true).catch(() => {});
      else missing.push(name);
    }
    return { id: rec.id, title: rec.title, url: jobLink(rec.id), missing };
  },

  // Which of these secrets the user has saved, { NAME: true | false }: a secret card says Added once
  // its secret is there. Names only; nothing else about a secret.
  async secretStatus(names = []) {
    const out = {};
    for (const n of (Array.isArray(names) ? names : []).slice(0, 20)) {
      const name = String(n || '');
      out[name] = !!(await secretStore.get(name).catch(() => null))?.hasValue;
    }
    return out;
  },

  async getPrefs() {
    return cleanPrefs((await settingsDb.get(PREFS_SETTING)) as any);
  },

  async savePrefs(prefs) {
    await settingsDb.set(PREFS_SETTING, cleanPrefs(prefs));
  },
};
