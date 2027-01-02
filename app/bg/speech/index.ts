// Reading aloud on desktop: text in, speech out, made on this computer (lib/speech.ts). This module
// keeps the downloads in <userData>/speech, runs the engine in a utility process (worker.ts, forked
// as worker.build.js, ended IDLE_MS after the last sentence) and hands each sentence's samples back.
// Nothing is downloaded until the user says yes on the page that reads (nomad://tv).

import { app, net, utilityProcess, type UtilityProcess, type WebContents } from 'electron';
import { EventEmitter } from 'events';
import { promises as fs } from 'fs';
import { join } from 'path';
import * as settingsDb from '../dbs/settings';
import { createFiles, type Files } from '../dictation/files';
import {
  IDLE_MS,
  MAX_TEXT,
  SPEEDS,
  VOICES,
  knownDownload,
  partsFor,
  speechLang,
  speedOf,
  voiceIndex,
  type SpeechPart,
} from '../../lib/speech';

export const WORKER = 'bg/speech/worker.build.js';

const root = () => join(app.getPath('userData'), 'speech');
let files: Files | null = null;
const filesHere = () => (files ||= createFiles(root(), (u, i) => net.fetch(u, i), knownDownload));
const parts = partsFor(`${process.platform}-${process.arch}`);

export const events = new EventEmitter();
events.setMaxListeners(100);

let download: { received: number; total: number; unpacking: boolean; promise: Promise<void>; abort: AbortController } | null = null;

type Waiting = { ok: (v: any) => void; no: (err: Error) => void; sender?: WebContents };
const waiting = new Map<string, Waiting>();
let child: UtilityProcess | null = null;
let idleTimer: NodeJS.Timeout | null = null;
let nextId = 1;

// A part is here once its folder has its real name: install.ts renames it when every file is in.
async function missing(): Promise<SpeechPart[]> {
  const out: SpeechPart[] = [];
  for (const p of parts || []) {
    const here = await fs.stat(join(root(), p.dir)).then((s) => s.isDirectory()).catch(() => false);
    if (!here) out.push(p);
  }
  return out;
}

const total = (list: SpeechPart[]) => list.reduce((n, p) => n + p.bytes, 0);

export async function status() {
  const need = await missing();
  return {
    supported: !!parts,
    ready: !!parts && need.length === 0,
    needBytes: total(need),
    downloading: download ? { received: download.received, total: download.total, unpacking: download.unpacking } : null,
    voice: VOICES[voiceIndex(await settingsDb.get('speech_voice').catch(() => ''))].id,
    speed: speedOf(await settingsDb.get('speech_speed').catch(() => 1)),
    voices: VOICES,
    speeds: SPEEDS,
  };
}

export async function setVoice(id: unknown) {
  await settingsDb.set('speech_voice', VOICES[voiceIndex(id)].id);
  events.emit('changed');
}

export async function setSpeed(v: unknown) {
  await settingsDb.set('speech_speed', speedOf(v));
  events.emit('changed');
}

/** Download the engine and the voice, and unpack them. Resolves when it can read aloud. */
export function prepare(): Promise<void> {
  if (!parts) return Promise.reject(new Error('Nomad can’t read aloud on this kind of computer yet'));
  if (download) return download.promise;
  const abort = new AbortController();
  const d = { received: 0, total: 0, unpacking: false, abort, promise: Promise.resolve() };
  download = d;
  const tell = () => events.emit('download', { received: d.received, total: d.total, unpacking: d.unpacking });
  d.promise = (async () => {
    const need = await missing();
    d.total = total(need);
    events.emit('changed');
    let done = 0;
    const store = filesHere();
    for (const p of need) {
      d.unpacking = false;
      await store.download(
        p,
        (received) => {
          d.received = done + Math.min(received, p.bytes);
          tell();
        },
        abort.signal,
      );
      done += p.bytes;
      d.received = done;
      d.unpacking = true;
      tell();
      await ask({ type: 'unpack', part: p, archive: store.path(p.name), root: root() });
      await store.remove(p.name);
      if (abort.signal.aborted) throw new Error('Download stopped');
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

/** Take the voice off this computer. */
export async function remove() {
  if (download) throw new Error('The voice is still downloading');
  endChild();
  await fs.rm(root(), { recursive: true, force: true });
  events.emit('changed');
}

function endChild() {
  const proc = child;
  child = null;
  proc?.kill();
  for (const [id, w] of waiting) {
    waiting.delete(id);
    w.no(new Error('Reading aloud stopped'));
  }
}

function ensureChild(): UtilityProcess {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = null;
  if (child) return child;
  const proc = utilityProcess.fork(join(app.getAppPath(), WORKER), [], {
    serviceName: 'nomad-speech',
    stdio: 'ignore',
    // The engine is a library signed by someone else: macOS loads one only in this kind of helper.
    allowLoadingUnsignedLibraries: true,
  });
  child = proc;
  proc.on('message', (msg: any) => {
    const w = waiting.get(String(msg?.id));
    if (!w) return;
    waiting.delete(String(msg.id));
    if (msg.type === 'error') w.no(new Error(String(msg.message || 'Reading aloud failed')));
    else w.ok(msg);
    if (!waiting.size) idleLater();
  });
  proc.once('exit', () => {
    if (child !== proc) return;
    endChild();
  });
  return proc;
}

function idleLater() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    idleTimer = null;
    if (!waiting.size) endChild();
  }, IDLE_MS);
}

function ask(msg: Record<string, unknown>, sender?: WebContents): Promise<any> {
  const id = `s${nextId++}`;
  const proc = ensureChild();
  return new Promise((ok, no) => {
    waiting.set(id, { ok, no, sender });
    proc.postMessage({ ...msg, id });
  });
}

/** Load the voice before it is needed: it takes some seconds, which a page spends opening its file. */
export async function warm() {
  if (!parts || (await missing()).length) return;
  await ask({ type: 'warm', root: root() });
}

/** One sentence as speech: { pcm (16-bit samples, an ArrayBuffer), sampleRate }. */
export async function say(sender: WebContents, { text, lang }: { text?: unknown; lang?: unknown } = {}) {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT);
  if (!t) throw new Error('There’s nothing to read');
  if (!parts || (await missing()).length) throw new Error('The voice isn’t on this computer yet');
  const s = await status();
  const r = await ask({ type: 'say', root: root(), text: t, lang: speechLang(lang), voice: voiceIndex(s.voice), speed: s.speed }, sender);
  return { pcm: r.pcm, sampleRate: r.sampleRate };
}

/** Drop the sentences a page asked for and hasn't got yet (it moved on, or changed the voice). */
export function hush(sender: WebContents) {
  for (const [id, w] of waiting) {
    if (w.sender !== sender) continue;
    waiting.delete(id);
    child?.postMessage({ type: 'skip', id });
    w.no(new Error('Skipped'));
  }
  if (child && !waiting.size) idleLater();
}
