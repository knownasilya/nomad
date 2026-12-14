import { css } from 'lit';
import buttonsCSS from '../../app-stdlib/css/buttons2.css.js';
import inputsCSS from '../../app-stdlib/css/inputs.css.js';
import tooltipCSS from '../../app-stdlib/css/tooltip.css.js';
import spinnerCSS from '../../app-stdlib/css/com/spinner.css.js';
import toastCSS from '../../app-stdlib/css/com/toast.css.js';
import formCSS from './form.css.js';

const cssStr = css`
  ${buttonsCSS}
  ${inputsCSS}
${tooltipCSS}
${formCSS}
${spinnerCSS}
${toastCSS}

:host {
    display: flex;
    flex-direction: column;
    background: var(--bg-color--main);
    color: var(--text-color--default);
    border: 1px solid var(--border-color--main);
    border-radius: 0;
    box-shadow: 0 2px 3px var(--box-shadow-color--main);
    margin: 0 10px 10px;
    max-height: 355px;
    overflow-x: hidden;
    overflow-y: auto;
  }

  h1,
  h2,
  h3,
  h4 {
    margin: 0;
    font-weight: 500;
  }

  p {
    margin: 5px 0;
  }

  h1 {
    font-size: 19px;
  }

  button {
    font-size: 11px;
  }

  .warning {
    color: #cc1010;
  }

  .notice {
    padding: 8px 14px 12px;
    background: #fafafd;
  }

  .notice > :last-child {
    margin-bottom: 0;
  }

  .label {
    margin-left: 5px;
    font-variant-numeric: tabular-nums;
    font-weight: 500;
    background: rgba(0, 0, 0, 0.08);
    padding: 2px 4px;
    border-radius: 3px;
    color: #444;
    font-size: 10px;
  }

  hr {
    margin: 0;
    border: 0;
    border-top: 1px solid #ddd;
  }

  .loading {
    display: flex;
    align-items: center;
    padding: 16px;
  }

  .loading .spinner {
    margin-right: 10px;
  }

  .site-info {
    padding: 10px 10px 10px 16px;
    border-bottom: 1px solid var(--border-color--default);
  }

  .site-info .details {
    word-break: break-word;
  }

  /* Title and name on the left, Copy URL and More on the right. */
  .head {
    display: flex;
    align-items: flex-start;
    gap: 8px;
  }
  .head-text {
    flex: 1;
    min-width: 0;
  }
  .head .title {
    font-size: 15px;
    font-weight: 600;
    line-height: 28px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .head .name-row {
    margin-top: 0;
  }
  .head-actions {
    flex: none;
    display: flex;
    gap: 2px;
  }

  /* Icon-only buttons (each has a title and an aria-label). */
  button.icon-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    padding: 0;
    border: 0;
    border-radius: 6px;
    background: transparent;
    box-shadow: none;
    color: var(--text-color--verifier);
    font-size: 13px;
  }
  button.icon-btn.small {
    width: 22px;
    height: 22px;
    border-radius: 4px;
    font-size: 10px;
  }
  button.icon-btn:hover {
    background: var(--bg-color--nav--selected);
    color: var(--text-color--default);
  }
  button.link-btn {
    padding: 2px 0;
    border: 0;
    background: transparent;
    box-shadow: none;
    color: var(--text-color--verifier);
    font-size: 11px;
  }
  button.link-btn:hover {
    color: var(--text-color--default);
    text-decoration: underline;
  }
  button.icon-btn:focus-visible,
  button.link-btn:focus-visible,
  .nav .tab:focus-visible {
    outline: 2px solid #5289f7;
    outline-offset: -2px;
  }
  .muted {
    color: var(--text-color--verifier);
  }

  /* The page's name (hyper://<name>/). */
  .name-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    margin-top: 8px;
    font-size: 11px;
  }
  .name-chip {
    padding: 2px 6px;
    border-radius: 4px;
    background: var(--bg-color--nav--selected);
    color: var(--text-color--default);
    font-size: 11px;
  }
  .name-hint {
    color: var(--text-color--verifier);
  }
  .name-prefix {
    color: var(--text-color--verifier);
    font-family: var(--code-font, monospace);
  }
  .name-input {
    width: 110px;
    height: 24px;
    padding: 0 6px;
    font-size: 12px;
    font-family: var(--code-font, monospace);
  }
  .name-input.ask-note {
    flex: 1;
    min-width: 140px;
    font-family: inherit;
  }
  .name-error {
    flex-basis: 100%;
    color: #cc1010;
  }

  /* The tabs: an icon over its label, sharing the row, so all of them fit (at most six). */
  .nav {
    display: flex;
    gap: 2px;
    padding: 6px;
    border-bottom: 1px solid var(--border-color--default);
  }
  .nav .tab {
    flex: 1 1 auto;
    min-width: 0;
    max-width: 88px;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 3px;
    padding: 6px 4px 5px;
    border: 0;
    border-radius: 6px;
    background: transparent;
    box-shadow: none;
    color: var(--text-color--verifier);
    font-size: 11px;
    line-height: 1;
  }
  .nav .tab .tab-icon {
    font-size: 13px;
  }
  .nav .tab .tab-label {
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .nav .tab:hover {
    background: var(--bg-color--nav--selected);
    color: var(--text-color--default);
  }
  .nav .tab.active {
    background: var(--bg-color--nav--selected);
    color: var(--text-color--default);
    font-weight: 500;
  }

  /* The site's Session (ADR-0031) */
  .session {
    padding: 10px 14px 12px;
    border-bottom: 1px solid var(--border-color--default);
  }
  .session-who {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .session-avatar {
    flex: 0 0 32px;
    width: 32px;
    height: 32px;
    border-radius: 50%;
    object-fit: cover;
  }
  .session-avatar.initial {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: #5c5cff;
    color: #fff;
    font-weight: 600;
  }
  .session-name {
    font-size: 13px;
    font-weight: 600;
  }
  .session-sub {
    font-size: 11px;
    color: var(--text-color--light);
  }
  .session-can {
    margin: 10px 0 6px;
    font-size: 10px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--text-color--light);
  }
  .session > .session-can:first-child {
    margin-top: 0;
  }
  .session-perms {
    list-style: none;
    margin: 4px 0 10px;
    padding: 0;
    font-size: 11px;
    line-height: 1.45;
    color: var(--text-color--default);
  }
  .session-perms li {
    display: flex;
    gap: 6px;
    margin-bottom: 4px;
  }
  .session-perms .fas {
    margin-top: 2px;
    color: var(--text-color--light);
  }
  .session-actions {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .session-actions a {
    font-size: 11px;
    color: var(--text-color--link);
    cursor: pointer;
  }

  /* The AI chats that made this drive (app-stdlib/js/ai-origin.js). */
  .ai-origin-row {
    margin-top: 10px;
    /* site-info's own link color is gray in dark mode; these must read as links next to plain lines. */
    --text-color--link: #2864dc;
  }
  @media (prefers-color-scheme: dark) {
    .ai-origin-row {
      --text-color--link: #8fb0ff;
    }
  }
`;
export default cssStr;
