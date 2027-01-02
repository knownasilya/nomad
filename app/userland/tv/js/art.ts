// TV mode's icons, and the picture of a thing that has none of its own.

import { html, svg } from 'lit';

const PATHS: Record<string, any> = {
  play: svg`<path d="M7 4.5v15l12.5-7.5z" fill="currentColor"/>`,
  pause: svg`<path d="M7 4.5h3.5v15H7zM13.5 4.5H17v15h-3.500z" fill="currentColor"/>`,
  search: svg`<circle cx="11" cy="11" r="6.5"/><path d="M16 16l5 5"/>`,
  spark: svg`<path d="M11 3.500 13 9.500 19 11.500 13 13.500 11 19.500 9 13.500 3 11.500 9 9.500ZM18.500 3v4M16.500 5h4M19 17v3.500M17.250 18.750h3.500"/>`,
  mic: svg`<rect x="9" y="2.5" width="6" height="11.5" rx="3"/><path d="M5.500 11.500a6.500 6.500 0 0 0 13 0M12 18v3.500"/>`,
  full: svg`<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>`,
  unfull: svg`<path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/>`,
  pad: svg`<path d="M7.500 7h9a5 5 0 0 1 4.900 4l.9 4.400a2.600 2.600 0 0 1-4.600 2.100L15.500 15h-7l-2.200 2.500a2.600 2.600 0 0 1-4.600-2.100L2.600 11a5 5 0 0 1 4.900-4z"/><path d="M8 9.500v3M6.500 11h3M15.500 10h.01M17.500 12h.01"/>`,
  remote: svg`<rect x="7.500" y="2.500" width="9" height="19" rx="4"/><circle cx="12" cy="8" r="2.200"/><path d="M12 14h.01M12 17.500h.01"/>`,
  cc: svg`<rect x="2.500" y="5" width="19" height="14" rx="3"/><path d="M6 15h5M14 15h4M6 11.500h3M12 11.500h6"/>`,
  voice: svg`<path d="M4 9.500v5h3.500L12 18.500v-13L7.500 9.500z"/><path d="M15.500 9a4 4 0 0 1 0 6M18 6.500a8 8 0 0 1 0 11"/>`,
  home: svg`<path d="M4 11l8-7 8 7v9h-5.500v-5.500h-5V20H4z"/>`,
  back: svg`<path d="M19.500 12h-15M11 5.500L4.500 12l6.500 6.500"/>`,
  rew: svg`<path d="M11 5L3.500 12l7.500 7zM20.500 5L13 12l7.500 7z" fill="currentColor"/>`,
  fwd: svg`<path d="M13 5l7.500 7-7.500 7zM3.500 5L11 12l-7.500 7z" fill="currentColor"/>`,
  next: svg`<path d="M5 5l10.500 7L5 19z" fill="currentColor"/><path d="M19 5v14"/>`,
  prev: svg`<path d="M19 5L8.500 12 19 19z" fill="currentColor"/><path d="M5 5v14"/>`,
  speed: svg`<path d="M4 17a9 9 0 1 1 16 0"/><path d="M12 14l4-5"/>`,
  close: svg`<path d="M6 6l12 12M18 6L6 18"/>`,
  plus: svg`<path d="M12 5v14M5 12h14"/>`,
  check: svg`<path d="M5 12.500l4.500 4.500L19 7.500"/>`,
  film: svg`<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M10 9.500v5l4.500-2.500z" fill="currentColor"/>`,
  music: svg`<path d="M9 18V5.500l10.500-2V16"/><circle cx="6.500" cy="18" r="2.500"/><circle cx="17" cy="16" r="2.500"/>`,
  book: svg`<path d="M12 6.500C10 5 7 4.500 3 4.500v14c4 0 7 .5 9 2 2-1.500 5-2 9-2v-14c-4 0-7 .5-9 2zM12 6.500v14"/>`,
  note: svg`<path d="M6 3h8.500L19 7.500V21H6z"/><path d="M9.500 11h6M9.500 15h6"/>`,
  app: svg`<rect x="4" y="4" width="7" height="7" rx="1.500"/><rect x="13" y="4" width="7" height="7" rx="1.500"/><rect x="4" y="13" width="7" height="7" rx="1.500"/><rect x="13" y="13" width="7" height="7" rx="1.500"/>`,
};

export const icon = (name: string) =>
  html`<svg class="ic" viewBox="0 0 24 24" aria-hidden="true">${PATHS[name]}</svg>`;

// The phone and TV app's logo is blue, desktop's brown.
const [ROUND, BARS] = 'ReactNativeWebView' in window ? ['#1f2a86', '#8d93c4'] : ['#5a2e17', '#a58a80'];
export const LOGO = html`<svg class="logo" viewBox="0 0 256 256" role="img" aria-label="Nomad">
  <circle cx="128" cy="128" r="128" fill=${ROUND} />
  <path d="M72 88L108 146V194H72Z" fill=${BARS} />
  <path d="M148 62H185V168L148 108Z" fill=${BARS} />
  <path d="M72 62H110L185 194H147Z" fill="#f1ebe8" />
</svg>`;

// Pairs that sit well beside each other on the dark screen.
const PAIRS = [
  ['#1f4a5c', '#2b8a8f'],
  ['#5c2f63', '#b8505f'],
  ['#23406f', '#4c7fc4'],
  ['#6b3a1d', '#d0803a'],
  ['#1e5240', '#4f9a68'],
  ['#3b2a7a', '#7a63c9'],
  ['#6e2436', '#c9503c'],
  ['#3a4450', '#71849a'],
];

/** A color pair for a name, always the same one. */
export function colorsOf(name: string): string[] {
  let h = 7;
  for (const c of name) h = (h * 31 + c.codePointAt(0)!) >>> 0;
  return PAIRS[h % PAIRS.length];
}

export function plainArt(name: string, icn: string) {
  const [a, b] = colorsOf(name);
  return html`<span class="plain" style="background: linear-gradient(135deg, ${a}, ${b})">${icon(icn)}</span>`;
}
