// The AI Sidebar's microphone (bg/dictation): records the microphone at 16 kHz in an AudioWorklet
// (dictation-capture.js), sends it to the background process in 100 ms pieces, and turns TinyASR's
// events into text in the message box, at the cursor, as the user speaks (lib/dictation.ts, the
// phone's rules). The sidebar draws the state; this owns the recording and the session. TV mode
// (userland/tv) uses it too, so the page's nomad.dictation is passed in.

import {
  EMPTY_TRANSCRIPT,
  applyEvents,
  levelRing,
  megabytes,
  spliceDictation,
  transcriptText,
  type Transcript,
} from '../../lib/dictation';
import { rms } from '../../lib/dictation-engine';

export type DictationState = 'idle' | 'offer' | 'downloading' | 'preparing' | 'listening' | 'finishing';

export interface DictationHost {
  /** The message box's text and selection now. */
  field(): { value: string; start: number; end: number };
  /** Put text in the message box, with the cursor at `cursor`. */
  write(value: string, cursor: number): void;
  /** Something to draw changed. */
  changed(): void;
  toast(text: string): void;
}

export interface DictationOffer {
  language: string;
  languageName: string;
  bytes: number;
}

/** nomad.dictation, with watch() and start() as event targets that can be closed. */
export interface DictationApi {
  status(): Promise<any>;
  prepare(lang?: string): Promise<void>;
  stopDownload(): Promise<void>;
  microphone(): Promise<boolean>;
  watch(): any;
  start(id: string, lang?: string): any;
  push(id: string, pcm: ArrayBuffer): Promise<unknown>;
  stop(id: string): Promise<void>;
  cancel(id: string): Promise<void>;
}

export class Dictation {
  state: DictationState = 'idle';
  level = 0;
  pct: number | null = null;
  offer: DictationOffer | null = null;
  languageName = '';
  private id = '';
  private host: DictationHost;
  private api: DictationApi;
  private events: any = null;
  private watcher: any = null;
  private media: MediaStream | null = null;
  private ctx: AudioContext | null = null;
  private transcript: Transcript = EMPTY_TRANSCRIPT;
  private base = { value: '', start: 0, end: 0 };
  private shown = '';
  private waiting: Float32Array[] = [];
  private started = false;

  constructor(host: DictationHost, api: DictationApi) {
    this.host = host;
    this.api = api;
  }

  get active() {
    return this.state === 'listening' || this.state === 'finishing';
  }

  /** What the button says. */
  label(): string {
    if (this.state === 'listening') return 'Stop dictation';
    if (this.state === 'finishing') return 'Finishing dictation';
    if (this.state === 'downloading')
      return `Downloading the speech model${this.pct != null ? `, ${this.pct}%` : ''}. Click to stop`;
    if (this.state === 'preparing') return 'Getting dictation ready';
    return this.languageName ? `Dictate in ${this.languageName}` : 'Dictate';
  }

  /** What an empty message box can say meanwhile. */
  hint(): string | null {
    if (this.state === 'listening') return 'Listening…';
    if (this.state === 'finishing') return 'Finishing…';
    if (this.state === 'downloading')
      return `Downloading the speech model${this.pct != null ? `, ${this.pct}%` : ''}…`;
    if (this.state === 'preparing') return 'Getting dictation ready…';
    return null;
  }

  async refresh() {
    try {
      const s = await this.api.status();
      this.languageName = s.languageName;
      if (s.downloading && this.state === 'idle') this.follow();
      this.host.changed();
    } catch {}
  }

  /** The button: start, stop, or stop a download. */
  async toggle() {
    if (this.state === 'listening') return this.stop();
    if (this.state === 'downloading') return void this.api.stopDownload();
    if (this.state === 'idle') return this.start();
  }

  async start() {
    if (this.state !== 'idle') return;
    this.state = 'preparing';
    this.host.changed();
    let s: any;
    try {
      s = await this.api.status();
    } catch (e: any) {
      return this.fail(e);
    }
    this.languageName = s.languageName;
    if (!s.ready) {
      // Nothing is downloaded until the user says so.
      this.offer = { language: s.language, languageName: s.languageName, bytes: s.needBytes };
      this.state = 'offer';
      this.host.changed();
      return;
    }
    return this.record();
  }

  /** The user's answer to the download offer. */
  async answerOffer(yes: boolean) {
    const offer = this.offer;
    this.offer = null;
    if (!yes || !offer) {
      this.state = 'idle';
      this.host.changed();
      return;
    }
    this.state = 'downloading';
    this.pct = 0;
    this.follow();
    this.host.changed();
    try {
      await this.api.prepare(offer.language);
    } catch (e: any) {
      this.unfollow();
      this.state = 'idle';
      this.pct = null;
      this.host.changed();
      if (!/stopped/i.test(String(e?.message))) this.host.toast(`Couldn’t download the speech model: ${message(e)}`);
      return;
    }
    this.unfollow();
    this.pct = null;
    this.state = 'idle';
    return this.start();
  }

  offerText(): string {
    const o = this.offer;
    if (!o) return '';
    return (
      `Dictation runs on this computer, so what you say stays on it. ` +
      `${o.languageName} needs ${megabytes(o.bytes)} of speech recognition files, downloaded once from TinyASR.`
    );
  }

  private follow() {
    if (this.watcher) return;
    this.watcher = this.api.watch();
    this.watcher.addEventListener('download', (e: any) => {
      if (this.state === 'idle') this.state = 'downloading';
      this.pct = e.total > 0 ? Math.min(99, Math.floor((e.received / e.total) * 100)) : null;
      this.host.changed();
    });
  }

  private unfollow() {
    this.watcher?.close();
    this.watcher = null;
  }

  private async record() {
    this.state = 'preparing';
    this.host.changed();
    try {
      if (!(await this.api.microphone()))
        throw new Error('Nomad can’t use the microphone. Allow it in System Settings → Privacy & Security → Microphone.');
      this.media = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      try {
        this.ctx = new AudioContext({ sampleRate: 16000 });
      } catch {
        this.ctx = new AudioContext();
      }
      await this.ctx.audioWorklet.addModule('nomad://shell-window/dictation-capture.js');
      const node = new AudioWorkletNode(this.ctx, 'dictation-capture');
      this.ctx.createMediaStreamSource(this.media).connect(node);
      node.port.onmessage = (e) => this.onAudio(e.data as Float32Array);
    } catch (e: any) {
      return this.fail(e);
    }
    const f = this.host.field();
    this.base = f;
    this.shown = f.value;
    this.transcript = EMPTY_TRANSCRIPT;
    this.waiting = [];
    this.started = false;
    this.id = `d_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    const id = this.id;
    this.events = this.api.start(id);
    this.events.addEventListener('started', () => {
      if (id !== this.id) return;
      this.started = true;
      this.state = 'listening';
      for (const p of this.waiting.splice(0)) this.api.push(id, bytesOf(p)).catch(() => {});
      this.host.changed();
    });
    this.events.addEventListener('words', (e: any) => {
      if (id !== this.id) return;
      this.transcript = applyEvents(this.transcript, e.events);
      this.show(false);
    });
    this.events.addEventListener('error', (e: any) => {
      if (id !== this.id) return;
      this.host.toast(e.message || 'Dictation stopped');
    });
    this.events.addEventListener('end', () => {
      if (id !== this.id) return;
      this.show(true);
      this.cleanup();
    });
  }

  private onAudio(pcm: Float32Array) {
    if (!this.id || this.state === 'finishing') return;
    const lvl = levelRing(rms(pcm));
    if (Math.abs(lvl - this.level) > 0.02) {
      this.level = lvl;
      this.host.changed();
    }
    if (!this.started) {
      // Kept until the engine is ready (a second or so the first time), so no words are lost.
      if (this.waiting.length < 100) this.waiting.push(pcm);
      return;
    }
    this.api.push(this.id, bytesOf(pcm)).catch(() => {});
  }

  private show(final: boolean) {
    const text = transcriptText(this.transcript, final);
    const r = spliceDictation(this.base.value, this.base, text);
    this.shown = r.value;
    this.host.write(r.value, r.cursor);
  }

  /** The user typed while dictating: their text wins, the words not final yet go. */
  edited(value: string) {
    if (this.id && value !== this.shown) this.cancel();
  }

  /** Stop listening; resolves once the last words are in. */
  stop(): Promise<void> {
    if (!this.id || this.state !== 'listening') return Promise.resolve();
    this.state = 'finishing';
    this.level = 0;
    this.stopRecording();
    this.host.changed();
    const id = this.id;
    return new Promise((resolve) => {
      if (!this.started) {
        this.cancel();
        return resolve();
      }
      this.events.addEventListener('end', () => resolve());
      this.api.stop(id).catch(() => {});
      // An engine that never answers doesn't keep the box waiting.
      setTimeout(() => {
        if (this.id === id) this.cleanup();
        resolve();
      }, 15000);
    });
  }

  cancel() {
    if (!this.id) return;
    const id = this.id;
    this.api.cancel(id).catch(() => {});
    this.cleanup();
  }

  private stopRecording() {
    for (const t of this.media?.getTracks() || []) t.stop();
    this.media = null;
    this.ctx?.close().catch(() => {});
    this.ctx = null;
  }

  private cleanup() {
    this.stopRecording();
    const ev = this.events;
    this.events = null;
    this.id = '';
    this.started = false;
    this.waiting = [];
    this.level = 0;
    this.state = 'idle';
    this.host.changed();
    setTimeout(() => ev?.close(), 0);
  }

  private fail(e: any) {
    this.stopRecording();
    this.state = 'idle';
    this.host.changed();
    this.host.toast(message(e));
  }

  destroy() {
    this.cancel();
    this.unfollow();
  }
}

// The RPC turns a typed array into a Buffer one element at a time (pauls-electron-rpc), which would
// cut every float to a byte, so audio goes as its ArrayBuffer and bg reads the floats back.
function bytesOf(pcm: Float32Array): ArrayBuffer {
  if (pcm.byteOffset === 0 && pcm.byteLength === pcm.buffer.byteLength) return pcm.buffer as ArrayBuffer;
  return pcm.slice().buffer as ArrayBuffer;
}

function message(e: any): string {
  const m = String(e?.message || e || 'Dictation didn’t start');
  if (/Permission denied|NotAllowedError/i.test(m)) return 'Nomad can’t use the microphone.';
  if (/NotFoundError|Requested device not found/i.test(m)) return 'No microphone found.';
  return m.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}
