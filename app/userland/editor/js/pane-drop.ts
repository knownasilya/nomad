// Files dragged from the computer onto the editor itself (the code, the toolbar, an empty
// editor) go into the open file's folder, and the first one opens. The files panel handles its
// own drops (it stops them before they reach here). A drag of text, or of a files panel row,
// is left to Monaco, which writes it into the code.

import { isFileDrag } from './file-drop';
import { readDrop, type Dropped } from './drop-import';

export type PaneDropOptions = {
  /** Where a drop would go ('/' for the drive's top), or a reason it can't, shown instead. */
  target: () => { folder: string } | { refuse: string };
  onDrop: (folder: string, dropped: Promise<Dropped>) => void;
};

/** Listen on `host` (the editor-app element). Returns a function that stops listening. */
export function attachPaneDrop(host: HTMLElement, opts: PaneDropOptions): () => void {
  const overlay = document.createElement('div');
  overlay.className = 'drop-overlay';
  overlay.setAttribute('aria-hidden', 'true');
  let leaveTimer: any = null;

  const show = (text: string, refused: boolean) => {
    overlay.textContent = text;
    overlay.classList.toggle('refused', refused);
    if (!overlay.isConnected) host.append(overlay);
  };
  const hide = () => overlay.remove();

  // Capture phase, so Monaco never sees a file drop (it would try to read it as text).
  const onDragover = (e: DragEvent) => {
    if (!isFileDrag(e.dataTransfer?.types)) return;
    clearTimeout(leaveTimer);
    e.preventDefault();
    e.stopPropagation();
    const t = opts.target();
    if ('refuse' in t) {
      e.dataTransfer!.dropEffect = 'none';
      show(t.refuse, true);
    } else {
      e.dataTransfer!.dropEffect = 'copy';
      show(`Drop to add to ${t.folder === '/' ? 'the drive' : t.folder}`, false);
    }
  };
  const onDragleave = () => {
    clearTimeout(leaveTimer);
    leaveTimer = setTimeout(hide, 80);
  };
  const onDrop = (e: DragEvent) => {
    if (!isFileDrag(e.dataTransfer?.types)) return;
    e.preventDefault();
    e.stopPropagation();
    hide();
    const t = opts.target();
    if ('refuse' in t) return;
    opts.onDrop(t.folder, readDrop(e.dataTransfer!));
  };

  // The files panel stops its own drags in the bubble phase; skip anything that started there.
  const fromPanel = (e: DragEvent) => e.composedPath().some((el) => (el as HTMLElement)?.localName === 'files-explorer');
  const over = (e: DragEvent) => (fromPanel(e) ? hide() : onDragover(e));
  const drop = (e: DragEvent) => (fromPanel(e) ? undefined : onDrop(e));

  host.addEventListener('dragover', over, true);
  host.addEventListener('dragleave', onDragleave, true);
  host.addEventListener('drop', drop, true);
  return () => {
    host.removeEventListener('dragover', over, true);
    host.removeEventListener('dragleave', onDragleave, true);
    host.removeEventListener('drop', drop, true);
    hide();
  };
}
