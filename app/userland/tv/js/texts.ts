// A document as blocks of text to read aloud (app/lib/speech-text.ts): a PDF, an EPUB or MOBI, a
// Markdown or text file, or a Note. A PDF also gives its pages to draw beside the words.

import MarkdownIt from 'markdown-it';
import { pdfBlocks, type Block, type PdfItem } from '../../../lib/speech-text';
// @ts-ignore (JavaScript)
import { openBook } from '../../assets/js/book/parse.js';
import { loadPdfjs, readFile } from './files';

export interface Doc {
  blocks: Block[];
  /** How many pages or chapters, and what they're called. */
  pages: number;
  unit: 'Page' | 'Chapter' | '';
  /** Draws page `n` into the canvas, `width` CSS pixels wide. */
  draw?: (n: number, canvas: HTMLCanvasElement, width: number, height: number) => Promise<void>;
  close?: () => void;
}

export async function docOf(asset: any, onPart: (share: number) => void): Promise<Doc> {
  const bytes = await readFile(asset.id, onPart);
  if (asset.kind === 'pdf') return pdfDoc(bytes);
  if (asset.kind === 'book') return bookDoc(bytes);
  const text = new TextDecoder().decode(bytes);
  return asset.kind === 'markdown' ? markdownDoc(text) : plainDoc(text);
}

async function pdfDoc(data: Uint8Array): Promise<Doc> {
  const pdfjs = await loadPdfjs();
  const pdf = await pdfjs.getDocument({ data, isEvalSupported: false }).promise;
  const pages: PdfItem[][] = [];
  for (let n = 1; n <= pdf.numPages; n++) {
    const page = await pdf.getPage(n);
    pages.push((await page.getTextContent()).items);
  }
  let task: any = null;
  return {
    blocks: pdfBlocks(pages),
    pages: pdf.numPages,
    unit: 'Page',
    async draw(n, canvas, width, height) {
      task?.cancel();
      const page = await pdf.getPage(n);
      const base = page.getViewport({ scale: 1 });
      const scale = Math.min(width / base.width, height / base.height);
      const viewport = page.getViewport({ scale: scale * Math.min(2, window.devicePixelRatio || 1) });
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      canvas.style.width = `${Math.floor(base.width * scale)}px`;
      const mine = (task = page.render({ canvas, viewport }));
      await mine.promise.catch((err: any) => {
        if (err?.name !== 'RenderingCancelledException') throw err;
      });
    },
    close: () => pdf.destroy?.(),
  };
}

function bookDoc(bytes: Uint8Array): Doc {
  const book = openBook(bytes);
  const blocks: Block[] = [];
  let pages = 0;
  for (const s of book.sections) {
    const found = htmlBlocks(s.html, pages + 1);
    // A cover or a divider has no words: not a chapter to count.
    if (!found.length) continue;
    pages++;
    blocks.push(...found);
  }
  return { blocks, pages, unit: 'Chapter' };
}

export function markdownDoc(text: string): Doc {
  const body = text.replace(/^---\n[\s\S]*?\n---\n/, '').replace(/\[\[([^\]|]+\|)?([^\]]+)\]\]/g, '$2')
    // A checklist: its boxes as a person would say them.
    .replace(/^(\s*[-*+]\s+)\[ \]\s+/gm, '$1')
    .replace(/^(\s*[-*+]\s+)\[[xX]\]\s+/gm, '$1Done: ');
  const html = new MarkdownIt({ html: true }).render(body);
  return inParts(htmlBlocks(html, 1));
}

function plainDoc(text: string): Doc {
  const blocks = text
    .replace(/\r\n?/g, '\n')
    .split(/\n\s*\n/)
    .map((t) => ({ text: t.replace(/\s+/g, ' ').trim(), kind: 'p' as const, page: 1 }))
    .filter((b) => b.text);
  return inParts(blocks);
}

// A long text has no pages of its own: a screen gets this many paragraphs at a time.
const PART = 40;
function inParts(blocks: Block[]): Doc {
  blocks.forEach((b, i) => (b.page = Math.floor(i / PART) + 1));
  return { blocks, pages: Math.max(1, Math.ceil(blocks.length / PART)), unit: '' };
}

const BLOCKS = 'p, h1, h2, h3, h4, h5, h6, li, blockquote, td, th, dt, dd, figcaption, div, section, article, pre';
const SKIP = 'script, style, template, noscript, head, nav, svg, math, sup a, pre code.language-mermaid';

// The words of a page of markup, a block for each paragraph. Parsed in an inert document: nothing in
// it runs or loads.
function htmlBlocks(html: string, page: number): Block[] {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  for (const el of doc.querySelectorAll(SKIP)) el.remove();
  for (const br of doc.querySelectorAll('br')) br.replaceWith(' ');
  const out: Block[] = [];
  const add = (text: string, el: Element) => {
    const t = text.replace(/\s+/g, ' ').trim();
    if (t) out.push({ text: t, kind: /^H\d$/.test(el.tagName) ? 'h' : 'p', page });
  };
  // Text straight inside a box that also holds blocks is a block of its own.
  const walk = (el: Element) => {
    if (!el.querySelector(BLOCKS)) return add(el.textContent || '', el);
    let loose = '';
    for (const n of el.childNodes) {
      if (n.nodeType === 1 && ((n as Element).matches(BLOCKS) || (n as Element).querySelector(BLOCKS))) {
        add(loose, el);
        loose = '';
        walk(n as Element);
      } else loose += n.textContent || '';
    }
    add(loose, el);
  };
  walk(doc.body);
  return out;
}
