// Nomad's own film reader (./film.c): FFmpeg as WebAssembly in a worker, for what the browser and
// mediabunny can't read. Started only for a film that needs it.

import type { Cue, Item, Opened, Sub } from './reader';

declare const nomad: any;

let parts: Promise<{ script: string; wasm: ArrayBuffer }> | null = null;
function loadParts() {
  parts ||= (async () => {
    const script = 'nomad://assets/js/film-engine.build.js';
    const wasm = 'nomad://assets/js/film.wasm';
    const [s, w] = await Promise.all([fetch(script), fetch(wasm)]);
    if (!s.ok || !w.ok) throw new Error('The film reader is missing');
    // The TV app keeps its page's files as text, so there it is gzip in base64.
    const bytes = wasm.endsWith('.b64') ? await unpack(await w.text()) : await w.arrayBuffer();
    return { script: URL.createObjectURL(new Blob([await s.text()], { type: 'text/javascript' })), wasm: bytes };
  })();
  parts.catch(() => (parts = null));
  return parts;
}

async function unpack(text: string) {
  const gz = Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
  return new Response(new Blob([gz]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}

export class Engine {
  info!: Opened;
  subs: Sub[] = [];
  private worker: Worker;
  private calls = new Map<number, { ok: (v: any) => void; no: (e: Error) => void }>();
  private n = 0;

  private constructor(script: string) {
    this.worker = new Worker(script);
    this.worker.onmessage = ({ data }) => {
      const c = this.calls.get(data.id);
      this.calls.delete(data.id);
      if (data.error) c?.no(new Error(data.error));
      else c?.ok(data.result);
    };
    this.worker.onerror = (e) => {
      for (const c of this.calls.values()) c.no(new Error(e.message || 'The film reader stopped'));
      this.calls.clear();
    };
  }

  /** The film `id`, whose bytes are at `url`. */
  static async open(id: string, url: string, want: 'sound' | 'all' | 'subtitles'): Promise<Engine> {
    const [{ script, wasm }, first] = await Promise.all([loadParts(), nomad.vault.assetChunk(id, { start: 0, length: 1 })]);
    if (!first) throw new Error('This file isn’t here yet.');
    const e = new Engine(script);
    try {
      const got = await e.call('open', { url: new URL(url, location.href).href, size: first.size, want: { sound: 2, all: 3, subtitles: 4 }[want], wasm });
      if (want === 'subtitles') e.subs = got;
      else e.info = got;
      return e;
    } catch (err) {
      e.close();
      throw err;
    }
  }

  private call(op: string, m: object = {}): Promise<any> {
    const id = ++this.n;
    return new Promise((ok, no) => {
      this.calls.set(id, { ok, no });
      this.worker.postMessage({ id, op, ...m });
    });
  }

  /** Pictures and sound from `at`, in the file's order, while `on()`. */
  async *items(at: number, on: () => boolean): AsyncGenerator<Item> {
    await this.call('seek', { at });
    if (!on()) return;
    let next = this.call('next', { from: at });
    for (;;) {
      const { items, end } = await next;
      if (!on()) return;
      // The next batch is made while this one is put to use.
      if (!end) (next = this.call('next', { from: at })).catch(() => {});
      for (const it of items) yield it;
      if (end || !on()) return;
    }
  }

  /** Read the nth subtitles from `at`; then each call goes at least `seconds` further. */
  startSub(n: number, at: number): Promise<void> {
    return this.call('startSub', { n, at });
  }
  nextCues(seconds: number): Promise<{ cues: Cue[]; to: number }> {
    return this.call('nextCues', { seconds });
  }

  close() {
    this.worker.terminate();
    for (const c of this.calls.values()) c.no(new Error('closed'));
    this.calls.clear();
  }
}
