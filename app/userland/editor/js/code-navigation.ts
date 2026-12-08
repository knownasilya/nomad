// Moving around a drive from the editor (Monaco):
// - Cmd/Ctrl+click or F12 on an import path, src/href, url() or Markdown link opens that file.
// - The drive's other code files are loaded as background models, so the TypeScript service
//   resolves imports between them: go to definition, peek, find references and hover work
//   across files, and opening the target goes through the editor opener below.
// - Quick Open (Cmd/Ctrl+P) lists the drive's files; Back/Forward return from a jump.
// The rules (what links where, ranking) are ./navigation.ts.

import {
  findFileLinks,
  linkAt,
  resolveSpec,
  candidatePaths,
  pickExisting,
  codeFilesToLoad,
  openablePaths,
  quickOpenOrder,
  NavHistory,
  MAX_CODE_FILE_BYTES,
  type NavPlace,
} from './navigation';
import './com/quick-open';

type Monaco = any;
type Editor = any;
type Model = any;

export type NavHost = {
  /** `hyper://<key>/` of the open drive, or null when the open file isn't in a drive. */
  origin(): string | null;
  /** The drive path of the open file (`/js/app.js`). */
  currentPath(): string;
  /** Read a drive file as text, the way the editor reads the open one (Draft Mode aware). */
  readText(path: string): Promise<string>;
  /** Open a URL in the editor. Resolves false when the user kept the current file. */
  open(url: string): Promise<boolean>;
};

const LANGS = ['javascript', 'typescript', 'html', 'css', 'scss', 'less', 'markdown'];
const IS_MAC = /Mac/.test(navigator.platform);

export class CodeNavigation {
  monaco: Monaco;
  editor: Editor;
  host: NavHost;
  history = new NavHistory();
  /** Drive paths of every file, from a recursive listing; null until listed. */
  paths: string[] | null = null;
  recent: string[] = [];
  private driveOrigin: string | null = null;
  private texts = new Map<string, string>();
  private background = new Set<Model>();
  private unwatch: (() => void) | null = null;
  private listing: Promise<string[]> | null = null;
  private syncTimer: any = null;
  private syncRun = 0;

  constructor(monaco: Monaco, editor: Editor, host: NavHost) {
    this.monaco = monaco;
    this.editor = editor;
    this.host = host;
    this.registerProviders();
    this.registerActions();
  }

  // --- Monaco wiring ---

  private registerProviders() {
    const { monaco } = this;
    const self = this;
    for (const lang of LANGS) {
      monaco.languages.registerDefinitionProvider(lang, {
        provideDefinition(model: Model, position: any) {
          return self.definitionAt(model, position);
        },
      });
    }
    // Monaco can't switch files by itself: a jump to another model (go to definition, a
    // reference in peek, a file link) asks the opener, and the editor loads that file.
    monaco.editor.registerEditorOpener({
      openCodeEditor(_source: Editor, resource: any, selectionOrPosition: any) {
        if (resource.scheme !== 'hyper') return false;
        self.jump(resource.toString(true), selectionOrPosition);
        return true;
      },
    });
  }

  private registerActions() {
    const { monaco, editor } = this;
    const { KeyMod, KeyCode } = monaco;
    editor.addAction({
      id: 'nomad.quickOpen',
      label: 'Go to File…',
      keybindings: [KeyMod.CtrlCmd | KeyCode.KeyP],
      run: () => this.quickOpen(),
    });
    editor.addAction({
      id: 'nomad.navigateBack',
      label: 'Go Back',
      keybindings: [IS_MAC ? KeyMod.WinCtrl | KeyCode.Minus : KeyMod.Alt | KeyCode.LeftArrow],
      run: () => this.goBack(),
    });
    editor.addAction({
      id: 'nomad.navigateForward',
      label: 'Go Forward',
      keybindings: [
        IS_MAC ? KeyMod.WinCtrl | KeyMod.Shift | KeyCode.Minus : KeyMod.Alt | KeyCode.RightArrow,
      ],
      run: () => this.goForward(),
    });
    // Cmd/Ctrl+P also works while the files panel or toolbar has focus. Taking it here keeps
    // the browser's Print from opening (menu shortcuts only get the keys a page leaves alone).
    window.addEventListener(
      'keydown',
      (e) => {
        if ((IS_MAC ? e.metaKey : e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'p') {
          if (!this.driveOrigin) return;
          e.preventDefault();
          e.stopPropagation();
          this.quickOpen();
        }
      },
      true
    );
  }

  /** Where an import/src/href/link under the cursor points, as a definition. */
  private async definitionAt(model: Model, position: any) {
    const origin = this.driveOrigin;
    if (!origin || !model.uri.toString(true).startsWith(origin)) return null;
    const offset = model.getOffsetAt(position);
    const link = linkAt(findFileLinks(model.getValue(), model.getLanguageId()), offset);
    if (!link) return null;
    const fromPath = decodeURIComponent(model.uri.path || '/');
    const url = resolveSpec(link.spec, fromPath, origin, link.kind);
    if (!url) return null;
    if (await this.tsResolves(model, offset)) return null; // one definition, not two
    let target = url;
    if (url.startsWith(origin)) {
      const paths = await this.listPaths().catch(() => null);
      const have = new Set(paths || []);
      const path = '/' + url.slice(origin.length);
      const picked = pickExisting(candidatePaths(path, link.kind), (p) => have.has(p));
      target = origin + picked.replace(/^\//, '');
    }
    const start = model.getPositionAt(link.start);
    const end = model.getPositionAt(link.end);
    return [
      {
        uri: this.fileUri(target),
        // the file's start, as the TypeScript service gives for a module: equal ranges are
        // shown once, so an import it also resolves doesn't open a list of two
        range: new this.monaco.Range(1, 1, 1, 1),
        originSelectionRange: new this.monaco.Range(start.lineNumber, start.column, end.lineNumber, end.column),
      },
    ];
  }

  /** True when the TypeScript service has a definition here itself (an import it resolved). */
  private async tsResolves(model: Model, offset: number) {
    const lang = model.getLanguageId();
    if (lang !== 'javascript' && lang !== 'typescript') return false;
    try {
      const ts = this.monaco.languages.typescript;
      const getWorker = lang === 'typescript' ? ts.getTypeScriptWorker : ts.getJavaScriptWorker;
      const client = await (await getWorker())(model.uri);
      const defs = await client.getDefinitionAtPosition(model.uri.toString(), offset);
      return !!(defs && defs.length);
    } catch {
      return false;
    }
  }

  /** A drive file's model URI, encoded the way the editor names the open file's model. */
  private fileUri(originOrUrl: string, path = '') {
    return this.monaco.Uri.parse(new URL(path.replace(/^\//, ''), originOrUrl).toString());
  }

  // --- Opening files ---

  private here(): NavPlace | null {
    const model = this.editor.getModel();
    const pos = this.editor.getPosition();
    if (!model || !pos) return null;
    return { url: model.uri.toString(true), line: pos.lineNumber, column: pos.column };
  }

  /** Open a file (and a place in it), remembering where we were for Back. */
  async jump(url: string, at?: any) {
    const from = this.here();
    const same = from && sameFile(from.url, url);
    if (!same) {
      if (!(await this.host.open(url))) return;
    }
    if (from && !(same && !at)) this.history.push(from);
    if (at) this.reveal(at);
    this.editor.focus();
  }

  private reveal(at: any) {
    if (typeof at.startLineNumber === 'number') {
      this.editor.setSelection(at);
      this.editor.revealRangeInCenterIfOutsideViewport(at);
    } else if (typeof at.lineNumber === 'number') {
      this.editor.setPosition(at);
      this.editor.revealPositionInCenterIfOutsideViewport(at);
    }
  }

  private async goTo(place: NavPlace) {
    const cur = this.here();
    if (!cur || !sameFile(cur.url, place.url)) {
      if (!(await this.host.open(place.url))) return false;
    }
    this.reveal({ lineNumber: place.line, column: place.column });
    this.editor.focus();
    return true;
  }

  async goBack() {
    const cur = this.here();
    if (!cur) return;
    const to = this.history.goBack(cur);
    if (to && !(await this.goTo(to))) this.history.goForward(to);
  }

  async goForward() {
    const cur = this.here();
    if (!cur) return;
    const to = this.history.goForward(cur);
    if (to && !(await this.goTo(to))) this.history.goBack(to);
  }

  async quickOpen() {
    const origin = this.driveOrigin;
    if (!origin) return;
    let el = document.querySelector('editor-quick-open') as any;
    if (!el) {
      el = document.createElement('editor-quick-open');
      document.body.append(el);
    }
    const current = this.host.currentPath();
    el.show({
      paths: this.paths ? quickOpenOrder(openablePaths(this.paths), this.recent, current) : null,
      onPick: (path: string) => this.jump(origin + path.replace(/^\//, '')),
      onClose: () => this.editor.focus(),
    });
    if (!this.paths) {
      const paths = await this.listPaths().catch(() => []);
      el.setPaths(quickOpenOrder(openablePaths(paths), this.recent, current));
    }
  }

  // --- The drive's files ---

  /** True for the models this keeps for other files: the editor's reset leaves them alone. */
  isBackground(model: Model) {
    return this.background.has(model);
  }

  /**
   * When the editor leaves a file: keep its model as a background copy if it's one of the drive's
   * code files, so the files that import it don't lose it. `dirty` is true when the user chose to
   * drop unsaved changes, so the copy goes back to the drive's text. False: dispose it.
   */
  adopt(model: Model, dirty: boolean): boolean {
    const origin = this.driveOrigin;
    if (!origin || model.isDisposed()) return false;
    const url = model.uri.toString(true);
    if (!url.startsWith(origin)) return false;
    const path = '/' + url.slice(origin.length);
    if (!codeFilesToLoad([path]).length) return false;
    if (dirty) {
      const text = this.texts.get(path);
      if (text === undefined) return false;
      model.setValue(text);
    }
    this.background.add(model);
    return true;
  }

  /** Before the editor makes the model for a file it opens, drop that file's background copy. */
  release(uri: any) {
    const model = this.monaco.editor.getModel(uri);
    if (model && this.background.has(model)) {
      this.background.delete(model);
      model.dispose();
    }
  }

  /** After the editor opened a file: follow its drive and load the other code files. */
  afterLoad() {
    const origin = this.host.origin();
    if (origin !== this.driveOrigin) this.setDrive(origin);
    if (!origin) return;
    const path = this.host.currentPath();
    this.recent = [path, ...this.recent.filter((p) => p !== path)].slice(0, 20);
    this.scheduleSync(0);
  }

  private setDrive(origin: string | null) {
    this.unwatch?.();
    this.unwatch = null;
    for (const model of this.background) model.dispose();
    this.background.clear();
    this.texts.clear();
    this.paths = null;
    this.listing = null;
    this.recent = [];
    this.history = new NavHistory();
    this.driveOrigin = origin;
    if (!origin) return;
    try {
      const w = (window as any).nomad.fs.drive(origin).watch(() => this.onDriveChanged());
      this.unwatch = () => w?.close?.();
    } catch {
      /* a drive that can't be watched still works; it just won't refresh */
    }
  }

  private onDriveChanged() {
    this.paths = null;
    this.listing = null;
    this.texts.clear();
    this.scheduleSync(1500);
  }

  listPaths(): Promise<string[]> {
    if (this.paths) return Promise.resolve(this.paths);
    const origin = this.driveOrigin;
    if (!origin) return Promise.resolve([]);
    if (!this.listing) {
      const listing = (window as any).nomad.fs
        .list(origin, { recursive: true })
        .then((entries: any[]) => {
          const paths = entries
            .map((e) => (typeof e === 'string' ? e : e.key || e.path || ''))
            .filter(Boolean)
            .map((p: string) => (p.startsWith('/') ? p : '/' + p));
          if (this.listing === listing) this.paths = paths;
          return paths;
        })
        .catch((e: any) => {
          if (this.listing === listing) this.listing = null;
          throw e;
        });
      this.listing = listing;
    }
    return this.listing as Promise<string[]>;
  }

  private scheduleSync(ms: number) {
    clearTimeout(this.syncTimer);
    this.syncTimer = setTimeout(() => this.syncModels().catch((e) => console.warn('[editor] code files', e)), ms);
  }

  /** Background models for the drive's code files, so imports between them resolve. */
  private async syncModels() {
    const origin = this.driveOrigin;
    if (!origin) return;
    const run = ++this.syncRun;
    const paths = codeFilesToLoad(await this.listPaths());
    if (run !== this.syncRun || origin !== this.driveOrigin) return;
    const wanted = new Set(paths.map((p) => origin + p.replace(/^\//, '')));
    // drop copies of files that went away
    for (const model of [...this.background]) {
      if (!wanted.has(model.uri.toString(true))) {
        this.background.delete(model);
        model.dispose();
      }
    }
    let added = false;
    for (const path of paths) {
      if (run !== this.syncRun) break;
      const uri = this.fileUri(origin, path);
      const existing = this.monaco.editor.getModel(uri);
      if (existing && !this.background.has(existing)) continue; // the open file
      let text = this.texts.get(path);
      if (text === undefined) {
        const read = await this.host.readText(path).catch(() => null);
        if (read == null || read.length > MAX_CODE_FILE_BYTES) continue;
        this.texts.set(path, (text = read));
      }
      if (run !== this.syncRun) break;
      const now = this.monaco.editor.getModel(uri);
      if (now && this.background.has(now)) {
        if (now.getValue() !== text) now.setValue(text); // changed in the drive
      } else if (!now) {
        this.background.add(this.monaco.editor.createModel(text, undefined, uri));
        added = true;
      }
    }
    if (added) this.revalidate();
  }

  /**
   * Monaco checks a file again only when it changes, so an import checked before its target was
   * loaded keeps "Cannot find module". Setting the same options re-checks every open model.
   */
  private revalidate() {
    const ts = this.monaco.languages.typescript;
    for (const defaults of [ts.javascriptDefaults, ts.typescriptDefaults]) {
      defaults.setDiagnosticsOptions(defaults.getDiagnosticsOptions());
    }
  }
}

function sameFile(a: string, b: string) {
  return a.replace(/[?#].*$/, '') === b.replace(/[?#].*$/, '');
}
