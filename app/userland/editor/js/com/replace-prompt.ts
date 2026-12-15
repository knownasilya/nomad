// The prompt when a drop or a move would write over files already in the drive: Replace,
// Keep both or Skip, or close it to cancel the whole drop. What it says is `clashPrompt` in
// ../file-drop.ts. The editor is dark in both color schemes, so this follows Monaco's dark
// dialogs, like Quick Open.

import { LitElement, html, css } from 'lit';
import type { ClashChoice, ClashPrompt } from '../file-drop';

export class EditorReplacePrompt extends LitElement {
  static properties = {
    prompt: { state: true },
  };

  static styles = css`
    :host {
      position: fixed;
      inset: 0;
      z-index: 60;
      display: flex;
      align-items: flex-start;
      justify-content: center;
      background: rgba(0, 0, 0, 0.35);
      font:
        13px system-ui,
        sans-serif;
    }
    .box {
      position: relative;
      margin-top: 72px;
      width: min(440px, calc(100vw - 40px));
      box-sizing: border-box;
      padding: 18px 20px 16px;
      background: #252526;
      color: #ddd;
      border: 1px solid #454545;
      border-radius: 6px;
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.5);
    }
    h2 {
      margin: 0 28px 8px 0;
      font-size: 15px;
      font-weight: 600;
      color: #fff;
      overflow-wrap: anywhere;
    }
    p {
      margin: 0;
      line-height: 1.45;
      color: #ccc;
      overflow-wrap: anywhere;
    }
    ul {
      margin: 10px 0 0;
      padding: 6px 10px;
      list-style: none;
      background: #1e1e1e;
      border: 1px solid #3c3c3c;
      border-radius: 4px;
      max-height: 140px;
      overflow-y: auto;
    }
    li {
      padding: 2px 0;
      font:
        12px ui-monospace,
        SFMono-Regular,
        Menlo,
        monospace;
      color: #ddd;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    li.more {
      font-family: inherit;
      color: #999;
    }
    .close {
      position: absolute;
      top: 10px;
      right: 10px;
      width: 26px;
      height: 26px;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 0;
      background: none;
      border: 0;
      border-radius: 4px;
      color: #aaa;
      cursor: pointer;
    }
    .close:hover {
      background: #3c3c3c;
      color: #fff;
    }
    .buttons {
      display: flex;
      justify-content: flex-end;
      gap: 8px;
      margin-top: 18px;
    }
    button.btn {
      padding: 5px 12px;
      font: inherit;
      color: #eee;
      background: #3a3d41;
      border: 1px solid #3a3d41;
      border-radius: 3px;
      cursor: pointer;
    }
    button.btn:hover {
      background: #45494e;
    }
    button.btn.primary {
      background: #0e639c;
      border-color: #0e639c;
      color: #fff;
    }
    button.btn.primary:hover {
      background: #1177bb;
    }
    button:focus-visible {
      outline: 1px solid #2aaaff;
      outline-offset: 1px;
    }
  `;

  declare prompt: ClashPrompt | null;
  private resolve: (choice: ClashChoice) => void = () => {};

  constructor() {
    super();
    this.prompt = null;
  }

  ask(prompt: ClashPrompt): Promise<ClashChoice> {
    this.prompt = prompt;
    return new Promise((resolve) => {
      this.resolve = resolve;
      this.updateComplete.then(() => {
        const first = this.shadowRoot?.querySelector(
          'button.primary, button.keep',
        ) as HTMLElement | null;
        first?.focus();
      });
    });
  }

  private answer(choice: ClashChoice) {
    this.resolve(choice);
    this.resolve = () => {};
    this.remove();
  }

  private onKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      this.answer('cancel');
    }
    // keep keys away from Monaco and the files panel underneath
    e.stopPropagation();
  }

  render() {
    const p = this.prompt;
    if (!p) return html``;
    return html`
      <link rel="stylesheet" href="nomad://assets/font-awesome.css" />
      <div
        class="box"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="title"
        aria-describedby="body"
        @keydown=${this.onKeydown}
      >
        <button
          class="close"
          title="Cancel the drop"
          aria-label="Cancel the drop"
          @click=${() => this.answer('cancel')}
        >
          <span class="fas fa-fw fa-times"></span>
        </button>
        <h2 id="title">${p.title}</h2>
        <p id="body">${p.body}</p>
        ${p.names.length
          ? html`<ul>
              ${p.names.map((n) => html`<li title=${n}>${n}</li>`)}
              ${p.more ? html`<li class="more">and ${p.more} more</li>` : ''}
            </ul>`
          : ''}
        <div class="buttons">
          <button class="btn" @click=${() => this.answer('skip')}>
            ${p.skip}
          </button>
          <button class="btn keep" @click=${() => this.answer('keep')}>
            Keep both
          </button>
          ${p.replace
            ? html`<button
                class="btn primary"
                @click=${() => this.answer('replace')}
              >
                ${p.replace}
              </button>`
            : ''}
        </div>
      </div>
    `;
  }
}

customElements.define('editor-replace-prompt', EditorReplacePrompt);

/** Ask what to do with files already there. Closing the prompt (Esc, ×) cancels. */
export function askClash(prompt: ClashPrompt): Promise<ClashChoice> {
  document.querySelector('editor-replace-prompt')?.remove();
  const el = document.createElement(
    'editor-replace-prompt',
  ) as EditorReplacePrompt;
  document.body.append(el);
  return el.ask(prompt);
}
