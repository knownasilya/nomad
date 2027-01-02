// A video or a song, full screen: nomad://tv#play=<id>. It goes on where the user left it, and says
// where they are about every 30 seconds.

import { html, nothing } from 'lit';
import { createRef, ref } from 'lit/directives/ref.js';
import { openFilm, type OpenFilm, type Subtitles } from '../../assets/js/film';
import { songTags } from '../../assets/js/media-thumb';
import { nextAfter, resumeAt, subtitlesFor, titleOf, toVtt } from '../../../../shared/media.mjs';
import { colorsOf, icon } from './art';
import { readFile, thumbOf } from './files';
import type { App } from './main';

declare const nomad: any;
const HIDE_MS = 3500;
const SAVE_MS = 30_000;

export const clock = (s: number) => {
  const t = Math.max(0, Math.floor(s || 0));
  const p = (n: number) => String(n).padStart(2, '0');
  const h = Math.floor(t / 3600);
  const m = Math.floor(t / 60) % 60;
  return `${h ? `${h}:${p(m)}` : m}:${p(t % 60)}`;
};

export class Player {
  title: string;
  private media = createRef<HTMLVideoElement>();
  private url = '';
  private thumb = '';
  private subs: { id: string; label: string; inside?: number }[]; // files beside it, then its own
  private inside: Subtitles | null = null;
  private words = createRef<HTMLCanvasElement>(); // where a Blu-ray's subtitles go: they are pictures
  private sub = -1;
  private by = ''; // who a song is by, and its album, from its own tags
  private src = ''; // what plays: the file's stream, or a film put in a shape the browser reads
  private film: OpenFilm | null = null;
  private subUrls = new Map<string, string>();
  private next: any;
  private error = '';
  private shown = true;
  private hideTimer: any = 0;
  private savedAt = 0;
  private closed = false;
  private from: number;
  private waiting = true;

  constructor(
    private app: App,
    private asset: any,
    fromStart = false,
  ) {
    this.title = titleOf(asset.name);
    this.subs = asset.kind === 'video' ? subtitlesFor(asset, app.assets) : [];
    this.next = nextAfter(asset, app.assets);
    this.from = fromStart ? 0 : resumeAt(app.progress[asset.id]);
    this.open();
  }

  private async open() {
    thumbOf(this.asset.id).then((t) => {
      this.thumb = t || this.app.pictureOf(this.asset.id);
      this.app.draw();
    });
    if (this.asset.kind === 'audio')
      songTags(this.asset.id).then(
        (tags) => {
          if (tags.title) this.title = tags.title;
          this.by = [tags.artist, tags.album].filter(Boolean).join(' · ');
          if (navigator.mediaSession.metadata && !this.closed) this.tell();
          this.app.draw();
        },
        () => {},
      );
    try {
      const s = await nomad.vault.assetStream(this.asset.id);
      if (this.closed) return s && nomad.vault.endAssetStream(s.url.split('/').pop());
      if (!s) throw new Error('This file isn’t on this computer yet. It comes from the device that added it.');
      this.url = s.url;
      if (this.asset.kind === 'audio') this.src = s.url;
      else {
        // Some films need their sound or their wrapping changed as they play (../../assets/js/formats).
        this.app.draw();
        const film = await openFilm(this.asset.id, s.url, this.el!, (why) => {
          this.error = why;
          this.app.draw();
        });
        if (this.closed) return film.close();
        this.film = film;
        this.src = film.url;
        if (film.note) this.app.toast(film.note);
        this.ownSubtitles(film);
      }
    } catch (err: any) {
      this.error = err?.message || 'This file couldn’t be opened.';
    }
    this.app.draw();
    this.wake();
  }

  private ownSubtitles(film: OpenFilm) {
    film
      .subtitles(() => this.words.value || null)
      .then((own) => {
        if (!own) return;
        if (this.closed) return own.close();
        this.inside = own;
        this.subs = this.subs.concat(own.list.map((s, i) => ({ id: `own${i}`, label: s.label, inside: i })));
        this.app.draw();
      })
      .catch((err) => console.warn('[subtitles]', err)); // the film plays without them
  }

  private get el() {
    return this.media.value;
  }
  get playing() {
    return !!this.el && !this.el.paused && !this.el.ended;
  }

  play() {
    this.el?.play().catch(() => this.app.draw());
  }
  pause() {
    this.el?.pause();
  }
  toggle() {
    if (this.playing) this.pause();
    else this.play();
  }
  skip(by: number) {
    const el = this.el;
    if (!el || !Number.isFinite(el.duration)) return;
    el.currentTime = Math.max(0, Math.min(el.duration - 0.5, by === -Infinity ? 0 : el.currentTime + by));
    this.wake();
  }
  goNext() {
    if (!this.next) return false;
    this.app.replace(`play=${this.next.id}`);
    return true;
  }

  // The words sit above the controls while those show, and near the edge once they hide.
  private placeWords() {
    for (const t of Array.from(this.el?.textTracks || []))
      for (const c of Array.from(t.cues || []) as VTTCue[]) {
        c.snapToLines = false;
        c.line = this.shown ? 66 : 90;
      }
  }

  /** Show the controls, and hide them again once nothing happens while it plays. */
  wake() {
    clearTimeout(this.hideTimer);
    if (!this.shown) {
      this.shown = true;
      this.placeWords();
      this.app.draw();
    }
    if (this.asset.kind !== 'video') return;
    this.hideTimer = setTimeout(() => {
      if (!this.playing || this.app.overlayOpen) return;
      this.shown = false;
      this.placeWords();
      this.app.draw();
    }, HIDE_MS);
  }

  /** A key before anything else sees it. -> whether this took it. */
  key(e: KeyboardEvent): boolean {
    const hidden = !this.shown;
    if (e.key === ' ' || e.key === 'k') {
      if (!e.repeat) this.toggle();
      this.wake();
      return true;
    }
    if (hidden && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      this.skip(e.key === 'ArrowLeft' ? -10 : 30);
      return true;
    }
    if (hidden && e.key === 'Enter') {
      this.toggle();
      this.wake();
      return true;
    }
    this.wake();
    return hidden && /^Arrow/.test(e.key);
  }

  save(force = false) {
    const el = this.el;
    if (!el || !(el.duration > 0) || this.error) return;
    if (!force && Date.now() - this.savedAt < SAVE_MS) return;
    this.savedAt = Date.now();
    this.app.saveProgress({ id: this.asset.id, kind: 'time', at: el.ended ? el.duration : el.currentTime, of: el.duration });
  }

  close() {
    this.closed = true;
    clearTimeout(this.hideTimer);
    this.save(true);
    this.el?.pause();
    this.inside?.close();
    this.film?.close();
    if (this.url) nomad.vault.endAssetStream(this.url.split('/').pop())?.catch?.(() => {});
    for (const u of this.subUrls.values()) URL.revokeObjectURL(u);
    const ms = navigator.mediaSession;
    ms.metadata = null;
    for (const a of ['play', 'pause', 'seekbackward', 'seekforward', 'nexttrack'] as MediaSessionAction[]) ms.setActionHandler(a, null);
  }

  private tell() {
    navigator.mediaSession.metadata = new MediaMetadata({ title: this.title, artist: this.by, artwork: this.thumb ? [{ src: this.thumb }] : [] });
  }

  private ready() {
    const el = this.el!;
    this.waiting = false;
    if (this.from && this.from < el.duration - 1) el.currentTime = this.from;
    this.from = 0;
    this.play();
    const ms = navigator.mediaSession;
    this.tell();
    ms.setActionHandler('play', () => this.play());
    ms.setActionHandler('pause', () => this.pause());
    ms.setActionHandler('seekbackward', () => this.skip(-10));
    ms.setActionHandler('seekforward', () => this.skip(30));
    if (this.next) ms.setActionHandler('nexttrack', () => void this.goNext());
    this.app.draw();
  }

  private failed() {
    const code = this.el?.error?.code;
    this.error =
      code === 2
        ? 'This file stopped arriving. It comes from the device that added it, so that one needs to be on.'
        : 'Nomad can’t play this file’s format. MP4, MKV, WebM, MOV, AVI, WMV, MP3, M4A, FLAC and OGG files work.';
    this.app.draw();
  }

  private async cycleSubs() {
    this.sub = this.sub + 1 >= this.subs.length ? -1 : this.sub + 1;
    const s = this.subs[this.sub];
    const own = s?.inside ?? -1;
    this.inside?.show(own).catch(() => {
      if (this.subs[this.sub]?.inside !== own) return;
      this.sub = -1;
      this.app.toast('Those subtitles couldn’t be read');
      this.app.draw();
    });
    if (s && own < 0 && !this.subUrls.has(s.id)) {
      try {
        const vtt = toVtt(new TextDecoder().decode(await readFile(s.id)));
        this.subUrls.set(s.id, URL.createObjectURL(new Blob([vtt], { type: 'text/vtt' })));
      } catch {
        this.sub = -1;
        this.app.toast('Those subtitles couldn’t be read');
      }
    }
    this.app.draw();
    // A track shows only once it is asked to.
    await Promise.resolve();
    for (const t of Array.from(this.el?.textTracks || [])) if (t.id) t.mode = this.sub >= 0 && t.id === this.subs[this.sub].id ? 'showing' : 'disabled';
  }

  template() {
    const el = this.el;
    const at = el?.currentTime || this.from || 0;
    const of = el && Number.isFinite(el.duration) ? el.duration : this.asset.duration || 0;
    const pct = of ? Math.min(100, (at / of) * 100) : 0;
    const audio = this.asset.kind === 'audio';
    const [c1, c2] = colorsOf(this.title);
    let loaded = 0;
    if (el && of) for (let i = 0; i < el.buffered.length; i++) if (el.buffered.start(i) <= at + 1) loaded = Math.max(loaded, (el.buffered.end(i) / of) * 100);
    const tick = () => {
      this.save();
      if (this.shown) this.app.draw();
    };
    return html`<main
      class="player ${this.shown ? '' : 'quiet'} ${audio ? 'audio' : ''}"
      style=${audio ? `background: linear-gradient(135deg, ${c1}, #141414 70%)` : ''}
      @pointermove=${() => this.wake()}
    >
      ${this.url
        ? html`<video
            ${ref(this.media)}
            src=${this.src || nothing}
            preload="auto"
            @loadedmetadata=${() => this.ready()}
            @click=${() => this.toggle()}
            @timeupdate=${tick}
            @progress=${() => this.shown && this.app.draw()}
            @play=${() => this.wake()}
            @playing=${() => {
              this.waiting = false;
              this.app.draw();
            }}
            @waiting=${() => {
              this.waiting = true;
              this.app.draw();
            }}
            @pause=${() => {
              this.save(true);
              this.wake();
              this.app.draw();
            }}
            @ended=${() => {
              this.save(true);
              if (!this.goNext()) this.app.back();
            }}
            @nomad-cues=${() => this.placeWords()}
            @error=${() => this.failed()}
          >
            ${[...this.subUrls].map(([id, u]) => html`<track kind="subtitles" id=${id} src=${u} @load=${() => this.placeWords()} />`)}
          </video>
            ${audio ? nothing : html`<canvas class="words" ${ref(this.words)} aria-hidden="true"></canvas>`}`
        : nothing}
      ${audio
        ? html`<div class="cover">
            ${this.thumb
              ? html`<img src=${this.thumb} alt="" />`
              : html`<span class="plain" style="background: linear-gradient(135deg, ${c1}, ${c2})">${icon('music')}</span>`}
          </div>`
        : nothing}
      <div class="shade"></div>
      <div class="p-top">
        <div>
          <h1>${this.title}</h1>
          ${this.by || this.asset.folder ? html`<p>${this.by || this.asset.folder.split('/').join(' · ')}</p>` : nothing}
        </div>
        <span class="time">${this.app.time}</span>
      </div>
      ${this.error
        ? html`<div class="trouble" role="alert">
            <p>${this.error}</p>
            <button class="btn" data-first @click=${() => this.app.back()}>${icon('back')}Back</button>
          </div>`
        : html`${this.waiting ? html`<div class="spin" role="status" aria-label="Loading"></div>` : nothing}
            <div class="p-bar">
              <label class="seek" style="--at: ${pct}%; --loaded: ${Math.max(pct, loaded)}%">
                <input
                  type="range"
                  aria-label="Position"
                  aria-valuetext="${clock(at)} of ${clock(of)}"
                  title="Position"
                  min="0"
                  max=${Math.max(1, Math.floor(of))}
                  step="10"
                  .value=${String(at)}
                  @input=${(e: any) => {
                    if (el) el.currentTime = Number(e.target.value);
                    this.wake();
                  }}
                />
              </label>
              <div class="p-times"><span>${clock(at)}</span><span>${clock(of - at)} left</span></div>
              <div class="controls">
                <button class="round" aria-label="Back 10 seconds" title="Back 10 seconds" @click=${() => this.skip(-10)}>${icon('rew')}</button>
                <button
                  class="round"
                  data-first
                  aria-label=${this.playing ? 'Pause' : 'Play'}
                  title="${this.playing ? 'Pause' : 'Play'} (Space)"
                  @click=${() => this.toggle()}
                >
                  ${icon(this.playing ? 'pause' : 'play')}
                </button>
                <button class="round" aria-label="Forward 30 seconds" title="Forward 30 seconds" @click=${() => this.skip(30)}>${icon('fwd')}</button>
                ${this.next
                  ? html`<button class="round" aria-label="Next: ${titleOf(this.next.name)}" title="Next: ${titleOf(this.next.name)}" @click=${() => this.goNext()}>
                      ${icon('next')}
                    </button>`
                  : nothing}
                <span class="gap"></span>
                ${this.subs.length
                  ? html`<button class="btn" @click=${() => this.cycleSubs()}>
                      ${icon('cc')}Subtitles: ${this.sub < 0 ? 'Off' : this.subs[this.sub].label}
                    </button>`
                  : nothing}
                ${this.app.micButton()} ${this.app.fullButton()}
                <button class="btn" @click=${() => this.app.back()}>${icon('back')}Back</button>
              </div>
            </div>`}
    </main>`;
  }
}
