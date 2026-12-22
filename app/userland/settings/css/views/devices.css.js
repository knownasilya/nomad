import { css } from 'lit';
import colorsCSS from '../../../app-stdlib/css/colors.css.js';
import buttonsCSS from '../../../app-stdlib/css/buttons2.css.js';
import tooltipCSS from '../../../app-stdlib/css/tooltip.css.js';
import spinnerCSS from '../../../app-stdlib/css/com/spinner.css.js';

const cssStr = css`
  ${colorsCSS}
  ${buttonsCSS}
  ${tooltipCSS}
  ${spinnerCSS}

  :host {
    display: block;
    max-width: 600px;
  }

  a {
    color: var(--blue);
    text-decoration: none;
  }
  a:hover {
    text-decoration: underline;
  }

  h2 {
    font-size: 16px;
    margin: 0 0 12px;
  }

  .section {
    margin-bottom: 32px;
  }

  .hint {
    color: var(--text-color--light);
    font-size: 13px;
    line-height: 1.5;
    margin: 8px 0 0;
  }

  .hint a {
    color: var(--blue);
  }

  label.check {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 13px;
  }

  .message {
    display: flex;
    gap: 8px;
    align-items: flex-start;
    margin: 1em 0;
    padding: 10px 12px;
    border-radius: 4px;
    font-size: 13px;
    line-height: 1.5;
  }
  .message.warning {
    background: #fff8e1;
    color: #5f4e06;
  }
  .message.error {
    background: #fdecea;
    color: #8d2b20;
  }
  @media (prefers-color-scheme: dark) {
    .message.warning {
      background: #3a3215;
      color: #f0dc9a;
    }
  }

  /* device + request rows */
  .list {
    border: 1px solid var(--border-color--light);
    border-radius: 4px;
  }
  .row {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 12px 14px;
  }
  .row + .row {
    border-top: 1px solid var(--border-color--light);
  }
  .row .icon {
    font-size: 18px;
    color: var(--text-color--light);
    width: 22px;
    text-align: center;
  }
  .row .body {
    flex: 1;
    min-width: 0;
  }
  .row .name {
    font-weight: 500;
  }
  .row .meta {
    color: var(--text-color--light);
    font-size: 12px;
    margin-top: 2px;
  }
  .row .tag {
    font-size: 11px;
    padding: 1px 7px;
    border-radius: 10px;
    background: var(--bg-color--light);
    color: var(--text-color--light);
  }
  .row .meta .tag + .tag {
    margin-left: 4px;
  }
  .row .tag.ok {
    background: rgba(58, 179, 110, 0.15);
    color: #2e8b57;
  }
  .row .tag.warn {
    background: rgba(232, 160, 37, 0.18);
    color: #b9770e;
  }
  .row code.key {
    font-size: 11px;
    font-weight: normal;
    color: var(--text-color--light);
  }
  .row .tag.this {
    background: var(--blue);
    color: #fff;
  }

  .empty-state {
    color: var(--text-color--light);
    font-size: 14px;
    padding: 16px;
    text-align: center;
    border: 1px dashed var(--border-color--light);
    border-radius: 4px;
  }

  .loading {
    display: flex;
    align-items: center;
    gap: 10px;
    color: var(--text-color--light);
    padding: 12px 0;
  }

  /* always-on Peers */
  .peer-spaces {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 14px;
    margin-top: 6px;
  }
  .list + .actions {
    margin-top: 12px;
  }
  .peer-spaces label.check {
    font-size: 12px;
  }

  /* invite */
  .invite-code {
    display: flex;
    gap: 8px;
    align-items: center;
    margin: 12px 0;
  }
  .invite-code code {
    flex: 1;
    font-family: var(--code-font, monospace);
    font-size: 13px;
    word-break: break-all;
    background: var(--bg-color--light);
    border: 1px solid var(--border-color--light);
    border-radius: 4px;
    padding: 10px 12px;
  }
  .qr {
    margin: 12px 0;
    padding: 12px;
    border: 1px solid var(--border-color--light);
    border-radius: 4px;
    text-align: center;
  }
  .qr canvas,
  .qr img {
    width: 180px;
    height: 180px;
  }

  .actions {
    display: flex;
    gap: 8px;
  }

  .join-form {
    display: flex;
    gap: 8px;
    margin: 12px 0;
  }
  .join-form input {
    flex: 1;
    padding: 8px 10px;
    border: 1px solid var(--border-color);
    border-radius: 4px;
    font-size: 13px;
  }

  .rename-input {
    flex: 1;
    padding: 6px 10px;
    border: 1px solid var(--border-color);
    border-radius: 4px;
    font-size: 14px;
  }

  /* moving to a new computer (ADR-0061) */
  .message.success {
    background: rgba(58, 179, 110, 0.12);
    color: #22693f;
  }
  .message.info {
    background: rgba(82, 137, 247, 0.12);
    color: #24478f;
  }
  @media (prefers-color-scheme: dark) {
    .message.error {
      background: #3d1f1b;
      color: #f2b8b0;
    }
    .message.success {
      background: rgba(58, 179, 110, 0.16);
      color: #9fdcb7;
    }
    .message.info {
      background: rgba(82, 137, 247, 0.18);
      color: #b9cdfb;
    }
  }
  .move-card {
    border: 1px solid var(--border-color--light);
    border-radius: 6px;
    padding: 14px 16px 16px;
    background: var(--bg-color--default, transparent);
  }
  .move-head {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .move-head > .fas {
    color: var(--blue);
    font-size: 16px;
  }
  .move-card.retired .move-head > .fas {
    color: #2e8b57;
  }
  .move-head h2 {
    flex: 1;
    margin: 0;
  }
  .move-card .hint .tag,
  .move-card .meta .tag {
    font-size: 11px;
    padding: 1px 7px;
    border-radius: 10px;
    margin-left: 4px;
    background: var(--bg-color--light);
    color: var(--text-color--light);
    white-space: nowrap;
  }
  .move-card .tag.ok {
    background: rgba(58, 179, 110, 0.15);
    color: #2e8b57;
  }
  .move-card .tag.warn {
    background: rgba(232, 160, 37, 0.18);
    color: #b9770e;
  }
  .progress {
    height: 6px;
    margin: 14px 0 4px;
    border-radius: 3px;
    background: var(--bg-color--light);
    overflow: hidden;
  }
  .progress .bar {
    height: 100%;
    background: var(--blue);
    border-radius: 3px;
    transition: width 0.4s ease;
  }
  ol.steps {
    list-style: none;
    margin: 12px 0 0;
    padding: 0;
  }
  .step {
    display: flex;
    gap: 10px;
    padding: 8px 0;
    font-size: 13px;
  }
  .step + .step {
    border-top: 1px solid var(--border-color--light);
  }
  .step > .fas {
    margin-top: 2px;
    color: var(--text-color--light);
    opacity: 0.6;
  }
  .step.done > .fas {
    color: #2e8b57;
    opacity: 1;
  }
  .step.working > .fas,
  .step.todo > .fas {
    color: var(--blue);
    opacity: 1;
  }
  .step .body {
    flex: 1;
    min-width: 0;
  }
  .step .name {
    font-weight: 500;
  }
  .step .meta {
    color: var(--text-color--light);
    font-size: 12px;
    margin-top: 2px;
    line-height: 1.5;
  }
  .step .actions {
    margin-top: 8px;
  }
  button.small {
    font-size: 12px;
    padding: 3px 8px;
  }
  button.link {
    background: transparent;
    border-color: transparent;
    box-shadow: none;
    color: var(--blue);
    padding-left: 0;
    padding-right: 0;
  }
  button.link:hover {
    background: transparent;
    text-decoration: underline;
  }
  .step button.link {
    margin-top: 4px;
  }
  button.danger {
    background: #d9534f;
    border-color: #c9302c;
    color: #fff;
  }
  button.danger:hover {
    background: #c9302c;
  }
  details.move-drives {
    margin-top: 12px;
    font-size: 13px;
  }
  details.move-drives summary {
    cursor: pointer;
    color: var(--text-color--light);
    margin-bottom: 8px;
  }
  ul.waiting {
    margin: 14px 0 10px;
    padding-left: 18px;
    color: var(--text-color--light);
    font-size: 12px;
    line-height: 1.6;
  }
  .move-card > .actions {
    margin-top: 14px;
  }
  .move-card .confirm {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    margin-top: 14px;
    padding: 10px 12px;
    border-radius: 4px;
    background: var(--bg-color--light);
    font-size: 13px;
    line-height: 1.5;
  }
  .move-card .confirm > span {
    flex: 1 1 100%;
  }
  .actions.restart {
    margin: 10px 0 14px;
  }
  .move-candidates .actions {
    flex-shrink: 0;
  }
`;
export default cssStr;
