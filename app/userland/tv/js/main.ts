// nomad://tv, TV mode (ADR-0063): the Space's movies and videos, music, things to read, and games and
// apps, laid out for a screen across the room. Every control is reachable with the arrow keys, a
// remote or a controller (nomad.input, ADR-0062), and by voice (nomad.dictation).
//
// What's shown is nomad.tv.home(); the rules are shared/media.mjs. Places are in the address after #:
//   (none) home · #video #audio #read #apps the shelves · #search=<words> · #play=<id> · #read=<id>
// Bundled by scripts/build.js to js/main.build.js.

import { html, nothing, render } from 'lit';
import { Dictation, type DictationHost } from '../../../fg/shell-window/dictation';
import { coverFileFor, homeRows, matchSpoken, namedIn, playersText, progressText, duration, shelfOf, spokenCommand, titleOf, isStarted, isFinished } from '../../../../shared/media.mjs';
import { noteTitle } from '../../../../shared/vault-apps.mjs';
import { matchesWords, queryWords } from '../../app-stdlib/js/search-match.js';
import { mediaThumb, NotHere } from '../../assets/js/media-thumb';
import { LOGO, icon, plainArt } from './art';
import { coverOf, thumbOf } from './files';
import { Player } from './player';
import { qrOf } from './qr';
import { Reader } from './reader';

declare const nomad: any;

// What the Nomad app on a TV adds (on-tv.ts, ADR-0065); nothing on a computer.
export const tvApp: any = nomad.tv.app || null;

const TABS = [
  ['', 'Home'],
  ['video', 'Movies and videos'],
  ['audio', 'Music'],
  ['read', 'Reading'],
  ['apps', 'Games and apps'],
] as const;
const ASKED = 'tv-asked-ai'; // the user has asked their AI from here once
const ROW = 20; // a home row's most cards; the shelf has them all
const KIND_ICON: Record<string, string> = { video: 'film', audio: 'music', read: 'book' };

interface Choice {
  label: string;
  on: boolean;
  pick(): void;
}

export class App {
  assets: any[] = []; // a Note is here too, as { id, name, kind: 'markdown', note: true, body }
  progress: Record<string, any> = {};
  calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  private apps: any[] = [];
  private games: any[] = []; // built-in games to add
  private adding = '';
  private canAsk = false; // this computer, or one in reach of this TV, has an AI
  private canListen = !tvApp; // a TV may have no speech recognizer
  private guests: { on: boolean; url: string; players: { id: string; name: string; color: string; here: boolean }[] } = { on: false, url: '', players: [] };
  private inviting: { busy: boolean; error: string } | null = null; // the sheet
  private asked: { words: string; busy: boolean; items: any[]; why: string; error: string } | null = null;
  private space = '';
  private color = '';
  private loaded = false;
  private trouble = '';
  private link: { code: string } | null = null; // on a TV not linked yet: the code to type on a computer
  private linkTimer: any = 0;
  private opening = false; // on a TV just linked: its things are on their way
  private spaces: any[] = []; // on a TV, where no browser window says which Space
  private route = '';
  private view: Player | Reader | null = null;
  private query = '';
  private thumbs = new Map<string, string>();
  private wanted: any[] = []; // shown with no picture yet: one is made from the file, one at a time
  private tried = new Set<string>(); // once a visit: some have none to give
  private making = false;
  private canKeep = false; // this computer can write the Space, so a picture made here is kept for all
  private still: { key: string; el: HTMLVideoElement | null; token: string } = { key: '', el: null, token: '' };
  private chooser: { title: string; items: Choice[] } | null = null;
  private note = '';
  private noteTimer: any = 0;
  private cameFrom = new Map<string, string>(); // a place's control that was left, to go back to
  private drawn = false;
  // Voice
  private mic: Dictation;
  private micFor: 'command' | 'field' | null = null;
  private heard = '';
  private heardTimer: any = 0;
  private resumeAfter = false;

  constructor(private root: HTMLElement) {
    const host: DictationHost = {
      field: () => ({ value: '', start: 0, end: 0 }),
      write: (value) => this.hear(value),
      changed: () => this.micChanged(),
      toast: (text) => this.toast(text),
    };
    this.mic = tvApp ? tvApp.ear(host) : new Dictation(host, nomad.dictation);
    this.mic.refresh();
    tvApp?.canListen().then((yes: boolean) => {
      this.canListen = yes;
      this.draw();
    });
    void this.lookForAi();
    void this.lookForGuests();
    nomad.tv.watchPlayers().addEventListener(tvApp ? 'players' : 'changed', () => this.lookForGuests());
    // What the user said into their phone.
    (window as any).__tvSay = (words: string) => this.say(words);
    window.addEventListener('hashchange', () => this.go());
    window.addEventListener('pagehide', () => this.view?.save(true));
    // The remote's own Back leaves the app from the home page, as in any TV app. A phone's or a
    // controller's never does: it couldn't bring Nomad back.
    window.addEventListener('tv-back', () => this.back() || tvApp.exit());
    document.addEventListener('fullscreenchange', () => {
      const kb = (navigator as any).keyboard;
      // Escape is Back here, so a tap of it shouldn't also leave full screen (holding it does).
      if (document.fullscreenElement) kb?.lock?.(['Escape']).catch(() => {});
      else kb?.unlock?.();
      this.draw();
    });
    window.addEventListener('keydown', (e) => this.onKey(e), true);
    nomad.input.navigate({ root: '#app', onBack: () => this.back() });
    nomad.input.on('press', (p: any) => this.onPress(p));
    nomad.input.on('connect', () => this.draw());
    nomad.input.on('disconnect', () => this.draw());
    setInterval(() => this.draw(), 15_000); // the clock
    const watch = nomad.vault.watchAppData?.();
    let soon: any = 0;
    watch?.addEventListener('changed', () => {
      clearTimeout(soon);
      soon = setTimeout(() => this.load(), 1500);
    });
    watch?.addEventListener('update', () => this.lookForUpdate());
    // A game or app was closed on the TV.
    watch?.addEventListener('shown', () => {
      if (!this.view && document.activeElement === document.body) this.refocus();
    });
    void this.lookForUpdate();
    this.load().then(() => this.go());
    this.draw();
  }

  // What there is
  // =

  async load() {
    try {
      const [home, notes] = await Promise.all([nomad.tv.home(), nomad.vault.listNotes().catch(() => ({ notes: [] }))]);
      if (await this.notYet(home)) return;
      this.space = home.spaceName;
      this.color = home.color;
      this.progress = home.progress;
      this.apps = home.apps;
      this.games = home.games;
      this.canKeep = home.canAdd;
      this.assets = [
        ...home.assets,
        ...notes.notes
          .filter((n: any) => /\S/.test(n.body || ''))
          .map((n: any) => ({ id: n.id, name: noteTitle(n.body), kind: 'markdown', note: true, body: n.body, updatedAt: n.updatedAt })),
      ];
      this.trouble = '';
    } catch (err: any) {
      if (!this.loaded) this.trouble = err?.message || 'TV mode couldn’t read this Space.';
    }
    this.loaded = true;
    for (const a of this.assets)
      if (a.thumb && !this.thumbs.has(a.id)) {
        this.thumbs.set(a.id, '');
        thumbOf(a.id).then((t) => {
          this.thumbs.set(a.id, t);
          this.draw();
        });
      }
    for (const d of [...this.apps, ...this.games]) {
      const key = d.key || d.id;
      if (d.app?.cover && !this.thumbs.has(key)) {
        this.thumbs.set(key, '');
        coverOf(d).then((t) => {
          this.thumbs.set(key, t);
          this.draw();
        });
      }
    }
    this.draw();
  }

  // A TV that isn't linked, or whose Vault is still opening. It looks again until it is.
  private async notYet(home: any) {
    if (!tvApp) return false;
    clearTimeout(this.linkTimer);
    this.spaces = await tvApp.spaces().catch(() => []);
    this.opening = !!home.opening;
    const code = home.unlinked ? await tvApp.linkCode().catch(() => null) : null;
    const waited = this.link || this.linkTimer;
    this.link = home.unlinked && !code?.pairing && !code?.linked ? { code: code?.code || '' } : null;
    this.opening = this.opening || (home.unlinked && !this.link);
    if (!home.unlinked && !home.opening) {
      this.linkTimer = 0;
      if (waited) setTimeout(() => this.focusFirst());
      return false;
    }
    this.linkTimer = setTimeout(() => this.load(), 2000);
    this.loaded = true;
    this.draw();
    return true;
  }

  // A TV's remote can't reach the app's own update banner, so the page has it.
  private update: { version: string; busy: boolean } | null = null;
  private async lookForUpdate() {
    if (!tvApp) return;
    this.update = await tvApp.update().catch(() => null);
    this.draw();
  }
  private updateButton() {
    if (!this.update) return nothing;
    return this.update.busy
      ? html`<span class="space" role="status">Updating Nomad…</span>`
      : html`<button class="tab" data-key="update" title="Install Nomad ${this.update.version}" @click=${() => tvApp.installUpdate()}>Update Nomad</button>`;
  }

  async saveProgress(p: any) {
    this.progress[p.id] = { ...this.progress[p.id], ...p, updatedAt: new Date().toISOString() };
    try {
      this.progress[p.id] = await nomad.tv.saveProgress(p);
    } catch {}
  }

  private async forget(id: string) {
    delete this.progress[id];
    this.draw();
    this.focusFirst();
    await nomad.tv.forgetProgress(id).catch(() => {});
  }

  get time() {
    return new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', hour12: true });
  }

  // Places
  // =

  private go() {
    const was = this.route;
    this.route = decodeURIComponent(location.hash.slice(1));
    if (was === this.route && this.drawn) return;
    this.drawn = true;
    this.chooser = this.inviting = null;
    this.view?.close();
    this.view = null;
    void this.makePictures();
    const m = /^(play|read|search)=(.*)$/s.exec(this.route);
    if (m && m[1] === 'search') {
      this.query = m[2];
      if (tvApp) void this.lookForAi(); // a computer may have come in reach since
    }
    else if (m) {
      const [id, opt] = m[2].split('&');
      const asset = this.assets.find((a) => a.id === id);
      if (asset) this.view = m[1] === 'play' ? new Player(this, asset, opt === 'start') : new Reader(this, asset, opt === 'start');
      else {
        this.toast('That isn’t in this Space any more');
        return void this.replace('');
      }
    }
    if (this.route === 'read') this.warmVoice();
    this.draw();
    this.title();
    if (!this.refocus()) {
      this.root.querySelector('.view')?.scrollTo({ top: 0, behavior: 'instant' as any });
      this.focusFirst();
    }
  }

  // Back on the control this place was left from.
  private refocus() {
    const left = this.root.querySelector<HTMLElement>(`[data-key="${CSS.escape(this.cameFrom.get(this.route) || '')}"]`);
    left?.focus({ preventScroll: true, focusVisible: true } as FocusOptions);
    left?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' as any });
    return !!left;
  }

  // The voice takes a few seconds to start, so it starts when something to read is likely next.
  private warmed = 0;
  private warmVoice() {
    if (Date.now() - this.warmed < 60_000) return;
    this.warmed = Date.now();
    nomad.speech.warm().catch(() => {});
  }

  private title() {
    const tab = TABS.find((t) => t[0] === this.route);
    const what = this.view ? this.view.title : this.route.startsWith('search') ? 'Search' : tab && tab[0] ? tab[1] : '';
    document.title = what ? `${what} · TV Mode` : 'TV Mode';
  }

  private leave() {
    const key = (document.activeElement as HTMLElement)?.dataset?.key;
    if (key) this.cameFrom.set(this.route, key);
  }

  to(route: string) {
    this.leave();
    if (route === this.route) return;
    this.cameFrom.delete(route);
    history.pushState({ tv: (history.state?.tv || 0) + 1 }, '', route ? `#${encodeURIComponent(route)}` : location.pathname);
    this.go();
  }
  /** Another place instead of this one: the next film, or the words of a search. */
  replace(route: string) {
    history.replaceState(history.state, '', route ? `#${encodeURIComponent(route)}` : location.pathname);
    this.go();
  }
  /** false when there is nowhere to go back to. */
  back(): boolean {
    if (this.micFor) this.stopListening(true);
    else if (this.chooser || this.inviting) {
      this.chooser = this.inviting = null;
      this.draw();
      this.focusFirst();
    } else if (history.state?.tv) history.back();
    else if (this.route) this.replace('');
    else return false;
    return true;
  }

  open(item: any, fromStart = false) {
    if (item.url) {
      this.leave();
      return void (tvApp ? tvApp.open(item.url, item.title) : (location.href = item.url));
    }
    this.to(`${shelfOf(item) === 'read' ? 'read' : 'play'}=${item.id}${fromStart ? '&start' : ''}`);
  }

  focusFirst() {
    requestAnimationFrame(() => {
      const el = this.root.querySelector<HTMLElement>('.sheet [data-first]') || this.root.querySelector<HTMLElement>('[data-first]') || this.root.querySelector<HTMLElement>('.tab.here');
      el?.focus({ preventScroll: true, focusVisible: true } as FocusOptions);
    });
  }

  toast(text: string) {
    this.note = text;
    clearTimeout(this.noteTimer);
    this.noteTimer = setTimeout(() => {
      this.note = '';
      this.draw();
    }, 5000);
    this.draw();
  }

  choose(title: string, items: Choice[]) {
    this.chooser = { title, items };
    this.draw();
    this.focusFirst();
  }

  get overlayOpen() {
    return !!this.chooser || !!this.micFor || !!this.inviting;
  }

  fullscreen() {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen().catch(() => this.toast('Full screen didn’t open'));
  }

  // Keys
  // =

  private onKey(e: KeyboardEvent) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const el = document.activeElement as HTMLElement;
    const typing = el?.tagName === 'INPUT' && (el as HTMLInputElement).type !== 'range';
    const take = () => {
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    if (typing) return;
    if (!this.overlayOpen && this.view?.key(e)) return take();
    if (e.repeat) return;
    if (e.key === 'f') {
      this.fullscreen();
      take();
    } else if (e.key === 'v') {
      this.listen();
      take();
    } else if (e.key === '/') {
      this.to('search=');
      take();
    } else if (e.key === 'Backspace') {
      this.back();
      take();
    }
  }

  // A controller's own buttons, and a remote's play button.
  private onPress(p: any) {
    if (p.source === 'gamepad' && this.view instanceof Player) this.view.wake();
    if (p.repeat) return;
    if (p.button === 'play') this.view?.toggle();
    else if (p.button === 'y') this.listen();
    else if (p.button === 'x' && p.source === 'gamepad') this.to('search=');
    else if (p.button === 'l1') this.view?.skip(-10);
    else if (p.button === 'r1') this.view?.skip(30);
  }

  // Voice
  // =

  /** Listen for a command, or for words in the search field. */
  listen(into: 'command' | 'field' = 'command') {
    if (this.micFor) return this.stopListening(false);
    if (!this.canListen) return this.toast('To talk to this TV, open Remote in Nomad on your phone and press Speak');
    this.chooser = this.inviting = null;
    this.micFor = into;
    this.heard = '';
    // It would hear the film, or itself.
    this.resumeAfter = !!this.view?.playing;
    this.view?.pause();
    this.mic.start();
    this.draw();
    this.focusFirst();
  }

  private hear(words: string) {
    if (!this.micFor || words === this.heard) return;
    this.heard = words;
    this.settle(1300);
    this.draw();
  }

  // Quiet for this long ends it: nobody at a TV presses a button to say they're done.
  private settle(ms: number) {
    clearTimeout(this.heardTimer);
    this.heardTimer = setTimeout(() => this.stopListening(false), ms);
  }

  private micWas = '';
  private micChanged() {
    const s = this.mic.state;
    if (s !== this.micWas) {
      if (s === 'listening') this.settle(8000);
      else if (s === 'offer' || s === 'downloading') this.focusFirst();
      // It failed, or the offer was turned down.
      else if (s === 'idle' && this.micFor && (this.micWas === 'preparing' || this.micWas === 'downloading' || this.micWas === 'offer')) this.endListening();
      // A TV's recognizer ends by itself when the talking stops.
      else if (s === 'idle' && this.micFor && this.micWas === 'listening') {
        this.micWas = s;
        return this.saidAll();
      }
      this.micWas = s;
    }
    this.draw();
  }

  private endListening() {
    clearTimeout(this.heardTimer);
    this.micFor = null;
    this.focusFirst();
  }

  async stopListening(drop: boolean) {
    clearTimeout(this.heardTimer);
    const into = this.micFor;
    if (!into) return;
    if (drop || !this.mic.active) {
      if (this.mic.state === 'offer') this.mic.answerOffer(false);
      else if (this.mic.state === 'downloading') this.mic.toggle();
      this.mic.cancel();
      this.endListening();
      if (this.resumeAfter) this.view?.play();
      return this.draw();
    }
    await this.mic.stop();
    if (this.micFor === into) this.saidAll();
  }

  private saidAll() {
    const into = this.micFor;
    const words = this.heard.trim();
    this.endListening();
    this.draw();
    if (!words) {
      this.toast('I didn’t hear anything');
      if (this.resumeAfter) this.view?.play();
      return;
    }
    if (into === 'field') return this.search(words.replace(/[.?!]+$/, ''));
    this.obey(words);
  }

  // Said into the user's phone, its Remote's Speak.
  private say(words: string) {
    if (this.micFor) void this.stopListening(true);
    this.chooser = this.inviting = null;
    this.resumeAfter = !!this.view?.playing;
    this.toast(`“${words}”`);
    this.obey(words);
  }

  private obey(words: string) {
    const c: any = spokenCommand(words, { watching: !!this.view });
    const going = this.resumeAfter;
    const resume = () => going && this.view?.play();
    if (!c) return resume();
    if (c.do === 'pause') return;
    if (c.do === 'play') return this.view?.play();
    if (c.do === 'skip') {
      this.view?.skip(c.by);
      return resume();
    }
    if (c.do === 'next') {
      if (!this.view?.goNext()) this.toast('Nothing comes after this');
      return resume();
    }
    if (c.do === 'home') return this.to('');
    if (c.do === 'back') return this.back();
    if (c.do === 'go') return this.to(c.to);
    const found: any = c.do === 'open' ? matchSpoken(c.words, this.things())[0] : c.loose ? namedIn(c.words, this.things()) : null;
    if (found) return this.open(found.item);
    // Over a film, words it can't place are more likely a command it misheard than a search.
    if (c.loose && this.view) {
      this.toast(`I heard “${words.trim().replace(/[.?!]+$/, '')}”. Try “Pause” or “Skip two minutes”.`);
      return void resume();
    }
    this.search(c.words);
    // No name here fits what was said. Once the user has asked their AI, it is asked again by itself.
    if (localStorage.getItem(ASKED) && this.canAsk && !this.named(c.words).length) void this.ask(true);
  }

  private async lookForAi() {
    const yes = await nomad.tv.canAsk().catch(() => false);
    if (yes === this.canAsk) return;
    this.canAsk = yes;
    this.draw();
  }

  // The user's own AI picks for what was said or typed: "something short for the kids".
  private async ask(spoken = false) {
    const words = this.query.trim();
    if (!words || (this.asked?.busy && this.asked.words === words)) return;
    localStorage.setItem(ASKED, '1');
    const all = [...this.assets.filter(shelfOf), ...this.apps].slice(0, 400);
    const mine = { words, busy: true as boolean, items: [] as any[], why: '', error: '' };
    this.asked = mine;
    this.draw();
    const held = () => !document.activeElement || document.activeElement === document.body || !!document.activeElement.closest('.ask');
    this.root.querySelector<HTMLElement>('.ask .btn')?.focus({ focusVisible: true } as FocusOptions);
    try {
      const now = new Date().toLocaleString([], { weekday: 'long', hour: 'numeric', minute: '2-digit', hour12: true });
      const got = await nomad.tv.ask(words, all.map((a) => this.factsOf(a)), now);
      if (!got) mine.error = tvApp ? 'None of your computers has an AI to ask right now.' : 'This computer has no AI to ask right now.';
      else {
        mine.items = got.picks.map((i: number) => all[i]).filter(Boolean);
        mine.why = got.why;
      }
    } catch (err: any) {
      mine.error = /abort|timed? ?out/i.test(err?.message || '') ? 'Your AI took too long to answer.' : err?.message || 'Your AI couldn’t be asked.';
    }
    mine.busy = false;
    if (this.asked !== mine) return;
    const move = held() || (spoken && document.activeElement === this.root.querySelector('[data-key="field"]'));
    this.draw();
    if (move) this.root.querySelector<HTMLElement>('.ask .card, .ask .btn')?.focus({ focusVisible: true } as FocusOptions);
  }

  // What a card shows, for the AI: a name, a kind, a length, where it is kept and how far the user got.
  private factsOf(a: any) {
    if (a.url) return { title: a.title, kind: a.app?.kind === 'game' ? 'game' : 'app', about: a.app?.kind === 'game' ? playersText(a.app) : a.description };
    const kind = a.note ? 'note' : ({ video: 'film or video', audio: 'song', pdf: 'PDF', book: 'book' } as Record<string, string>)[a.kind] || 'document';
    return {
      title: this.nameOf(a),
      kind,
      about: [a.duration ? duration(a.duration) : '', a.folder ? `in ${a.folder}` : '', (a.tags || []).map((t: string) => `#${t}`).join(' '), a.caption, progressText(this.progress[a.id])]
        .filter(Boolean)
        .join('; '),
    };
  }

  // The things whose names, folders or tags have every word.
  private named(query: string) {
    const words = queryWords(query);
    if (!words.length) return [];
    return [
      ...this.assets.filter((a) => shelfOf(a) && matchesWords(`${this.nameOf(a)} ${a.name} ${a.folder || ''} ${(a.tags || []).join(' ')}`, words)),
      ...this.apps.filter((d) => matchesWords(`${d.title} ${d.description}`, words)),
    ];
  }

  private things() {
    return [...this.assets.filter(shelfOf).map((a) => ({ title: this.nameOf(a), item: a })), ...this.apps.map((a) => ({ title: a.title, item: a }))];
  }

  private search(words: string) {
    const r = `search=${words}`;
    if (this.route.startsWith('search=')) this.replace(r);
    else this.to(r);
    // On to what was found, not the field: the next words are likely spoken too.
    requestAnimationFrame(() => this.root.querySelector<HTMLElement>('.rows .card')?.focus({ focusVisible: true } as FocusOptions));
  }

  // Drawing
  // =

  draw() {
    render(this.page(), this.root);
  }

  micButton() {
    if (!this.canListen) return nothing;
    return html`<button class="round small" data-key="mic" aria-label="Speak" title="Speak (V)" @click=${() => this.listen()}>${icon('mic')}</button>`;
  }
  fullButton() {
    if (tvApp) return nothing;
    const on = !!document.fullscreenElement;
    const label = on ? 'Leave full screen' : 'Full screen';
    return html`<button class="round small" data-key="full" aria-label=${label} title="${label} (F)" @click=${() => this.fullscreen()}>
      ${icon(on ? 'unfull' : 'full')}
    </button>`;
  }

  /** The picture shown for a file, or ''. */
  pictureOf(id: string) {
    return this.thumbs.get(id) || '';
  }

  private nameOf(a: any) {
    return a.note ? a.name : titleOf(a.name);
  }

  private page() {
    return html`<div class="stage" ?inert=${this.overlayOpen}>${this.view ? this.view.template() : this.shelves()}</div>
      ${this.chooser ? this.chooserSheet() : nothing} ${this.micFor ? this.micSheet() : nothing} ${this.inviting ? this.inviteSheet() : nothing}
      <div class="toast ${this.note ? 'on' : ''}" role="status">${this.note}</div>`;
  }

  private shelves() {
    if (this.link) return this.linkPage(this.link.code);
    if (this.opening)
      return html`<main class="view link">${LOGO}<h1>Getting your things</h1><p>This TV is linked. What’s in your Spaces comes from your other devices, so keep one of them on.</p><div class="spin" role="status" aria-label="Loading"></div></main>`;
    const search = this.route.startsWith('search');
    return html`<main class="view">
      ${!this.loaded
        ? html`${this.top()}<div class="spin" role="status" aria-label="Loading"></div>`
        : this.trouble
          ? html`${this.top()}<div class="trouble" role="alert"><p>${this.trouble}</p></div>`
          : search
            ? this.searchPage()
            : this.route === ''
              ? this.home()
              : this.shelf(this.route)}
    </main>`;
  }

  private linkPage(code: string) {
    return html`<main class="view link">
      ${LOGO}
      <h1>Link this TV</h1>
      ${code
        ? html`<div class="ways">
            <div class="scan">${tvApp.qr(code)}</div>
            <div>
              <p><b>With your phone:</b> scan this with its camera and open the link in Nomad.</p>
              <p><b>On your computer:</b> in Nomad, open Settings, then Devices. Under Add a TV, type this code.</p>
              <p class="code" aria-label="Code: ${[...code].join(' ')}">${code}</p>
            </div>
          </div>`
        : html`<div class="spin" role="status" aria-label="Making a code"></div>`}
      <p class="small">Your films, music, books, notes and games then show up here. Anyone who uses this TV can open them.</p>
    </main>`;
  }

  // The Space's name; on a TV with more than one, the way to another.
  private spaceChip() {
    if (!this.space) return nothing;
    const color = `--space: ${this.color || '#8a8a8a'}`;
    if (this.spaces.length < 2) return html`<span class="space" style=${color}>${this.space}</span>`;
    return html`<button class="tab space" style=${color} data-key="space" aria-label="Space: ${this.space}. Change it" title="Change Space" @click=${() => this.pickSpace()}>${this.space}</button>`;
  }
  private pickSpace() {
    this.choose(
      'Spaces',
      this.spaces.map((sp) => ({
        label: sp.name,
        on: sp.on,
        pick: async () => {
          await tvApp.setSpace(sp.id);
          this.loaded = false;
          this.draw();
          await this.load();
          this.focusFirst();
        },
      })),
    );
  }

  private top() {
    return html`<header>
      ${LOGO}
      ${this.spaceChip()}
      <nav aria-label="Sections">
        ${TABS.map(
          ([r, label]) => html`<button
            class="tab ${this.route === r ? 'here' : ''}"
            data-key="tab-${r}"
            aria-current=${this.route === r ? 'page' : 'false'}
            @click=${() => this.to(r)}
          >
            ${label}
          </button>`,
        )}
      </nav>
      <button class="round small" data-key="search" aria-label="Search" title="Search (/)" @click=${() => this.to('search=')}>${icon('search')}</button>
      ${this.micButton()} ${this.fullButton()} ${this.updateButton()}
      <span class="time">${this.time}</span>
    </header>`;
  }

  // Pictures for the films and songs on screen that have none: a picture kept beside the file, a
  // frame of the film, the cover in the song. Nothing is read while something plays.
  private want(a: any) {
    if (a.thumb || this.tried.has(a.id) || (a.kind !== 'video' && a.kind !== 'audio')) return;
    this.tried.add(a.id);
    this.wanted.push(a);
    void this.makePictures();
  }

  private async makePictures() {
    if (this.making) return;
    this.making = true;
    while (this.wanted.length && !this.view) {
      const a = this.wanted.shift();
      const beside = coverFileFor(a, this.assets);
      try {
        if (beside) {
          const t = await thumbOf(beside.id);
          if (t) this.thumbs.set(a.id, t);
          else this.tried.delete(a.id);
        } else {
          const b64 = await mediaThumb(a);
          if (b64) this.thumbs.set(a.id, `data:image/jpeg;base64,${b64}`);
          if (b64 && this.canKeep) await nomad.vault.setAssetThumb(a.id, b64);
        }
        this.draw();
      } catch (err) {
        // Still on its way from another device: asked for again in a while.
        if (err instanceof NotHere) setTimeout(() => this.tried.delete(a.id), 30_000);
      }
    }
    this.making = false;
  }

  private art(a: any, big = false) {
    const t = this.thumbs.get(a.id);
    if (!t) this.want(a);
    const page = a.kind === 'pdf' || a.kind === 'book' || (big && a.kind === 'audio');
    if (t && page) return html`<img class="behind" src=${t} alt="" /><img class="sheetpic ${a.kind === 'audio' ? 'album' : ''}" src=${t} alt="" />`;
    if (t) return html`<img src=${t} alt="" />`;
    return plainArt(this.nameOf(a), a.note ? 'note' : KIND_ICON[shelfOf(a)!] || 'film');
  }

  private card(a: any, row: string, first = false) {
    const p = this.progress[a.id];
    const shelf = shelfOf(a);
    const pct = isStarted(p) && p.of ? Math.max(3, Math.min(100, (p.at / p.of) * 100)) : 0;
    const what = a.note ? 'Note' : a.kind === 'pdf' ? 'PDF' : a.kind === 'book' ? 'Book' : shelf === 'read' ? 'Document' : '';
    const sub = [(shelf === 'audio' && isFinished(p) ? '' : progressText(p)) || (a.duration ? duration(a.duration) : what), row !== a.folder && a.folder ? a.folder.split('/').pop() : ''].filter(Boolean).join(' · ');
    return html`<button class="card ${shelf === 'audio' ? 'square' : ''}" data-key="${row}-${a.id}" ?data-first=${first} @focus=${shelf === 'read' ? () => this.warmVoice() : nothing} @click=${() => this.open(a)}>
      <span class="art">${this.art(a)}${pct ? html`<span class="bar"><span style="width: ${pct}%"></span></span>` : nothing}</span>
      <span class="name">${this.nameOf(a)}</span>
      <span class="sub">${sub}</span>
    </button>`;
  }

  private appCard(d: any, row: string, first = false) {
    const game = d.app?.kind === 'game';
    return html`<button class="card" data-key="${row}-${d.key}" ?data-first=${first} @click=${() => this.open(d)}>
      <span class="art">${this.appArt(d)}</span>
      <span class="name">${d.title}</span>
      <span class="sub">${d.app ? icon(d.app.input === 'controller' ? 'pad' : 'remote') : nothing}${game ? playersText(d.app) : d.description || (d.app ? 'App' : 'Drive')}</span>
    </button>`;
  }

  private appArt(d: any) {
    const pic = this.thumbs.get(d.key || d.id);
    return pic ? html`<img src=${pic} alt="" />` : plainArt(d.title, d.app?.kind === 'game' ? 'pad' : 'app');
  }

  private gameCard(g: any, first = false) {
    return html`<button class="card new" data-key="new-${g.id}" ?data-first=${first} @click=${() => this.addGame(g)}>
      <span class="art">${this.appArt(g)}<span class="add">${icon('plus')}${this.adding === g.id ? 'Adding…' : 'Add'}</span></span>
      <span class="name">${g.title}</span>
      <span class="sub">${g.description}</span>
    </button>`;
  }

  // The game becomes a drive of the user's own, and opens.
  private async addGame(g: any) {
    if (this.adding) return;
    this.adding = g.id;
    this.draw();
    try {
      const url = await nomad.tv.addGame(g.id);
      this.open({ url, title: g.title });
      this.load();
    } catch (err: any) {
      this.toast(err?.message || `${g.title} wasn’t added`);
    }
    this.adding = '';
    this.draw();
  }

  private row(title: string, cards: unknown[], more = '') {
    return cards.length
      ? html`<section>
          <h2>${title}</h2>
          <div class="row">
            ${cards}
            ${more ? html`<button class="card all" data-key="all-${more}" @click=${() => this.to(more)}><span class="art">See all</span></button>` : nothing}
          </div>
        </section>`
      : nothing;
  }

  private appsSorted() {
    return [...this.apps].sort((a, b) => Number(!!b.app) - Number(!!a.app));
  }

  private home() {
    const rows = homeRows(this.assets, this.progress);
    const list = (items: any[], row: string) => items.slice(0, ROW).map((a) => this.card(a, row));
    const more = (items: any[], tab: string) => (items.length > ROW ? tab : '');
    const files = rows.read.filter((a: any) => !a.note);
    const notes = rows.read.filter((a: any) => a.note);
    if (!rows.hero && !this.apps.length) return html`${this.top()}${this.empty()}`;
    return html`${rows.hero ? this.hero(rows.hero) : this.top()}
      <div class="rows ${rows.hero ? '' : 'flat'}">
        ${this.row('Continue', rows.continue.length > 1 ? rows.continue.slice(1, ROW).map((a: any) => this.card(a, 'continue')) : [])}
        ${this.row('Movies and videos', list(rows.video, 'video'), more(rows.video, 'video'))}
        ${this.row('Music', list(rows.audio, 'audio'), more(rows.audio, 'audio'))}
        ${this.row('Books and documents', list(files, 'files'), more(files, 'read'))} ${this.row('Notes', list(notes, 'notes'), more(notes, 'read'))}
        ${this.row('Games and apps', this.appsSorted().slice(0, ROW).map((d) => this.appCard(d, 'apps')), more(this.apps, 'apps'))}
      </div>`;
  }

  private empty() {
    return html`<div class="empty">
      <h1>Nothing to watch here yet</h1>
      <p>Add films, music, PDFs and books to ${this.space ? `${this.space}’s` : 'this Space’s'} Assets${tvApp ? ' on your computer or phone' : ''}, and they show up here${tvApp ? '' : ', on every computer in the Space'}.</p>
      ${this.assetsButton()}
    </div>`;
  }

  private assetsButton() {
    return tvApp ? nothing : html`<button class="btn" data-first @click=${() => (location.href = 'nomad://assets/')}>Open Assets</button>`;
  }

  private hero(a: any) {
    const p = this.progress[a.id];
    const going = isStarted(p);
    const shelf = shelfOf(a);
    const verb = shelf === 'read' ? (going ? 'Keep reading' : 'Read') : going ? 'Resume' : 'Play';
    const about = [
      a.duration ? duration(a.duration) : '',
      going ? progressText(p) : '',
      a.note ? 'In your Notes' : a.folder ? `In ${a.folder.split('/').join(' · ')}` : `In ${this.space ? `${this.space}’s` : 'your'} Assets`,
    ].filter(Boolean);
    if (a.kind === 'video') this.heroFrame(a, going ? p.at : 0);
    const frame = a.kind === 'video' && this.still.key.startsWith(`${a.id}@`) ? this.still.el : null;
    return html`<div class="hero">
        <div class="h-art ${shelf === 'video' ? '' : 'still'}">${frame || this.art(a, true)}</div>
        <div class="h-shade"></div>
      </div>
      ${this.top()}
      <div class="h-text">
        <h1>${this.nameOf(a)}</h1>
        <p>${about.join(' · ')}</p>
        <div class="h-btns">
          <button class="btn" data-first data-key="hero" @click=${() => this.open(a)}>${icon(shelf === 'read' ? 'voice' : 'play')}${verb}</button>
          ${going
            ? html`<button class="btn" data-key="hero-start" @click=${() => this.open(a, true)}>Start over</button>
                <button class="btn" data-key="hero-off" @click=${() => this.forget(a.id)}>Remove from Continue</button>`
            : nothing}
        </div>
      </div>`;
  }

  // The film itself, still, where it was left: sharper across a whole screen than its thumbnail,
  // which stays until this is ready (and if it never is).
  private async heroFrame(a: any, at: number) {
    const key = `${a.id}@${Math.floor(at)}`;
    if (this.still.key === key) return;
    this.dropStill();
    const mine = (this.still = { key, el: null as HTMLVideoElement | null, token: '' });
    const s = await nomad.vault.assetStream(a.id).catch(() => null);
    if (!s) return;
    const token = s.url.split('/').pop();
    if (this.still !== mine) return void nomad.vault.endAssetStream(token);
    mine.token = token;
    const v = document.createElement('video');
    v.muted = true;
    v.preload = 'auto';
    v.addEventListener('loadedmetadata', () => (v.currentTime = at || Math.min(30, v.duration * 0.1)), { once: true });
    v.addEventListener(
      'seeked',
      () => {
        if (this.still !== mine) return;
        mine.el = v;
        this.draw();
      },
      { once: true },
    );
    v.src = s.url;
  }

  private dropStill() {
    const { el, token } = this.still;
    this.still = { key: '', el: null, token: '' };
    if (el) {
      el.removeAttribute('src');
      el.load();
    }
    if (token) nomad.vault.endAssetStream(token)?.catch?.(() => {});
  }

  private shelf(tab: string) {
    const label = TABS.find((t) => t[0] === tab)?.[1] || '';
    let body: unknown;
    if (tab === 'apps') body = this.appsShelf();
    else {
      const items = this.assets.filter((a) => shelfOf(a) === tab);
      const notes = items.filter((a) => a.note);
      const files = items.filter((a) => !a.note);
      const folders = [...new Set(files.map((a) => a.folder || ''))].filter(Boolean).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
      const inOrder = (l: any[]) => [...l].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
      const loose = files.filter((a) => !a.folder);
      const nothingYet = {
        video: 'Films and videos you add to Assets show up here.',
        audio: 'Songs and recordings you add to Assets show up here.',
        read: 'PDFs, e-books and documents in Assets, and your Notes, show up here to be read aloud.',
      }[tab];
      body = items.length
        ? html`${this.grid(loose.length ? (folders.length ? 'Not in a folder' : '') : '', loose, tab)}
          ${folders.map((f) => this.grid(f.split('/').join(' · '), inOrder(files.filter((a) => a.folder === f)), f))} ${this.grid('Notes', notes, 'notes')}`
        : html`<div class="empty small">
            <p>${nothingYet}</p>
            ${this.assetsButton()}
          </div>`;
    }
    return html`${this.top()}
      <div class="rows flat"><h1 class="vh">${label}</h1>${body}</div>`;
  }

  private grid(title: string, items: any[], row: string) {
    if (!items.length) return nothing;
    return html`<section>${title ? html`<h2>${title}</h2>` : nothing}<div class="grid">${items.map((a) => this.card(a, row))}</div></section>`;
  }

  private appsShelf() {
    const pads = nomad.input.players();
    const part = (title: string, list: any[], row: string) =>
      list.length ? html`<section><h2>${title}</h2><div class="grid">${list.map((d) => this.appCard(d, row))}</div></section>` : nothing;
    return html`<div class="pads">
        ${pads.length
          ? pads.map((p: any) => html`<span class="pad">${icon('pad')}Player ${p.player + 1}</span>`)
          : html`<span class="pad off">${icon('pad')}Press a button on a controller to join. ${tvApp ? 'Your phone is one too: open Remote in Nomad on it.' : 'The keyboard works too.'}</span>`}
        ${this.guests.players.map((g) => html`<span class="pad ${g.here ? 'guest' : 'off'}" style="--me: ${g.color}">${icon('pad')}${g.name}</span>`)}
        <button class="btn" data-key="invite" @click=${() => this.invite()}>${icon('plus')}${this.guests.on ? 'Players’ code' : 'Invite players'}</button>
      </div>
      ${part('Games', this.apps.filter((d) => d.app?.kind === 'game'), 'games')}
      ${this.games.length ? html`<section><h2>Add a game</h2><div class="grid">${this.games.map((g, i) => this.gameCard(g, !i && !this.apps.length))}</div></section>` : nothing}
      ${part('Apps', this.apps.filter((d) => d.app?.kind === 'app'), 'tvapps')}
      ${part(this.apps.some((d) => d.app) ? 'Other drives' : 'Drives', this.apps.filter((d) => !d.app), 'drives')}`;
  }

  private searchPage() {
    const words = queryWords(this.query);
    const named = new Set(this.named(this.query));
    let files = this.assets.filter((a) => named.has(a));
    let apps = this.apps.filter((d) => named.has(d));
    const said = this.asked?.words === this.query.trim() ? this.asked : null;
    if (!named.size) {
      // Nothing has every word: what comes close, since words are often heard or typed a little wrong.
      const near = new Set(matchSpoken(this.query, this.things()).map((t: any) => t.item));
      files = this.assets.filter((a) => near.has(a));
      apps = this.apps.filter((d) => near.has(d));
    }
    const none = words.length && !files.length && !apps.length;
    const of = (s: string) => files.filter((a) => shelfOf(a) === s);
    return html`${this.top()}
      <div class="rows flat">
        <h1 class="vh">Search</h1>
        <label class="find">
          ${icon('search')}
          <input
            type="text"
            data-first
            data-key="field"
            aria-label="Search"
            placeholder="Search films, music, books, notes and games"
            .value=${this.query}
            @input=${(e: any) => {
              this.query = e.target.value;
              this.route = `search=${this.query}`;
              history.replaceState(history.state, '', `#${encodeURIComponent(this.route)}`);
              this.draw();
            }}
            @keydown=${(e: KeyboardEvent) => {
              if (e.key !== 'Enter') return;
              e.preventDefault(); // or the same Enter opens what it lands on
              this.root.querySelector<HTMLElement>('.rows .card')?.focus();
            }}
          />
          ${!this.canListen
            ? nothing
            : html`<button class="round small" aria-label="Say what to search for" title="Say what to search for" @click=${() => this.listen('field')}>${icon('mic')}</button>`}
        </label>
        ${none && !said ? html`<p class="none">Nothing here has “${this.query}” in its name.</p>` : nothing}
        ${words.length && !named.size && this.canAsk ? this.askPart(said) : nothing}
        ${this.grid('Movies and videos', of('video'), 's-video')}
        ${this.grid('Music', of('audio'), 's-audio')} ${this.grid('Reading', of('read'), 's-read')}
        ${apps.length ? html`<section><h2>Games and apps</h2><div class="grid">${apps.map((d) => this.appCard(d, 's-apps'))}</div></section>` : nothing}
      </div>`;
  }

  private askPart(said: App['asked']) {
    const button = (label: string) => html`<button class="btn" data-key="ask" @click=${() => this.ask()}>${icon('spark')}${label}</button>`;
    if (!said)
      return html`<section class="ask">
        ${button('Ask your AI')}
        <p>It picks from the names and details of what’s here. It doesn’t get the files.</p>
      </section>`;
    if (said.busy) return html`<section class="ask" aria-busy="true"><button class="btn" data-key="ask">${icon('spark')}Your AI is choosing…</button></section>`;
    if (said.error || !said.items.length)
      return html`<section class="ask">
        ${button('Ask again')}
        <p role="status">${said.error || said.why || 'Your AI found nothing here that fits.'}</p>
      </section>`;
    return html`<section class="ask">
      <h2>Your AI suggests</h2>
      ${said.why ? html`<p role="status">${said.why}</p>` : nothing}
      <div class="grid">${said.items.map((a) => (a.url ? this.appCard(a, 'ask') : this.card(a, 'ask')))}</div>
    </section>`;
  }

  private chooserSheet() {
    const c = this.chooser!;
    const at = Math.max(0, c.items.findIndex((i) => i.on));
    return html`<div class="scrim" @click=${() => this.back()}></div>
      <div class="sheet side" role="dialog" aria-label=${c.title}>
        <h2>${c.title}</h2>
        ${c.items.map(
          (it, i) => html`<button
            class="pick"
            ?data-first=${i === at}
            aria-pressed=${it.on ? 'true' : 'false'}
            @click=${() => {
              this.chooser = null;
              it.pick();
              this.draw();
              this.focusFirst();
            }}
          >
            ${it.label}${it.on ? icon('check') : nothing}
          </button>`,
        )}
      </div>`;
  }

  // Guests' phones (ADR-0066)
  // =

  private async lookForGuests() {
    const had = new Set(this.guests.players.map((p) => p.id));
    this.guests = await nomad.tv.players().catch(() => this.guests);
    const joined = this.guests.players.find((p) => p.here && !had.has(p.id));
    // On a computer Nomad's own window says it, over a game too.
    if (joined && tvApp) this.toast(`${joined.name} joined with their phone`);
    if (this.inviting && !this.guests.on && !this.inviting.busy && !this.inviting.error) this.inviting = null;
    this.draw();
  }

  private async invite() {
    const mine = (this.inviting = { busy: true as boolean, error: '' });
    this.draw();
    this.focusFirst();
    try {
      this.guests = await nomad.tv.invitePlayers();
    } catch (err: any) {
      mine.error = err?.message || 'Phones can’t join right now';
    }
    mine.busy = false;
    this.draw();
    this.focusFirst();
  }

  private async endInvite() {
    this.inviting = null;
    await nomad.tv.stopPlayers();
    this.focusFirst();
  }

  private inviteSheet() {
    const { busy, error } = this.inviting!;
    const { url, players } = this.guests;
    return html`<div class="scrim" @click=${() => this.back()}></div>
      <div class="sheet side invite" role="dialog" aria-label="Invite players">
        <h2>Invite players</h2>
        ${error
          ? html`<p role="alert">${error}</p><button class="btn" data-first @click=${() => this.back()}>Close</button>`
          : busy || !url
            ? html`<div class="spin" role="status" aria-label="Making a code"></div>`
            : html`<p>Scan this with a phone’s camera. It opens a controller in the phone’s browser, with nothing to install.</p>
                <div class="scan">${qrOf(url)}</div>
                <p class="addr">${url.replace(/^http:\/\//, '')}</p>
                <p class="fine">Phones need to be on the same Wi-Fi as this ${tvApp ? 'TV' : 'computer'}. They control games and nothing else here.</p>
                ${players.length ? html`<ul aria-label="Players">${players.map((p) => html`<li class=${p.here ? '' : 'away'} style="--me: ${p.color}">${p.name}${p.here ? nothing : html`<span>Away</span>`}</li>`)}</ul>` : nothing}
                <div class="h-btns">
                  <button class="btn" data-first @click=${() => this.back()}>Done</button>
                  <button class="btn" @click=${() => this.endInvite()}>Stop inviting</button>
                </div>`}
      </div>`;
  }

  private micSheet() {
    const m = this.mic;
    const offer = m.state === 'offer';
    const tips = this.view ? ['“Pause”', '“Skip two minutes”', '“Go back 30 seconds”', '“Go home”'] : ['“Play …” and its name', '“Read me …” and its name', '“Show my music”', '“Find …”'];
    return html`<div class="scrim" @click=${() => this.stopListening(true)}></div>
      <div class="sheet low" role="dialog" aria-label="Voice">
        ${offer
          ? html`<p class="big">Speak to TV mode?</p>
              <p>${m.offerText()}</p>
              <div class="h-btns">
                <button class="btn" data-first @click=${() => m.answerOffer(true)}>Download</button>
                <button class="btn" @click=${() => this.stopListening(true)}>Not now</button>
              </div>`
          : html`<div class="ear ${m.state}" style="--level: ${m.level}">${icon('mic')}</div>
              <p class="big" aria-live="polite">${this.heard || m.hint() || 'Getting ready…'}</p>
              ${this.heard || m.state === 'downloading' || this.micFor === 'field' ? nothing : html`<p class="tips">Try ${tips.map((t, i) => html`${i ? ', ' : ''}${t}`)}</p>`}
              ${tvApp ? html`<p class="fine">This TV’s speech service hears you. On most TVs that’s Google’s.</p>` : nothing}
              <button class="btn" data-first @click=${() => this.stopListening(m.state !== 'listening')}>${m.state === 'listening' ? 'Done' : 'Cancel'}</button>`}
      </div>`;
  }
}

new App(document.getElementById('app')!);
