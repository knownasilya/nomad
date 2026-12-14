// The phone's drive code editor (#309): CodeMirror 6 in a React Native WebView, with the languages
// a drive is made of (HTML, CSS, JavaScript and TypeScript, JSON, Markdown). scripts/build-code-editor.mjs
// bundles this file into one HTML page, mobile/lib/codeEditorHtml.ts, which
// mobile/components/CodeEditor.tsx loads.
//
// React Native → page: window.__codeEditor(msg), sent with injectJavaScript.
//   { type: 'load', text, path, readOnly, theme, wrap }   show a file
//   { type: 'command', name }   a toolbar button: undo, redo, find, indent, dedent, comment, wrap
//   { type: 'saved', text }     the text React Native saved (so it is no longer changed)
// Page → React Native: window.ReactNativeWebView.postMessage(JSON)
//   { type: 'ready' }
//   { type: 'change', text, dirty }                 a moment after typing stops
//   { type: 'state', undo, redo, wrap, line, col }  for the toolbar and the status line
//   { type: 'save' }                                Ctrl+S on a hardware keyboard

import { EditorState, Compartment } from '@codemirror/state';
import {
  EditorView,
  keymap,
  lineNumbers,
  highlightActiveLine,
  highlightActiveLineGutter,
  drawSelection,
  highlightSpecialChars,
  rectangularSelection
} from '@codemirror/view';
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
  undo,
  redo,
  undoDepth,
  redoDepth,
  indentMore,
  indentLess,
  toggleComment
} from '@codemirror/commands';
import {
  indentOnInput,
  bracketMatching,
  foldGutter,
  foldKeymap,
  syntaxHighlighting,
  HighlightStyle
} from '@codemirror/language';
import { closeBrackets, closeBracketsKeymap, autocompletion, completionKeymap } from '@codemirror/autocomplete';
import { search, searchKeymap, highlightSelectionMatches, openSearchPanel, closeSearchPanel, searchPanelOpen } from '@codemirror/search';
import { tags } from '@lezer/highlight';
import { javascript } from '@codemirror/lang-javascript';
import { html } from '@codemirror/lang-html';
import { css } from '@codemirror/lang-css';
import { json } from '@codemirror/lang-json';
import { markdown } from '@codemirror/lang-markdown';

const post = (msg) => window.ReactNativeWebView?.postMessage(JSON.stringify(msg));

/** The language for a file, by its name. */
export function languageFor(path = '') {
  const ext = (/\.([a-z0-9]+)$/i.exec(path)?.[1] || '').toLowerCase();
  switch (ext) {
    case 'js': case 'mjs': case 'cjs': return javascript();
    case 'jsx': return javascript({ jsx: true });
    case 'ts': case 'mts': case 'cts': return javascript({ typescript: true });
    case 'tsx': return javascript({ jsx: true, typescript: true });
    case 'json': case 'jsonc': case 'map': case 'webmanifest': return json();
    case 'html': case 'htm': case 'svg': case 'xml': return html();
    case 'css': return css();
    case 'md': case 'markdown': return markdown();
    default: return [];
  }
}

const language = new Compartment();
const editable = new Compartment();
const wrapping = new Compartment();
const themeComp = new Compartment();
let view = null;
let saved = '';
let wrap = true;
let changeTimer = 0;

function themeFor(t = {}) {
  const dark = t.scheme === 'dark';
  const colors = {
    keyword: dark ? '#c792ea' : '#7c3aed',
    string: dark ? '#c3e88d' : '#0a7d32',
    number: dark ? '#f78c6c' : '#b45309',
    comment: dark ? '#7f8a99' : '#6b7280',
    name: dark ? '#82aaff' : '#1d59c7',
    type: dark ? '#ffcb6b' : '#a16207',
    tag: dark ? '#f07178' : '#b91c1c',
    attr: dark ? '#ffcb6b' : '#a16207',
    heading: t.text
  };
  const style = HighlightStyle.define([
    { tag: [tags.keyword, tags.controlKeyword, tags.moduleKeyword, tags.operatorKeyword], color: colors.keyword },
    { tag: [tags.string, tags.special(tags.string), tags.regexp], color: colors.string },
    { tag: [tags.number, tags.bool, tags.null, tags.atom], color: colors.number },
    { tag: [tags.comment, tags.lineComment, tags.blockComment], color: colors.comment, fontStyle: 'italic' },
    { tag: [tags.function(tags.variableName), tags.function(tags.propertyName), tags.definition(tags.variableName)], color: colors.name },
    { tag: [tags.typeName, tags.className, tags.namespace], color: colors.type },
    { tag: [tags.tagName, tags.angleBracket], color: colors.tag },
    { tag: [tags.attributeName, tags.propertyName], color: colors.attr },
    { tag: tags.heading, color: colors.heading, fontWeight: '700' },
    { tag: tags.link, color: colors.name, textDecoration: 'underline' },
    { tag: tags.emphasis, fontStyle: 'italic' },
    { tag: tags.strong, fontWeight: '700' },
    { tag: tags.invalid, color: '#e5484d' }
  ]);
  const base = EditorView.theme(
    {
      '&': { color: t.text, backgroundColor: t.surface, height: '100%' },
      '.cm-content': { caretColor: t.accent, fontFamily: "Menlo, 'Roboto Mono', monospace", padding: '8px 0 40vh' },
      '.cm-scroller': { fontFamily: "Menlo, 'Roboto Mono', monospace", lineHeight: '1.55' },
      '.cm-gutters': { backgroundColor: t.surface, color: t.textMuted, border: 'none', borderRight: `1px solid ${t.border}` },
      '.cm-activeLine': { backgroundColor: dark ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.035)' },
      '.cm-activeLineGutter': { backgroundColor: 'transparent', color: t.text },
      '&.cm-focused .cm-cursor': { borderLeftColor: t.accent, borderLeftWidth: '2px' },
      '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection': {
        backgroundColor: dark ? 'rgba(91,140,255,0.32)' : 'rgba(29,89,199,0.18)'
      },
      '.cm-matchingBracket': { backgroundColor: dark ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.08)', outline: 'none' },
      '.cm-searchMatch': { backgroundColor: dark ? 'rgba(255,203,107,0.25)' : 'rgba(250,204,21,0.35)' },
      '.cm-searchMatch-selected': { backgroundColor: dark ? 'rgba(255,203,107,0.5)' : 'rgba(250,204,21,0.7)' },
      '.cm-panels': { backgroundColor: t.bg, color: t.text, borderColor: t.border },
      '.cm-panels-top': { borderBottom: `1px solid ${t.border}` },
      '.cm-panel.cm-search': { padding: '8px 10px', fontFamily: 'system-ui, Roboto, sans-serif', fontSize: '14px' },
      '.cm-panel.cm-search input, .cm-panel.cm-search button': { fontSize: '14px', minHeight: '32px' },
      '.cm-textfield': { backgroundColor: t.surface, color: t.text, border: `1px solid ${t.border}`, borderRadius: '6px', padding: '4px 8px' },
      '.cm-button': { backgroundImage: 'none', backgroundColor: t.surface, color: t.text, border: `1px solid ${t.border}`, borderRadius: '6px' },
      '.cm-tooltip': { backgroundColor: t.bg, color: t.text, border: `1px solid ${t.border}` },
      '.cm-tooltip-autocomplete ul li[aria-selected]': { backgroundColor: t.accent, color: '#fff' },
      '.cm-foldPlaceholder': { backgroundColor: 'transparent', border: `1px solid ${t.border}`, color: t.textMuted }
    },
    { dark }
  );
  document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
  document.body.style.background = t.surface || '';
  return [base, syntaxHighlighting(style)];
}

function sendState() {
  if (!view) return;
  const st = view.state;
  const head = st.selection.main.head;
  const line = st.doc.lineAt(head);
  post({
    type: 'state',
    undo: undoDepth(st) > 0,
    redo: redoDepth(st) > 0,
    wrap,
    find: searchPanelOpen(st),
    line: line.number,
    col: head - line.from + 1
  });
}

function sendChange() {
  changeTimer = 0;
  if (!view) return;
  const text = view.state.doc.toString();
  post({ type: 'change', text, dirty: text !== saved });
}

function load({ text = '', path = '', readOnly = false, theme = {}, wrap: w = true }) {
  saved = text;
  wrap = w !== false;
  const state = EditorState.create({
    doc: text,
    extensions: [
      lineNumbers(),
      foldGutter(),
      highlightActiveLineGutter(),
      highlightSpecialChars(),
      history(),
      drawSelection(),
      indentOnInput(),
      bracketMatching(),
      closeBrackets(),
      autocompletion({ icons: false }),
      rectangularSelection(),
      highlightActiveLine(),
      highlightSelectionMatches(),
      search({ top: true }),
      keymap.of([
        { key: 'Mod-s', preventDefault: true, run: () => (post({ type: 'save' }), true) },
        ...closeBracketsKeymap,
        ...defaultKeymap,
        ...searchKeymap,
        ...historyKeymap,
        ...foldKeymap,
        ...completionKeymap,
        indentWithTab
      ]),
      language.of(languageFor(path)),
      editable.of([EditorState.readOnly.of(!!readOnly), EditorView.editable.of(!readOnly)]),
      wrapping.of(wrap ? EditorView.lineWrapping : []),
      themeComp.of(themeFor(theme)),
      EditorState.tabSize.of(2),
      EditorView.contentAttributes.of({ autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false' }),
      EditorView.updateListener.of((u) => {
        if (u.docChanged) {
          clearTimeout(changeTimer);
          changeTimer = setTimeout(sendChange, 150);
        }
        if (u.docChanged || u.selectionSet || u.transactions.length) sendState();
      })
    ]
  });
  if (view) view.setState(state);
  else view = new EditorView({ state, parent: document.getElementById('editor') });
  sendState();
}

function command(name) {
  if (!view) return;
  switch (name) {
    case 'undo': undo(view); break;
    case 'redo': redo(view); break;
    case 'indent': indentMore(view); break;
    case 'dedent': indentLess(view); break;
    case 'comment': toggleComment(view); break;
    case 'find':
      if (searchPanelOpen(view.state)) closeSearchPanel(view);
      else openSearchPanel(view);
      break;
    case 'wrap':
      wrap = !wrap;
      view.dispatch({ effects: wrapping.reconfigure(wrap ? EditorView.lineWrapping : []) });
      break;
    default: return;
  }
  if (name !== 'find') view.focus();
  sendState();
}

window.__codeEditor = (msg) => {
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'load') load(msg);
  else if (msg.type === 'command') command(msg.name);
  else if (msg.type === 'saved' && typeof msg.text === 'string') {
    saved = msg.text;
    if (view) post({ type: 'change', text: view.state.doc.toString(), dirty: view.state.doc.toString() !== saved });
  }
};

post({ type: 'ready' });
