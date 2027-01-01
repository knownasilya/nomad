// Says a list of sentences one after another (nomad.speech), a couple made ahead so there is no wait
// between them. `onSentence` hears each one as it starts to sound.

import { spoken, type Sentence } from '../../../lib/speech-text';

declare const nomad: any;
const AHEAD = 2;

export class Speaker {
  playing = false;
  waiting = false; // the next sentence isn't made yet
  at = 0;
  private made = new Map<number, Promise<AudioBuffer | null>>();
  private ctx: AudioContext | null = null;
  private node: AudioBufferSourceNode | null = null;
  private turn = 0; // goes up with every jump, so what an earlier one started is ignored
  private gain: GainNode | null = null;

  constructor(
    private list: Sentence[],
    private lang: string,
    private hooks: { onSentence(i: number): void; onChange(): void; onEnd(): void; onError(err: Error): void },
  ) {}

  private audio() {
    if (!this.ctx) {
      this.ctx = new AudioContext();
      this.gain = this.ctx.createGain();
      this.gain.connect(this.ctx.destination);
    }
    return this.ctx;
  }

  private make(i: number): Promise<AudioBuffer | null> {
    let m = this.made.get(i);
    if (!m) {
      const text = spoken(this.list[i].text);
      m = /[\p{L}\p{N}]/u.test(text)
        ? nomad.speech.say({ text, lang: this.lang }).then((r: any) => {
            const pcm = new Int16Array(r.pcm);
            const buf = this.audio().createBuffer(1, pcm.length, r.sampleRate);
            const ch = buf.getChannelData(0);
            for (let k = 0; k < pcm.length; k++) ch[k] = pcm[k] / 0x8000;
            return buf;
          })
        : Promise.resolve(null);
      m!.catch(() => this.made.delete(i));
      this.made.set(i, m!);
    }
    return m!;
  }

  /** Start at a sentence, or go on with the one it stopped in. */
  async play(i = this.at) {
    if (this.playing && i === this.at) return;
    if (this.node && i === this.at) {
      this.playing = true;
      this.hooks.onChange();
      await this.ctx?.resume();
      return;
    }
    this.stopSound();
    this.playing = true;
    this.at = Math.max(0, Math.min(this.list.length - 1, i));
    for (const k of this.made.keys()) if (k < this.at || k > this.at + AHEAD) this.made.delete(k);
    this.hooks.onSentence(this.at);
    await this.ctx?.resume();
    this.say(this.turn);
  }

  pause() {
    if (!this.playing) return;
    this.playing = false;
    this.ctx?.suspend();
    this.hooks.onChange();
  }

  /** Show a sentence without saying it, or jump to it while speaking. */
  goTo(i: number) {
    const to = Math.max(0, Math.min(this.list.length - 1, i));
    const was = this.playing;
    this.stopSound();
    this.at = to;
    this.playing = false;
    this.hooks.onSentence(to);
    if (was) this.play(to);
    else this.hooks.onChange();
  }

  /** The voice or its speed changed: what was made ahead is the old one. */
  remake() {
    nomad.speech.hush();
    this.made.clear();
    this.goTo(this.at);
  }

  close() {
    this.stopSound();
    this.playing = false;
    nomad.speech.hush();
    this.made.clear();
    this.ctx?.close();
    this.ctx = null;
  }

  private stopSound() {
    this.turn++;
    if (this.node) {
      this.node.onended = null;
      this.node.stop();
      this.node = null;
    }
    this.waiting = false;
  }

  private async say(turn: number) {
    const i = this.at;
    this.waiting = true;
    this.hooks.onChange();
    let buf: AudioBuffer | null;
    try {
      const made = this.make(i);
      for (let k = i + 1; k <= i + AHEAD && k < this.list.length; k++) this.make(k).catch(() => {});
      buf = await made;
    } catch (err: any) {
      if (turn !== this.turn) return;
      this.playing = false;
      this.waiting = false;
      this.hooks.onChange();
      this.hooks.onError(err);
      return;
    }
    if (turn !== this.turn) return;
    this.waiting = false;
    this.hooks.onChange();
    if (!buf) return this.next(turn);
    const ctx = this.audio();
    const node = (this.node = ctx.createBufferSource());
    node.buffer = buf;
    node.connect(this.gain!);
    node.onended = () => this.next(turn);
    // A breath between paragraphs.
    const newBlock = i > 0 && this.list[i].block !== this.list[i - 1].block;
    node.start(ctx.currentTime + (newBlock ? 0.35 : 0.05));
  }

  private next(turn: number) {
    if (turn !== this.turn) return;
    this.node = null;
    this.made.delete(this.at);
    if (this.at >= this.list.length - 1) {
      this.playing = false;
      this.hooks.onChange();
      this.hooks.onEnd();
      return;
    }
    this.at++;
    this.hooks.onSentence(this.at);
    this.say(turn);
  }
}
