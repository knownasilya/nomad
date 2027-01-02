// The words of the subtitles kept inside a film, as <track> shows them: WebVTT's own text, with only
// the tags it knows. Pure. Tests: tests/unit/film-subtitles.test.js.

export const isText = (codec: string) => /^(subrip|srt|text|ass|ssa|webvtt|mov_text)$/.test(codec);
export const isPicture = (codec: string) => /^(hdmv_pgs_subtitle|dvd_subtitle|dvb_subtitle)$/.test(codec);

export function cueText(codec: string, bytes: Uint8Array): string {
  const text = (b: Uint8Array) => new TextDecoder().decode(b).replace(/\0+$/, '').replace(/\r\n?/g, '\n');
  if (codec === 'mov_text') return escaped(text(bytes.subarray(2, 2 + bytes[0] * 256 + bytes[1]))); // its length first
  if (codec === 'ass' || codec === 'ssa') return fromAss(text(bytes));
  return tagged(text(bytes));
}

const escaped = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').trim();

// SubRip's <i>, <b> and <u> are WebVTT's too. Its others (<font>) and ASS codes some files leave in go.
function tagged(s: string): string {
  return s
    .replace(/\{\\[^}]*\}/g, '')
    .split(/(<[^>]*>)/)
    .map((p, i) => (i % 2 ? (/^<\/?[ibu]>$/i.test(p) ? p.toLowerCase() : '') : p.replace(/&(?!(amp|lt|gt|nbsp);)/g, '&amp;').replace(/</g, '&lt;')))
    .join('')
    .trim();
}

// "0,0,Default,,0,0,0,,{\i1}Hello{\i0}\Nthere": eight fields, then the words.
function fromAss(line: string): string {
  const words = line.split(',').slice(8).join(',');
  if (/\{[^}]*\\p[1-9]/.test(words)) return ''; // a drawing
  const out: string[] = [];
  const open: string[] = [];
  for (const part of words.split(/(\{[^}]*\})/)) {
    if (!part.startsWith('{')) {
      out.push(part.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\\[Nn]/g, '\n').replace(/\\h/g, ' '));
      continue;
    }
    for (const [, tag, on] of part.matchAll(/\\([ibu])(\d+)/g)) {
      if (on !== '0' && !open.includes(tag)) {
        open.push(tag);
        out.push(`<${tag}>`);
      } else if (on === '0' && open.includes(tag)) {
        open.splice(open.indexOf(tag), 1);
        out.push(`</${tag}>`);
      }
    }
  }
  return (out.join('') + open.map((t) => `</${t}>`).join('')).trim();
}

/** What to call them in a menu: "English", "English (Signs)". */
export function subtitleName(s: { language: string; title: string; forced?: boolean }, n: number): string {
  let language = '';
  if (s.language && s.language !== 'und') {
    try {
      language = new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' }).of(s.language) || '';
    } catch {}
  }
  const title = s.title.trim() || (s.forced ? 'Forced' : '');
  if (!language) return title || `Subtitles ${n + 1}`;
  return title && title.toLowerCase() !== language.toLowerCase() ? (title.toLowerCase().includes(language.toLowerCase()) ? title : `${language} (${title})`) : language;
}
