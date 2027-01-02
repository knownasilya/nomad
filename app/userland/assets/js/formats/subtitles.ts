// Subtitles kept inside a film (an MKV's or MP4's own), shown over the <video> that plays it. They are
// read a little ahead of the place it is at, by a reader of their own (./engine/), so it starts only
// for a film that has some. Words go in a text track; pictures (a Blu-ray's or DVD's) on a canvas.

import { Engine } from './engine';
import { subtitleName } from './engine/cues';
import type { Cue, Sub } from './engine/reader';

const AHEAD = 40; // seconds
const BEFORE = 12; // one that started this long before a place still shows there
const STEP = 15;

type Picture = Extract<Cue, { kind: 'picture' }>;

export class Subtitles {
  readonly list: { label: string; picture: boolean }[];
  private subs: Sub[];
  private on = -1;
  private run = 0;
  private from = 0;
  private to = 0;
  private wake = () => {};
  private tracks = new Map<number, TextTrack>();
  private had = new Set<string>();
  private pictures: Picture[] = [];
  private drawn: Picture | null = null;
  private timer: any = 0;

  /** Null when the film at `url` has none. */
  static async open(id: string, url: string, el: HTMLVideoElement, canvas: () => HTMLCanvasElement | null, offset: () => number): Promise<Subtitles | null> {
    const engine = await Engine.open(id, url, 'subtitles');
    if (engine.subs.length) return new Subtitles(engine, el, canvas, offset);
    engine.close();
    return null;
  }

  // offset: what the film's first moment is called in the file.
  private constructor(
    private engine: Engine,
    private el: HTMLVideoElement,
    private canvas: () => HTMLCanvasElement | null,
    private offset: () => number,
  ) {
    this.subs = engine.subs;
    this.list = this.subs.map((s, i) => ({ label: subtitleName(s, i), picture: s.picture }));
    el.addEventListener('timeupdate', this.onTime);
    el.addEventListener('seeking', this.onSeek);
  }

  close() {
    this.show(-1);
    this.el.removeEventListener('timeupdate', this.onTime);
    this.el.removeEventListener('seeking', this.onSeek);
    this.engine.close();
  }

  /** The text track of the nth, made when first asked for, so a page's own menu can list it. */
  trackOf(i: number): TextTrack {
    let t = this.tracks.get(i);
    if (!t) {
      t = this.el.addTextTrack('subtitles', this.list[i].label);
      this.tracks.set(i, t);
    }
    return t;
  }

  /** Show the nth, or none with -1. Rejects when they can't be read. */
  async show(i: number): Promise<void> {
    if (i === this.on) return;
    this.on = i;
    this.run++;
    this.wake();
    this.pictures = [];
    clearInterval(this.timer);
    this.draw(null);
    for (const [n, t] of this.tracks) t.mode = n === i ? 'showing' : 'disabled';
    if (i < 0) return;
    if (this.subs[i].picture) this.timer = setInterval(() => this.draw(this.now()), 80);
    else this.trackOf(i).mode = 'showing';
    await this.start();
  }

  private onTime = () => this.wake();
  private onSeek = () => {
    if (this.on < 0) return;
    const t = this.el.currentTime + this.offset();
    if (t < this.from || t > this.to) this.start().catch((err) => console.warn('[subtitles]', err));
    else this.wake();
  };

  // The first part is read before this answers; the rest goes on by itself.
  private async start() {
    const run = ++this.run;
    const i = this.on;
    this.wake();
    const t = this.el.currentTime + this.offset();
    this.from = this.to = Math.max(0, t - BEFORE);
    this.pictures = [];
    await this.engine.startSub(this.subs[i].n, this.from);
    while (run === this.run && this.to < t) await this.more(run, i);
    void this.goOn(run, i).catch((err) => console.warn('[subtitles]', err));
  }

  private async goOn(run: number, i: number) {
    while (run === this.run && this.to !== Infinity) {
      if (this.to > this.el.currentTime + this.offset() + AHEAD) await new Promise<void>((r) => (this.wake = r));
      else await this.more(run, i);
    }
  }

  private async more(run: number, i: number) {
    const { cues, to } = await this.engine.nextCues(STEP);
    if (run !== this.run) return;
    for (const c of cues) {
      if (c.kind === 'picture') this.pictures.push(c);
      else this.add(i, c.at - this.offset(), c.length || 4, c.text);
    }
    this.to = Math.max(this.to, to);
  }

  private add(i: number, at: number, length: number, text: string) {
    const key = `${i} ${at.toFixed(2)} ${text}`;
    if (this.had.has(key)) return;
    this.had.add(key);
    this.trackOf(i).addCue(new VTTCue(Math.max(0, at), at + length, text));
    this.el.dispatchEvent(new Event('nomad-cues'));
  }

  // The last picture to have started, until the next one or its own end.
  private now(): Picture | null {
    const t = this.el.currentTime + this.offset();
    let best: Picture | null = null;
    for (const p of this.pictures) if (p.at <= t && (!best || p.at >= best.at)) best = p;
    return best && best.pictures.length && (!best.length || t < best.at + best.length) ? best : null;
  }

  private draw(p: Picture | null) {
    if (p === this.drawn) return;
    const c = this.canvas();
    if (!c) return;
    this.drawn = p;
    if (!p) return void c.getContext('2d')!.clearRect(0, 0, c.width, c.height);
    c.width = p.width || this.el.videoWidth;
    c.height = p.height || this.el.videoHeight;
    const g = c.getContext('2d')!;
    for (const r of p.pictures) g.putImageData(new ImageData(r.data as any, r.width, r.height), r.x, r.y);
  }
}
