import { css } from 'nomad://app-stdlib/vendor/lit-element/lit-element.js';
import spinnerCSS from 'nomad://app-stdlib/css/com/spinner.css.js';

// My Library → Downloads (views/downloads.js): days of bordered lists, like the Mods and Passwords
// views, in the shared tokens (app-stdlib/css/colors.css) and the Library's --lib-* tokens, so it
// follows light and dark mode with the other views.
const cssStr = css`
  ${spinnerCSS}

  :host {
    display: block;
    padding: 6px 4px 40px;
    --dl-accent: var(--lib-nav-active-text, #4f46e5);
    --dl-accent-soft: var(--lib-nav-active-bg, #eef2ff);
    --dl-assets: #7c3aed;
    --dl-assets-soft: #f3e8ff;
    --dl-local: #0f766e;
    --dl-local-soft: #ccfbf1;
    --dl-err: #dc2626;
  }

  @media (prefers-color-scheme: dark) {
    :host {
      --dl-assets: #c4b5fd;
      --dl-assets-soft: rgba(139, 92, 246, 0.2);
      --dl-local: #5eead4;
      --dl-local-soft: rgba(45, 212, 191, 0.16);
      --dl-err: #f87171;
    }
  }

  button {
    font: inherit;
    cursor: pointer;
  }

  .toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin: 0 4px 12px;
    font-size: 13px;
    color: var(--text-color--light);
  }

  .toolbar[hidden] {
    display: none;
  }

  .toolbar .clear {
    height: 30px;
    padding: 0 12px;
    border: 1px solid var(--border-color--light);
    border-radius: 6px;
    background: var(--bg-color--default);
    color: var(--text-color--default);
    font-size: 12px;
    font-weight: 500;
  }

  .toolbar .clear:hover:not([disabled]) {
    background: var(--lib-row-hover-bg, var(--bg-color--semi-light));
  }

  .toolbar .clear[disabled] {
    opacity: 0.5;
    cursor: default;
  }

  .day {
    margin-bottom: 18px;
  }

  .day h3 {
    margin: 0 6px 6px;
    font-size: 12px;
    font-weight: 600;
    color: var(--text-color--light);
  }

  .list {
    border: 1px solid var(--border-color--very-light);
    border-radius: 10px;
    background: var(--bg-color--default);
    overflow: hidden;
  }

  .download {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 10px 12px;
    color: var(--text-color--default);
    transition: background 0.08s;
  }

  .download + .download {
    border-top: 1px solid var(--border-color--very-light);
  }

  .download:hover {
    background: var(--lib-row-hover-bg);
  }

  .file-icon {
    flex: 0 0 34px;
    width: 34px;
    height: 34px;
    border-radius: 8px;
    display: flex;
    align-items: center;
    justify-content: center;
    background: var(--dl-accent-soft);
    color: var(--dl-accent);
    font-size: 15px;
  }

  .download.failed .file-icon {
    background: var(--lib-search-bg, var(--bg-color--semi-light));
    color: var(--text-color--light);
  }

  .body {
    flex: 1;
    min-width: 0;
  }

  .name {
    display: block;
    max-width: 100%;
    padding: 0;
    border: 0;
    background: none;
    text-align: left;
    font-size: 13px;
    font-weight: 500;
    color: var(--text-color--default);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  button.name:hover {
    text-decoration: underline;
  }

  .download.failed .name {
    color: var(--text-color--light);
  }

  .meta {
    margin-top: 2px;
    font-size: 12px;
    color: var(--text-color--light);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    font-variant-numeric: tabular-nums;
  }

  .error {
    margin-top: 2px;
    font-size: 12px;
    color: var(--dl-err);
  }

  .bar {
    height: 4px;
    margin-top: 6px;
    max-width: 320px;
    border-radius: 2px;
    overflow: hidden;
    background: var(--border-color--very-light);
  }

  .bar span {
    display: block;
    height: 100%;
    border-radius: 2px;
    background: var(--dl-accent);
    transition: width 0.3s;
  }

  .bar.indeterminate span {
    animation: bar-slide 1.2s ease-in-out infinite;
  }

  @keyframes bar-slide {
    from {
      transform: translateX(-100%);
    }
    to {
      transform: translateX(340%);
    }
  }

  /* where it went: a chip per place, each with its own icon and color */
  .where {
    flex: 0 1 auto;
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 6px;
    min-width: 0;
    max-width: 45%;
  }

  .chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    max-width: 100%;
    height: 24px;
    padding: 0 9px;
    border: 0;
    border-radius: 12px;
    font-size: 12px;
    font-weight: 500;
    white-space: nowrap;
  }

  .chip .label {
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .chip .fas {
    font-size: 11px;
  }

  .chip.folder {
    background: var(--dl-local-soft);
    color: var(--dl-local);
    font-family: var(--code-font, ui-monospace, monospace);
    font-size: 11px;
  }

  .chip.assets {
    background: var(--dl-assets-soft);
    color: var(--dl-assets);
  }

  button.chip:hover {
    filter: brightness(0.95);
  }

  @media (prefers-color-scheme: dark) {
    button.chip:hover {
      filter: brightness(1.15);
    }
  }

  .chip.pending {
    opacity: 0.8;
  }

  .controls {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    gap: 2px;
    min-width: 60px;
    justify-content: flex-end;
  }

  /* a finished row's actions show on hover or keyboard focus; a running row's always */
  .download:not(.running) .controls button.icon {
    opacity: 0;
  }

  .download:hover .controls button.icon,
  .download:focus-within .controls button.icon {
    opacity: 1;
  }

  button.icon {
    width: 28px;
    height: 28px;
    padding: 0;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--text-color--light);
    font-size: 13px;
  }

  button.icon:hover {
    background: var(--lib-search-bg, var(--bg-color--semi-light));
    color: var(--text-color--default);
  }

  button.icon.danger:hover {
    color: var(--dl-err);
  }

  .notice {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    padding: 80px 20px;
    color: var(--text-color--light);
    font-size: 14px;
    text-align: center;
  }

  .notice .fas {
    font-size: 22px;
    margin-bottom: 6px;
    opacity: 0.6;
  }

  .notice small {
    font-size: 12px;
  }

  .loading {
    display: flex;
    justify-content: center;
    padding: 40px;
  }
`;
export default cssStr;
