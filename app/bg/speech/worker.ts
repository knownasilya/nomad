// Reading aloud's process: a utility process that unpacks the downloads (install.ts) and turns text
// into speech with sherpa-onnx's Node addon, loaded from <userData>/speech. index.ts forks
// worker.build.js (scripts/build.js bundles this file) and is the only thing it talks to. It works
// through its messages one at a time; the model stays loaded until index.ts ends the process.
//
// In:  { type: 'unpack', id, part, archive, root }   { type: 'say', id, root, text, lang, voice, speed }
//      { type: 'skip', id }  (a sentence nobody waits for any more)
// Out: { type: 'done', id }   { type: 'speech', id, pcm (ArrayBuffer, 16-bit), sampleRate }
//      { type: 'error', id, message }

import { createRequire } from 'module';
import { join } from 'path';
import os from 'os';
import { unpack } from './install';
import { ENGINE_VERSION, MODEL, STEPS, toInt16 } from '../../lib/speech';

const parent: any = (process as any).parentPort;
const post = (msg: Record<string, unknown>) => parent.postMessage(msg);

let addon: any = null;
let handle: any = null;

function engine(root: string) {
  if (handle) return handle;
  const file = join(root, `engine-${ENGINE_VERSION}`, 'sherpa-onnx.node');
  addon ||= createRequire(file)(file);
  const at = (f: string) => join(root, MODEL.dir, f);
  handle = addon.createOfflineTts({
    model: {
      supertonic: {
        durationPredictor: at('duration_predictor.int8.onnx'),
        textEncoder: at('text_encoder.int8.onnx'),
        vectorEstimator: at('vector_estimator.int8.onnx'),
        vocoder: at('vocoder.int8.onnx'),
        ttsJson: at('tts.json'),
        unicodeIndexer: at('unicode_indexer.bin'),
        voiceStyle: at('voice.bin'),
      },
      numThreads: Math.max(1, Math.min(4, Math.floor(os.cpus().length / 2))),
      debug: 0,
      provider: 'cpu',
    },
    maxNumSentences: 1,
  });
  return handle;
}

const queue: any[] = [];
let busy = false;

async function run() {
  if (busy) return;
  busy = true;
  while (queue.length) {
    const msg = queue.shift();
    try {
      if (msg.type === 'unpack') {
        await unpack(msg.part, msg.archive, msg.root);
        post({ type: 'done', id: msg.id });
      } else if (msg.type === 'warm') {
        engine(msg.root);
        post({ type: 'done', id: msg.id });
      } else if (msg.type === 'say') {
        const tts = engine(msg.root);
        // Node's own memory (enableExternalBuffer: false): Electron refuses a buffer from outside.
        const r = addon.offlineTtsGenerateWithConfig(tts, {
          text: msg.text,
          enableExternalBuffer: false,
          generationConfig: { sid: msg.voice, speed: msg.speed, numSteps: STEPS, extra: { lang: msg.lang } },
        });
        if (!r?.samples?.length) throw new Error('No speech came out');
        post({ type: 'speech', id: msg.id, pcm: toInt16(r.samples).buffer, sampleRate: r.sampleRate });
      }
    } catch (err: any) {
      post({ type: 'error', id: msg.id, message: String(err?.message || err) });
    }
    // Let a 'skip' that came meanwhile be read before the next one starts.
    await new Promise((r) => setImmediate(r));
  }
  busy = false;
}

parent.on('message', (e: any) => {
  const msg = e && e.data;
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'skip') {
    const i = queue.findIndex((m) => m.id === msg.id);
    if (i >= 0) queue.splice(i, 1);
    return;
  }
  queue.push(msg);
  run();
});
