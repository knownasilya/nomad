// Dictation: Nomad types what you say, on the device itself, with TinyASR
// (https://github.com/dkaraush/tinyasr, Telegram's on-device speech recognizer, GPL-3.0).
// The phone records and recognizes in modules/nomad-dictation (Kotlin + a Rust library over tinyasr),
// desktop in app/bg/dictation (TinyASR's WebAssembly). This file is the pure part both use: which
// speech model holds a language, where it downloads from, and how the recognizer's words become text
// in a field. It is in mobile/lib/dictation.ts and app/lib/dictation.ts, byte for byte (the phone's
// bundle can't reach app/). Tests: tests/unit/mobile-dictation.test.js.

// One speech model ("pack") recognizes a few languages. The files come from TinyASR's repository at
// one commit, checked against these hashes, gzipped as they are there.
export const MODEL_COMMIT = '39021c5372df3d311c9968583c60331e03ab097b'
export const modelUrl = (file: string) => `https://raw.githubusercontent.com/dkaraush/tinyasr/${MODEL_COMMIT}/models/${file}`

export interface ModelFile { name: string; url: string; sha256: string; bytes: number }
export interface Pack { id: string; bytes: number; sha256: string; langs: string[] }

// Silero VAD, which every pack needs beside it.
export const VAD: ModelFile = {
  name: 'silero_vad.onnx',
  url: modelUrl('silero_vad.onnx.gz'),
  sha256: '4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13',
  bytes: 1936861
}

// Every pack at MODEL_COMMIT: its languages are the codes the file names, in its order.
export const PACKS: Pack[] = [
  { id: 'am', bytes: 36730123, sha256: '51a75b6df8bdc1b1d220015c5a9849499dfe63b8e1c59b7e9d4fa5777f6bb827', langs: ['am'] },
  { id: 'ar', bytes: 31288207, sha256: '5fe1ead077de58c3ad899b9ca8f25bf64797872ca8f8a380d41a8ed927e8cbb4', langs: ['ar', 'ar-EG', 'ar-Levantine', 'ar-Gulf', 'ar-IQ', 'ar-MA', 'ar-DZ', 'ar-TN', 'ar-LY', 'ar-SD', 'ar-YE', 'ar-MR'] },
  { id: 'be', bytes: 36771925, sha256: '550c75a2e67f7d9a8f9a294a30d174ea3d4e6823035ce7905581f034c406f744', langs: ['be'] },
  { id: 'bg-sr-hr-bs-sl-mk', bytes: 36792926, sha256: '633afa5ce0d5f8395bf340c40d74135e8c688e9039d7a29b2f3793ceb1fe55a9', langs: ['bg', 'sr', 'sr_latn', 'hr', 'bs', 'sl', 'mk'] },
  { id: 'bn', bytes: 35834382, sha256: 'acf676cdf33b97072f83224a5af7af105f1a4d86d7e448b6a4afc5d387cba791', langs: ['bn'] },
  { id: 'el', bytes: 35845004, sha256: 'd3f8672c1908d2bcc34c92ee33b32ea89deea0c0e94559b923d5b4a7f3cc2361', langs: ['el'] },
  { id: 'en-es-it-pt', bytes: 32201841, sha256: '7f2dcfcf16abd076769291aff538afa48ae08697c1ec69b90c7b9896f28b2e20', langs: ['en', 'es', 'it', 'pt'] },
  { id: 'en-fa', bytes: 30111631, sha256: '026ec5da9f9eede7619f2c18e1fe2766a389dd6368f998572d2edc7cb9e36411', langs: ['en', 'fa'] },
  { id: 'en-km', bytes: 30127841, sha256: '3c967ecf85208ef859f8610084df306b844f01a82f072aeda1413f960774d590', langs: ['en', 'km'] },
  { id: 'en-ru-uk', bytes: 33400935, sha256: '5215d4e6c90b9c119f1267862d83833ba5b6ea9c28c5df4ebefe4265e26f2f53', langs: ['en', 'ru', 'uk'] },
  { id: 'fa', bytes: 35815700, sha256: 'aaec798b1752cac92070a21f76ade1eb5773d118990345006f92891978a81514', langs: ['fa'] },
  { id: 'fr-de', bytes: 32274593, sha256: 'bad824503ae2250abab9004e36e863746e540209e01200a2294314e185a6b226', langs: ['fr', 'de'] },
  { id: 'gu-bn-pa-si-or-as', bytes: 38290793, sha256: '5199fb8981ed019731d7baa1b078043607814b9c10ee76f0ef741a4583d9c83d', langs: ['gu', 'bn', 'pa', 'si', 'or', 'as'] },
  { id: 'he', bytes: 37799563, sha256: 'dcda824d137c690816796803af6dfccaab82beb3a1d9387e446803b12aa2d365', langs: ['he'] },
  { id: 'hi-mr-ur', bytes: 31845599, sha256: '5f537351717b1770462a9d5b5c073e02a8f861b7610afcf517f7b7127cff3840', langs: ['hi', 'hi-Deva', 'mr', 'mr-Deva', 'ur'] },
  { id: 'hu-fi-et', bytes: 37774766, sha256: '1a9748a89206e1dd0d34111d36e9c26e6ce81118da9258287601adcaaebca353', langs: ['hu', 'fi', 'et'] },
  { id: 'id-ms', bytes: 31307751, sha256: '6182c427226c7ac59e92690fb86cde8414eba8ecb41af1d048bfb19d0e552756', langs: ['id', 'ms'] },
  { id: 'ja', bytes: 38764152, sha256: 'a45ae9ceefd835f445129186d305162ee40a2c7603b2c8bd762e4a51cbb303d7', langs: ['ja', 'ja-Hira', 'ja-Kana'] },
  { id: 'ka-hy', bytes: 36813389, sha256: '28977ea8f4dae34968e1bc8f717dc8c34773fdbad97e5991c4fa369e22e5d73b', langs: ['ka', 'hy'] },
  { id: 'kk-ky', bytes: 37766871, sha256: '8cebf29c2f128fbbeed46a93681f47303dc80d0418a723671ba56fe2c2da1f06', langs: ['kk', 'ky'] },
  { id: 'ko', bytes: 37771646, sha256: '90628502ceb88b0d06f7d47a0d01f2a2c5be7ff5df940050c8a58837396a24f0', langs: ['ko'] },
  { id: 'ku', bytes: 36787172, sha256: '9036cad19914bbdef6e57e75632c397bfea8a38fa2c247ac07098deb73e4b04a', langs: ['ku-Kurmanji', 'ku-Sorani'] },
  { id: 'lt-lv', bytes: 36807639, sha256: '908d833e27a77289c20ff114b9567e45836d33eb7b79af037df649906b7d6991', langs: ['lt', 'lv'] },
  { id: 'mn', bytes: 36715471, sha256: '4ad0c074a4996f2e7de27a96504b5967fb53dc218b1c701c7c7b34d87f50f295', langs: ['mn'] },
  { id: 'my', bytes: 35838550, sha256: 'd0deec7b8c745e5f66424c3b98e745d300b0c5f881372a040216dfcbdffda7ce', langs: ['my'] },
  { id: 'nl-sv-no-da-is-af', bytes: 38278216, sha256: 'f3953e13b986071c11fc333ae6d9ca973fc0a67e9364fb5203e4ac7082e8d234', langs: ['nl', 'sv', 'no-Bokmål', 'no-Nynorsk', 'da', 'is', 'af'] },
  { id: 'pl-cs-sk', bytes: 31813790, sha256: '571550b959e5214de3d8426db75cf108eda63bb532795200c32f0838fbb91849', langs: ['pl', 'cs', 'sk'] },
  { id: 'ro-sq', bytes: 36809390, sha256: '3ded1e7a2330cf38ebabbf1521d90f91ab6f3c32fbf01be009910fc190546d91', langs: ['ro', 'sq'] },
  { id: 'ta-te-kn-ml', bytes: 38749394, sha256: '650a602c38c3472f0edc7aed79419fa059dc1b8887dc2e49e2333503add04853', langs: ['ta', 'te', 'kn', 'ml'] },
  { id: 'tg', bytes: 36742404, sha256: '33eaf337b15c98673606e8865be06aa5847c329aed16fd623ac80cdf46592785', langs: ['tg'] },
  { id: 'th-lo', bytes: 36804890, sha256: 'eb8454822468b5d6b84846cd51ad92b1714278d435cefb818f8b43de68916e5c', langs: ['th', 'lo'] },
  { id: 'tk', bytes: 36778359, sha256: '17c8a03f92f6a80f3d20536fea81b685b8fe801f7b2226c767cf0f27fb27c967', langs: ['tk'] },
  { id: 'tr-az', bytes: 31313514, sha256: '84120b4649fa4d0d44888ef149d03cac9e4cdfd895d3dd17739f07cc63c85f67', langs: ['tr', 'az'] },
  { id: 'tt-ba', bytes: 37754690, sha256: 'ef115fb5378a2dfed47504c39383fb64a57561fdc417044e1732a2959b7feb7c', langs: ['tt', 'ba'] },
  { id: 'uz', bytes: 34192850, sha256: '525696fb30a35ca5adb5615faec55553f451b9c2aa5401b33fa15bec2ae833b6', langs: ['en', 'uz-Latn', 'uz-Latin-Russian', 'uz-Cyrl'] },
  { id: 'vi', bytes: 36794081, sha256: '3181dd5e2382c447fb09e204b90dd43f5cf93d44dab32ee20bb2b162cee139bb', langs: ['vi'] },
  { id: 'yue', bytes: 39728127, sha256: '8e7cce5aed5c546930259bb7f0eb5073b72194c2a403775b5b30e00c32fec29e', langs: ['yue'] },
  { id: 'zh', bytes: 37248441, sha256: '5c381dab6ed388ac485c957835e3fe0d67edaebf00c98163b0666dabab478eea', langs: ['zh-Hans', 'zh-Hant'] },
]

export const packById = (id: string): Pack | undefined => PACKS.find(p => p.id === id)

// The files a pack needs on the phone (the model unzipped as <id>.tzf, and the VAD).
export function packFile (p: Pack): ModelFile {
  return { name: `${p.id}.tzf`, url: modelUrl(`${p.id}.tzf.gz`), sha256: p.sha256, bytes: p.bytes }
}

// The languages offered, by name, and the pack each downloads when none of the user's has it.
// Dialect and script variants a pack also has (ar-EG, ja-Hira, uz-Latin-Russian) are left out.
export const LANGUAGES: { code: string; name: string; pack: string }[] = [
  ['af', 'Afrikaans', 'nl-sv-no-da-is-af'], ['sq', 'Albanian', 'ro-sq'], ['am', 'Amharic', 'am'],
  ['ar', 'Arabic', 'ar'], ['hy', 'Armenian', 'ka-hy'], ['as', 'Assamese', 'gu-bn-pa-si-or-as'],
  ['az', 'Azerbaijani', 'tr-az'], ['ba', 'Bashkir', 'tt-ba'], ['be', 'Belarusian', 'be'],
  ['bn', 'Bengali', 'bn'], ['bs', 'Bosnian', 'bg-sr-hr-bs-sl-mk'], ['bg', 'Bulgarian', 'bg-sr-hr-bs-sl-mk'],
  ['my', 'Burmese', 'my'], ['yue', 'Cantonese', 'yue'], ['zh-Hans', 'Chinese (Simplified)', 'zh'],
  ['zh-Hant', 'Chinese (Traditional)', 'zh'], ['hr', 'Croatian', 'bg-sr-hr-bs-sl-mk'], ['cs', 'Czech', 'pl-cs-sk'],
  ['da', 'Danish', 'nl-sv-no-da-is-af'], ['nl', 'Dutch', 'nl-sv-no-da-is-af'], ['en', 'English', 'en-es-it-pt'],
  ['et', 'Estonian', 'hu-fi-et'], ['fi', 'Finnish', 'hu-fi-et'], ['fr', 'French', 'fr-de'],
  ['ka', 'Georgian', 'ka-hy'], ['de', 'German', 'fr-de'], ['el', 'Greek', 'el'],
  ['gu', 'Gujarati', 'gu-bn-pa-si-or-as'], ['he', 'Hebrew', 'he'], ['hi', 'Hindi', 'hi-mr-ur'],
  ['hu', 'Hungarian', 'hu-fi-et'], ['is', 'Icelandic', 'nl-sv-no-da-is-af'], ['id', 'Indonesian', 'id-ms'],
  ['it', 'Italian', 'en-es-it-pt'], ['ja', 'Japanese', 'ja'], ['kn', 'Kannada', 'ta-te-kn-ml'],
  ['kk', 'Kazakh', 'kk-ky'], ['km', 'Khmer', 'en-km'], ['ko', 'Korean', 'ko'],
  ['ku-Kurmanji', 'Kurdish (Kurmanji)', 'ku'], ['ku-Sorani', 'Kurdish (Sorani)', 'ku'], ['ky', 'Kyrgyz', 'kk-ky'],
  ['lo', 'Lao', 'th-lo'], ['lv', 'Latvian', 'lt-lv'], ['lt', 'Lithuanian', 'lt-lv'],
  ['mk', 'Macedonian', 'bg-sr-hr-bs-sl-mk'], ['ms', 'Malay', 'id-ms'], ['ml', 'Malayalam', 'ta-te-kn-ml'],
  ['mr', 'Marathi', 'hi-mr-ur'], ['mn', 'Mongolian', 'mn'], ['no-Bokmål', 'Norwegian (Bokmål)', 'nl-sv-no-da-is-af'],
  ['no-Nynorsk', 'Norwegian (Nynorsk)', 'nl-sv-no-da-is-af'], ['or', 'Odia', 'gu-bn-pa-si-or-as'],
  ['fa', 'Persian', 'fa'], ['pl', 'Polish', 'pl-cs-sk'], ['pt', 'Portuguese', 'en-es-it-pt'],
  ['pa', 'Punjabi', 'gu-bn-pa-si-or-as'], ['ro', 'Romanian', 'ro-sq'], ['ru', 'Russian', 'en-ru-uk'],
  ['sr', 'Serbian (Cyrillic)', 'bg-sr-hr-bs-sl-mk'], ['sr_latn', 'Serbian (Latin)', 'bg-sr-hr-bs-sl-mk'],
  ['si', 'Sinhala', 'gu-bn-pa-si-or-as'], ['sk', 'Slovak', 'pl-cs-sk'], ['sl', 'Slovenian', 'bg-sr-hr-bs-sl-mk'],
  ['es', 'Spanish', 'en-es-it-pt'], ['sv', 'Swedish', 'nl-sv-no-da-is-af'], ['tg', 'Tajik', 'tg'],
  ['ta', 'Tamil', 'ta-te-kn-ml'], ['tt', 'Tatar', 'tt-ba'], ['te', 'Telugu', 'ta-te-kn-ml'],
  ['th', 'Thai', 'th-lo'], ['tr', 'Turkish', 'tr-az'], ['tk', 'Turkmen', 'tk'],
  ['uk', 'Ukrainian', 'en-ru-uk'], ['ur', 'Urdu', 'hi-mr-ur'], ['uz-Latn', 'Uzbek (Latin)', 'uz'],
  ['uz-Cyrl', 'Uzbek (Cyrillic)', 'uz'], ['vi', 'Vietnamese', 'vi']
].map(([code, name, pack]) => ({ code, name, pack }))

export const languageByCode = (code: string | null | undefined) =>
  LANGUAGES.find(l => l.code.toLowerCase() === String(code ?? '').toLowerCase())

// A device locale ("en-US", "zh-TW", "nb-NO", "sr-Latn-RS") as one of LANGUAGES' codes, or null.
export function languageForLocale (tag: string | null | undefined): string | null {
  if (typeof tag !== 'string' || !tag) return null
  const parts = tag.replace(/_/g, '-').split('-')
  const lang = parts[0].toLowerCase()
  const rest = parts.slice(1).map(p => p.toLowerCase())
  if (lang === 'zh') return rest.includes('hant') || rest.some(r => ['tw', 'hk', 'mo'].includes(r)) ? 'zh-Hant' : 'zh-Hans'
  if (lang === 'nb' || lang === 'no') return 'no-Bokmål'
  if (lang === 'nn') return 'no-Nynorsk'
  if (lang === 'sr') return rest.includes('latn') ? 'sr_latn' : 'sr'
  if (lang === 'uz') return rest.includes('cyrl') ? 'uz-Cyrl' : 'uz-Latn'
  if (lang === 'ku') return rest.includes('arab') || rest.includes('iq') ? 'ku-Sorani' : 'ku-Kurmanji'
  if (lang === 'ckb') return 'ku-Sorani'
  if (lang === 'iw') return 'he'
  if (lang === 'in') return 'id'
  return languageByCode(lang)?.code ?? null
}

// The language to dictate in: the one the user picked, else the first device locale TinyASR has, else English.
export function dictationLanguage (picked: string | null | undefined, locales: string[]): string {
  const p = languageByCode(picked)
  if (p) return p.code
  for (const tag of locales) {
    const code = languageForLocale(tag)
    if (code) return code
  }
  return 'en'
}

// The pack to use for a language: one already on the phone that has it (so English after Russian
// uses en-ru-uk, with nothing new to download), else the language's own.
export function packFor (code: string, installed: string[] = []): Pack | undefined {
  const lang = languageByCode(code)
  if (!lang) return undefined
  const has = (p: Pack | undefined) => !!p && p.langs.some(l => l.toLowerCase() === lang.code.toLowerCase())
  for (const id of installed) {
    const p = packById(id)
    if (has(p)) return p
  }
  return packById(lang.pack)
}

// How big a download is, for a person: "32 MB".
export const megabytes = (bytes: number) => `${Math.max(1, Math.round(bytes / 1e6))} MB`

// ---- The recognizer's words as text ----

export interface Word { text: string; start?: number; end?: number; join?: boolean }
export type DictationEvent =
  | { type: 'commit'; words: Word[] }
  | { type: 'replace'; words: Word[] }
  | { type: 'partial'; open: Word[]; tail: Word[] }
  | { type: 'language'; lang: string }
  | { type: 'eou'; at: number; p: number }

// What has been said so far: final words, and the newest ones the recognizer may still change.
export interface Transcript { committed: Word[]; partial: Word[] }
export const EMPTY_TRANSCRIPT: Transcript = { committed: [], partial: [] }

const isWords = (w: unknown): w is Word[] => Array.isArray(w) && w.every(x => x && typeof x.text === 'string')

// Applies a batch of the native module's events (its JSON string or the parsed array).
export function applyEvents (t: Transcript, events: string | unknown): Transcript {
  let list: unknown = events
  if (typeof events === 'string') {
    try { list = JSON.parse(events) } catch { return t }
  }
  if (!Array.isArray(list)) return t
  let { committed, partial } = t
  for (const e of list as DictationEvent[]) {
    if (!e || typeof e !== 'object') continue
    if (e.type === 'commit' && isWords(e.words)) { committed = [...committed, ...e.words]; partial = [] }
    else if (e.type === 'replace' && isWords(e.words)) { committed = [...e.words]; partial = [] }
    else if (e.type === 'partial' && isWords(e.open) && isWords(e.tail)) partial = [...e.open, ...e.tail]
  }
  return { committed, partial }
}

// Words as text: a space between words, none before a `join` word (Chinese, Khmer), and the
// paragraph words ("\n", "\n\n") as line breaks. A trailing "..." the recognizer adds while the
// speaker pauses mid-sentence is left off text that isn't final.
export function wordsText (words: Word[], final = true): string {
  let s = ''
  for (const w of words) {
    const text = w.text
    if (!text) continue
    if (/^\n+$/.test(text)) { s = s.replace(/ +$/, '') + text; continue }
    if (s && !w.join && !s.endsWith('\n')) s += ' '
    s += text
  }
  if (!final) s = s.replace(/\.\.\.$/, '')
  return s
}

export function transcriptText (t: Transcript, final = false): string {
  const done = wordsText(t.committed)
  const open = wordsText(t.partial, final)
  if (!done) return open
  if (!open) return done
  return done.endsWith('\n') || t.partial[0]?.join ? done + open : `${done} ${open}`
}

// Puts dictated text into a field's text where the cursor was (replacing a selection), with a
// space on each side where words would otherwise touch. The new text and where the cursor goes.
export function spliceDictation (value: string, sel: { start: number; end: number } | null | undefined, text: string) {
  const len = value.length
  const start = Math.max(0, Math.min(len, sel?.start ?? len))
  const end = Math.max(start, Math.min(len, sel?.end ?? start))
  const before = value.slice(0, start)
  const after = value.slice(end)
  if (!text) return { value: before + after, cursor: start }
  const lead = before && !/\s$/.test(before) ? ' ' : ''
  const trail = after && !/^[\s.,;:!?)]/.test(after) ? ' ' : ''
  const mid = lead + text + trail
  return { value: before + mid + after, cursor: start + lead.length + text.length }
}

// What the recognizer's level (0..1, the module's RMS) draws as, a ring from 0 to 1, eased so quiet
// speech still shows.
export const levelRing = (rms: number) => Math.max(0, Math.min(1, Math.sqrt(Math.max(0, rms) * 8)))
