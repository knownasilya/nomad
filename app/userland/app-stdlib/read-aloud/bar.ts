// Read aloud on an ordinary nomad:// page (Assets, Notes): a bar along the bottom that says a
// document's sentences and shows the one being said. Built as nomad://app-stdlib/js/read-aloud.build.js
// and loaded on the first click, so a page doesn't carry it. The voice is nomad.speech, the reading
// is TV mode's (speaker.ts, texts.ts), and both keep the same place: a PDF started here goes on there.

import { html, nothing, render } from 'lit';
import { resumeAt } from '../../../../shared/media.mjs';
import { megabytes } from '../../../lib/dictation';
import { sentencesIn, textLanguage, unspoken, type Sentence } from '../../../lib/speech-text';
import { icon } from '../../tv/js/art';
import { Speaker } from '../../tv/js/speaker';
import { docOf, markdownDoc } from '../../tv/js/texts';

declare const nomad: any;
const SAVE_MS = 30_000;

/** What to read: an Asset's record, or a Note (`note: true`) with its text in `body`. */
export interface Reading {
  /** '' for a Note not saved yet: its place isn't kept. */
  id: string;
  name: string;
  kind?: string;
  note?: boolean;
  body?: string;
}

const CSS = `
:host { position: fixed; z-index: 1000; left: 50%; bottom: 16px; transform: translateX(-50%); width: min(720px, calc(100vw - 32px)); font: 13px/1.45 system-ui, sans-serif; color: var(--text-color--default); }
.box { background: var(--bg-color--default); border: 1px solid var(--border-color--default); border-radius: 10px; box-shadow: 0 6px 28px rgba(0,0,0,.25); padding: 12px 14px 10px; }
.words { font-size: 15px; min-height: 44px; max-height: 88px; overflow: auto; }
.words.dim, .sub { color: var(--text-color--light); }
.line { height: 3px; border-radius: 2px; background: var(--border-color--light); margin: 10px 0 8px; overflow: hidden; }
.line span { display: block; height: 100%; background: var(--text-color--link); }
.row { display: flex; align-items: center; gap: 4px; }
.gap { flex: 1; min-width: 8px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text-color--light); padding: 0 8px; }
button, select { font: inherit; color: inherit; }
button { display: inline-flex; align-items: center; justify-content: center; height: 30px; min-width: 30px; padding: 0 6px; border: 0; border-radius: 6px; background: none; cursor: pointer; }
button:hover { background: var(--bg-color--semi-light); }
button:focus-visible, select:focus-visible { outline: 2px solid var(--text-color--link); outline-offset: 1px; }
button.main { background: var(--text-color--link); color: #fff; width: 34px; height: 34px; border-radius: 50%; }
button.text { border: 1px solid var(--border-color--default); padding: 0 12px; }
button.text.main { width: auto; border-radius: 6px; border-color: transparent; }
button[aria-busy=true] .ic { animation: pulse 1s ease-in-out infinite alternate; }
select { height: 28px; max-width: 110px; border: 1px solid var(--border-color--default); border-radius: 6px; background: var(--bg-color--default); padding: 0 4px; }
.ic { width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
p { margin: 4px 0 10px; }
@keyframes pulse { to { opacity: .35; } }
@media (prefers-color-scheme: dark) { button.main { color: #111; } }
@media (prefers-reduced-motion: reduce) { button[aria-busy=true] .ic { animation: none; opacity: .5; } }
`;

class ReadAloudBar extends HTMLElement {
  private root = this.attachShadow({ mode: 'open' });
  private item!: Reading;
  private list: Sentence[] = [];
  private speaker: Speaker | null = null;
  private voice: any = null;
  private down: any = null;
  private error = '';
  private arrived = 0;
  private opened = false;
  private gone = false;
  private savedAt = 0;
  private watcher: any = null;
  onclosed: () => void = () => {};

  async start(item: Reading) {
    this.item = item;
    this.setAttribute('role', 'region');
    this.setAttribute('aria-label', 'Read aloud');
    this.draw();
    nomad.speech.warm().catch(() => {});
    this.watcher = nomad.speech.watch();
    this.watcher.addEventListener('changed', () => this.refresh());
    this.watcher.addEventListener('download', (e: any) => {
      this.down = { received: e.received, total: e.total, unpacking: e.unpacking };
      this.draw();
    });
    try {
      const [doc, home] = await Promise.all([
        item.note
          ? markdownDoc(item.body || '')
          : docOf(item, (s) => {
              this.arrived = s;
              this.draw();
            }),
        item.id ? nomad.tv.progress(item.id).catch(() => null) : null,
        this.refresh(),
      ]);
      doc.close?.();
      if (this.gone) return;
      this.list = sentencesIn(doc.blocks);
      const text = doc.blocks.slice(0, 200).map((b) => b.text).join(' ');
      if (!this.list.length)
        this.error = item.kind === 'pdf' ? 'This PDF has no text in it, only pictures of pages, so it can’t be read aloud.' : 'There are no words here to read.';
      else if (unspoken(text)) this.error = 'The voice can’t speak this language yet.';
      else if (this.voice && !this.voice.supported) this.error = 'Reading aloud doesn’t work on this kind of computer yet.';
      else {
        this.speaker = new Speaker(this.list, textLanguage(text), {
          onSentence: () => {
            this.draw();
            this.save();
          },
          onChange: () => this.draw(),
          onEnd: () => this.save(true),
          onError: (err) => {
            this.error = err?.message || 'Reading aloud stopped';
            this.draw();
          },
        });
        this.speaker.at = Math.min(Math.floor(resumeAt(home)), this.list.length - 1);
      }
    } catch (err: any) {
      this.error = /password/i.test(err?.message || '') ? 'This PDF is locked with a password.' : err?.message || 'This couldn’t be opened.';
    }
    if (this.gone) return;
    this.opened = true;
    this.draw();
    if (this.voice?.ready) this.speaker?.play();
  }

  private async refresh() {
    this.voice = await nomad.speech.status().catch(() => null);
    this.down = this.voice?.downloading || null;
    this.draw();
  }

  private save(force = false) {
    const s = this.speaker;
    if (!s || !this.item.id || (!force && Date.now() - this.savedAt < SAVE_MS)) return;
    this.savedAt = Date.now();
    const end = !s.playing && s.at >= this.list.length - 1;
    nomad.tv.saveProgress({ id: this.item.id, kind: 'read', at: end ? this.list.length : s.at, of: this.list.length }).catch(() => {});
  }

  toggle() {
    const s = this.speaker;
    if (!s) return;
    if (s.playing) {
      s.pause();
      this.save(true);
    } else s.play();
  }

  close() {
    if (this.gone) return;
    this.gone = true;
    this.save(true);
    this.speaker?.close();
    this.watcher?.close?.();
    this.remove();
    this.onclosed();
  }

  private async download() {
    this.down = { received: 0, total: this.voice?.needBytes || 0, unpacking: false };
    this.draw();
    try {
      await nomad.speech.prepare();
      await this.refresh();
      if (!this.gone) this.speaker?.play();
    } catch (err: any) {
      await this.refresh();
      if (!/stopped/i.test(err?.message || '')) this.error = 'The voice couldn’t be downloaded. Check the internet connection, then close this and try again.';
      this.draw();
    }
  }

  private async change(done: Promise<any>) {
    const was = this.speaker?.playing;
    await done;
    await this.refresh();
    this.speaker?.remake();
    if (was) this.speaker?.play();
  }

  private draw() {
    if (!this.gone) render(this.template(), this.root);
  }

  private closeButton() {
    return html`<button title="Stop reading" aria-label="Stop reading" @click=${() => this.close()}>${icon('close')}</button>`;
  }

  private template() {
    const v = this.voice;
    const s = this.speaker;
    const row = (what: unknown) => html`<div class="row"><span class="gap">${this.item.name}</span>${what}${this.closeButton()}</div>`;
    let body: unknown;
    if (this.error) body = html`<div class="words dim" role="alert">${this.error}</div>${row(nothing)}`;
    else if (!this.opened || !v || !s)
      body = html`<div class="words dim">${this.arrived && this.arrived < 1 ? `Opening, ${Math.round(this.arrived * 100)}%` : 'Opening…'}</div>${row(nothing)}`;
    else if (this.down) {
      const pct = this.down.total ? Math.min(100, Math.round((this.down.received / this.down.total) * 100)) : 0;
      body = html`<div class="words">${this.down.unpacking ? 'Getting the voice ready…' : `Downloading the voice, ${pct}%`}</div>
        <div class="line"><span style="width:${pct}%"></span></div>
        ${row(this.down.unpacking ? nothing : html`<button class="text" @click=${() => nomad.speech.stopDownload()}>Stop the download</button>`)}`;
    } else if (!v.ready)
      body = html`<div><strong>Read this aloud?</strong></div>
        <p class="sub">
          Nomad downloads a free voice once (${megabytes(v.needBytes)}) and runs it on this computer, so what it reads stays here. It’s
          Supertonic 3 by Supertone, under the OpenRAIL-M licence.
        </p>
        ${row(html`<button class="text main" @click=${() => this.download()}>Download the voice</button>`)}`;
    else
      body = html`<div class="words">${this.list[s.at]?.text}</div>
        <div class="line"><span style="width:${((s.at + 1) / this.list.length) * 100}%"></span></div>
        <div class="row">
          <button title="Back a sentence" aria-label="Back a sentence" @click=${() => s.goTo(s.at - 1)}>${icon('rew')}</button>
          <button
            class="main"
            aria-busy=${String(s.waiting)}
            title=${s.playing ? 'Pause' : 'Read aloud'}
            aria-label=${s.playing ? 'Pause' : 'Read aloud'}
            @click=${() => this.toggle()}
          >
            ${icon(s.playing ? 'pause' : 'play')}
          </button>
          <button title="Forward a sentence" aria-label="Forward a sentence" @click=${() => s.goTo(s.at + 1)}>${icon('fwd')}</button>
          <span class="gap">${Math.round(((s.at + 1) / this.list.length) * 100)}% of ${this.item.name}</span>
          <button class="text" ?hidden=${s.at === 0} @click=${() => s.goTo(0)}>Start over</button>
          <select title="Voice" aria-label="Voice" @change=${(e: any) => this.change(nomad.speech.setVoice(e.target.value))}>
            ${v.voices.map((x: any) => html`<option value=${x.id} ?selected=${x.id === v.voice}>${x.name}</option>`)}
          </select>
          <select title="Speed" aria-label="Speed" @change=${(e: any) => this.change(nomad.speech.setSpeed(Number(e.target.value)))}>
            ${v.speeds.map((n: number) => html`<option value=${n} ?selected=${n === v.speed}>${n === 1 ? 'Normal' : `${n}×`}</option>`)}
          </select>
          ${this.closeButton()}
        </div>`;
    return html`<style>
        ${CSS}
        [hidden] { display: none !important; }
      </style>
      <div class="box">${body}</div>`;
  }
}

if (!customElements.get('read-aloud-bar')) customElements.define('read-aloud-bar', ReadAloudBar);

let open: ReadAloudBar | null = null;

/** Read something aloud in a bar on this page, in place of what was being read. */
export function readAloud(item: Reading, onclosed: () => void = () => {}) {
  closeReading();
  const bar = document.createElement('read-aloud-bar') as ReadAloudBar;
  open = bar;
  bar.onclosed = () => {
    if (open === bar) open = null;
    onclosed();
  };
  document.body.append(bar);
  bar.start(item);
}

export function closeReading() {
  open?.close();
}
