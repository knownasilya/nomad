import { css } from 'nomad://app-stdlib/vendor/lit-element/lit-element.js';

// Import reuses the Mods view's cards, switch, buttons and hints (mods.css.js, applied first); this
// adds the source card's badge, each Space's color dot and destination, and the options.
const cssStr = css`
  :host {
    --import-dot: var(--border-color--light);
    --import-good-bg: #dcfce7;
    --import-good: #15803d;
    --import-bad-bg: #fee2e2;
    --import-warn-bg: #fef3c7;
    --import-warn: #92400e;
  }

  @media (prefers-color-scheme: dark) {
    :host {
      --import-good-bg: #14532d;
      --import-good: #86efac;
      --import-bad-bg: #450a0a;
      --import-warn-bg: #422006;
      --import-warn: #fcd34d;
    }
  }

  .badge {
    display: inline-flex;
    flex: 0 0 30px;
    align-items: center;
    justify-content: center;
    width: 30px;
    height: 30px;
    border-radius: 8px;
    background: var(--mods-accent-soft);
    color: var(--mods-accent);
  }

  .badge.good {
    background: var(--import-good-bg);
    color: var(--import-good);
  }

  .badge.bad {
    background: var(--import-bad-bg);
    color: var(--mods-err);
  }

  .meta {
    cursor: default;
  }

  .summary code {
    font-family: var(--code-font);
    color: var(--text-color--light);
  }

  .summary.path {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-family: var(--code-font);
  }

  .card.source {
    margin-bottom: 16px;
  }

  .card.source .error {
    margin-top: 6px;
  }

  label.card.space {
    display: block;
    cursor: pointer;
  }

  label.card.space .meta {
    cursor: pointer;
  }

  label.card.space.off .meta,
  label.card.space.off .into,
  label.card.space.off .dot {
    opacity: 0.5;
  }

  .dot {
    flex: 0 0 12px;
    width: 12px;
    height: 12px;
    border-radius: 50%;
  }

  .into {
    flex-shrink: 0;
    font-size: 12px;
    color: var(--text-color--light);
  }

  .into {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .into select,
  .all-into {
    max-width: 220px;
    padding: 3px 6px;
    border: 1px solid var(--border-color--light);
    border-radius: 6px;
    background: var(--bg-color--default);
    color: var(--text-color--default);
    font: inherit;
    font-size: 12px;
    cursor: pointer;
  }

  .into select:focus-visible,
  .all-into:focus-visible {
    outline: 2px solid var(--mods-accent);
    outline-offset: 1px;
  }

  .into select {
    width: 200px;
  }

  .group-head .all-into {
    margin-left: auto;
  }

  .dot.small {
    flex-basis: 8px;
    width: 8px;
    height: 8px;
  }

  .into strong {
    color: var(--text-color--default);
    font-weight: 600;
  }

  .options {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin: 14px 6px;
    font-size: 13px;
    color: var(--text-color--default);
  }

  .check {
    display: flex;
    align-items: center;
    gap: 8px;
    cursor: pointer;
  }

  .check input {
    margin: 0;
  }

  .buttons {
    margin: 0 6px 16px;
  }

  button:disabled {
    opacity: 0.6;
    cursor: default;
  }

  .hint {
    margin: 0 6px 16px;
  }

  .group-head {
    margin-top: 4px;
  }

  .group-head.passwords-head {
    margin-top: 20px;
  }

  .actions {
    gap: 6px;
  }

  /* Passwords: what macOS will ask, what an import did, the CSV warning. */
  .note {
    margin: 10px 0 0 40px;
    font-size: 12px;
    color: var(--text-color--light);
  }

  .note.warn {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px 10px;
    border-radius: 6px;
    background: var(--import-warn-bg);
    color: var(--import-warn);
  }

  .note.warn button {
    margin-left: auto;
  }

  button.small {
    flex-shrink: 0;
    height: 26px;
    padding: 0 10px;
    font-size: 12px;
  }

  .result {
    display: flex;
    align-items: center;
    gap: 10px;
    margin: 10px 0 0 40px;
    font-size: 13px;
    color: var(--text-color--default);
  }

  .result .badge {
    flex-basis: 22px;
    width: 22px;
    height: 22px;
    border-radius: 6px;
    font-size: 11px;
  }

  .card.source + .card.source {
    margin-top: -6px;
  }

  .hint a {
    color: var(--mods-accent);
  }
`;
export default cssStr;
