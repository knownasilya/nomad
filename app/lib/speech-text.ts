// Text for reading aloud (nomad://tv): a PDF's loose pieces back into paragraphs, paragraphs into
// sentences the voice can say one at a time, and which language they are in. No DOM and no I/O.
// Tests: tests/unit/speech.test.js.

import { MAX_TEXT, SPEECH_LANGS } from './speech';

export interface Block {
  text: string;
  kind: 'h' | 'p';
  /** The page (from 1) or chapter it is on. */
  page: number;
}
export interface Sentence {
  text: string;
  /** Its block's place in the list. */
  block: number;
  page: number;
}

// Sentences
// =

// A full stop after these doesn't end a sentence.
const ABBREV = /(?:^|[\s("“])(?:mr|mrs|ms|dr|prof|st|jr|sr|vs|etc|fig|figs|eq|no|vol|pp?|ch|sec|dept|inc|ltd|co|approx|e\.g|i\.e|cf|al|[A-Z])\.$/i;
const SAYABLE = /[\p{L}\p{N}]/u;

/** A block's sentences, none longer than the voice takes at once. */
export function sentencesOf(text: string, max = Math.min(280, MAX_TEXT)): string[] {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const pieces: string[] = [];
  const seg = new (Intl as any).Segmenter(undefined, { granularity: 'sentence' });
  for (const { segment } of seg.segment(clean)) {
    const last = pieces.length - 1;
    if (last >= 0 && ABBREV.test(pieces[last].trimEnd())) pieces[last] += segment;
    else pieces.push(segment);
  }
  const out: string[] = [];
  for (const p of pieces) {
    for (const s of cut(p.trim(), max)) {
      // A lone dash or bullet goes with the sentence before it, so nothing is lost from the page.
      if (!SAYABLE.test(s) && out.length) out[out.length - 1] += ` ${s}`;
      else out.push(s);
    }
  }
  return out;
}

// A long sentence in parts: at a semicolon, colon or comma, else at a space.
function cut(s: string, max: number): string[] {
  const out: string[] = [];
  while (s.length > max) {
    const head = s.slice(0, max);
    let at = Math.max(head.lastIndexOf('; '), head.lastIndexOf(': '), head.lastIndexOf('。'), head.lastIndexOf('、'));
    if (at < max * 0.4) at = head.lastIndexOf(', ');
    if (at < max * 0.4) at = head.lastIndexOf(' ') - 1;
    if (at < max * 0.3) at = max - 1;
    out.push(s.slice(0, at + 1).trim());
    s = s.slice(at + 1).trim();
  }
  if (s) out.push(s);
  return out;
}

export function sentencesIn(blocks: Block[]): Sentence[] {
  return blocks.flatMap((b, i) => sentencesOf(b.text).map((text) => ({ text, block: i, page: b.page })));
}

/** What the voice is given: web addresses, footnote marks and bullets said as a person would. */
export function spoken(text: string): string {
  return text
    .replace(/https?:\/\/(?:www\.)?([^\s/)]+)[^\s)]*/gi, '$1')
    .replace(/\[\d+(?:[,–-]\s*\d+)*\]/g, '')
    .replace(/^[•◦▪‣·*–—-]\s+/, '')
    .replace(/[•◦▪‣|]/g, ', ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

// PDFs
// =

/** One piece of text as pdf.js gives it. */
export interface PdfItem {
  str: string;
  /** [a, b, c, d, x, y]: y goes up the page. */
  transform: number[];
  width: number;
  height: number;
}
interface Line {
  text: string;
  x: number;
  right: number;
  y: number;
  size: number;
}

// The pieces in the order the file has them (which is the order to read them in, columns too), as lines.
function linesOf(items: PdfItem[]): Line[] {
  const lines: Line[] = [];
  let cur: Line | null = null;
  for (const it of items) {
    if (!it || typeof it.str !== 'string' || !it.str) continue;
    const [a, b, , d, x, y] = it.transform;
    const size = Math.abs(d) || Math.hypot(a, b) || it.height || 10;
    if (Math.abs(b) > Math.abs(a)) continue; // sideways: a label in a margin
    if (!it.str.trim()) {
      if (cur && Math.abs(y - cur.y) < size * 0.5 && !cur.text.endsWith(' ')) cur.text += ' ';
      continue;
    }
    // The same line, a superscript on it included.
    if (cur && Math.abs(y - cur.y) < Math.max(size, cur.size) * 0.5 && x >= cur.x - 1) {
      if (x - cur.right > cur.size * 0.18 && !cur.text.endsWith(' ') && !it.str.startsWith(' ')) cur.text += ' ';
      cur.text += it.str;
      cur.right = x + it.width;
      cur.size = Math.max(cur.size, size);
    } else {
      cur = { text: it.str, x, right: x + it.width, y, size };
      lines.push(cur);
    }
  }
  return lines.map((l) => ({ ...l, text: l.text.replace(/\s+/g, ' ').trim() })).filter((l) => l.text);
}

const bare = (l: Line) => `${Math.round(l.size)} ${l.text.replace(/\d+/g, '#').toLowerCase()}`;

/** A PDF's pages as paragraphs, without the running heads and page numbers. */
export function pdfBlocks(pages: PdfItem[][]): Block[] {
  const all = pages.map(linesOf);

  // A line at the top or bottom of several pages, the same but for its numbers, isn't part of the text.
  const seen = new Map<string, number>();
  const edges = (lines: Line[]) => {
    const byY = lines.slice().sort((a, b) => b.y - a.y);
    return new Set([...byY.slice(0, 2), ...byY.slice(-2)]);
  };
  for (const lines of all) for (const k of new Set([...edges(lines)].map((l) => bare(l)))) seen.set(k, (seen.get(k) || 0) + 1);
  const often = Math.max(3, Math.ceil(pages.length * 0.3));

  // The size most of the text is in: a heading is bigger.
  const sizes = new Map<number, number>();
  for (const l of all.flat()) sizes.set(Math.round(l.size), (sizes.get(Math.round(l.size)) || 0) + l.text.length);
  const bodySize = [...sizes].sort((a, b) => b[1] - a[1])[0]?.[0] || 10;

  const out: Block[] = [];
  all.forEach((lines, i) => {
    const edge = edges(lines);
    const kept = lines.filter(
      (l) => !(edge.has(l) && ((seen.get(bare(l)) || 0) >= often || /^[-–—\s]*(page\s*)?(\d{1,4}|[ivxlc]{1,6})(\s*(of|\/)\s*\d+)?[-–—\s]*$/i.test(l.text))),
    );
    const right = kept.length ? kept.map((l) => l.right).sort((a, b) => a - b)[Math.floor(kept.length * 0.8)] : 0;
    let cur: Block | null = null;
    let prev: Line | null = null;
    for (const l of kept) {
      const heading = l.size > bodySize * 1.15 && l.text.length < 160;
      const gap = prev ? prev.y - l.y : 0;
      const fresh =
        !cur ||
        !prev ||
        heading !== (cur.kind === 'h') ||
        Math.abs(l.size - prev.size) > bodySize * 0.25 ||
        gap > Math.max(l.size, prev.size) * 1.75 ||
        // Further in than the line before, which ended a sentence: a new paragraph's first line.
        (l.x - prev.x > l.size * 0.8 && gap > 0 && /[.!?:”"]$/.test(prev.text)) ||
        // The line before stopped short, at a sentence's end.
        (gap > 0 && right - prev.right > l.size * 6 && /[.!?:”"]$/.test(prev.text)) ||
        /^([•◦▪‣]|\d{1,2}[.)]\s|[-–—]\s)/.test(l.text);
      if (fresh) {
        cur = { text: l.text, kind: heading ? 'h' : 'p', page: i + 1 };
        // A paragraph the page break cut in two.
        const before = out[out.length - 1];
        if (!prev && before && before.kind === 'p' && cur.kind === 'p' && !/[.!?:”")]$/.test(before.text) && /^\p{Ll}/u.test(cur.text)) {
          before.text = join(before.text, cur.text);
          cur = before;
        } else out.push(cur);
      } else cur!.text = join(cur!.text, l.text);
      prev = l;
    }
  });
  return out;
}

// Two lines of a paragraph, a word cut by a hyphen put together again.
function join(a: string, b: string): string {
  if (/\p{L}[-\u00ad\u2010]$/u.test(a) && /^\p{Ll}/u.test(b)) return a.replace(/[-\u00ad\u2010]$/, '') + b;
  return `${a} ${b}`;
}

// Languages
// =

const SCRIPTS: [RegExp, string][] = [
  [/[\u3040-\u30ff]/g, 'ja'],
  [/[\uac00-\ud7af]/g, 'ko'],
  [/[\u0600-\u06ff]/g, 'ar'],
  [/[\u0900-\u097f]/g, 'hi'],
  [/[\u0370-\u03ff]/g, 'el'],
];

// Short words a page of each language is full of.
const COMMON: Record<string, string> = {
  en: 'the and of to in is that it for was with as on are this be not you by have from',
  de: 'der die und das ist nicht ein eine zu den mit von sich auf für dem auch es im wird',
  fr: 'le la les et des est une un que dans pour pas qui sur au ce il avec du sont',
  es: 'el la los de que y en un una por con para del las no se es su como más',
  it: 'il di che la e è un per non una sono con del della si le i nel anche ma',
  pt: 'o que de e do da em um para com não uma os no se na por mais as ao',
  nl: 'de het een van en in is dat op te zijn met voor niet die er aan ook als bij',
  sv: 'och att det som en på är av för den med till inte har ett om de jag men var',
  da: 'og det at er en på til af der for ikke med den har de som et jeg var vi',
  fi: 'ja on ei se että oli hän mutta ovat kun niin myös joka tai kuin ole olen sen mitä nyt',
  pl: 'i w nie na się to z że do jest o jak ale po co od za tak przez dla',
  cs: 'a se v na je že to s z do o k i jako ale za by pro jsem jeho',
  sk: 'a sa v na je že to s z do o k aj ako ale za by pre som jeho',
  hr: 'i je u se na da za od su s koji kao ne nije bi ali iz što ili sam',
  sl: 'in je v se na da za so ki pa ne tudi kot iz ali bi po kar bil sem',
  ro: 'și de în la a cu nu o pe să care este un din că mai pentru sunt ce au',
  hu: 'a az és hogy nem is egy van ez meg de volt csak el ha mint már kell ki még',
  tr: 've bir bu da de için ile çok ne gibi daha olarak ama o kadar değil var sonra en ki',
  id: 'yang dan di itu dengan untuk dari ini tidak dalam akan pada juga ke ada adalah saya kami bisa oleh',
  vi: 'và của là có không được cho người trong một những với các đã này để khi tôi cũng như',
  et: 'ja on ei et see oli ma ta kui aga ka või oma mis siis ning pole olla nii kes',
  lv: 'un ir ar no kas par to uz bet kā nav tas viņš arī es lai ja pie pēc bija',
  lt: 'ir yra kad su į ne iš tai jis bet kaip o ar buvo dėl per apie tik jo savo',
  ru: 'и в не на что с он как это по но из у за так от же его к для',
  uk: 'і в не на що з він як це до та але у за так від його є для про',
  bg: 'и на да се в от за е с не че по са това като до той но ще беше',
};

/** The language a text is most likely in, of the ones the voice speaks; `fallback` when unsure. */
export function textLanguage(text: string, fallback = 'en'): string {
  const sample = text.slice(0, 6000);
  const letters = (sample.match(/\p{L}/gu) || []).length;
  if (!letters) return fallback;
  for (const [re, lang] of SCRIPTS) if ((sample.match(re) || []).length / letters > 0.2) return lang;
  const words = sample.toLowerCase().match(/\p{L}+/gu) || [];
  let best = fallback;
  let score = 0;
  for (const lang of SPEECH_LANGS) {
    if (!COMMON[lang]) continue;
    const set = new Set(COMMON[lang].split(' '));
    const n = words.filter((w) => set.has(w)).length / words.length;
    if (n > score + 1e-9) {
      score = n;
      best = lang;
    }
  }
  return score > 0.08 ? best : fallback;
}

/** Whether a text is in a script the voice has never learned (Chinese, Hebrew, Thai…). */
export function unspoken(text: string): boolean {
  const sample = text.slice(0, 6000);
  const letters = (sample.match(/\p{L}/gu) || []).length;
  if (!letters || /[\u3040-\u30ff]/.test(sample)) return false;
  const known = (sample.match(/[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Arabic}\p{Script=Devanagari}\p{Script=Hangul}]/gu) || []).length;
  return known / letters < 0.5;
}
