// What to do with a film, from what is in it. Chromium reads MP4, MOV, MKV and WebM by itself, with
// H.264, VP9 or AV1 pictures and AAC, MP3, Opus, FLAC or PCM sound. What it can't read, or plays
// without its sound, is put into a shape it can as it plays (./play.ts). The engine is Nomad's own
// reader (./engine/), for what nothing else here reads: AVI and WMV files, and DTS sound.
//
// Pure. Tests: tests/unit/film-formats.test.js.

export interface Film {
  container: string; // 'mp4' | 'mov' | 'mkv' | 'webm' | 'ts' | ''
  video: { codec: string; plays: boolean } | null; // plays: this computer shows it
  audio: { codec: string; plays: boolean; reads: boolean } | null; // reads: Nomad can decode it
}

export type Plan =
  | { how: 'direct'; note: string } // as it is; the note says what is missing, if anything
  | { how: 'convert'; sound: 'copy' | 'encode' | 'none'; engine?: 'sound' | 'all'; note: string } // engine: what it reads, if anything
  | { how: 'no'; note: string };

// What the engine decodes, as codecName and mediabunny say them.
const ENGINE_PICTURE = new Set(['mpeg4', 'msmpeg4', 'mpeg1', 'mpeg2', 'vc1', 'wmv', 'mjpeg']);
const ENGINE_SOUND = new Set(['dts', 'truehd', 'mp2', 'wma']);

const OPENS = new Set(['mp4', 'mov', 'mkv', 'webm']);
// Sound Chromium plays from a file but not from a converted stream, so it counts only as it is.
const isPcm = (codec: string) => /^(pcm|ulaw|alaw)/.test(codec);

const NAMES: Record<string, string> = { hevc: 'HEVC (H.265)', av1: 'AV1', mpeg1: 'MPEG-1', mpeg2: 'MPEG-2', dts: 'DTS', truehd: 'Dolby TrueHD', ac3: 'Dolby Digital', eac3: 'Dolby Digital Plus' };
const named = (codec: string) => NAMES[codec] || codec.toUpperCase();

export function planFor(f: Film): Plan {
  if (!f.video) return { how: 'direct', note: '' }; // nothing known: let the browser try
  const a = f.audio;
  if (!f.video.plays && ENGINE_PICTURE.has(f.video.codec)) return { how: 'convert', sound: a ? 'encode' : 'none', engine: 'all', note: '' };
  if (!f.video.plays)
    return { how: 'no', note: f.video.codec ? `The picture is ${named(f.video.codec)}, which this computer can’t show.` : 'The picture is in a format Nomad can’t show.' };
  const mute = a ? `It plays without sound: the sound is ${a.codec ? `${named(a.codec)}, which` : 'in a format'} Nomad can’t play.` : '';
  if (a && !a.plays && !a.reads && ENGINE_SOUND.has(a.codec)) return { how: 'convert', sound: 'encode', engine: 'sound', note: '' };
  const hears = !a || a.plays || isPcm(a.codec);
  if (OPENS.has(f.container)) {
    if (hears) return { how: 'direct', note: '' };
    return a!.reads ? { how: 'convert', sound: 'encode', note: '' } : { how: 'direct', note: mute };
  }
  if (!a) return { how: 'convert', sound: 'none', note: '' };
  if (a.plays) return { how: 'convert', sound: 'copy', note: '' };
  return a.reads ? { how: 'convert', sound: 'encode', note: '' } : { how: 'convert', sound: 'none', note: mute };
}

// A film only the engine opens: what it found, by FFmpeg's names.
export function enginePlan(video: { codec: string; plays: boolean } | null, audio: { codec: string; plays: boolean } | null): Plan {
  if (!video) return { how: 'direct', note: '' };
  if (!video.plays) return { how: 'no', note: `The picture is ${named(video.codec)}, which Nomad can’t show.` };
  const mute = audio && !audio.plays ? `It plays without sound: the sound is ${named(audio.codec)}, which Nomad can’t play.` : '';
  return { how: 'convert', sound: audio?.plays ? 'encode' : 'none', engine: 'all', note: mute };
}

// The codec ids Matroska, MP4 and MPEG-TS use for what the reader has no name for.
export function codecName(internal: unknown): string {
  const s = String(internal ?? '');
  if (/^A_DTS|^dts|^13[01]$|^13[468]$/i.test(s)) return 'dts';
  if (/^A_TRUEHD|^mlpa/i.test(s)) return 'truehd';
  if (/^A_MPEG\/L[12]/i.test(s)) return 'mp2';
  if (/^V_MPEG2|^2$/i.test(s)) return 'mpeg2';
  if (/^V_MPEG1|^1$/i.test(s)) return 'mpeg1';
  if (/^V_MPEG4\/ISO\/(SP|ASP|AP)|^mp4v|^16$/i.test(s)) return 'mpeg4';
  if (/^V_MPEG4\/MS|^V_MS\/VFW/i.test(s)) return 'msmpeg4';
  if (/^vc-?1|^234$/i.test(s)) return 'vc1';
  return '';
}
