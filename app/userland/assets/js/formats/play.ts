// Plays a film Chromium can't read by itself: MPEG-TS, any film whose sound is Dolby Digital or DTS, and
// old films such as AVI and WMV. A picture the browser knows is never changed, only moved into fragmented
// MP4 as it plays; an old one is decoded (./engine/) and made again as H.264 or VP9. Sound it doesn't
// know is decoded and becomes stereo Opus. The <video> element stays an ordinary one (Media Source Extensions), so pausing,
// seeking and its events work as for any other film.
//
// Loaded only when a film is opened: scripts/build.js bundles ./index.ts to ../formats.build.js.
// mediabunny (MPL-2.0) reads and writes the files; @mediabunny/ac3 is FFmpeg's Dolby decoder (LGPL-2.1)
// as WebAssembly.

import {
  ALL_FORMATS,
  AppendOnlyStreamTarget,
  AudioSample,
  AudioSampleSink,
  AudioSampleSource,
  CanvasSink,
  CustomSource,
  EncodedAudioPacketSource,
  EncodedPacketSink,
  EncodedVideoPacketSource,
  Input,
  Mp4OutputFormat,
  Output,
  Quality,
  UnsupportedInputFormatError,
  VideoSample,
  VideoSampleSource,
  canEncodeVideo,
  type InputAudioTrack,
  type InputVideoTrack,
} from 'mediabunny';
import { registerAc3Decoder } from '@mediabunny/ac3';
import { Engine } from './engine';
import type { Item } from './engine/reader';
import { codecName, enginePlan, planFor, type Plan } from './rules';

declare const nomad: any;

const AHEAD = 30; // seconds made before the place it is at
const BEHIND = 40; // and kept after it
const CONTAINERS: Record<string, string> = { MP4: 'mp4', 'QuickTime File Format': 'mov', Matroska: 'mkv', WebM: 'webm', 'MPEG Transport Stream': 'ts' };

registerAc3Decoder();

/** A film in Assets, read in pieces. */
function openInput(id: string) {
  let size = 0;
  const piece = async (start: number, length: number) => {
    const p = await nomad.vault.assetChunk(id, { start, length });
    if (!p) throw new Error('This file stopped arriving. It comes from the device that added it, so that one needs to be on.');
    return p;
  };
  return new Input({
    formats: ALL_FORMATS,
    source: new CustomSource({
      prefetchProfile: 'network',
      getSize: async () => (size = (await piece(0, 1)).size),
      read: async (start, end) => {
        const out = new Uint8Array(end - start);
        for (let at = 0; at < out.length; ) {
          const p = await piece(start + at, out.length - at);
          if (!p.data.byteLength) throw new Error('This file ends too soon');
          out.set(new Uint8Array(p.data), at);
          at += p.data.byteLength;
        }
        return out;
      },
      handleUnhandledError: () => {},
    }),
  });
}

export class FilmFile {
  container = ''; // '' when only the engine reads it

  private constructor(
    private input: Input | null,
    private video: InputVideoTrack | null,
    private audio: InputAudioTrack | null,
    readonly plan: Plan,
    private engine: Engine | null = null,
  ) {}

  /** `streamUrl` is the file's address (nomad.vault.assetStream), for what the engine reads. */
  static async open(id: string, streamUrl: string): Promise<FilmFile> {
    const input = openInput(id);
    const made = (f: FilmFile) => ((f.container = container), f);
    let container = '';
    try {
      // An MPEG film's own sound can look like an MP3 to it.
      if (!CONTAINERS[(await input.getFormat()).name]) throw new UnsupportedInputFormatError();
      const [format, video, audio] = await Promise.all([input.getFormat(), input.getPrimaryVideoTrack(), input.getPrimaryAudioTrack()]);
      const vs = (await video?.getCodecParameterString()) || '';
      const as = (await audio?.getCodecParameterString()) || '';
      container = CONTAINERS[format.name];
      const vc = video && ((await video.getCodec()) || codecName(video.internalCodecId));
      const ac = audio && ((await audio.getCodec()) || codecName(audio.internalCodecId));
      const plays = (kind: string, codec: string) => !!codec && ['mp4', 'webm'].some((c) => MediaSource.isTypeSupported(`${kind}/${c}; codecs="${codec}"`));
      const plan = planFor({
        container,
        video: video && { codec: vc || '', plays: plays('video', vs) },
        audio: audio && { codec: ac || '', plays: plays('audio', as), reads: await audio.canDecode() },
      });
      if (plan.how === 'convert' && plan.engine) {
        const engine = await Engine.open(id, streamUrl, plan.engine).catch(() => null);
        if (engine && plan.engine === 'all') {
          input.dispose();
          return made(new FilmFile(null, null, null, enginePlan(engine.info.video, engine.info.audio), engine));
        }
        if (engine?.info.audio?.plays) return made(new FilmFile(input, video, audio, plan, engine));
        engine?.close();
        throw new Error('The film reader couldn’t open it');
      }
      return made(new FilmFile(input, video, audio, plan));
    } catch (err) {
      input.dispose();
      if (!(err instanceof UnsupportedInputFormatError)) throw err;
    }
    const engine = await Engine.open(id, streamUrl, 'all');
    return new FilmFile(null, null, null, enginePlan(engine.info.video, engine.info.audio), engine);
  }

  close() {
    this.input?.dispose();
    this.engine?.close();
  }

  /** A picture from a moment in, for a film the browser can't open. */
  async frame(side: number): Promise<HTMLCanvasElement | OffscreenCanvas | null> {
    if (this.engine && !this.video) {
      const { start, duration, video } = this.engine.info;
      if (!video?.plays) return null;
      for await (const it of this.engine.items(start + Math.min(1, duration / 3), () => true)) {
        if (it.kind !== 'video') continue;
        const frame = pictureOf(it, 0).toVideoFrame();
        const w = it.width * video.shape;
        const k = Math.min(1, side / Math.max(w, it.height));
        const c = new OffscreenCanvas(Math.round(w * k), Math.round(it.height * k));
        c.getContext('2d')!.drawImage(frame, 0, 0, c.width, c.height);
        frame.close();
        return c;
      }
      return null;
    }
    if (!this.video || !(await this.video.canDecode())) return null;
    const w = await this.video.getDisplayWidth();
    const h = await this.video.getDisplayHeight();
    const k = Math.min(1, side / Math.max(w, h));
    const sink = new CanvasSink(this.video, { width: Math.round(w * k), height: Math.round(h * k), fit: 'fill' });
    const from = await this.video.getFirstTimestamp();
    return ((await sink.getCanvas(from + 1)) || (await sink.getCanvas(from)))?.canvas || null;
  }

  /** Feed `el`, which plays from the returned address. `failed` hears why it can't go on. */
  play(el: HTMLVideoElement, failed: (why: string) => void): { url: string; offset(): number; close(): void } {
    const ms = new MediaSource();
    const url = URL.createObjectURL(ms);
    const feed = new Feed(ms, el, this.video, this.audio, this.engine, this.plan.how === 'convert' ? this.plan.sound : 'none', failed);
    return {
      url,
      offset: () => feed.start,
      close: () => {
        feed.close();
        URL.revokeObjectURL(url);
      },
    };
  }
}

function pictureOf(it: Item & { kind: 'video' }, at: number, shape = 1) {
  const hd = it.height > 576;
  return new VideoSample(it.data as any, {
    format: it.format,
    codedWidth: it.width,
    codedHeight: it.height,
    timestamp: at,
    ...(shape !== 1 && { displayWidth: Math.round(it.width * shape), displayHeight: it.height }), // a DVD's pixels aren't square
    colorSpace: { matrix: hd ? 'bt709' : 'smpte170m', primaries: hd ? 'bt709' : 'smpte170m', transfer: 'bt709', fullRange: it.fullRange },
  });
}

// How an old film's picture is made again: in the computer's own encoder when it has one, and no
// bigger than 720p when it has none, so it keeps up.
async function encodingFor(video: NonNullable<Engine['info']['video']>) {
  const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
  let width = even(video.width);
  let height = even(video.height);
  const config = (codec: string): VideoEncoderConfig => ({ codec, width, height, bitrate: 6e6, hardwareAcceleration: 'prefer-hardware' });
  const fast = typeof VideoEncoder !== 'undefined' && (await VideoEncoder.isConfigSupported(config('avc1.640028')).then((r) => r.supported, () => false));
  if (!fast && height > 720) {
    width = even((width * video.shape * 720) / height);
    height = 720;
  }
  const quality = new Quality({ bitrate: Math.round(Math.min(10e6, Math.max(1.2e6, width * height * Math.min(60, video.fps) * 0.16))) });
  for (const [codec, mime] of [['avc', 'avc1.640028'], ['vp9', 'vp09.00.40.08']] as const) {
    if (!MediaSource.isTypeSupported(`video/mp4; codecs="${mime}"`) || !(await canEncodeVideo(codec, { width, height, quality }))) continue;
    return { codec, mime, quality, size: width !== video.width || height !== video.height ? { width, height } : undefined };
  }
  throw new Error('This device can’t make this film’s picture into one it plays.');
}

// Fills the MediaSource from where the film is. A seek to a part that isn't made yet drops the run
// that's going and starts another from there.
class Feed {
  private sb: SourceBuffer | null = null;
  private run = 0;
  private closed = false;
  start = 0; // the file's first timestamp: a recording's clock rarely starts at 0
  private output: Output | null = null;
  private encoding: Awaited<ReturnType<typeof encodingFor>> | null = null;
  private wake = () => {};
  private starting: Promise<unknown> = Promise.resolve();

  constructor(
    private ms: MediaSource,
    private el: HTMLVideoElement,
    private video: InputVideoTrack | null, // null: the engine reads the picture
    private audio: InputAudioTrack | null,
    private engine: Engine | null,
    private sound: 'copy' | 'encode' | 'none',
    private failed: (why: string) => void,
  ) {
    ms.addEventListener('sourceopen', () => void this.open(), { once: true });
    el.addEventListener('seeking', this.onSeek);
    el.addEventListener('timeupdate', this.onTime);
  }

  close() {
    this.closed = true;
    this.run++;
    this.el.removeEventListener('seeking', this.onSeek);
    this.el.removeEventListener('timeupdate', this.onTime);
    this.wake();
    this.output?.cancel().catch(() => {});
  }

  private async open() {
    try {
      if (!this.video) return await this.openEngine();
      const codecs = [await this.video.getCodecParameterString()];
      if (this.sound === 'copy') codecs.push(await this.audio!.getCodecParameterString());
      else if (this.sound === 'encode') codecs.push('opus');
      const tracks = this.audio && this.sound !== 'none' ? [this.video, this.audio] : [this.video];
      const firsts = await Promise.all(tracks.map((t) => t.getFirstTimestamp()));
      this.start = Math.min(...firsts);
      const input = this.video.input;
      const end = (await input.getDurationFromMetadata(tracks)) ?? (await input.computeDuration(tracks));
      this.take(end - this.start, codecs);
    } catch (err) {
      this.fail(err);
    }
  }

  private async openEngine() {
    const { start, duration, video } = this.engine!.info;
    this.encoding = await encodingFor(video!);
    this.start = start;
    this.take(duration, this.sound === 'none' ? [this.encoding.mime] : [this.encoding.mime, 'opus']);
  }

  private take(duration: number, codecs: (string | null)[]) {
    if (this.closed || this.ms.readyState !== 'open') return;
    this.ms.duration = Math.max(0.1, duration);
    this.sb = this.ms.addSourceBuffer(`video/mp4; codecs="${codecs.join(',')}"`);
    this.sb.mode = 'segments';
    this.begin(this.el.currentTime);
  }

  private fail(err: any) {
    if (this.closed) return;
    console.warn('[formats]', err);
    this.failed(err?.message || 'This film couldn’t be read.');
  }

  private ahead() {
    const b = this.sb!.buffered;
    const t = this.el.currentTime;
    for (let i = 0; i < b.length; i++) if (b.start(i) <= t + 0.25 && b.end(i) > t) return b.end(i) - t;
    return -1;
  }

  private onTime = () => this.wake();
  private onSeek = () => {
    if (!this.sb || this.closed) return;
    if (this.ahead() > 0) return this.wake();
    this.begin(this.el.currentTime);
  };

  private begin(at: number) {
    const run = ++this.run;
    this.wake();
    const old = this.output;
    this.output = null;
    // One after the other: what the old run had is dropped before the new one's first piece.
    this.starting = this.starting
      .then(() => old?.cancel())
      .catch(() => {})
      .then(async () => {
        if (run !== this.run) return;
        await this.idle();
        if (run !== this.run) return;
        if (this.ms.readyState === 'open') this.sb!.abort(); // after the end, remove() opens it again
        if (this.sb!.buffered.length) {
          this.sb!.remove(0, Infinity);
          await this.idle();
        }
        if (run === this.run) this.make(run, at).catch((err) => run === this.run && this.fail(err));
      })
      .catch((err) => this.fail(err));
  }

  private outputFor(run: number) {
    return (this.output = new Output({
      format: new Mp4OutputFormat({ fastStart: 'fragmented', minimumFragmentDuration: 0.5 }),
      target: new AppendOnlyStreamTarget(new WritableStream({ write: (chunk) => this.append(run, chunk) })),
    }));
  }

  private async finish(run: number, output: Output) {
    const on = () => run === this.run && !this.closed;
    if (!on()) return;
    this.output = null; // nothing left to call off
    await output.finalize();
    await this.idle();
    if (on() && this.ms.readyState === 'open') this.ms.endOfStream();
  }

  // Sound the engine or the Dolby decoder gives, as Opus.
  private opus(output: Output, channels: number) {
    const numberOfChannels = Math.min(2, channels);
    const src = new AudioSampleSource({ codec: 'opus', quality: new Quality({ bitrate: 96_000 * numberOfChannels }), transform: { numberOfChannels, sampleRate: 48_000 } });
    output.addAudioTrack(src);
    return src;
  }

  private async addSound(src: AudioSampleSource, it: Item & { kind: 'audio' }) {
    const s = new AudioSample({ data: it.data as any, format: 'f32-planar', numberOfChannels: it.channels, sampleRate: it.rate, timestamp: Math.max(0, it.at - this.start) });
    await src.add(s).finally(() => s.close());
  }

  // An old film: every picture and sound is made again from `at`.
  private async remake(run: number, at: number) {
    const on = () => run === this.run && !this.closed;
    const output = this.outputFor(run);
    const { codec, quality, size } = this.encoding!;
    const video = new VideoSampleSource({ codec, quality, keyFrameInterval: 2, latencyMode: 'realtime', sizeChangeBehavior: 'fill', ...(size && { transform: size }) });
    output.addVideoTrack(video);
    const audio = this.sound === 'encode' ? this.opus(output, 2) : null;
    await output.start();
    for await (const it of this.engine!.items(this.start + at, on)) {
      if (it.kind === 'video') {
        const s = pictureOf(it, Math.max(0, it.at - this.start), this.engine!.info.video!.shape);
        await video.add(s).finally(() => s.close());
      } else if (audio) await this.addSound(audio, it);
      if (!on()) return;
    }
    video.close();
    audio?.close();
    await this.finish(run, output);
  }

  private async make(run: number, at: number) {
    if (!this.video) return this.remake(run, at);
    const on = () => run === this.run && !this.closed;
    const packets = new EncodedPacketSink(this.video);
    const key = (await packets.getKeyPacket(at + this.start)) || (await packets.getFirstKeyPacket());
    if (!key) throw new Error('There is no picture in this file.');
    const from = Math.max(this.start, key.timestamp);
    const config = await this.video.getDecoderConfig();
    if (!on()) return;
    const output = this.outputFor(run);
    const video = new EncodedVideoPacketSource((await this.video.getCodec())!);
    output.addVideoTrack(video, { rotation: await this.video.getRotation() });
    let sound: (() => Promise<void>) | null = null;
    if (this.audio && this.sound === 'copy') {
      const track = this.audio;
      const src = new EncodedAudioPacketSource((await track.getCodec())!);
      output.addAudioTrack(src);
      sound = async () => {
        const sink = new EncodedPacketSink(track);
        const first = (await sink.getPacket(from)) || (await sink.getFirstPacket());
        const meta = { decoderConfig: (await track.getDecoderConfig())! };
        if (first) for await (const p of sink.packets(first)) {
          if (!on()) return;
          if (p.timestamp >= from) await src.add(p.clone({ timestamp: p.timestamp - this.start }), meta);
        }
        src.close();
      };
    } else if (this.engine) {
      const src = this.opus(output, 2);
      sound = async () => {
        for await (const it of this.engine!.items(from, on)) if (it.kind === 'audio') await this.addSound(src, it);
        src.close();
      };
    } else if (this.audio && this.sound === 'encode') {
      const track = this.audio;
      const src = this.opus(output, await track.getNumberOfChannels());
      sound = async () => {
        for await (const s of new AudioSampleSink(track).samples(from)) {
          if (!on()) return s.close();
          if (s.timestamp >= from) {
            s.setTimestamp(s.timestamp - this.start);
            await src.add(s);
          }
          s.close();
        }
        src.close();
      };
    }
    await output.start();
    const picture = async () => {
      for await (const p of packets.packets(key)) {
        if (!on()) return;
        await video.add(p.clone({ timestamp: Math.max(0, p.timestamp - this.start) }), { decoderConfig: config! });
      }
      video.close();
    };
    await Promise.all([picture(), sound?.()]);
    await this.finish(run, output);
  }

  private idle() {
    const sb = this.sb!;
    return sb.updating ? new Promise<void>((r) => sb.addEventListener('updateend', () => r(), { once: true })) : Promise.resolve();
  }

  // Takes a piece once there is room: this is what holds the whole run back.
  private async append(run: number, chunk: Uint8Array) {
    const on = () => run === this.run && !this.closed;
    while (on() && this.ahead() > AHEAD) {
      await new Promise<void>((r) => {
        const t = setTimeout(r, 2000);
        this.wake = () => (clearTimeout(t), r());
      });
    }
    for (let tries = 0; on(); tries++) {
      await this.idle();
      if (!on()) return;
      const sb = this.sb!;
      const old = this.el.currentTime - BEHIND;
      if (sb.buffered.length && old > 5 && sb.buffered.start(0) < old - 20) {
        sb.remove(0, old);
        continue;
      }
      try {
        sb.appendBuffer(chunk as any);
      } catch (err: any) {
        if (err?.name !== 'QuotaExceededError' || tries > 50) throw err;
        if (old > 1) sb.remove(0, this.el.currentTime - 5);
        await new Promise((r) => setTimeout(r, 1000)); // full: some of it has to play first
        continue;
      }
      return this.idle();
    }
  }
}
