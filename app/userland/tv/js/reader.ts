// A PDF, a book, a document or a Note read aloud: nomad://tv#read=<id>. The words are on the screen,
// the sentence being said is lit, and it goes on where the user left it. The voice is nomad.speech
// (bg/speech): downloaded once, on a yes, and run on this computer.

import { html, nothing } from 'lit';
import { keyed } from 'lit/directives/keyed.js';
import { createRef, ref } from 'lit/directives/ref.js';
import { resumeAt, titleOf } from '../../../../shared/media.mjs';
import { megabytes } from '../../../lib/dictation';
import { sentencesIn, textLanguage, unspoken, type Sentence } from '../../../lib/speech-text';
import { icon } from './art';
import { Speaker } from './speaker';
import { docOf, markdownDoc, type Doc } from './texts';
import { tvApp, type App } from './main';

declare const nomad: any;
const SAVE_MS = 30_000;

export class Reader {
  title: string;
  private doc: Doc | null = null;
  private list: Sentence[] = [];
  private speaker: Speaker | null = null;
  private at = 0;
  private arrived = 0;
  private error = '';
  private note = ''; // why it can't be read aloud
  private voice: any = null; // nomad.speech.status()
  private down: any = null;
  private watcher: any = null;
  private page = 0;
  private body = createRef<HTMLElement>();
  private canvas = createRef<HTMLCanvasElement>();
  private closed = false;
  private savedAt = 0;
  private onResize = () => this.drawPage();

  constructor(
    private app: App,
    private asset: any,
    private fromStart = false,
  ) {
    this.title = asset.note ? asset.name : titleOf(asset.name);
    this.open();
  }

  private async open() {
    nomad.speech.warm().catch(() => {});
    try {
      this.watcher = nomad.speech.watch();
      this.watcher.addEventListener('changed', () => this.refreshVoice());
      this.watcher.addEventListener('download', (e: any) => {
        this.down = { received: e.received, total: e.total, unpacking: e.unpacking };
        this.app.draw();
      });
      const [doc] = await Promise.all([
        this.asset.note
          ? markdownDoc(this.asset.body)
          : docOf(this.asset, (s) => {
              this.arrived = s;
              this.app.draw();
            }),
        this.refreshVoice(),
      ]);
      if (this.closed) return doc.close?.();
      this.doc = doc;
      this.list = sentencesIn(doc.blocks);
      const text = doc.blocks.slice(0, 200).map((b) => b.text).join(' ');
      if (!this.list.length) {
        this.error =
          this.asset.kind === 'pdf'
            ? 'This PDF has no text in it, only pictures of pages, so it can’t be read aloud.'
            : 'There are no words in this file.';
      } else {
        if (unspoken(text)) this.note = 'The voice can’t speak this language yet.';
        else if (this.voice && !this.voice.supported) this.note = tvApp ? 'This TV has no voice that works by itself. Android’s settings may offer one, under Text to speech.' : 'Reading aloud doesn’t work on this kind of computer yet.';
        const was = this.fromStart ? 0 : resumeAt(this.app.progress[this.asset.id]);
        this.at = Math.min(Math.floor(was), this.list.length - 1);
        this.speaker = new Speaker(this.list, textLanguage(text), {
          onSentence: (i) => this.moved(i),
          onChange: () => this.app.draw(),
          onEnd: () => {
            this.save(true);
            this.app.toast('That’s the end');
          },
          onError: (err) => this.app.toast(err?.message || 'Reading aloud stopped'),
        });
        this.speaker.at = this.at;
        window.addEventListener('resize', this.onResize);
      }
    } catch (err: any) {
      if (this.closed) return;
      this.error = /password/i.test(err?.message || '') ? 'This PDF is locked with a password.' : err?.message || 'This file couldn’t be opened.';
    }
    if (this.closed) return;
    this.app.draw();
    this.app.focusFirst();
    this.moved(this.at, false);
    if (this.voice?.ready && !this.note) this.play();
  }

  private async refreshVoice() {
    this.voice = await nomad.speech.status().catch(() => null);
    this.down = this.voice?.downloading || null;
    this.app.draw();
  }

  get playing() {
    return !!this.speaker?.playing;
  }
  play() {
    if (!this.speaker || this.note) return;
    if (!this.voice?.ready) return void this.app.draw();
    // At the very end, Play starts over.
    const at = this.speaker.at;
    this.speaker.play(!this.speaker.playing && at >= this.list.length - 1 && this.finished() ? 0 : at);
  }
  private finished() {
    const p = this.app.progress[this.asset.id];
    return !!p && p.at >= this.list.length;
  }
  pause() {
    this.speaker?.pause();
    this.save(true);
  }
  toggle() {
    if (this.playing) this.pause();
    else this.play();
  }
  goTo(i: number) {
    this.speaker?.goTo(i);
  }
  /** Seconds, as the voice would take them: about six a sentence. */
  skip(by: number) {
    if (!this.speaker) return;
    if (by === -Infinity) return this.goTo(0);
    this.goTo(this.speaker.at + Math.sign(by) * Math.max(1, Math.round(Math.abs(by) / 6)));
  }
  goNext() {
    this.turn(1);
    return true;
  }
  private turn(by: number) {
    const page = this.list[this.speaker?.at || 0]?.page + by;
    const i = by > 0 ? this.list.findIndex((s) => s.page >= page) : this.list.findIndex((s) => s.page === Math.max(1, page));
    if (i >= 0) this.goTo(i);
  }

  key(e: KeyboardEvent): boolean {
    if (e.key === ' ') {
      if (!e.repeat) this.toggle();
      return true;
    }
    if (e.key === 'PageDown' || e.key === 'PageUp') {
      this.turn(e.key === 'PageDown' ? 1 : -1);
      return true;
    }
    return false;
  }

  // A sentence is being said, or was gone to: light it, and turn the page when it's on another.
  private moved(i: number, save = true) {
    this.at = i;
    const s = this.list[i];
    if (!s) return;
    if (s.page !== this.page) {
      this.page = s.page;
      this.app.draw();
      this.drawPage();
      this.body.value?.scrollTo({ top: 0, behavior: 'auto' });
    }
    const body = this.body.value;
    body?.querySelector('.now')?.classList.remove('now');
    const el = body?.querySelector<HTMLElement>(`[data-s="${i}"]`);
    if (body && el) {
      el.classList.add('now');
      const r = el.getBoundingClientRect();
      const b = body.getBoundingClientRect();
      // Kept in the middle part, moved only when it would leave it.
      if (r.top < b.top + b.height * 0.2 || r.bottom > b.top + b.height * 0.7)
        body.scrollTo({ top: body.scrollTop + r.top - b.top - b.height * 0.3, behavior: this.app.calm ? 'auto' : 'smooth' });
    }
    this.app.draw();
    if (save) this.save();
  }

  private drawPage() {
    const c = this.canvas.value;
    const box = c?.parentElement;
    if (!this.doc?.draw || !c || !box) return;
    this.doc.draw(this.page || 1, c, box.clientWidth, box.clientHeight).catch(() => {});
  }

  save(force = false) {
    if (!this.list.length || !this.speaker) return;
    if (!force && Date.now() - this.savedAt < SAVE_MS) return;
    this.savedAt = Date.now();
    const end = !this.speaker.playing && this.at >= this.list.length - 1;
    this.app.saveProgress({ id: this.asset.id, kind: 'read', at: end ? this.list.length : this.at, of: this.list.length });
  }

  close() {
    this.closed = true;
    if (this.speaker) this.save(true);
    this.speaker?.close();
    this.watcher?.close?.();
    this.doc?.close?.();
    window.removeEventListener('resize', this.onResize);
  }

  private async download() {
    this.down = { received: 0, total: this.voice?.needBytes || 0, unpacking: false };
    this.app.draw();
    this.app.focusFirst();
    try {
      await nomad.speech.prepare();
      await this.refreshVoice();
      if (!this.closed) {
        this.app.focusFirst();
        this.play();
      }
    } catch (err: any) {
      this.down = null;
      await this.refreshVoice();
      if (!/stopped/i.test(err?.message || '')) this.app.toast(/net::|fetch/i.test(err?.message || '') ? 'The voice couldn’t be downloaded. Check the internet connection and try again.' : `The voice couldn’t be downloaded: ${err?.message || 'try again'}`);
      this.app.focusFirst();
    }
  }

  private pickVoice() {
    this.app.choose(
      'Voice',
      this.voice.voices.map((v: any) => ({ label: v.name, on: v.id === this.voice.voice, pick: () => this.change(nomad.speech.setVoice(v.id), true) })),
    );
  }
  private pickSpeed() {
    this.app.choose(
      'Speed',
      this.voice.speeds.map((n: number) => ({ label: speedName(n), on: n === this.voice.speed, pick: () => this.change(nomad.speech.setSpeed(n)) })),
    );
  }
  private async change(done: Promise<any>, hear = false) {
    await done;
    await this.refreshVoice();
    this.speaker?.remake();
    if (hear) this.play();
  }

  private offer() {
    const v = this.voice;
    if (!v || v.ready || this.note) return nothing;
    if (this.down) {
      const pct = this.down.total ? Math.min(100, Math.round((this.down.received / this.down.total) * 100)) : 0;
      return html`<div class="offer">
        <div>
          <strong>${this.down.unpacking ? 'Getting the voice ready' : `Downloading the voice, ${pct}%`}</strong>
          <span class="bar"><span style="width: ${pct}%"></span></span>
        </div>
        ${this.down.unpacking ? nothing : html`<button class="btn" data-first @click=${() => nomad.speech.stopDownload()}>Stop</button>`}
      </div>`;
    }
    return html`<div class="offer">
      <div>
        <strong>Read this aloud?</strong>
        <p>
          Nomad downloads a free voice once (${megabytes(v.needBytes)}) and runs it on this computer, so what it reads stays here. It’s
          Supertonic 3 by Supertone, under the OpenRAIL-M licence.
        </p>
      </div>
      <button class="btn" data-first @click=${() => this.download()}>${icon('voice')}Download the voice</button>
    </div>`;
  }

  template() {
    const top = html`<div class="p-top">
      <div>
        <h1>${this.title}</h1>
        <p>${this.where()}</p>
      </div>
      <span class="time">${this.app.time}</span>
    </div>`;
    if (this.error)
      return html`<main class="reader">${top}
        <div class="trouble" role="alert">
          <p>${this.error}</p>
          <button class="btn" data-first @click=${() => this.app.back()}>${icon('back')}Back</button>
        </div>
      </main>`;
    if (!this.doc) return html`<main class="reader">${top}<div class="spin" role="status" aria-label="Opening"></div></main>`;
    const v = this.voice;
    const s = this.speaker!;
    const pages = this.doc.pages > 1;
    const unit = this.doc.unit.toLowerCase() || 'part';
    return html`<main class="reader ${this.doc.draw ? 'paged' : ''}">
      ${top}
      <div class="r-main">
        ${this.doc.draw ? html`<div class="r-page"><canvas ${ref(this.canvas)} aria-hidden="true"></canvas></div>` : nothing}
        <div
          class="r-text"
          ${ref(this.body)}
          @click=${(e: any) => {
            const el = e.target.closest?.('[data-s]');
            if (el) this.goTo(Number(el.dataset.s));
          }}
        >
          ${keyed(this.page, this.words())}
        </div>
      </div>
      <div class="p-bar">
        ${this.offer()} ${this.note ? html`<p class="r-note">${this.note}</p>` : nothing}
        <div class="thin"><span style="width: ${((this.at + 1) / this.list.length) * 100}%"></span></div>
        <div class="controls">
          ${pages
            ? html`<button class="round" aria-label="Previous ${unit}" title="Previous ${unit}" @click=${() => this.turn(-1)}>${icon('prev')}</button>`
            : nothing}
          <button class="round" aria-label="Back a sentence" title="Back a sentence" @click=${() => this.goTo(s.at - 1)}>${icon('rew')}</button>
          ${v?.ready && !this.note
            ? html`<button
                class="round ${s.waiting ? 'busy' : ''}"
                data-first
                aria-label=${s.playing ? 'Pause' : 'Read aloud'}
                title="${s.playing ? 'Pause' : 'Read aloud'} (Space)"
                @click=${() => this.toggle()}
              >
                ${icon(s.playing ? 'pause' : 'play')}
              </button>`
            : nothing}
          <button class="round" aria-label="Forward a sentence" title="Forward a sentence" @click=${() => this.goTo(s.at + 1)}>${icon('fwd')}</button>
          ${pages
            ? html`<button class="round" aria-label="Next ${unit}" title="Next ${unit}" @click=${() => this.turn(1)}>${icon('next')}</button>`
            : nothing}
          <span class="gap"></span>
          ${v?.ready && !this.note
            ? html`<button class="btn" @click=${() => this.pickVoice()}>
                  ${icon('voice')}${v.voices.find((x: any) => x.id === v.voice)?.name || 'Voice'}
                </button>
                <button class="btn" @click=${() => this.pickSpeed()}>${icon('speed')}${speedName(v.speed)}</button>`
            : nothing}
          ${this.app.micButton()} ${this.app.fullButton()}
          <button class="btn" @click=${() => this.app.back()}>${icon('back')}Back</button>
        </div>
      </div>
    </main>`;
  }

  private where() {
    if (!this.doc || !this.list.length) return this.arrived && this.arrived < 1 ? `Opening, ${Math.round(this.arrived * 100)}%` : '';
    const pct = `${Math.round(((this.at + 1) / this.list.length) * 100)}% read`;
    return this.doc.unit ? `${this.doc.unit} ${this.page || 1} of ${this.doc.pages}, ${pct}` : pct;
  }

  // One page's words, drawn once: which sentence is lit is set on the elements (moved()).
  private words() {
    const blocks = new Map<number, number[]>();
    this.list.forEach((s, i) => {
      if (this.doc!.blocks[s.block].page !== this.page) return;
      if (!blocks.has(s.block)) blocks.set(s.block, []);
      blocks.get(s.block)!.push(i);
    });
    return [...blocks].map(([b, ids]) => {
      const spans = ids.map((i) => html`<span class="s" data-s=${i}>${this.list[i].text}</span> `);
      return this.doc!.blocks[b].kind === 'h' ? html`<h2>${spans}</h2>` : html`<p>${spans}</p>`;
    });
  }
}

const speedName = (n: number) => (n === 1 ? 'Normal speed' : `${n}× speed`);
