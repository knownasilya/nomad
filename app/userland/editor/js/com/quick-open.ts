// Quick Open (Cmd/Ctrl+P): type part of a file's name, arrows to choose, Enter to open.
// The editor is dark in both color schemes, so this follows Monaco's dark quick input.

import { LitElement, html, css } from 'lit';
import { rankFiles, type FileMatch } from '../navigation';

type ShowOpts = {
  paths: string[] | null;
  onPick: (path: string) => void;
  onClose: () => void;
};

function highlight(path: string, positions: number[], from: number, to: number) {
  const marks = new Set(positions);
  const out: any[] = [];
  let run = '';
  let marked = false;
  for (let i = from; i < to; i++) {
    const m = marks.has(i);
    if (m !== marked && run) {
      out.push(marked ? html`<mark>${run}</mark>` : run);
      run = '';
    }
    marked = m;
    run += path[i];
  }
  if (run) out.push(marked ? html`<mark>${run}</mark>` : run);
  return out;
}

export class EditorQuickOpen extends LitElement {
  static properties = {
    open: { type: Boolean, reflect: true },
    query: { state: true },
    selected: { state: true },
    paths: { state: true },
  };

  static styles = css`
    :host {
      display: none;
      position: fixed;
      inset: 0;
      z-index: 50;
    }
    :host([open]) {
      display: block;
    }
    .box {
      position: absolute;
      top: 34px;
      left: 50%;
      transform: translateX(-50%);
      width: min(600px, calc(100vw - 40px));
      background: #252526;
      color: #ddd;
      border: 1px solid #454545;
      border-radius: 6px;
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.5);
      font: 13px system-ui, sans-serif;
      overflow: hidden;
    }
    input {
      box-sizing: border-box;
      width: calc(100% - 12px);
      margin: 6px;
      padding: 5px 8px;
      background: #3c3c3c;
      color: #eee;
      border: 1px solid #3c3c3c;
      border-radius: 3px;
      font: inherit;
      outline: none;
    }
    input:focus {
      border-color: #0e639c;
    }
    ul {
      list-style: none;
      margin: 0;
      padding: 0 0 6px;
      max-height: min(420px, 60vh);
      overflow-y: auto;
    }
    li {
      display: flex;
      align-items: baseline;
      gap: 8px;
      padding: 3px 12px;
      cursor: pointer;
      white-space: nowrap;
    }
    li:hover {
      background: #2a2d2e;
    }
    li[aria-selected='true'] {
      background: #04395e;
      color: #fff;
    }
    .name {
      flex: none;
    }
    .dir {
      color: #999;
      font-size: 12px;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    li[aria-selected='true'] .dir {
      color: #ccc;
    }
    mark {
      background: none;
      color: #2aaaff;
      font-weight: 600;
    }
    li[aria-selected='true'] mark {
      color: #8fd0ff;
    }
    .empty {
      padding: 6px 12px 10px;
      color: #999;
    }
  `;

  declare open: boolean;
  declare query: string;
  declare selected: number;
  declare paths: string[] | null;
  private onPick: (path: string) => void = () => {};
  private onClose: () => void = () => {};

  constructor() {
    super();
    this.open = false;
    this.query = '';
    this.selected = 0;
    this.paths = null;
  }

  show(opts: ShowOpts) {
    this.onPick = opts.onPick;
    this.onClose = opts.onClose;
    this.query = '';
    this.selected = 0;
    this.setPaths(opts.paths);
    this.open = true;
    this.updateComplete.then(() => this.shadowRoot?.querySelector('input')?.focus());
  }

  setPaths(paths: string[] | null) {
    this.paths = paths;
  }

  close(pick?: string) {
    if (!this.open) return;
    this.open = false;
    if (pick) this.onPick(pick);
    else this.onClose();
  }

  get results(): FileMatch[] {
    return this.paths ? rankFiles(this.query, this.paths, 60) : [];
  }

  private onKeydown(e: KeyboardEvent, matches: FileMatch[]) {
    if (e.key === 'ArrowDown' || (e.key === 'n' && e.ctrlKey)) {
      e.preventDefault();
      this.selected = Math.min(this.selected + 1, matches.length - 1);
    } else if (e.key === 'ArrowUp' || (e.key === 'p' && e.ctrlKey)) {
      e.preventDefault();
      this.selected = Math.max(this.selected - 1, 0);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const m = matches[this.selected];
      if (m) this.close(m.path);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      this.close();
    }
    e.stopPropagation();
  }

  updated() {
    this.shadowRoot?.querySelector('li[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }

  render() {
    const matches = this.results;
    return html`
      <div class="backdrop" style="position:absolute;inset:0" @mousedown=${() => this.close()}></div>
      <div class="box" role="dialog" aria-label="Go to file">
        <input
          type="text"
          placeholder="Go to file by name"
          aria-label="Go to file by name"
          role="combobox"
          aria-expanded="true"
          aria-controls="files"
          .value=${this.query}
          @input=${(e: InputEvent) => {
            this.query = (e.target as HTMLInputElement).value;
            this.selected = 0;
          }}
          @keydown=${(e: KeyboardEvent) => this.onKeydown(e, matches)}
          @blur=${() => setTimeout(() => this.open && !this.shadowRoot?.activeElement && this.close(), 150)}
        />
        ${this.paths === null
          ? html`<div class="empty">Listing files…</div>`
          : matches.length === 0
          ? html`<div class="empty">No files match</div>`
          : html`<ul id="files" role="listbox">
              ${matches.map((m, i) => {
                const slash = m.path.lastIndexOf('/');
                return html`<li
                  role="option"
                  aria-selected=${i === this.selected ? 'true' : 'false'}
                  title=${m.path}
                  @mousedown=${(e: MouseEvent) => e.preventDefault()}
                  @click=${() => this.close(m.path)}
                  @mousemove=${() => {
                    if (this.selected !== i) this.selected = i;
                  }}
                >
                  <span class="name">${highlight(m.path, m.positions, slash + 1, m.path.length)}</span>
                  <span class="dir">${highlight(m.path, m.positions, 0, slash + 1)}</span>
                </li>`;
              })}
            </ul>`}
      </div>
    `;
  }
}

customElements.define('editor-quick-open', EditorQuickOpen);
