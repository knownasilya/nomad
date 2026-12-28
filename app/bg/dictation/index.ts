// Dictation on desktop: the AI Sidebar's microphone types what the user says, recognized on this
// computer by TinyASR. The shell window records 16 kHz audio and pushes it here in 100 ms pieces;
// this module keeps the files (files.ts), runs the engine in a utility process (worker.ts, forked as
// worker.build.js, ended IDLE_MS after the last session), and streams each session's events back to
// the page that started it. Rules: lib/dictation.ts (shared with the phone) and lib/dictation-engine.ts.
// Nothing is downloaded until the user says yes in the sidebar; the files come from TinyASR's
// repository at one commit and are checked against pinned hashes.

import { app, net, systemPreferences, utilityProcess, type UtilityProcess, type WebContents } from 'electron';
import { EventEmitter } from 'events';
import { join } from 'path';
import * as settingsDb from '../dbs/settings';
import { createFiles, type Files } from './files';
import { LANGUAGES, dictationLanguage, languageByCode, packById } from '../../lib/dictation';
import {
  IDLE_MS,
  MAX_SESSION_MS,
  audioPiece,
  filesFor,
  missingFiles,
  totalBytes,
} from '../../lib/dictation-engine';

export const WORKER = 'bg/dictation/worker.build.js';
const SETTING = 'dictation_language';

// (module (func (result v128) v128.const 0 i32x4.relaxed_trunc_f32x4_s)): does this V8 have relaxed SIMD?
const RELAXED_PROBE = new Uint8Array([
  0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 1, 5, 1, 0x60, 0, 1, 0x7b, 3, 2, 1, 0, 0x0a, 0x19, 1, 0x17, 0, 0xfd,
  0x0c, ...new Array(16).fill(0), 0xfd, 0x81, 0x02, 0x0b,
]);
const relaxed = (() => {
  try {
    return WebAssembly.validate(RELAXED_PROBE);
  } catch {
    return false;
  }
})();

let files: Files | null = null;
const filesHere = () => (files ||= createFiles(join(app.getPath('userData'), 'dictation'), (u, i) => net.fetch(u, i)));

export const events = new EventEmitter();
events.setMaxListeners(100);

// The download going on, if any: one at a time, shared by whoever asks.
let download: { lang: string; received: number; total: number; promise: Promise<void>; abort: AbortController } | null = null;

type Session = {
  id: string;
  sender: WebContents;
  emitter: EventEmitter;
  timer: NodeJS.Timeout;
  onGone: () => void;
  done: () => void;
};
const sessions = new Map<string, Session>();
let child: UtilityProcess | null = null;
let idleTimer: NodeJS.Timeout | null = null;

function computerLocales(): string[] {
  try {
    const l = app.getPreferredSystemLanguages();
    if (l && l.length) return l;
  } catch {}
  return [app.getLocale()];
}

/** The language dictation uses: the one picked, else the computer's, else English. */
export async function currentLanguage(): Promise<string> {
  const picked = await settingsDb.get(SETTING).catch(() => '');
  return dictationLanguage(typeof picked === 'string' ? picked : '', computerLocales());
}

export async function status() {
  const fs = filesHere();
  const installed = await fs.list();
  const sizes = await fs.sizes();
  const lang = await currentLanguage();
  const picked = (await settingsDb.get(SETTING).catch(() => '')) || '';
  const missing = missingFiles(lang, installed, relaxed);
  return {
    language: lang,
    languageName: languageByCode(lang)?.name || lang,
    picked: typeof picked === 'string' ? picked : '',
    auto: dictationLanguage('', computerLocales()),
    languages: LANGUAGES.map((l) => ({ code: l.code, name: l.name, pack: l.pack })),
    // Speech models here: { id, langs (names), bytes }.
    packs: installed
      .filter((n) => n.endsWith('.tzf'))
      .map((n) => {
        const id = n.slice(0, -4);
        return {
          id,
          names: (packById(id)?.langs || [])
            .map((c) => languageByCode(c)?.name)
            .filter((x, i, a): x is string => !!x && a.indexOf(x) === i),
          bytes: sizes[n] || 0,
        };
      }),
    ready: missing.length === 0,
    needBytes: totalBytes(missing),
    downloading: download ? { lang: download.lang, received: download.received, total: download.total } : null,
  };
}

export async function setLanguage(code: string) {
  if (code && !languageByCode(code)) throw new Error('Dictation doesn’t know that language');
  await settingsDb.set(SETTING, code || '');
  events.emit('changed');
}

/** Download what a language needs (the engine, Silero VAD, its model). Resolves when all are here. */
export function prepare(lang?: string): Promise<void> {
  if (download) return download.promise;
  const abort = new AbortController();
  const d = { lang: '', received: 0, total: 0, abort, promise: Promise.resolve() };
  download = d;
  d.promise = (async () => {
    const code = lang && languageByCode(lang) ? lang : await currentLanguage();
    d.lang = code;
    const fs = filesHere();
    const need = missingFiles(code, await fs.list(), relaxed);
    d.total = totalBytes(need);
    let done = 0;
    events.emit('changed');
    for (const f of need) {
      await fs.download(
        f,
        (received) => {
          d.received = done + Math.min(received, f.bytes);
          events.emit('download', { lang: code, received: d.received, total: d.total });
        },
        abort.signal
      );
      done += f.bytes;
    }
  })().finally(() => {
    if (download === d) download = null;
    events.emit('changed');
  });
  return d.promise;
}

export function stopDownload() {
  download?.abort.abort();
}

/** Remove a speech model (the engine and VAD stay: they're small and every language needs them). */
export async function removePack(id: string) {
  if (!packById(id)) throw new Error('Not a speech model');
  await filesHere().remove(`${id}.tzf`);
  events.emit('changed');
}

/** macOS asks the user once for the microphone; elsewhere the answer is the page's own. */
export async function microphone(): Promise<boolean> {
  if (process.platform !== 'darwin') return true;
  try {
    if (systemPreferences.getMediaAccessStatus('microphone') === 'granted') return true;
    return await systemPreferences.askForMediaAccess('microphone');
  } catch {
    return false;
  }
}

function ensureChild(): UtilityProcess {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = null;
  if (child) return child;
  const proc = utilityProcess.fork(join(app.getAppPath(), WORKER), [], {
    serviceName: 'nomad-dictation',
    stdio: 'ignore',
  });
  child = proc;
  proc.on('message', onMessage);
  proc.once('exit', () => {
    if (child === proc) child = null;
    for (const s of [...sessions.values()]) {
      s.emitter.emit('error', { message: 'Dictation stopped unexpectedly' });
      finish(s.id, 'error');
    }
  });
  return proc;
}

function idleLater() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    idleTimer = null;
    if (sessions.size === 0 && child) {
      child.kill();
      child = null;
    }
  }, IDLE_MS);
}

function finish(id: string, reason: string, words?: unknown[]) {
  const s = sessions.get(id);
  if (!s) return;
  sessions.delete(id);
  limitReason.delete(id);
  clearTimeout(s.timer);
  s.sender.removeListener('destroyed', s.onGone);
  if (words && words.length) s.emitter.emit('words', { events: words });
  s.emitter.emit('end', { reason });
  s.done();
  if (sessions.size === 0) idleLater();
}

function onMessage(msg: any) {
  if (!msg || typeof msg !== 'object') return;
  const s = sessions.get(String(msg.id));
  if (!s) return;
  if (msg.type === 'started') s.emitter.emit('started', {});
  else if (msg.type === 'events') s.emitter.emit('words', { events: msg.events });
  else if (msg.type === 'error') s.emitter.emit('error', { message: String(msg.message || 'Dictation failed') });
  else if (msg.type === 'ended') finish(s.id, reasonFor(s.id, String(msg.reason || 'stopped')), msg.events);
}

/**
 * Run a session for the page `sender`, on `emitter`: 'started', then 'words' { events } as the user
 * speaks, 'error' { message }, and 'end' { reason: stopped | cancelled | limit | error }. Resolves
 * when it ends. A newer session ends the one before (the engine runs one at a time).
 */
export async function start(sender: WebContents, id: string, lang: string | undefined, emitter: EventEmitter): Promise<void> {
  const code = lang && languageByCode(lang) ? lang : await currentLanguage();
  const fs = filesHere();
  const installed = await fs.list();
  const f = filesFor(code, installed, relaxed);
  if (!f || missingFiles(code, installed, relaxed).length) throw new Error('The speech model isn’t on this computer yet');
  if (sessions.has(id)) throw new Error('That dictation session is already running');
  for (const other of [...sessions.values()]) {
    child?.postMessage({ type: 'cancel', id: other.id });
    finish(other.id, 'cancelled');
  }
  await new Promise<void>((done) => {
    const onGone = () => cancel(id);
    const timer = setTimeout(() => stop(id, 'limit'), MAX_SESSION_MS);
    sessions.set(id, { id, sender, emitter, timer, onGone, done });
    sender.once('destroyed', onGone);
    ensureChild().postMessage({
      type: 'start',
      id,
      lang: code,
      engine: fs.path(f.engine.name),
      model: fs.path(f.model.name),
      vad: fs.path(f.vad.name),
    });
  });
}

export function push(sender: WebContents, id: string, pcm: unknown) {
  const s = sessions.get(id);
  if (!s || s.sender !== sender || !child) return false;
  const a = audioPiece(pcm);
  if (!a) return false;
  child.postMessage({ type: 'push', id, pcm: a });
  return true;
}

// A stop the session limit asked for ends as `limit`, not `stopped`.
const limitReason = new Map<string, string>();
export function stop(id: string, reason = 'stopped') {
  if (!sessions.has(id) || !child) return;
  if (reason !== 'stopped') limitReason.set(id, reason);
  child.postMessage({ type: 'finish', id });
}

export function cancel(id: string) {
  if (!sessions.has(id)) return;
  child?.postMessage({ type: 'cancel', id });
  finish(id, 'cancelled');
}

export function ownedBy(id: string, sender: WebContents) {
  return sessions.get(id)?.sender === sender;
}

function reasonFor(id: string, reason: string) {
  const r = limitReason.get(id);
  limitReason.delete(id);
  return r || reason;
}
