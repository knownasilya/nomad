// TV mode inside the Nomad app on an Android TV (ADR-0065): the same page, with the parts of nomad.*
// it uses answered by the app (mobile/components/TvMode.tsx) in place of desktop's RPC. Imported first
// by app-entry.ts, which scripts/build-tv-page.mjs bundles into mobile/lib/tvPage.ts. Never part of
// nomad://tv itself.
//
// nomad.tv.app is there only here: what a TV has that a computer doesn't.

import { linkOf } from '../../../../shared/tv-link.mjs';
import { Ear } from './ear';
import { qrOf } from './qr';

const w = window as any;
const waiting = new Map<number, { resolve(v: any): void; reject(e: Error): void }>();
let nextId = 1;

function call(name: string, args: Record<string, unknown> = {}): Promise<any> {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    w.ReactNativeWebView.postMessage(JSON.stringify({ type: 'tv', id, name, args }));
  });
}

w.__tvReply = (id: number, ok: boolean, value: any) => {
  const job = waiting.get(id);
  waiting.delete(id);
  if (ok) job?.resolve(value);
  else job?.reject(new Error(value || 'Something went wrong'));
};

const changes = new EventTarget();
w.__tvEvent = (name: string) => changes.dispatchEvent(new Event(name));

const bytesOf = (base64: string) => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));

// A file's loopback address while its pieces are read, so each piece isn't another stream. A film is
// read in many places at once, its end among the first, so it is given back once nothing has read it for a while.
const PIECE = 4 * 1024 * 1024;
const KEEP_MS = 60_000;
const urls = new Map<string, { url: Promise<string>; timer: any }>();
function giveBack(id: string) {
  const u = urls.get(id);
  if (!u) return;
  urls.delete(id);
  clearTimeout(u.timer);
  void u.url.then((url) => url && call('endAssetStream', { token: url.split('/').pop() })).catch(() => {});
}
async function piece(id: string, start: number, length: number) {
  let u = urls.get(id);
  if (!u) urls.set(id, (u = { url: call('assetStream', { id }).then((s) => s?.url || ''), timer: 0 }));
  clearTimeout(u.timer);
  u.timer = setTimeout(giveBack, KEEP_MS, id);
  const url = await u.url;
  const res = url ? await fetch(url, { headers: { Range: `bytes=${start}-${start + length - 1}` } }) : null;
  if (!res?.ok) {
    giveBack(id);
    return null;
  }
  const size = Number(res.headers.get('Content-Range')?.split('/')[1] ?? res.headers.get('Content-Length') ?? 0);
  return { size, data: await res.arrayBuffer() };
}

// The WAV the TV's voice made, as what nomad.speech.say gives: its samples and their rate.
function samplesOf(wav: Uint8Array) {
  const v = new DataView(wav.buffer);
  const tag = (at: number) => String.fromCharCode(...wav.subarray(at, at + 4));
  let sampleRate = 24000;
  let channels = 1;
  for (let at = 12; at + 8 <= wav.length; ) {
    const size = v.getUint32(at + 4, true);
    if (tag(at) === 'fmt ') {
      channels = v.getUint16(at + 10, true);
      sampleRate = v.getUint32(at + 12, true);
    } else if (tag(at) === 'data') {
      // An engine may leave the size unset: the samples go on to the end then.
      const end = Math.min(wav.length, size && size !== 0xffffffff ? at + 8 + size : wav.length);
      const all = new Int16Array(wav.slice(at + 8, end - ((end - at) % 2)).buffer);
      return { sampleRate, pcm: (channels > 1 ? all.filter((_, i) => i % channels === 0) : all).buffer };
    }
    at += 8 + size + (size % 2);
  }
  throw new Error('The voice made nothing');
}

w.nomad = {
  input: w.__nomadInput,
  tv: {
    home: () => call('home'),
    progress: (id: string) => call('progress', { id }),
    saveProgress: (progress: any) => call('saveProgress', { progress }),
    forgetProgress: (id: string) => call('forgetProgress', { id }),
    addGame: (id: string) => call('addGame', { id }),
    gameCover: (id: string) => call('gameCover', { id }),
    // One of the user's computers answers.
    canAsk: () => call('canAsk'),
    ask: (words: string, things: any[], when: string) => call('ask', { words, things, when }),
    players: () => call('players'),
    invitePlayers: () => call('invitePlayers'),
    stopPlayers: () => call('stopPlayers'),
    watchPlayers: () => changes,
    app: {
      /** { code, ms } to type on a computer, or { linked: true }. */
      linkCode: () => call('linkCode'),
      /** The code as a QR code a phone's camera opens. */
      qr: (code: string) => qrOf(linkOf(code)),
      /** Whether the TV has a speech recognizer, and what listens with it in place of Dictation. */
      canListen: () => call('canListen'),
      ear: (host: any) => new Ear(host, call),
      /** A game or an app, over TV mode. */
      open: (url: string, title: string) => call('open', { url, title }),
      spaces: () => call('spaces'), // [{ id, name, color, on }]
      setSpace: (id: string) => call('setSpace', { id }),
      exit: () => call('exit'),
      /** A newer Nomad: { version, busy }, or null. 'update' on watchAppData() says it changed. */
      update: () => call('update'),
      installUpdate: () => call('installUpdate'),
      cover: async (key: string) => {
        const data = await call('cover', { key });
        return data && bytesOf(data);
      },
    },
  },
  vault: {
    listNotes: () => call('listNotes'),
    assetChunk: (id: string, { start = 0, length = PIECE } = {}) => piece(id, start, Math.min(length, PIECE)),
    assetData: (id: string) => call('assetThumb', { id }),
    assetStream: (id: string) => call('assetStream', { id }),
    endAssetStream: (token: string) => call('endAssetStream', { token }),
    setAssetThumb: (id: string, thumb: string) => call('setAssetThumb', { id, thumb }),
    watchAppData: () => changes,
  },
  speech: {
    status: () => call('speechStatus'),
    setVoice: (id: string) => call('speechSet', { voice: id }),
    setSpeed: (speed: number) => call('speechSet', { speed }),
    say: async ({ text, lang }: { text: string; lang?: string }) => samplesOf(bytesOf(await call('speechSay', { text, lang: lang || '' }))),
    hush: () => call('speechHush'),
    warm: async () => {},
    prepare: async () => {},
    stopDownload: async () => {},
    watch: () => Object.assign(new EventTarget(), { close() {} }),
  },
};

// The remote's Back (the app gets it, not the page).
w.__tvBack = () => w.dispatchEvent(new Event('tv-back'));

export {};
