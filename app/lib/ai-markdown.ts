// The AI Sidebar's Markdown (fg/shell-window/ai-sidebar.js): GitHub-flavored Markdown as model
// answers write it, drawn as HTML. markdown-it parses it (tables, strikethrough, nested and
// numbered lists, blockquotes, headings, code, rules); this file adds task lists, the few HTML
// tags a model puts in an answer, and the link rules below. Tests: tests/unit/ai-markdown.test.js.
//
// An answer is text the model wrote, and a page or a tool result can put words in its mouth, so:
// - HTML in it never runs. A bare <br>, <b>, <sup>, <kbd>, … (no attributes, closed in the same
//   run of text) is kept, as a table cell's <br> is; any other tag shows as text.
// - Links open only when shared/item-links.mjs says they may, as the URL it builds; the sidebar's
//   click handler (_onAnswerClick) opens them in a tab. Any other link stays text.
// - Pictures are not loaded: one shows as a link to itself, named by its alt text.
// The phone draws the same Markdown natively (mobile/components/Markdown.tsx).

import MarkdownIt from 'markdown-it';
import { parseItemLink } from '../../shared/item-links.mjs';

type Token = any;

const esc = (s: string) =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

// Inline tags kept as they are. Each must be bare and closed in the same paragraph or cell.
const KEPT_TAGS = new Set([
  'b',
  'strong',
  'i',
  'em',
  'u',
  'ins',
  's',
  'del',
  'strike',
  'sup',
  'sub',
  'kbd',
  'mark',
  'code',
  'small',
]);
const BARE_TAG = /^<(\/?)([a-z]+)\s*(\/?)>$/i;
const TASK = /^\[([ xX])\][ \t]+/;

const md: any = new MarkdownIt({
  html: true, // parsed so it can be shown as text or kept (KEPT_TAGS), never passed through
  linkify: true,
  breaks: true, // a model's line break is a line break
  typographer: false,
});

// Bare page links: http(s), hyper:// and nomad://. Nothing fuzzy (example.com), no e-mail.
md.linkify
  .add('hyper:', 'http:')
  .add('nomad:', 'http:')
  .add('mailto:', null)
  .add('ftp:', null)
  .add('//', null)
  .set({ fuzzyLink: false, fuzzyEmail: false, fuzzyIP: false });

// ── HTML in an answer ─────────────────────────────────────────────────────────────────────────
// After inline parsing: each <br> becomes a line break, each KEPT_TAGS pair closed in the same run
// becomes `ai_tag` tokens, and every other piece of HTML becomes text (escaped when drawn).
function keepHtml(children: Token[], Token: any) {
  const open: number[] = [];
  const paired = new Set<number>();
  children.forEach((tk, i) => {
    if (tk.type !== 'html_inline') return;
    const m = BARE_TAG.exec(tk.content);
    if (!m) return;
    const name = m[2].toLowerCase();
    if (name === 'br' && !m[1]) {
      paired.add(i);
      return;
    }
    if (!KEPT_TAGS.has(name) || m[3]) return;
    if (!m[1]) {
      open.push(i);
      return;
    }
    // A close tag pairs with the nearest open one of its name; any opened after it stay text.
    for (let j = open.length - 1; j >= 0; j--) {
      if (BARE_TAG.exec(children[open[j]].content)[2].toLowerCase() === name) {
        paired.add(open[j]);
        paired.add(i);
        open.length = j;
        break;
      }
    }
  });
  return children.flatMap((tk, i) => {
    // A <br> swallows the source's own line break after it (`one<br>\ntwo`), as HTML does.
    if (tk.type === 'softbreak' && paired.has(i - 1) && /^<br/i.test(children[i - 1].content))
      return [];
    if (tk.type !== 'html_inline') return tk;
    if (!paired.has(i)) {
      const text = new Token('text', '', 0);
      text.content = tk.content;
      return text;
    }
    const m = BARE_TAG.exec(tk.content);
    const name = m[2].toLowerCase();
    if (name === 'br') return new Token('hardbreak', 'br', 0);
    const tag = new Token('ai_tag', name, m[1] ? -1 : 1);
    return tag;
  });
}

// ── Task lists ────────────────────────────────────────────────────────────────────────────────
// `- [ ] todo` / `- [x] done`: the list item gets a checkbox in place of its marker.
function taskItem(tokens: Token[], i: number, Token: any) {
  const inline = tokens[i];
  if (tokens[i - 1]?.type !== 'paragraph_open' || tokens[i - 2]?.type !== 'list_item_open') return;
  const first = inline.children?.[0];
  if (!first || first.type !== 'text') return;
  const m = TASK.exec(first.content);
  if (!m) return;
  first.content = first.content.slice(m[0].length);
  const box = new Token('ai_task', 'input', 0);
  box.meta = { checked: m[1] !== ' ' };
  inline.children.unshift(box);
  tokens[i - 2].attrJoin('class', 'task');
  // The list the item is in: hide its markers too, so its items line up.
  const level = tokens[i - 2].level - 1;
  for (let j = i - 3; j >= 0; j--) {
    const t = tokens[j];
    if (t.level === level && (t.type === 'bullet_list_open' || t.type === 'ordered_list_open')) {
      if (!(t.attrGet('class') || '').includes('tasks')) t.attrJoin('class', 'tasks');
      break;
    }
  }
}

md.core.ruler.push('ai_answer', (state: any) => {
  const tokens = state.tokens;
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].type !== 'inline' || !tokens[i].children) continue;
    tokens[i].children = keepHtml(tokens[i].children, state.Token);
    taskItem(tokens, i, state.Token);
  }
});

const rules = md.renderer.rules;

rules.ai_tag = (tokens: Token[], i: number) =>
  tokens[i].nesting === 1 ? `<${tokens[i].tag}>` : `</${tokens[i].tag}>`;
// Drawn as an icon, as the phone does: a disabled checkbox is grayed out, and this one is only read.
rules.ai_task = (tokens: Token[], i: number) =>
  tokens[i].meta.checked
    ? '<span class="task-box done fas fa-fw fa-check-square" role="img" aria-label="Done"></span> '
    : '<span class="task-box far fa-fw fa-square" role="img" aria-label="Not done"></span> ';

// keepHtml has turned every inline tag into text or a kept tag, so this only ever escapes. A block
// of HTML (a line that is only a tag) is drawn as a paragraph of text, with KEPT_TAGS kept.
rules.html_inline = (tokens: Token[], i: number) => esc(tokens[i].content);
rules.html_block = (tokens: Token[], i: number, options: any, env: any) =>
  `<p>${md.renderInline(tokens[i].content.replace(/\n+$/, ''), env)}</p>\n`;

// A table scrolls sideways in its own box when it's wider than the sidebar.
rules.table_open = () => '<div class="md-table"><table>\n';
rules.table_close = () => '</table></div>\n';

// ── Links and pictures ────────────────────────────────────────────────────────────────────────
// A link Nomad won't open stays as written ([label](url)), or just its text for a bare URL.
rules.link_open = (tokens: Token[], i: number, options: any, env: any) => {
  const tk = tokens[i];
  const href = tk.attrGet('href') || '';
  const link = parseItemLink(href);
  const bare = tk.markup === 'linkify' || tk.markup === 'autolink';
  (env.links ||= []).push(link ? null : bare ? '' : `](${esc(href)})`);
  if (!link) return bare ? '' : '[';
  return `<a href="${esc(link.url)}" title="${esc(link.url)}">`;
};
rules.link_close = (tokens: Token[], i: number, options: any, env: any) => {
  const closing = (env.links || []).pop();
  return closing == null ? '</a>' : closing;
};
rules.image = (tokens: Token[], i: number, options: any, env: any) => {
  const tk = tokens[i];
  const src = tk.attrGet('src') || '';
  const alt = md.renderer.renderInlineAsText(tk.children || [], options, env);
  const link = parseItemLink(src);
  if (!link) return esc(alt);
  return `<a href="${esc(link.url)}" title="${esc(link.url)}">${esc(alt || src)}</a>`;
};

/** An answer's Markdown as HTML for the sidebar (put in with unsafeHTML). */
export function mdToHtml(text: string): string {
  return md.render(String(text || ''), {}).trim();
}
