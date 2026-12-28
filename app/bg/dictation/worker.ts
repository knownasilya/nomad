// Dictation's process: a utility process that runs TinyASR's WebAssembly (engine.ts). index.ts forks
// worker.build.js (scripts/build.js bundles this file) and is the only thing it talks to. One
// session at a time; a newer one ends the older. The engine and model stay loaded until index.ts
// ends the process, a few minutes after the last session.
//
// In:  { type: 'start', id, lang, engine, model, vad }  (paths of files bg/dictation/files.ts checked)
//      { type: 'push', id, pcm }  (Float32Array, 16 kHz)   { type: 'finish', id }   { type: 'cancel', id }
// Out: { type: 'started', id }   { type: 'events', id, events }   { type: 'error', id, message }
//      { type: 'ended', id, reason: 'stopped' | 'cancelled' | 'error', events? }

import { readFileSync } from 'fs';
import { createEngine, type Engine } from './engine';
import { audioPiece } from '../../lib/dictation-engine';

const parent: any = (process as any).parentPort;
const post = (msg: Record<string, unknown>) => parent.postMessage(msg);

let engine: Engine | null = null;
let enginePath = '';
let modelKey = '';
let current: { id: string; session: number } | null = null;

function end(reason: 'stopped' | 'cancelled' | 'error', events?: unknown[]) {
  if (!current || !engine) return;
  const { id, session } = current;
  current = null;
  try {
    engine.free(session);
  } catch {}
  post({ type: 'ended', id, reason, events: events || [] });
}

function fail(id: string, err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  post({ type: 'error', id, message });
  if (current && current.id === id) end('error');
  else post({ type: 'ended', id, reason: 'error', events: [] });
}

function start(msg: any) {
  const id = String(msg.id || '');
  if (current) end('cancelled');
  try {
    if (!engine || enginePath !== msg.engine) {
      engine = createEngine(readFileSync(msg.engine));
      enginePath = msg.engine;
      modelKey = '';
    }
    const key = `${msg.model}\n${msg.vad}`;
    if (modelKey !== key) {
      engine.load(readFileSync(msg.model), readFileSync(msg.vad));
      modelKey = key;
    }
    current = { id, session: engine.start(String(msg.lang || '')) };
    post({ type: 'started', id });
  } catch (err) {
    fail(id, err);
  }
}

parent.on('message', (e: any) => {
  const msg = e && e.data;
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'start') return start(msg);
  if (!current || current.id !== msg.id || !engine) return;
  try {
    if (msg.type === 'push') {
      const pcm = audioPiece(msg.pcm);
      if (!pcm) return;
      const events = engine.push(current.session, pcm);
      if (events.length) post({ type: 'events', id: current.id, events });
    } else if (msg.type === 'finish') {
      end('stopped', engine.finish(current.session));
    } else if (msg.type === 'cancel') {
      end('cancelled');
    }
  } catch (err) {
    fail(current ? current.id : String(msg.id), err);
  }
});
