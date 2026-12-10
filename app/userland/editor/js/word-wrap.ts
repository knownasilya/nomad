// Word wrap in the editor: whether long lines wrap at the edge or run off to the right and
// scroll sideways. Code doesn't wrap by default, so a line keeps its shape and indentation;
// prose (Markdown, plain text) wraps, because a paragraph is one long line. Alt+Z or the
// toolbar button turns it on or off for that kind of file, and the choice is kept.
// Tests are tests/unit/editor-word-wrap.test.js.

/** Prose wraps by default, code scrolls sideways. */
export type WrapKind = 'prose' | 'code';

/** Monaco languages whose lines are paragraphs. */
export const PROSE_LANGUAGES: readonly string[] = ['markdown', 'plaintext'];

export const WRAP_DEFAULTS: Readonly<Record<WrapKind, boolean>> = { prose: true, code: false };

/** Which kind of file a Monaco language id is. */
export function wrapKind(languageId: string | null | undefined): WrapKind {
  return languageId && PROSE_LANGUAGES.includes(languageId) ? 'prose' : 'code';
}

export function storageKey(kind: WrapKind): string {
  return `nomad-editor-word-wrap:${kind}`;
}

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** The user's choice for this kind of file, or its default. */
export function readWrap(kind: WrapKind, store: Store | null | undefined): boolean {
  let v: string | null = null;
  try {
    v = store ? store.getItem(storageKey(kind)) : null;
  } catch {
    v = null;
  }
  if (v === 'on') return true;
  if (v === 'off') return false;
  return WRAP_DEFAULTS[kind];
}

/** Keep the choice for this kind of file. A choice equal to the default is forgotten. */
export function writeWrap(kind: WrapKind, on: boolean, store: Store | null | undefined): void {
  if (!store) return;
  try {
    if (on === WRAP_DEFAULTS[kind]) store.removeItem(storageKey(kind));
    else store.setItem(storageKey(kind), on ? 'on' : 'off');
  } catch {
    // storage full or blocked: the toggle still works for this tab
  }
}

/** Monaco's `wordWrap` option. */
export function wrapOption(on: boolean): 'on' | 'off' {
  return on ? 'on' : 'off';
}

/** The shortcut, as the platform writes it. */
export function wrapShortcut(isMac: boolean): string {
  return isMac ? '⌥Z' : 'Alt+Z';
}

/** Tooltip and accessible name of the toolbar button. */
export function wrapLabel(on: boolean, isMac: boolean): string {
  return `${on ? 'Turn off word wrap' : 'Turn on word wrap'} (${wrapShortcut(isMac)})`;
}
