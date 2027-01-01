import { LitElement, html, css } from 'lit';
import { unsafeHTML } from 'lit/directives/unsafe-html.js';
import * as bg from './bg-process-rpc';
import { fromEventStream } from '../../bg/web-apis/fg/event-target';
import { Dictation } from './dictation';
import { streamToAsyncIterator } from '../../bg/web-apis/fg/ai-stream';
import { splitGenUi } from '../../lib/genui/segments.mjs';
import { mergeUserTurns } from '../../bg/ai/steering.mjs';
import { parseItemLink } from '../../../shared/item-links.mjs';
import { mdToHtml } from '../../lib/ai-markdown';
import {
  MAX_IMAGES,
  afterTurn,
  fitImages,
  isImageFile,
  readImageFiles,
  roomFor,
  skippedText,
  waitsForTurn,
} from '../../lib/ai-images';
import {
  applyToolEvent,
  finishSteps,
  savedSteps,
  stepsLabel,
  thinkClock,
  thoughtLabel,
} from '../../../shared/ai-steps.mjs';
import './genui/index.js';
import { addJobPost, historyContent, jobPostOf } from '../../../shared/ai-chats.mjs';
import { MAX_SUGGESTIONS, cleanSuggestion, jobCardLine, secretFormUrl } from '../../lib/ai-suggestions';

// Live data for a drawing's Queries: read in bg, shown here, never sent to the model.
const liveQuery = (source, args) => bg.aiShell.liveQuery(source, args);

// Puts text on the clipboard. Falls back to a selected textarea + execCommand('copy') if the
// async Clipboard API is refused (as app-stdlib/js/clipboard.js does).
async function writeClipboard(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
}

// "3:41 PM" today, "Yesterday", "Monday" this week, then "Oct 12" (or "Oct 12, 2025").
function formatTime(ts) {
  const d = new Date(ts);
  const now = new Date();
  const startOfDay = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((startOfDay(now) - startOfDay(d)) / 864e5);
  if (days <= 0) return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  if (days === 1) return 'Yesterday';
  if (days < 7) return d.toLocaleDateString(undefined, { weekday: 'long' });
  return d.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  });
}

// A tab's address, short: the host of a web page, the app of a nomad:// page, a drive's key cut
// to its first characters.
function tabPlace(url) {
  try {
    const u = new URL(url);
    if (u.protocol === 'nomad:') return `nomad://${u.hostname}`;
    if (u.protocol === 'hyper:') {
      const h = u.hostname;
      return `hyper://${/^[0-9a-f]{64}$/i.test(h) ? `${h.slice(0, 6)}…` : h}${u.pathname === '/' ? '' : u.pathname}`;
    }
    return u.hostname.replace(/^www\./, '') || url;
  } catch {
    return url;
  }
}

const MIN_WIDTH = 280;
const MAX_WIDTH = 640;

class ShellWindowAiSidebar extends LitElement {
  static get properties() {
    return {
      activeTab: { type: Object },
      width: { type: Number },
      // Room to leave on the header's right for the in-app window controls (Windows), in px.
      headerInset: { type: Number },
      messages: { type: Array },
      draft: { type: String },
      streaming: { type: Boolean },
      sessionId: { type: String },
      _sessionJob: { state: true },
      _followingJob: { state: true },
      _showJump: { state: true },
      _model: { state: true },
      _think: { state: true },
      _effort: { state: true },
      _auto: { state: true },
      _reasoningModel: { state: true },
      _visionModel: { state: true },
      _models: { state: true },
      _tools: { state: true },
      _toolsOpen: { state: true },
      _sessions: { state: true },
      _sessionsOpen: { state: true },
      _copied: { state: true },
      _queued: { state: true },
      _pins: { state: true },
      _attachments: { state: true },
      _attaching: { state: true },
      _attachNote: { state: true },
      _dropping: { state: true },
      _imagesModel: { state: true },
      _secretKnown: { state: true },
    };
  }

  static styles = css`
    /* Colors come from the shell's tokens (assets/css/design-tokens.css). The few the shell has no
       token for are --ai-* variables here, with their dark values below. */
    :host {
      --ai-text: var(--text-color--input);
      --ai-text-muted: #6e6e78;
      --ai-accent: #2864dc;
      --ai-accent--hover: #1f55c0;
      --ai-surface: var(--bg-color--foreground);
      --ai-border: #e2e2e8;
      --ai-hover: rgba(0, 0, 0, 0.05);
      --ai-code-bg: rgba(0, 0, 0, 0.045);
      --ai-inline-code-bg: rgba(0, 0, 0, 0.065);
      --ai-table-head: rgba(0, 0, 0, 0.04);
      --ai-table-stripe: rgba(0, 0, 0, 0.018);
      --ai-mark: #fff1a8;
      --ai-success: #2f9a4c;
      --ai-warning: #9a6700;
      --ai-error-bg: #fdeeee;
      --ai-error-border: #f1c6c6;
      --ai-error-text: #a12121;

      display: flex;
      flex-direction: column;
      position: fixed;
      top: 0;
      right: 0;
      bottom: 0;
      z-index: 10;
      box-sizing: border-box;
      background: var(--bg-color--background);
      border-left: 1px solid var(--border-color--navbar);
      color: var(--ai-text);
      font-family:
        system-ui,
        -apple-system,
        sans-serif;
      font-size: 13px;
    }
    @media (prefers-color-scheme: dark) {
      :host {
        --ai-text-muted: #9d9da6;
        --ai-accent: #3f7bf0;
        --ai-accent--hover: #5a8ff5;
        --ai-border: #3a3a3a;
        --ai-hover: rgba(255, 255, 255, 0.07);
        --ai-code-bg: rgba(255, 255, 255, 0.05);
        --ai-inline-code-bg: rgba(255, 255, 255, 0.1);
        --ai-table-head: rgba(255, 255, 255, 0.06);
        --ai-table-stripe: rgba(255, 255, 255, 0.025);
        --ai-mark: rgba(224, 169, 74, 0.35);
        --ai-success: #67bf6b;
        --ai-warning: #e0a94a;
        --ai-error-bg: #352121;
        --ai-error-border: #5e2a2a;
        --ai-error-text: #ffb4b4;
      }
    }

    button {
      font: inherit;
      color: inherit;
    }

    .resize-handle {
      position: absolute;
      left: -2px;
      top: 0;
      bottom: 0;
      width: 5px;
      cursor: ew-resize;
      z-index: 2;
      transition: background 0.15s;
    }
    .resize-handle:hover,
    .resize-handle:active {
      background: var(--highlight-color--tab--current, #005aff);
      opacity: 0.35;
    }

    /* Thin scrollbars in the chrome's colors, like the tab sidebar's. */
    .messages,
    .sessions,
    .tools-panel,
    .input {
      scrollbar-width: thin;
      scrollbar-color: var(--scrollbar-thumb) var(--scrollbar-track);
    }

    /* — header: the navbar's height and colors, so the two read as one bar — */

    .header {
      display: flex;
      align-items: center;
      gap: 8px;
      box-sizing: border-box;
      height: 41px;
      padding: 0 6px 0 14px;
      background: var(--bg-color--foreground);
      border-bottom: 1px solid var(--border-color--navbar);
      flex-shrink: 0;
      -webkit-app-region: drag;
    }
    .title {
      flex: 1;
      min-width: 0;
      display: flex;
      align-items: center;
      gap: 8px;
      font-weight: 600;
      font-size: 13px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .title .fas {
      color: var(--ai-accent);
      font-size: 14px;
    }
    .header-actions {
      display: flex;
      align-items: center;
      gap: 2px;
      -webkit-app-region: no-drag;
    }
    .icon-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 28px;
      height: 28px;
      padding: 0;
      border: 0;
      border-radius: 6px;
      background: transparent;
      color: var(--text-color--navbar-btn);
      font-size: 13px;
      cursor: pointer;
      opacity: 0.75;
      transition:
        background 0.12s,
        opacity 0.12s;
    }
    .icon-btn:hover:not(:disabled) {
      opacity: 1;
      background: var(--ai-hover);
    }
    .icon-btn.pressed {
      opacity: 1;
      color: var(--ai-accent);
      background: var(--ai-hover);
    }
    .icon-btn:disabled {
      opacity: 0.3;
      cursor: default;
    }
    button:focus-visible,
    .select:focus-visible,
    .chip:has(input:focus-visible) {
      outline: 2px solid var(--ai-accent);
      outline-offset: 1px;
    }

    /* — chat history — */

    .sessions {
      flex: 1;
      overflow-y: auto;
      padding: 8px;
    }
    .sessions-heading {
      padding: 6px 8px 6px;
      font-size: 11px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--ai-text-muted);
    }
    .sessions-manage {
      padding: 2px 6px 8px;
    }

    .link-btn {
      background: none;
      border: 0;
      padding: 4px 6px;
      font: inherit;
      font-size: 12px;
      color: var(--text-color--link, #4040e7);
      cursor: pointer;
      border-radius: 4px;
    }

    .link-btn:hover {
      text-decoration: underline;
    }

    .link-btn .fas {
      font-size: 10px;
      margin-left: 2px;
    }

    .session-row {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 8px 6px 8px 10px;
      border-radius: 6px;
      cursor: pointer;
    }
    .session-row:hover {
      background: var(--ai-hover);
    }
    .session-row.current {
      background: var(--bg-color--tab--current);
      box-shadow: inset 2px 0 0 var(--highlight-color--tab--current, #005aff);
    }
    .session-row > .fas {
      color: var(--ai-text-muted);
      font-size: 12px;
    }
    .session-row .info {
      flex: 1;
      min-width: 0;
    }
    .session-row .session-title {
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .session-row .session-time {
      margin-top: 1px;
      font-size: 11px;
      color: var(--ai-text-muted);
    }
    .session-row .job-tag {
      margin-right: 4px;
      padding: 0 5px;
      border-radius: 4px;
      background: var(--ai-hover);
      font-weight: 600;
    }
    .session-row .icon-btn {
      opacity: 0;
      width: 26px;
      height: 26px;
      font-size: 12px;
    }
    .session-row:hover .icon-btn {
      opacity: 0.6;
    }
    .session-row .icon-btn:hover {
      opacity: 1;
    }

    /* — empty states — */

    .empty {
      flex: 1;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 6px;
      padding: 24px 28px;
      text-align: center;
      color: var(--ai-text-muted);
      font-size: 12px;
      line-height: 1.5;
    }
    .empty-icon {
      display: flex;
      align-items: center;
      justify-content: center;
      width: 44px;
      height: 44px;
      margin-bottom: 6px;
      border-radius: 50%;
      background: var(--ai-surface);
      border: 1px solid var(--ai-border);
      color: var(--ai-accent);
      font-size: 18px;
    }
    .empty-title {
      color: var(--ai-text);
      font-size: 14px;
      font-weight: 600;
    }
    .empty-text {
      max-width: 260px;
    }
    .suggestions {
      display: flex;
      flex-direction: column;
      align-items: stretch;
      gap: 6px;
      width: 100%;
      max-width: 260px;
      margin-top: 14px;
    }
    .suggestion {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 8px 12px;
      border: 1px solid var(--ai-border);
      border-radius: 8px;
      background: var(--ai-surface);
      color: var(--ai-text);
      font-size: 12px;
      text-align: left;
      cursor: pointer;
      transition: border-color 0.12s;
    }
    .suggestion:hover {
      border-color: var(--ai-accent);
    }
    .suggestion .fas {
      color: var(--ai-text-muted);
      width: 14px;
      text-align: center;
    }

    /* — a Job's run (bg/ai/job-chat.js) — */

    .in-view {
      display: flex;
      align-items: baseline;
      gap: 6px;
      min-width: 0;
      padding: 6px 14px;
      border-bottom: 1px solid var(--ai-border);
      color: var(--ai-text-muted);
      font-size: 12px;
      white-space: nowrap;
    }
    .in-view .fa-eye {
      flex: none;
      font-size: 11px;
    }
    .in-view-title {
      overflow: hidden;
      text-overflow: ellipsis;
      color: var(--ai-text);
    }
    .in-view-place {
      flex: 1;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .job-banner {
      display: flex;
      align-items: center;
      gap: 10px;
      margin: 10px 14px 0;
      padding: 8px 10px;
      border: 1px solid var(--ai-border);
      border-radius: 8px;
      background: var(--ai-surface);
    }
    .job-banner > .fas {
      color: var(--ai-text-muted);
    }
    .job-banner .info {
      flex: 1;
      min-width: 0;
    }
    .job-banner .job-title {
      font-weight: 600;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .job-banner .job-sub {
      font-size: 11px;
      color: var(--ai-text-muted);
    }
    .job-banner .link-btn {
      flex-shrink: 0;
    }
    .from-job {
      align-self: flex-end;
      margin-top: 6px;
      margin-bottom: -6px;
      font-size: 11px;
      color: var(--ai-text-muted);
    }

    /* — the conversation — */

    .messages-wrap {
      flex: 1;
      min-height: 0;
      position: relative;
      display: flex;
      flex-direction: column;
    }
    .messages {
      flex: 1;
      overflow-y: auto;
      padding: 16px 14px 20px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .messages > * {
      flex-shrink: 0;
    }
    .msg {
      line-height: 1.55;
      word-break: break-word;
      white-space: normal;
    }
    .msg.user {
      align-self: flex-end;
      max-width: 85%;
      margin-top: 6px;
      padding: 8px 12px;
      border-radius: 14px 14px 4px 14px;
      background: var(--ai-accent);
      color: #fff;
      white-space: pre-wrap;
    }
    .msg.user:first-child {
      margin-top: 0;
    }
    /* The assistant's replies are plain text across the full width, which reads better than a
       bubble in a narrow sidebar. */
    .msg.assistant {
      align-self: stretch;
      padding: 0 2px;
    }
    .msg.error {
      display: flex;
      gap: 8px;
      align-self: stretch;
      padding: 9px 12px;
      border-radius: 8px;
      background: var(--ai-error-bg);
      border: 1px solid var(--ai-error-border);
      color: var(--ai-error-text);
    }
    .msg.error .fas {
      margin-top: 3px;
    }
    .msg.streaming > :last-child:not(.genui-block):not(.md-table)::after {
      content: '';
      display: inline-block;
      width: 7px;
      height: 14px;
      margin-left: 2px;
      vertical-align: text-bottom;
      border-radius: 1px;
      background: var(--ai-accent);
      animation: blink 1s steps(2, start) infinite;
    }
    @keyframes blink {
      to {
        visibility: hidden;
      }
    }

    /* An answer's Markdown (app/lib/ai-markdown.ts): GitHub-flavored, as the phone draws it. */
    .msg.assistant p,
    .msg.assistant ul,
    .msg.assistant ol,
    .msg.assistant pre,
    .msg.assistant blockquote,
    .msg.assistant .md-table {
      margin: 0 0 10px;
    }
    .msg.assistant ul,
    .msg.assistant ol {
      padding-left: 20px;
    }
    .msg.assistant li {
      margin: 2px 0;
    }
    .msg.assistant li > ul,
    .msg.assistant li > ol,
    .msg.assistant li > p {
      margin: 2px 0;
    }
    .msg.assistant li::marker {
      color: var(--ai-text-muted);
    }
    .msg.assistant ol > li::marker {
      font-variant-numeric: tabular-nums;
    }
    /* Task lists: a checkbox in place of the marker. */
    .msg.assistant ul.tasks {
      padding-left: 2px;
    }
    .msg.assistant li.task {
      list-style: none;
    }
    .msg.assistant li.task > ul.tasks {
      padding-left: 22px;
    }
    .msg.assistant .task-box {
      margin-right: 2px;
      font-size: 14px;
      vertical-align: -1px;
      color: var(--ai-text-muted);
    }
    .msg.assistant .task-box.done {
      color: var(--ai-accent);
    }
    .msg.assistant h1,
    .msg.assistant h2,
    .msg.assistant h3,
    .msg.assistant h4,
    .msg.assistant h5,
    .msg.assistant h6 {
      margin: 14px 0 6px;
      line-height: 1.3;
      font-weight: 600;
    }
    .msg.assistant h1 {
      font-size: 16px;
    }
    .msg.assistant h2 {
      font-size: 15px;
    }
    .msg.assistant h3 {
      font-size: 14px;
    }
    .msg.assistant h4,
    .msg.assistant h5 {
      font-size: 13px;
    }
    .msg.assistant h6 {
      font-size: 12px;
      color: var(--ai-text-muted);
    }
    .msg.assistant blockquote {
      padding: 0 0 0 10px;
      border-left: 3px solid var(--ai-border);
      color: var(--ai-text-muted);
    }
    .msg.assistant blockquote > :last-child {
      margin-bottom: 0;
    }
    .msg.assistant hr {
      margin: 12px 0;
      border: 0;
      border-top: 1px solid var(--ai-border);
    }
    .msg.assistant s,
    .msg.assistant del {
      color: var(--ai-text-muted);
    }
    .msg.assistant kbd {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 11px;
      padding: 1px 5px;
      border: 1px solid var(--ai-border);
      border-bottom-width: 2px;
      border-radius: 4px;
      background: var(--ai-surface);
    }
    .msg.assistant mark {
      background: var(--ai-mark);
      color: inherit;
      border-radius: 2px;
    }
    .msg.assistant sup,
    .msg.assistant sub {
      font-size: 10px;
      line-height: 0;
    }
    /* A table fills the answer's width, and scrolls sideways in its box when it's wider. */
    .msg.assistant .md-table {
      overflow-x: auto;
      border: 1px solid var(--ai-border);
      border-radius: 8px;
    }
    .msg.assistant table {
      width: 100%;
      border-collapse: collapse;
      font-size: 12.5px;
      line-height: 1.4;
    }
    .msg.assistant th,
    .msg.assistant td {
      padding: 6px 9px;
      text-align: left;
      vertical-align: top;
      border-top: 1px solid var(--ai-border);
      border-left: 1px solid var(--ai-border);
      /* A cell wraps between words, never inside one: a table too wide for that scrolls. */
      overflow-wrap: normal;
      word-break: normal;
    }
    .msg.assistant th {
      font-weight: 600;
      background: var(--ai-table-head);
      border-top: 0;
    }
    .msg.assistant th:first-child,
    .msg.assistant td:first-child {
      border-left: 0;
    }
    .msg.assistant tbody tr:nth-child(even) td {
      background: var(--ai-table-stripe);
    }
    .msg.assistant > *:first-child {
      margin-top: 0;
    }
    .msg.assistant > *:last-child {
      margin-bottom: 0;
    }
    .msg code {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 12px;
    }
    .msg.assistant a {
      color: var(--ai-accent);
      text-decoration: underline;
      text-decoration-color: color-mix(in srgb, var(--ai-accent) 45%, transparent);
      text-underline-offset: 2px;
      cursor: pointer;
      overflow-wrap: anywhere;
    }
    .msg.assistant a:hover {
      color: var(--ai-accent--hover);
      text-decoration-color: currentColor;
    }
    .msg.assistant code {
      background: var(--ai-inline-code-bg);
      border-radius: 4px;
      padding: 1px 5px;
    }
    .msg.assistant pre {
      background: var(--ai-code-bg);
      border: 1px solid var(--ai-border);
      border-radius: 8px;
      padding: 10px 12px;
      overflow-x: auto;
      line-height: 1.45;
    }
    .msg.assistant pre code {
      background: none;
      padding: 0;
    }

    /* Status text while the assistant works, as Nuxt UI's ChatShimmer: a light sweeps across it. */
    .shimmer {
      background: linear-gradient(
          90deg,
          var(--ai-text-muted) 0%,
          var(--ai-text-muted) 40%,
          var(--ai-text) 50%,
          var(--ai-text-muted) 60%,
          var(--ai-text-muted) 100%
        )
        0 0 / 200% 100%;
      -webkit-background-clip: text;
      background-clip: text;
      -webkit-text-fill-color: transparent;
      animation: shimmer 2s linear infinite;
    }
    @keyframes shimmer {
      from {
        background-position: 100% 0;
      }
      to {
        background-position: -100% 0;
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .shimmer {
        animation: none;
        background: none;
        -webkit-text-fill-color: currentColor;
      }
    }
    .status {
      align-self: stretch;
      padding: 2px;
      font-size: 12px;
      color: var(--ai-text-muted);
    }

    /* An answer's steps (in .steps-body). */
    .activity-item {
      display: flex;
      align-items: baseline;
      gap: 8px;
      min-width: 0;
    }
    .activity-item > span:last-child {
      min-width: 0;
      overflow-wrap: anywhere;
    }
    .activity-item.child {
      padding-left: 18px;
    }
    .activity-item .fa-spinner {
      color: var(--ai-accent);
    }
    .activity-item .fa-check {
      color: var(--ai-success);
      font-size: 10px;
    }
    .activity-item.failed,
    .activity-item .fa-times-circle {
      color: var(--ai-error-text);
    }

    /* Thoughts and steps fold into one quiet line, as Nuxt UI's ChatReasoning and ChatTool. */
    .reasoning,
    .steps {
      align-self: stretch;
      font-size: 12px;
      color: var(--ai-text-muted);
    }
    .reasoning summary,
    .steps summary {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      max-width: 100%;
      box-sizing: border-box;
      padding: 3px 8px 3px 4px;
      margin-left: -4px;
      border-radius: 6px;
      cursor: pointer;
      user-select: none;
      list-style: none;
    }
    .reasoning summary::-webkit-details-marker,
    .steps summary::-webkit-details-marker {
      display: none;
    }
    .reasoning summary:hover,
    .steps summary:hover {
      background: var(--ai-hover);
      color: var(--ai-text);
    }
    .reasoning summary > span:not(.fas),
    .steps summary > span:not(.fas) {
      min-width: 0;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    details[open] > summary .when-closed,
    details:not([open]) > summary .when-open {
      display: none;
    }
    .chevron {
      font-size: 8px;
      opacity: 0.7;
      transition: transform 0.15s;
    }
    details[open] > summary .chevron {
      transform: rotate(90deg);
    }
    .reasoning .body {
      white-space: pre-wrap;
      max-height: 240px;
      overflow-y: auto;
      margin: 6px 0 2px 6px;
      padding-left: 10px;
      border-left: 2px solid var(--ai-border);
      line-height: 1.5;
      scrollbar-width: thin;
      scrollbar-color: var(--scrollbar-thumb) var(--scrollbar-track);
    }
    .steps-body {
      display: flex;
      flex-direction: column;
      gap: 5px;
      margin: 6px 0 2px 6px;
      padding: 2px 0 2px 10px;
      border-left: 2px solid var(--ai-border);
    }

    /* Back to the newest message, when the user scrolled up to read. */
    .jump-btn {
      position: absolute;
      left: 50%;
      bottom: 10px;
      transform: translateX(-50%);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 30px;
      height: 30px;
      padding: 0;
      border: 1px solid var(--ai-border);
      border-radius: 50%;
      background: var(--bg-color--input);
      color: var(--ai-text);
      font-size: 12px;
      cursor: pointer;
      box-shadow: 0 2px 8px rgba(0, 0, 0, 0.15);
    }
    .jump-btn:hover {
      background: var(--ai-surface);
      border-color: var(--ai-accent);
    }

    .screenshots {
      align-self: flex-start;
      max-width: 90%;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .screenshot {
      display: block;
      max-width: 100%;
      border-radius: 8px;
      border: 1px solid var(--ai-border);
      cursor: zoom-in;
    }
    /* The user's own pictures sit with their message, on the right, as a row of thumbnails. */
    .screenshots.user {
      align-self: flex-end;
      flex-direction: row;
      flex-wrap: wrap;
      justify-content: flex-end;
      max-width: 85%;
    }
    .screenshots.user .screenshot {
      width: auto;
      max-width: 160px;
      max-height: 160px;
      object-fit: cover;
    }

    /* A turn's edits, with Revert. */
    .checkpoint {
      align-self: stretch;
      border: 1px solid var(--ai-border);
      border-radius: 8px;
      background: var(--ai-surface);
      font-size: 12px;
      overflow: hidden;
    }
    .checkpoint.reverted {
      opacity: 0.6;
    }
    .checkpoint-header {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 6px 6px 6px 10px;
      border-bottom: 1px solid var(--ai-border);
      color: var(--ai-text-muted);
    }
    .checkpoint-header .label {
      flex: 1;
      font-weight: 600;
    }
    .checkpoint-files {
      padding: 4px 0;
    }
    .checkpoint-file {
      display: flex;
      align-items: baseline;
      gap: 6px;
      padding: 3px 10px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .checkpoint-file .fas {
      flex: none;
      font-size: 10px;
    }
    .checkpoint-file .fa-plus {
      color: var(--ai-success);
    }
    .checkpoint-file .fa-pen {
      color: var(--ai-warning);
    }
    .checkpoint-file .path {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 11px;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .checkpoint-drive {
      color: var(--ai-text-muted);
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .revert-btn {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      background: transparent;
      border: 1px solid var(--ai-border);
      border-radius: 6px;
      padding: 3px 8px;
      cursor: pointer;
      font-size: 11px;
      color: var(--ai-text);
    }
    .revert-btn:hover:not(:disabled) {
      background: var(--ai-hover);
    }
    .revert-btn:disabled {
      opacity: 0.5;
      cursor: default;
    }
    .reverted-label {
      font-style: italic;
      padding-right: 4px;
    }

    /* Per-message actions (Copy) under a message: quiet until the message is hovered, except on
       the latest answer and right after a click. */
    .msg-actions {
      display: flex;
      gap: 2px;
      margin: -8px 0 -4px;
      opacity: 0;
      transition: opacity 0.12s;
    }
    .msg-actions.user {
      align-self: flex-end;
    }
    .msg-actions.assistant,
    .msg-actions.error {
      align-self: flex-start;
      margin-left: -4px;
    }
    .msg:hover + .msg-actions,
    .msg-actions:hover,
    .msg-actions:focus-within,
    .msg-actions.latest,
    .msg-actions.copied {
      opacity: 1;
    }
    .msg-action {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 5px;
      height: 24px;
      min-width: 24px;
      padding: 0 7px;
      border: 0;
      border-radius: 6px;
      background: transparent;
      color: var(--ai-text-muted);
      font-size: 11px;
      cursor: pointer;
    }
    .msg-action:hover {
      background: var(--ai-hover);
      color: var(--ai-text);
    }
    .msg-actions.copied .msg-action {
      color: var(--ai-success);
    }
    /* A drawing in an answer, with Pin to Home under it once it is finished. */
    .genui-block {
      display: flex;
      flex-direction: column;
      align-items: stretch;
      gap: 2px;
      margin: 8px 0;
    }
    .genui-pin {
      align-self: flex-start;
      cursor: pointer;
    }
    .genui-pin[disabled] {
      opacity: 0.6;
      cursor: default;
    }
    .genui-pin.pinned {
      color: var(--ai-success);
    }
    /* A Job's run posted in this chat (shared/jobs.mjs postTo). */
    .job-post {
      display: flex;
      align-items: center;
      gap: 5px;
      margin: 6px 0 -6px;
      font-size: 11px;
      color: var(--ai-text-muted);
    }
    .job-post a {
      color: inherit;
      font-weight: 600;
      text-decoration: none;
    }
    .job-post a:hover {
      color: var(--ai-text);
      text-decoration: underline;
    }
    .job-post.failed .fas {
      color: var(--ai-error-text);
    }

    /* What the assistant suggests making: a Job or a secret (app/lib/ai-suggestions.ts). */
    .suggest-cards {
      display: flex;
      flex-direction: column;
      gap: 8px;
      align-self: stretch;
    }
    .suggest-card {
      display: flex;
      flex-direction: column;
      gap: 4px;
      padding: 10px 12px;
      border: 1px solid var(--ai-border);
      border-radius: 10px;
      background: var(--ai-surface);
      font-size: 12px;
    }
    .suggest-card.dismissed {
      opacity: 0.65;
    }
    .suggest-kind {
      display: flex;
      align-items: center;
      gap: 5px;
      font-size: 10px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--ai-accent);
    }
    .suggest-title {
      font-size: 14px;
      font-weight: 600;
    }
    .suggest-title code,
    .suggest-line code {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 0.92em;
      background: var(--ai-inline-code-bg);
      padding: 1px 4px;
      border-radius: 4px;
    }
    .suggest-note {
      font-weight: normal;
      color: var(--ai-text-muted);
    }
    .suggest-why {
      color: var(--ai-text);
      margin-bottom: 2px;
    }
    .suggest-line {
      display: flex;
      align-items: baseline;
      gap: 6px;
      color: var(--ai-text-muted);
      line-height: 1.4;
    }
    .suggest-line .fas,
    .suggest-line .far {
      flex: none;
      font-size: 10px;
    }
    .suggest-line.muted {
      font-size: 11px;
    }
    .suggest-prompt {
      margin-top: 2px;
    }
    .suggest-prompt summary {
      display: flex;
      align-items: center;
      gap: 5px;
      cursor: pointer;
      list-style: none;
      color: var(--ai-text-muted);
      font-size: 11px;
    }
    .suggest-prompt summary::-webkit-details-marker {
      display: none;
    }
    .suggest-prompt .chevron {
      font-size: 8px;
      transition: transform 0.12s;
    }
    .suggest-prompt[open] .chevron {
      transform: rotate(90deg);
    }
    .suggest-prompt .body {
      margin-top: 4px;
      padding: 6px 8px;
      border-radius: 6px;
      background: var(--ai-code-bg);
      white-space: pre-wrap;
      font-size: 11px;
      max-height: 160px;
      overflow: auto;
    }
    .suggest-error {
      color: var(--ai-error-text);
      font-size: 11px;
    }
    .suggest-actions {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
      margin-top: 6px;
    }
    .suggest-btn {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      height: 26px;
      padding: 0 10px;
      border: 1px solid var(--ai-border);
      border-radius: 6px;
      background: transparent;
      color: var(--ai-text);
      font-size: 12px;
      cursor: pointer;
    }
    .suggest-btn:hover:not(:disabled) {
      background: var(--ai-hover);
    }
    .suggest-btn.primary {
      border-color: var(--ai-accent);
      background: var(--ai-accent);
      color: #fff;
    }
    .suggest-btn.primary:hover:not(:disabled) {
      background: var(--ai-accent--hover);
    }
    .suggest-btn:disabled {
      opacity: 0.55;
      cursor: default;
    }
    .suggest-done {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      font-weight: 600;
      color: var(--ai-success);
    }
    .suggest-done.muted {
      font-weight: normal;
      color: var(--ai-text-muted);
    }
    div.genui-pin.error {
      display: flex;
      align-items: center;
      gap: 5px;
      padding: 0 7px;
      font-size: 11px;
      color: var(--ai-error-text);
    }

    /* A message sent while the assistant works, waiting for its next step. */
    .msg.user.queued {
      background: transparent;
      color: var(--ai-text);
      border: 1px dashed var(--ai-accent);
    }
    .screenshots.user.queued .screenshot {
      border-style: dashed;
      border-color: var(--ai-accent);
      opacity: 0.85;
      cursor: default;
    }
    .queued-note {
      align-self: flex-end;
      display: flex;
      align-items: center;
      gap: 4px;
      margin: -6px 0 -2px;
      color: var(--ai-text-muted);
      font-size: 11px;
    }
    .queued-note .send-now {
      color: var(--ai-accent);
      font-weight: 600;
    }
    .queued-note .send-now:hover {
      color: var(--ai-accent--hover);
    }

    /* — tools — */

    .tools-panel {
      margin: 8px 10px;
      padding: 10px 12px;
      max-height: 200px;
      overflow-y: auto;
      border: 1px solid var(--ai-border);
      border-radius: 10px;
      background: var(--ai-surface);
      font-size: 12px;
      flex-shrink: 0;
    }
    .tools-panel h4 {
      margin: 10px 0 4px;
      font-size: 10px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--ai-text-muted);
    }
    .tools-panel h4:first-child {
      margin-top: 0;
    }
    .tools-panel .tool {
      padding: 2px 0;
      line-height: 1.4;
    }
    .tools-panel .tool code {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 11px;
      font-weight: 600;
    }
    .tools-panel .tool .d {
      color: var(--ai-text-muted);
    }
    .tools-panel .note {
      margin-top: 6px;
      color: var(--ai-warning);
    }
    .tools-panel a {
      display: inline-block;
      margin-top: 6px;
      color: var(--ai-accent);
      text-decoration: none;
    }
    .tools-panel a:hover {
      text-decoration: underline;
    }

    /* — composer: one card holding the input, its options and Send — */

    .composer {
      margin: 0 10px 10px;
      border: 1px solid var(--border-color--input);
      border-radius: 12px;
      background: var(--bg-color--input);
      flex-shrink: 0;
      transition:
        border-color 0.12s,
        box-shadow 0.12s;
    }
    /* Pictures for the next message, above the input. */
    .attachments {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      padding: 8px 10px 0;
    }
    .attachment {
      position: relative;
      width: 56px;
      height: 56px;
      border-radius: 8px;
      border: 1px solid var(--ai-border);
      overflow: hidden;
      background: var(--ai-hover);
    }
    .attachment img {
      display: block;
      width: 100%;
      height: 100%;
      object-fit: cover;
    }
    .attachment.loading {
      display: flex;
      align-items: center;
      justify-content: center;
      color: var(--ai-text-muted);
    }
    .attachment-remove {
      position: absolute;
      top: 3px;
      right: 3px;
      width: 18px;
      height: 18px;
      padding: 0;
      border: 0;
      border-radius: 50%;
      display: flex;
      align-items: center;
      justify-content: center;
      background: rgba(0, 0, 0, 0.6);
      color: #fff;
      font-size: 9px;
      cursor: pointer;
    }
    .attachment-remove:hover {
      background: rgba(0, 0, 0, 0.8);
    }
    .attach-note {
      display: flex;
      align-items: flex-start;
      gap: 6px;
      margin: 8px 10px 0;
      color: var(--ai-text-muted);
      font-size: 12px;
      line-height: 1.4;
    }
    .attach-note .fas {
      margin-top: 2px;
    }
    .attach-note.warn {
      color: var(--ai-warning);
    }
    .attach-note .link-btn {
      padding: 0;
      font-size: 12px;
      color: var(--ai-accent);
    }
    .file-input {
      display: none;
    }
    .mic-btn {
      flex: none;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 30px;
      height: 30px;
      padding: 0;
      border: 0;
      border-radius: 50%;
      background: transparent;
      color: var(--ai-text-muted);
      font-size: 13px;
      cursor: pointer;
    }
    .mic-btn:hover:not(:disabled) {
      background: var(--ai-hover);
      color: var(--ai-text);
    }
    .mic-btn:disabled {
      opacity: 0.6;
      cursor: default;
    }
    .mic-btn.listening,
    .mic-btn.finishing,
    .mic-btn.downloading {
      color: var(--ai-accent);
    }
    .mic-btn.listening {
      background: color-mix(in srgb, var(--ai-accent) 14%, transparent);
      box-shadow: 0 0 0 calc(var(--mic-level, 0) * 4px) color-mix(in srgb, var(--ai-accent) 30%, transparent);
      transition: box-shadow 80ms linear;
    }
    .dictation-offer {
      color: var(--ai-text);
    }
    .dictation-offer .offer-actions {
      display: flex;
      gap: 6px;
      margin-top: 6px;
    }
    .btn-small {
      height: 24px;
      padding: 0 10px;
      border: 1px solid var(--ai-border);
      border-radius: 6px;
      background: transparent;
      color: var(--ai-text);
      font: inherit;
      font-size: 12px;
      cursor: pointer;
    }
    .btn-small:hover {
      background: var(--ai-hover);
    }
    .btn-small.primary {
      border-color: var(--ai-accent);
      background: var(--ai-accent);
      color: #fff;
    }
    .drop-overlay {
      position: absolute;
      inset: 0;
      z-index: 20;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 20px;
      background: color-mix(in srgb, var(--bg-color--background) 88%, transparent);
      pointer-events: none;
    }
    .drop-card {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 10px;
      padding: 24px 20px;
      width: 100%;
      box-sizing: border-box;
      border: 2px dashed var(--ai-accent);
      border-radius: 12px;
      background: var(--bg-color--background);
      color: var(--ai-accent);
      font-size: 13px;
      text-align: center;
    }
    .drop-card .far {
      font-size: 26px;
    }
    .composer:focus-within {
      border-color: var(--border-color--input--focused);
      box-shadow: 0 0 0 3px color-mix(in srgb, var(--border-color--input--focused) 18%, transparent);
    }
    .input {
      display: block;
      box-sizing: border-box;
      width: 100%;
      min-height: 44px;
      max-height: 200px;
      resize: none;
      background: transparent;
      color: var(--ai-text);
      border: 0;
      padding: 11px 12px 4px;
      font-family: inherit;
      font-size: 13px;
      line-height: 1.45;
      outline: none;
    }
    .input::placeholder {
      color: var(--ai-text-muted);
    }
    /* The microphone sits in the input's top right corner (dictation.ts). */
    .input-row {
      position: relative;
    }
    .input-row .input {
      padding-right: 42px;
    }
    .input-row .mic-btn {
      position: absolute;
      top: 7px;
      right: 7px;
    }
    .input:disabled {
      opacity: 0.6;
    }
    .composer-bar {
      display: flex;
      align-items: center;
      gap: 4px;
      padding: 4px 6px 6px 6px;
    }
    .options {
      flex: 1;
      min-width: 0;
      display: flex;
      align-items: center;
      gap: 2px;
      flex-wrap: wrap;
    }
    .select {
      appearance: none;
      max-width: 100px;
      height: 26px;
      padding: 0 18px 0 6px;
      border: 0;
      border-radius: 6px;
      background: transparent
        url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='8' height='5'%3E%3Cpath d='M0 0l4 5 4-5z' fill='%23888'/%3E%3C/svg%3E")
        no-repeat right 7px center;
      color: var(--ai-text-muted);
      font: inherit;
      font-size: 12px;
      text-overflow: ellipsis;
      cursor: pointer;
    }
    .select:hover:not(:disabled) {
      background-color: var(--ai-hover);
      color: var(--ai-text);
    }
    .select option {
      background: var(--bg-color--input);
      color: var(--ai-text);
    }
    .chip {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      height: 26px;
      padding: 0 5px;
      border: 0;
      border-radius: 6px;
      background: transparent;
      color: var(--ai-text-muted);
      font-size: 12px;
      cursor: pointer;
      user-select: none;
    }
    .chip input {
      position: absolute;
      opacity: 0;
      pointer-events: none;
    }
    .chip:hover {
      background: var(--ai-hover);
      color: var(--ai-text);
    }
    .chip.on,
    .chip:has(input:checked) {
      color: var(--ai-accent);
    }
    .chip:has(input:disabled),
    .select:disabled {
      opacity: 0.5;
      cursor: default;
    }
    .send-btn {
      flex: none;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 30px;
      height: 30px;
      padding: 0;
      border: 0;
      border-radius: 50%;
      background: var(--ai-accent);
      color: #fff;
      font-size: 13px;
      cursor: pointer;
      transition:
        background 0.12s,
        opacity 0.12s;
    }
    .send-btn:hover:not(:disabled) {
      background: var(--ai-accent--hover);
    }
    .send-btn:disabled {
      opacity: 0.35;
      cursor: default;
    }
    .send-btn.retry-btn {
      background: var(--ai-error-bg);
      color: var(--ai-error-text);
      box-shadow: inset 0 0 0 1px var(--ai-error-border);
    }
    .send-btn.retry-btn:hover {
      background: var(--ai-error-border);
    }
    .send-btn.stop-btn {
      background: var(--ai-text);
      color: var(--bg-color--input);
    }
    .stop-icon {
      width: 10px;
      height: 10px;
      background: currentColor;
      border-radius: 2px;
    }
  `;

  constructor() {
    super();
    this.activeTab = null;
    this.width = 380;
    this.headerInset = 0;
    this.messages = [];
    this.draft = '';
    this.streaming = false;
    this.sessionId = '';
    // { id, title } when the open chat is a Job run's (bg/ai/job-chat.js); _followingJob while
    // this sidebar draws that run as it goes.
    this._sessionJob = null;
    this._followingJob = false;
    // Secret cards: which of their secrets are saved (names only), checked again when the window
    // comes back, after the user added one in My Library.
    this._secretKnown = new Map();
    this._pendingPosts = [];
    const recheck = () => {
      const waiting = [...this._secretKnown].filter(([, saved]) => !saved).map(([n]) => n);
      if (waiting.length) this._checkSecrets(waiting);
    };
    window.addEventListener('focus', recheck);
    this.addEventListener('mouseenter', recheck);
    this._loadedTabUrl = undefined;
    // { url, writable } for the Drive the active tab is really about — resolved async via
    // _loadDriveInfo() since for nomad://editor/explorer it isn't derivable from activeTab.url
    // alone (that's the app's own URL, never the Drive it has open — see ai-shell.ts).
    this._driveUrl = null;
    this._driveWritable = false;
    // Drives this conversation already started a Draft for (see _send).
    this._draftDrives = new Set();
    // Follow the answer down only while the user is at the bottom; scrolled up to read, they stay
    // put and get a button back to the newest message (_onMessagesScroll).
    this._atBottom = true;
    this._lastScrollTop = 0;
    this._showJump = false;
    this._model = '';
    this._think = true;
    this._effort = '';
    // Auto mode (ADR-0055): the assistant asks only before it could send data off this device.
    this._auto = false;
    this._reasoningModel = null;
    this._visionModel = false; // conservative default — never offer screenshots until confirmed
    // The user's own "this model can see images", per model id ('' is the Settings default).
    this._visionByModel = {};
    this._modelInfoCache = new Map();
    this._models = null;
    this._tools = null;
    this._toolsParamsKey = null;
    this._toolsOpen = false;
    this._sessions = [];
    this._sessionsOpen = false;
    // Messages sent while a turn runs, waiting for the assistant's next step: { id, text }
    // (bg/ai/steering.mjs), or for the turn to end when they have pictures: { id, text, images }
    // (lib/ai-images.ts afterTurn). _turnId names the running turn to bg.
    this._queued = [];
    // Drawings pinned to the home page from this sidebar: program -> { busy } | { id } | { error }.
    this._pins = new Map();
    this._turnId = null;
    // Pictures for the next message, as data:image/jpeg URLs (lib/ai-images.ts): from the picture
    // button, a paste, or a drop anywhere on the sidebar, also while the assistant works.
    // _attachNote says why some weren't added.
    this._attachments = [];
    this._attaching = false;
    this._attachNote = '';
    this._dropping = false;
    this._dragDepth = 0;
    // Whether the model can see pictures, as bg can tell (true for Claude and Ollama's vision
    // models, false for Ollama's others, null when it can't tell: the Vision switch decides then).
    this._imagesModel = null;
    this.addEventListener('dragenter', (e) => this._onDragEnter(e));
    this.addEventListener('dragover', (e) => this._onDragOver(e));
    this.addEventListener('dragleave', (e) => this._onDragLeave(e));
    this.addEventListener('drop', (e) => this._onDrop(e));
    // The assistant is the user's, not a tab's (ADR-0021): one conversation and one model choice,
    // whatever tab is open.
    this._loadModels();
    this._loadPrefs();
    // Resolves once the last chat is loaded, so openChat() from the AI page lands after it.
    this._sessionReady = this._loadSession();
    // The microphone button (dictation.ts): words go into the message box at the cursor.
    // _dictNote says why it stopped or didn't start.
    this._dictNote = '';
    this._dictation = new Dictation({
      field: () => {
        const el = this.renderRoot?.querySelector('.input');
        const n = this.draft.length;
        return {
          value: this.draft,
          start: el ? el.selectionStart : n,
          end: el ? el.selectionEnd : n,
        };
      },
      write: async (value, cursor) => {
        this.draft = value;
        await this.updateComplete;
        const el = this.renderRoot?.querySelector('.input');
        if (el) {
          el.value = value;
          el.setSelectionRange(cursor, cursor);
        }
        this._autosize();
      },
      changed: () => this.requestUpdate(),
      toast: (text) => {
        this._dictNote = text;
        this.requestUpdate();
      },
    }, {
      ...bg.dictation,
      watch: () => fromEventStream(bg.dictation.watch()),
      start: (id, lang) => fromEventStream(bg.dictation.start(id, lang)),
    });
    this._dictation.refresh();
  }

  // The AI page (nomad://ai/chats) opened a chat here: switch to it, or to a new chat for null.
  // `draft` (the home page's "Ask AI to change this page") goes in the new chat's input for the
  // user to read and send. While a turn runs it goes in the input of the chat that is open.
  async openChat(sessionId, draft = '') {
    await this._sessionReady;
    if (this.streaming) {
      if (draft) await this._useSuggestion(draft);
      return;
    }
    if (sessionId) await this._switchToSession(sessionId);
    else await this._newSession();
    this._sessionsOpen = false;
    this.requestUpdate();
    if (draft && !sessionId) await this._useSuggestion(draft);
  }

  // A chat was renamed or deleted on the AI page. A deleted chat that is open here starts a new one,
  // so the next save doesn't bring it back.
  async onChatsChanged(change = {}) {
    await this._sessionReady;
    // A Job posted a run in a chat (bg/ai/job-posts.ts). The one open here shows it, and its next
    // save keeps it; one mid-answer adds it when the answer ends.
    if (change.posted && change.posted === this.sessionId && change.message) {
      if (this.streaming) this._pendingPosts = [...(this._pendingPosts || []), change.message];
      else await this._addPosts([change.message]);
    }
    if (change.deleted && change.deleted === this.sessionId && !this.streaming) {
      await this._newSession();
    }
    if (this._sessionsOpen) {
      try {
        this._sessions = await bg.aiShell.listSessions();
      } catch {
        this._sessions = [];
      }
    }
  }

  get _driveBase() {
    if (!this._driveUrl || !this._driveUrl.startsWith('hyper://')) return null;
    try {
      return new URL(this._driveUrl).origin;
    } catch {
      return null;
    }
  }

  get _writable() {
    return !!(this._driveBase && this._driveWritable);
  }

  updated(changedProperties) {
    this.style.width = `${this.width}px`;
    const tabUrl = this.activeTab?.url || '';
    if (tabUrl !== this._loadedTabUrl) {
      // A tab change doesn't touch the conversation or a running turn: the assistant can look at
      // the new tab with currentTab. Only the Drive info below follows the tab.
      this._loadedTabUrl = tabUrl;
      this._loadDriveInfo();
    }
    if (changedProperties.has('messages') || changedProperties.has('streaming')) {
      if (this._atBottom) this._scrollToBottom();
      // Thoughts that are still coming in show their newest lines.
      if (this.streaming) {
        for (const el of this.renderRoot.querySelectorAll('.reasoning.live[open] .body')) {
          el.scrollTop = el.scrollHeight;
        }
      }
    }
    if (changedProperties.has('draft')) this._autosize();
  }

  // Resolves _driveUrl/_driveWritable for the active tab. A plain hyper:// tab resolves locally;
  // nomad://editor and nomad://explorer ask the host app itself — see ai-shell.ts's
  // resolveActiveDrive, which this mirrors so the sidebar starts a Draft for the Drive the
  // backend sees.
  async _loadDriveInfo() {
    const tabUrl = this.activeTab?.url || '';
    let driveUrl = null;
    let writable = false;
    if (tabUrl.startsWith('nomad://editor') || tabUrl.startsWith('nomad://explorer')) {
      try {
        const info = await bg.aiShell.getActiveDriveInfo();
        driveUrl = info?.url || null;
        writable = !!info?.writable;
      } catch {
        /* leave null */
      }
    } else if (tabUrl.startsWith('hyper://')) {
      driveUrl = tabUrl;
      writable = !!this.activeTab?.writable;
    }
    if ((this.activeTab?.url || '') !== tabUrl) return; // tab changed again while we were loading
    this._driveUrl = driveUrl;
    this._driveWritable = writable;
  }

  // — preferences: one model/thinking/effort choice for the sidebar, saved on this device
  // (ADR-0021). It applies going forward, isn't reset by "New session" or reopening an older chat,
  // and isn't part of any session's data. —

  async _loadPrefs() {
    let prefs = null;
    try {
      prefs = await bg.aiShell.getPrefs();
    } catch {
      /* none saved yet */
    }
    this._model = prefs?.model || '';
    this._think = prefs?.think !== false;
    this._effort = prefs?.effort || '';
    this._auto = prefs?.auto === true;
    this._visionByModel = prefs?.vision || {};
    // Vision: prefer a saved manual choice (needed on servers modelInfo can't probe, e.g. LM
    // Studio / llama.cpp — anything without Ollama's /api/show); _refreshModelInfo() below will
    // still override this with a confident auto-detected answer when the probe succeeds.
    this._visionModel = this._visionByModel[this._model] === true;
    this._refreshModelInfo();
  }

  async _savePrefs() {
    try {
      await bg.aiShell.savePrefs({
        model: this._model,
        think: this._think,
        effort: this._effort,
        vision: this._visionByModel,
        auto: this._auto,
      });
    } catch {
      /* non-fatal */
    }
  }

  // — session persistence (one list, hyper://private/.ai-chat/sessions/) —

  async _loadSession() {
    this.streaming = false;
    try {
      const lastId = await bg.aiShell.getLastSessionId();
      if (lastId) {
        const data = await bg.aiShell.loadSession(lastId);
        if (data) {
          this._showSession(lastId, data);
          return;
        }
      }
    } catch {
      /* fall through to a fresh session */
    }
    this.sessionId = await bg.aiShell.newSession();
    this.messages = [];
    this._sessionJob = null;
  }

  // Shows a loaded session. A Job run's that is still going on is drawn as it goes.
  _showSession(id, data) {
    this._followBottom();
    this.sessionId = id;
    this.messages = data.messages || [];
    this._sessionJob = data.job || null;
    this._draftDrives = new Set();
    if (data.job && data.running) this._followJob(id, this.messages);
  }

  // Always takes explicit (sessionId, messages) rather than reading live state — a save triggered
  // from a turn must land on the session it belongs to (see _send()'s captured turnSessionId).
  // `job` keeps a Job run's chat marked as one, and titled with the Job, when the user carries on.
  async _saveSession(sessionId, messages, job = null) {
    if (!sessionId) return;
    const firstUser = messages.find((m) => m.role === 'user');
    const title = job ? job.title : firstUser ? firstUser.content.trim().slice(0, 60) : '';
    try {
      await bg.aiShell.saveSession(sessionId, { title, messages, ...(job ? { job } : {}) });
    } catch {
      /* non-fatal */
    }
  }

  async _newSession() {
    if (this.streaming) return;
    this.sessionId = await bg.aiShell.newSession();
    this._followBottom();
    this.messages = [];
    this._sessionJob = null;
    this._draftDrives = new Set();
    this._sessionsOpen = false;
    this.requestUpdate();
  }

  async _toggleSessions() {
    this._sessionsOpen = !this._sessionsOpen;
    if (this._sessionsOpen) {
      try {
        this._sessions = await bg.aiShell.listSessions();
      } catch {
        this._sessions = [];
      }
    }
  }

  async _switchToSession(id) {
    if (this.streaming || id === this.sessionId) {
      this._sessionsOpen = false;
      return;
    }
    const data = await bg.aiShell.loadSession(id);
    if (!data) return;
    this._sessionsOpen = false;
    this._showSession(id, data);
  }

  async _deleteSession(e, id) {
    e.stopPropagation();
    try {
      await bg.aiShell.deleteSession(id);
    } catch {
      /* non-fatal */
    }
    this._sessions = this._sessions.filter((s) => s.id !== id);
    if (id === this.sessionId) await this._newSession();
  }

  // — model / thinking / tools —

  async _loadModels() {
    if (!this._models) {
      try {
        const { models, labels } = await bg.aiShell.listModels();
        this._modelLabels = labels || {};
        this._models = models || [];
      } catch {
        this._models = [];
      }
    }
    this._refreshModelInfo();
  }

  // Vision is only ever set here when the probe actually confirms an answer (probed:true) —
  // otherwise this._visionModel is left as whatever the caller (a saved site pref, or a reset to
  // false on manual model change) already put there, since plenty of servers (LM Studio,
  // llama.cpp, anything without Ollama's /api/show) can't be probed at all and a wrong "no
  // vision" from a failed probe shouldn't stomp a preference the user set by hand.
  async _refreshModelInfo() {
    const m = this._model;
    if (this._modelInfoCache.has(m)) {
      this._applyModelInfo(this._modelInfoCache.get(m));
      return;
    }
    this._imagesModel = null;
    try {
      const info = await bg.aiShell.modelInfo(m);
      const cached = {
        // The default model ('') shows the reasoning controls and keeps its Vision switch.
        reasoning: !m || info?.reasoning !== false,
        vision: info?.vision === true,
        probed: !!m && !!info?.probed,
        images: typeof info?.images === 'boolean' ? info.images : null,
      };
      this._modelInfoCache.set(m, cached);
      if (this._model === m) this._applyModelInfo(cached);
    } catch {
      this._reasoningModel = true;
    }
  }

  _applyModelInfo(cached) {
    this._reasoningModel = cached.reasoning;
    if (cached.probed) this._visionModel = cached.vision;
    this._imagesModel = cached.images;
  }

  // Whether the model will see the pictures on a message: bg knows (Claude, Ollama), or the user
  // switched Vision on for it. bg leaves them out for one that can't (ai.ts modelSeesImages).
  _seesImages() {
    return this._imagesModel === true || this._visionModel === true;
  }

  async _onModelChange(e) {
    this._model = e.target.value;
    // Vision is a per-model fact: start from the user's own choice for this model. If the new
    // model's probe is confident, _refreshModelInfo() below overrides it.
    this._visionModel = this._visionByModel[this._model] === true;
    // Awaited — saving prefs before the probe resolves would persist this reset-to-false instead
    // of whatever the (possibly async, possibly confident) probe determines a moment later.
    await this._refreshModelInfo();
    this._savePrefs();
  }

  _onThinkChange(e) {
    this._think = e.target.checked;
    this._savePrefs();
  }

  _onEffortChange(e) {
    this._effort = e.target.value;
    this._savePrefs();
  }

  _onAutoChange(e) {
    this._auto = e.target.checked;
    this._savePrefs();
  }

  _onVisionChange(e) {
    this._visionModel = e.target.checked;
    this._visionByModel = { ...this._visionByModel, [this._model]: this._visionModel };
    this._savePrefs();
  }

  async _toggleTools() {
    this._toolsOpen = !this._toolsOpen;
    // Re-fetch not just on first open but whenever what would be offered has actually changed
    // (switching models can flip vision support; navigating can flip writability) — otherwise a
    // panel opened once early keeps showing a stale list for the rest of the tab's lifetime.
    const params = { allowVision: this._visionModel === true };
    const paramsKey = JSON.stringify(params);
    if (this._toolsOpen && (!this._tools || this._toolsParamsKey !== paramsKey)) {
      try {
        this._tools = await bg.aiShell.listTools(params);
        this._toolsParamsKey = paramsKey;
      } catch {
        this._tools = { builtin: [], page: [] };
      }
    }
  }

  _openInspector() {
    let origin = '';
    try {
      origin = new URL(this.activeTab?.url || '').origin;
    } catch {
      /* no tab */
    }
    bg.views.createTab('nomad://webmcp?origin=' + encodeURIComponent(origin), {
      setActive: true,
    });
  }

  // — resize (mirrors shell-window-sidebar's drag handle) —

  _onResizeMousedown(e) {
    e.preventDefault();
    const startX = e.clientX;
    const startW = this.width;
    const onMove = (ev) => {
      const w = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, startW - (ev.clientX - startX)));
      this.width = w;
      bg.views.setAiSidebarWidth(w);
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      bg.beakerBrowser.setSetting('ai_sidebar_width', String(this.width));
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }

  // — render —

  render() {
    return html`
      <link rel="stylesheet" href="nomad://assets/font-awesome.css" />
      <div class="resize-handle" @mousedown=${this._onResizeMousedown}></div>
      <div class="header" style=${this.headerInset ? `padding-right: ${this.headerInset}px` : ''}>
        <span class="title">
          ${this._sessionsOpen
            ? html`<span class="fas fa-fw fa-history"></span> Chat history`
            : html`<span class="fas fa-fw fa-robot"></span> AI`}
        </span>
        <span class="header-actions">
          <button
            class="icon-btn ${this._sessionsOpen ? 'pressed' : ''}"
            title="Chat history"
            aria-label="Chat history"
            aria-pressed=${this._sessionsOpen ? 'true' : 'false'}
            @click=${this._toggleSessions}
          >
            <span class="fas fa-fw fa-history"></span>
          </button>
          <button
            class="icon-btn"
            title="New chat"
            aria-label="New chat"
            @click=${this._newSession}
            ?disabled=${this.streaming}
          >
            <span class="fas fa-fw fa-plus"></span>
          </button>
          <button
            class="icon-btn"
            title="AI settings: runtime, model, memory and skills"
            aria-label="AI settings"
            @click=${() => bg.views.createTab('nomad://ai/setup', { setActive: true })}
          >
            <span class="fas fa-fw fa-sliders-h"></span>
          </button>
          <button
            class="icon-btn"
            title="Close"
            aria-label="Close the AI sidebar"
            @click=${() => bg.views.toggleAiSidebarOpen('active')}
          >
            <span class="fas fa-fw fa-times"></span>
          </button>
        </span>
      </div>
      ${!this.activeTab
        ? html`<div class="empty">No active tab</div>`
        : this._sessionsOpen
          ? this._renderSessions()
          : this._renderChat()}
      ${this._dropping
        ? html`<div class="drop-overlay">
            <div class="drop-card">
              <span class="far fa-image"></span>
              ${this.streaming
                ? 'Pictures can be added once the assistant is done'
                : 'Drop pictures to add them to your message'}
            </div>
          </div>`
        : ''}
    `;
  }

  // The pictures for the next message, above the input, each with a button that takes it off.
  _renderAttachments() {
    const items = this._attachments;
    const unseen = items.length > 0 && !this._seesImages();
    if (!items.length && !this._attaching && !this._attachNote) return '';
    return html`
      ${items.length || this._attaching
        ? html`<div class="attachments">
            ${items.map(
              (src, i) => html`<div class="attachment">
                <img src=${src} alt="Picture ${i + 1}" />
                <button
                  class="attachment-remove"
                  title="Remove this picture"
                  aria-label="Remove picture ${i + 1}"
                  @click=${() => this._removeAttachment(i)}
                >
                  <span class="fas fa-times"></span>
                </button>
              </div>`
            )}
            ${this._attaching
              ? html`<div class="attachment loading" aria-label="Adding a picture">
                  <span class="fas fa-circle-notch fa-spin"></span>
                </div>`
              : ''}
          </div>`
        : ''}
      ${unseen
        ? html`<div class="attach-note warn">
            <span class="fas fa-fw fa-eye-slash"></span>
            <span
              >${this._imagesModel === false
                ? 'This model can’t see pictures. Choose one that can, or the assistant gets your text only.'
                : 'This model may not see pictures. If it can, turn on Vision; otherwise the assistant gets your text only.'}
              ${this._imagesModel === false
                ? ''
                : html`<button class="link-btn" @click=${this._turnOnVision}>Turn on Vision</button>`}</span
            >
          </div>`
        : ''}
      ${this._attachNote
        ? html`<div class="attach-note">
            <span class="fas fa-fw fa-info-circle"></span><span>${this._attachNote}</span>
          </div>`
        : ''}
    `;
  }

  _renderSessions() {
    if (!this._sessions.length) {
      return html`<div class="empty">
        <div class="empty-icon"><span class="fas fa-history"></span></div>
        <div class="empty-title">No past chats yet</div>
        <div class="empty-text">Your conversations with the assistant show up here.</div>
      </div>`;
    }
    return html`
      <div class="sessions">
        <div class="sessions-manage">
          <button class="link-btn" @click=${() => bg.views.createTab('nomad://ai/chats', { setActive: true })}>
            Search, rename and manage chats on the AI page
            <span class="fas fa-fw fa-external-link-alt"></span>
          </button>
        </div>
        ${this._sessions.map(
          (s) => html`
            <div
              class="session-row ${s.id === this.sessionId ? 'current' : ''}"
              @click=${() => this._switchToSession(s.id)}
            >
              <span
                class="fas fa-fw ${s.job ? 'fa-robot' : 'fa-comment-alt'}"
                title=${s.job ? 'A Job’s run' : ''}
              ></span>
              <div class="info">
                <div class="session-title">${s.title || 'New chat'}</div>
                <div class="session-time">
                  ${s.job
                    ? html`<span class="job-tag">${s.running ? 'Job · running' : 'Job'}</span>`
                    : ''}
                  ${s.updatedAt ? formatTime(s.updatedAt) : ''}
                </div>
              </div>
              <button
                class="icon-btn"
                title="Delete"
                aria-label="Delete ${s.title || 'this chat'}"
                @click=${(e) => this._deleteSession(e, s.id)}
              >
                <span class="fas fa-fw fa-trash-alt"></span>
              </button>
            </div>
          `
        )}
      </div>
    `;
  }

  _renderChat() {
    const canThink = this._think && this._reasoningModel !== false;
    return html`
      ${this._sessionJob ? this._renderJobBanner() : this._renderInView()}
      ${this.messages.length === 0
        ? this._renderEmpty()
        : html`<div class="messages-wrap">
            <div class="messages" @scroll=${this._onMessagesScroll}>
              ${this.messages.map((m, i) => this._renderMessage(m, i))}
              ${this._queued.map((q) => this._renderQueued(q))}
            </div>
            ${this._showJump
              ? html`<button
                  class="jump-btn"
                  title="Jump to the newest message"
                  aria-label="Jump to the newest message"
                  @click=${this._jumpToBottom}
                >
                  <span class="fas fa-arrow-down"></span>
                </button>`
              : ''}
          </div>`}
      ${this._toolsOpen ? this._renderTools() : ''}
      <div class="composer">
        ${this._renderAttachments()} ${this._renderDictation()}
        <div class="input-row">
          <textarea
            class="input"
            rows="1"
            .value=${this.draft}
            placeholder=${this._dictation.hint() ||
            (this._followingJob
              ? 'Ask about this run. It’s sent when the Job is done…'
              : this.streaming
                ? 'Steer the assistant while it works…'
                : 'Ask about this tab, or anything…')}
            @input=${this._onInput}
            @keydown=${this._onKeydown}
            @paste=${this._onPaste}
          ></textarea>
          <button
            class="mic-btn ${this._dictation.state}"
            style=${this._dictation.state === 'listening'
              ? `--mic-level: ${this._dictation.level.toFixed(2)}`
              : ''}
            title=${this._dictation.label()}
            aria-label=${this._dictation.label()}
            aria-pressed=${this._dictation.state === 'listening' ? 'true' : 'false'}
            @click=${this._onDictate}
            ?disabled=${this._dictation.state === 'finishing' ||
            this._dictation.state === 'preparing' ||
            this._dictation.state === 'offer'}
          >
            ${this._dictation.state === 'downloading' || this._dictation.state === 'preparing' ||
            this._dictation.state === 'finishing'
              ? html`<span class="fas fa-fw fa-circle-notch fa-spin"></span>`
              : html`<span
                  class="fas fa-fw ${this._dictation.state === 'listening' ? 'fa-stop' : 'fa-microphone'}"
                ></span>`}
          </button>
        </div>
        <div class="composer-bar">
          <div class="options">
            <button
              class="chip"
              title=${this._attachments.length >= MAX_IMAGES
                ? `A message takes at most ${MAX_IMAGES} pictures`
                : 'Add pictures (you can also paste or drop them here)'}
              aria-label="Add pictures"
              @click=${this._pickImages}
              ?disabled=${this._attaching || this._attachments.length >= MAX_IMAGES}
            >
              <span class="far fa-fw fa-image"></span>
            </button>
            <input
              class="file-input"
              type="file"
              accept="image/*"
              multiple
              hidden
              @change=${this._onFilesPicked}
            />
            <select
              class="select"
              title="Model"
              .value=${this._model}
              @change=${this._onModelChange}
              ?disabled=${this.streaming}
            >
              <option value="">Default model</option>
              ${[...new Set([...(this._models || []), ...(this._model ? [this._model] : [])])].map(
                (m) =>
                  html`<option value=${m} ?selected=${m === this._model}>
                    ${this._modelLabels?.[m] || m}
                  </option>`
              )}
            </select>
            <label
              class="chip"
              title="Let the model show its reasoning; turn off to ask it to skip thinking"
            >
              <input
                type="checkbox"
                .checked=${this._think}
                @change=${this._onThinkChange}
                ?disabled=${this.streaming}
              />
              <span class="fas fa-fw fa-lightbulb"></span>
              ${canThink ? '' : 'Think'}
            </label>
            ${canThink
              ? html`<select
                  class="select"
                  title="Reasoning effort"
                  .value=${this._effort}
                  @change=${this._onEffortChange}
                  ?disabled=${this.streaming}
                >
                  <option value="">Effort</option>
                  <option value="low" ?selected=${this._effort === 'low'}>Low</option>
                  <option value="medium" ?selected=${this._effort === 'medium'}>Medium</option>
                  <option value="high" ?selected=${this._effort === 'high'}>High</option>
                </select>`
              : ''}
            <label
              class="chip"
              title="Vision: this model can see pictures, the ones you add and the page's screenshots. Auto-detected on servers that support it (Ollama); switch on by hand elsewhere if your model supports image input."
            >
              <input
                type="checkbox"
                aria-label="Vision: this model can see pictures"
                .checked=${this._visionModel === true}
                @change=${this._onVisionChange}
                ?disabled=${this.streaming}
              />
              <span class="fas fa-fw fa-eye"></span>
            </label>
            <button
              class="chip ${this._toolsOpen ? 'on' : ''}"
              title=${this._toolsOpen ? 'Hide tools' : 'Show the tools the assistant can use'}
              @click=${this._toggleTools}
            >
              <span class="fas fa-fw fa-wrench"></span>
            </button>
            <label
              class="chip auto-chip"
              title=${this._auto
                ? 'Auto mode is on: the assistant works without asking, and asks only before it could send your data off this computer'
                : 'Auto mode: let the assistant work without asking, except before it could send your data off this computer'}
            >
              <input
                type="checkbox"
                aria-label="Auto mode: ask only before sending data off this computer"
                .checked=${this._auto}
                @change=${this._onAutoChange}
                ?disabled=${this.streaming}
              />
              <span class="fas fa-fw fa-bolt"></span>
            </label>
          </div>
          ${this.streaming
            ? html`<button
                class="send-btn stop-btn"
                @click=${this._stop}
                title="Stop"
                aria-label="Stop"
              >
                <span class="stop-icon"></span>
              </button>`
            : ''}
          ${!this.streaming && !this._hasDraft() && this._lastFailed()
            ? // The turn failed: the button asks again, from the last thing the user said.
              html`<button
                class="send-btn retry-btn"
                title="Try again"
                aria-label="Try again"
                @click=${this._regenerate}
              >
                <span class="fas fa-redo"></span>
              </button>`
            : !this.streaming || this._hasDraft()
              ? html`<button
                  class="send-btn"
                  title=${!this.streaming
                    ? 'Send (Enter)'
                    : this._attachments.length
                      ? 'Send (Enter). It goes when the assistant is done, with its pictures.'
                      : 'Send now (Enter). The assistant reads it at its next step.'}
                  aria-label=${!this.streaming ? 'Send' : this._attachments.length ? 'Send when the assistant is done' : 'Send now'}
                  @click=${this._send}
                  ?disabled=${!this._hasDraft() || this._attaching}
                >
                  <span class="fas fa-arrow-up"></span>
                </button>`
              : ''}
        </div>
      </div>
    `;
  }

  // The open chat is a Job's run: it ran by itself, and maybe still is (bg/ai/job-chat.js).
  // The tab the assistant works on (ADR-0021): the one in front, whichever it is (#301).
  _renderInView() {
    const url = this.activeTab?.url || '';
    if (!url) return '';
    const place = tabPlace(url);
    const title = String(this.activeTab?.title || '').trim();
    return html`<div
      class="in-view"
      title=${`The assistant works with the tab in front: ${url}`}
      aria-label=${`The assistant sees ${title || place}`}
    >
      <span class="far fa-fw fa-eye"></span>
      <span class="in-view-title">${title && title !== url ? title : place}</span>
      ${title && title !== url ? html`<span class="in-view-place">${place}</span>` : ''}
    </div>`;
  }

  _renderJobBanner() {
    const job = this._sessionJob;
    return html`<div class="job-banner">
      <span class="fas fa-fw fa-robot"></span>
      <div class="info">
        <div class="job-title">${job.title || 'Job'}</div>
        <div class="job-sub">
          ${this._followingJob
            ? 'An AI Job running by itself. Stop ends the run.'
            : 'An AI Job’s run. It ran by itself.'}
        </div>
      </div>
      <button
        class="link-btn"
        title="Open this Job in My Library"
        @click=${() =>
          bg.views.createTab(`nomad://library/jobs?id=${encodeURIComponent(job.id)}`, {
            setActive: true,
          })}
      >
        Open Job <span class="fas fa-fw fa-external-link-alt"></span>
      </button>
    </div>`;
  }

  _renderEmpty() {
    const suggestions = [
      ['fa-align-left', 'Summarize this page'],
      ['fa-question', 'What can you do?'],
      ['fa-pen', 'Help me edit this drive'],
    ];
    return html`<div class="empty">
      <div class="empty-icon"><span class="fas fa-robot"></span></div>
      <div class="empty-title">How can I help?</div>
      <div class="empty-text">
        The assistant can see the tab you're on and work with any drive you name. Use Revert to undo
        a turn's edits.
      </div>
      <div class="suggestions">
        ${suggestions.map(
          ([icon, text]) => html`<button
            class="suggestion"
            @click=${() => this._useSuggestion(text)}
          >
            <span class="fas ${icon}"></span>${text}
          </button>`
        )}
      </div>
    </div>`;
  }

  _renderTools() {
    const t = this._tools;
    if (!t) return html`<div class="tools-panel">Loading…</div>`;
    const tool = (x) =>
      html`<div class="tool"><code>${x.name}</code> <span class="d">${x.description}</span></div>`;
    return html`
      <div class="tools-panel">
        <h4>Built-in</h4>
        ${(t.builtin || []).map(tool)}
        ${t.capabilities && t.capabilities.length
          ? html`
              <h4>Capabilities</h4>
              ${t.capabilities.map(tool)}
            `
          : ''}
        ${t.page && t.page.length
          ? html`
              <h4>From this page (${t.page.length})</h4>
              ${t.page.map(tool)}
              ${t.pageGranted !== 1
                ? html`<div class="note">The assistant will ask before using these.</div>`
                : ''}
              <a
                href="#"
                @click=${(e) => {
                  e.preventDefault();
                  this._openInspector();
                }}
                >Open in WebMCP Inspector →</a
              >
            `
          : ''}
      </div>
    `;
  }

  _renderMessage(m, i) {
    const streamingLast = i === this.messages.length - 1 && this.streaming;
    const content = (m.content || '').trim();
    const body =
      m.role === 'assistant'
        ? this._renderAnswer(content, streamingLast)
        : m.role === 'error'
          ? html`<span class="fas fa-exclamation-circle"></span><span>${content}</span>`
          : content;
    const steps = m.role !== 'user' && Array.isArray(m.steps) ? m.steps : [];
    // Before the answer's first words: the steps as they run, then "Thinking…" while the model
    // works out what to do next (unless its Thoughts already say so).
    const waiting =
      streamingLast &&
      m.role === 'assistant' &&
      !content &&
      !m.thinking &&
      steps.every((x) => x.done);
    return html`
      ${m.role === 'user' && m.fromJob
        ? html`<div class="from-job"><span class="fas fa-fw fa-robot"></span> Sent by the Job</div>`
        : ''}
      ${m.role === 'assistant' ? this._renderJobPost(m) : ''}
      ${m.role === 'assistant' && m.reasoning && m.reasoning.trim()
        ? this._renderReasoning(m, streamingLast)
        : ''}
      ${steps.length ? this._renderSteps(steps, streamingLast) : ''}
      ${waiting ? html`<div class="status"><span class="shimmer">Thinking…</span></div>` : ''}
      ${m.images && m.images.length
        ? html`<div class="screenshots ${m.role}">
            ${m.images.map(
              (src, j) => html`<img
                class="screenshot"
                src=${src}
                alt=${m.role === 'user' ? `Your picture ${j + 1}` : `Screenshot ${j + 1}`}
                title="Click to open full size in a new tab"
                @click=${() => bg.views.createTab(src, { setActive: true })}
              />`
            )}
          </div>`
        : ''}
      ${(m.role === 'assistant' || (m.role === 'user' && m.images?.length)) && !content
        ? ''
        : html`<div
            class="msg ${m.role}${streamingLast ? ' streaming' : ''}"
            @click=${this._onAnswerClick}
            @auxclick=${this._onAnswerClick}
          >${body}</div>`}
      ${m.suggestions?.length ? this._renderSuggestions(m, i, streamingLast) : ''}
      ${!streamingLast && content ? this._renderActions(m, i) : ''}
      ${m.files && m.files.length ? this._renderCheckpoint(m, i) : ''}
    `;
  }

  // A Job's run, posted in this chat (shared/jobs.mjs postTo): which Job, and when.
  _renderJobPost(m) {
    const post = jobPostOf(m);
    if (!post) return '';
    const at = post.at ? new Date(post.at) : null;
    const when = at && !isNaN(at.getTime())
      ? at.toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })
      : '';
    return html`<div class="job-post${post.status === 'error' ? ' failed' : ''}">
      <span class="fas fa-fw fa-robot" aria-hidden="true"></span>
      <a
        href="#"
        title="Open this Job in My Library"
        @click=${(e) => {
          e.preventDefault();
          bg.views.createTab(`nomad://library/jobs?id=${post.jobId}`, { setActive: true });
        }}
        >${post.title || 'A Job'}</a
      >
      <span>${post.status === 'error' ? 'failed' : 'posted'}${when ? ` · ${when}` : ''}</span>
    </div>`;
  }

  // The Jobs and secrets the assistant suggested in an answer (app/lib/ai-suggestions.ts), as
  // cards: the user makes one with a click. A card's `state` is kept with the answer.
  _renderSuggestions(m, i, live) {
    return html`<div class="suggest-cards">
      ${m.suggestions.map((raw, j) => {
        const s = cleanSuggestion(raw);
        if (!s) return '';
        const state = raw.state || {};
        return s.kind === 'job'
          ? this._renderJobCard(s, state, i, j, live)
          : this._renderSecretCard(s, state, m, i, j, live);
      })}
    </div>`;
  }

  _renderJobCard(s, state, i, j, live) {
    const extra = [
      ...s.grants.map((g) => ({ icon: 'fa-pen', text: `May change ${g}` })),
      ...s.secrets.map((n) => ({ icon: 'fa-key', text: html`May use your secret <code>${n}</code>` })),
      ...(s.postHere ? [{ icon: 'fa-comment', text: 'Posts each run in this chat' }] : []),
      ...(s.channel
        ? [{ icon: 'fa-hashtag', text: `Posts each run in #${s.channel.name}${s.channel.spaceName ? ` in ${s.channel.spaceName}` : ''}, as you` }]
        : []),
    ];
    if (!s.grants.length) extra.unshift({ icon: 'fa-eye', text: 'Only reads: changes nothing' });
    return html`<div class="suggest-card${state.dismissed ? ' dismissed' : ''}">
      <div class="suggest-kind"><span class="fas fa-fw fa-robot" aria-hidden="true"></span> Suggested Job</div>
      <div class="suggest-title">${s.title}</div>
      ${s.why ? html`<div class="suggest-why">${s.why}</div>` : ''}
      <div class="suggest-line"><span class="far fa-fw fa-clock" aria-hidden="true"></span> ${jobCardLine(s)}</div>
      ${extra.map((x) => html`<div class="suggest-line"><span class="fas fa-fw ${x.icon}" aria-hidden="true"></span> ${x.text}</div>`)}
      <details class="suggest-prompt">
        <summary><span class="fas fa-chevron-right chevron" aria-hidden="true"></span> What it does each run</summary>
        <div class="body">${s.prompt}</div>
      </details>
      ${state.error ? html`<div class="suggest-error"><span class="fas fa-fw fa-exclamation-circle"></span> ${state.error}</div>` : ''}
      <div class="suggest-actions">
        ${state.jobId
          ? html`<span class="suggest-done"><span class="fas fa-fw fa-check"></span> Created</span>
              <button
                class="suggest-btn"
                title="Open the Job in My Library → Jobs, to change or run it"
                @click=${() => bg.views.createTab(`nomad://library/jobs?id=${state.jobId}`, { setActive: true })}
              >
                Open in My Library
              </button>`
          : state.dismissed
            ? html`<span class="suggest-done muted">Not made</span>
                <button class="suggest-btn" title="Show the Create Job button again" @click=${() => this._setSuggestionState(i, j, {})}>Undo</button>`
            : html`<button
                  class="suggest-btn primary"
                  title="Make this Job as the card shows it"
                  ?disabled=${live || this.streaming || state.busy}
                  @click=${() => this._createSuggestedJob(i, j)}
                >
                  <span class="fas fa-fw fa-plus"></span> Create Job
                </button>
                <button class="suggest-btn" title="Don’t make this Job" ?disabled=${state.busy} @click=${() => this._setSuggestionState(i, j, { dismissed: true })}>
                  Not now
                </button>`}
      </div>
      ${state.jobId && state.missing?.length
        ? html`<div class="suggest-line muted">
            Add ${state.missing.map((n, k) => html`${k ? ', ' : ''}<code>${n}</code>`)} in My Library → Secrets so it can use
            ${state.missing.length === 1 ? 'it' : 'them'}.
          </div>`
        : ''}
    </div>`;
  }

  _renderSecretCard(s, state, m, i, j, live) {
    const added = !!this._secretKnown.get(s.name);
    if (!added && !this._secretKnown.has(s.name)) {
      // Not known yet: asked once, after this render.
      this._secretKnown.set(s.name, false);
      queueMicrotask(() => this._checkSecrets([s.name]));
    }
    // A Job made from a card in this answer that names this secret gets to use it.
    const job = (m.suggestions || []).find((x) => x?.kind === 'job' && x.state?.jobId && x.secrets?.includes(s.name));
    return html`<div class="suggest-card${state.dismissed && !added ? ' dismissed' : ''}">
      <div class="suggest-kind"><span class="fas fa-fw fa-key" aria-hidden="true"></span> Suggested secret</div>
      <div class="suggest-title"><code>${s.name}</code>${s.note ? html` <span class="suggest-note">· ${s.note}</span>` : ''}</div>
      ${s.why ? html`<div class="suggest-why">${s.why}</div>` : ''}
      <div class="suggest-line">
        <span class="fas fa-fw fa-globe" aria-hidden="true"></span>
        Sent only to ${s.hosts.length ? s.hosts.join(', ') : 'its own URL’s site'}, as ${s.where}
      </div>
      <div class="suggest-line muted">
        <span class="fas fa-fw fa-lock" aria-hidden="true"></span> You paste the key in My Library. The assistant never sees it.
      </div>
      <div class="suggest-actions">
        ${added
          ? html`<span class="suggest-done"><span class="fas fa-fw fa-check"></span> Saved in Secrets</span>`
          : state.dismissed
            ? html`<span class="suggest-done muted">Not added</span>
                <button class="suggest-btn" title="Show the Add secret button again" @click=${() => this._setSuggestionState(i, j, {})}>Undo</button>`
            : html`<button
                  class="suggest-btn primary"
                  title="Open My Library → Secrets with this secret filled in, to paste its value"
                  ?disabled=${live}
                  @click=${() => this._openSecretForm(s, i, j, job?.state?.jobId || null)}
                >
                  <span class="fas fa-fw fa-key"></span> ${state.opened ? 'Open Secrets again' : 'Add secret…'}
                </button>
                ${s.docs
                  ? html`<button
                      class="suggest-btn"
                      title=${`Open ${s.docs} in a new tab, to make the key`}
                      @click=${() => bg.views.createTab(s.docs, { setActive: true })}
                    >
                      Get a key <span class="fas fa-fw fa-external-link-alt"></span>
                    </button>`
                  : ''}
                <button class="suggest-btn" title="Don’t add this secret" @click=${() => this._setSuggestionState(i, j, { dismissed: true })}>
                  Not now
                </button>`}
      </div>
    </div>`;
  }

  // A card's state, kept on the answer and saved with the chat.
  async _setSuggestionState(i, j, state) {
    const msg = this.messages[i];
    if (!msg?.suggestions?.[j]) return;
    const suggestions = [...msg.suggestions];
    suggestions[j] = { ...suggestions[j], state };
    this.messages = [...this.messages];
    this.messages[i] = { ...msg, suggestions };
    if (!state.busy) await this._saveSession(this.sessionId, this.messages, this._sessionJob);
  }

  async _createSuggestedJob(i, j) {
    const raw = this.messages[i]?.suggestions?.[j];
    if (!raw || raw.state?.jobId) return;
    await this._setSuggestionState(i, j, { busy: true });
    try {
      const { state, ...suggestion } = raw;
      const res = await bg.aiShell.acceptSuggestion(suggestion, { chatId: this.sessionId });
      await this._setSuggestionState(i, j, { jobId: res.id, missing: res.missing || [] });
    } catch (e) {
      await this._setSuggestionState(i, j, { error: String(e?.message || e).replace(/^Error: /, '') });
    }
  }

  async _openSecretForm(s, i, j, job) {
    bg.views.createTab(secretFormUrl(s, { job }), { setActive: true });
    await this._setSuggestionState(i, j, { opened: true });
  }

  // Whether these secrets are saved (names only), for the secret cards' Saved line.
  async _checkSecrets(names) {
    try {
      const got = await bg.aiShell.secretStatus(names);
      const next = new Map(this._secretKnown);
      for (const [n, v] of Object.entries(got || {})) next.set(n, !!v);
      this._secretKnown = next;
    } catch {
      /* stays unknown */
    }
  }

  // Under a message: Copy, and on the last answer Regenerate (Retry after a failure), as Nuxt UI's
  // ChatMessage actions. Quiet until the message is hovered, except on the latest answer.
  _renderActions(m, i) {
    const latest = this._isLatestAnswer(i);
    const again = i === this.messages.length - 1 && this._canRegenerate();
    return html`<div
      class="msg-actions ${m.role}${latest ? ' latest' : ''}${this._copied === i ? ' copied' : ''}"
    >
      <button
        class="msg-action"
        title=${m.role === 'user'
          ? 'Copy your message'
          : m.role === 'error'
            ? 'Copy the error'
            : 'Copy the answer as Markdown'}
        @click=${() => this._copyMessage(m, i)}
      >
        ${this._copied === i
          ? html`<span class="fas fa-fw fa-check"></span> Copied`
          : html`<span class="far fa-fw fa-copy"></span> Copy`}
      </button>
      ${again
        ? html`<button
            class="msg-action"
            title=${m.role === 'error'
              ? 'Ask again, from your last message'
              : 'Write this answer again, from your last message'}
            @click=${this._regenerate}
          >
            <span class="fas fa-fw fa-redo"></span> ${m.role === 'error' ? 'Retry' : 'Regenerate'}
          </button>`
        : ''}
    </div>`;
  }

  // What the model thought, as Nuxt UI's ChatReasoning: open with a shimmering "Thinking…" while
  // it thinks, folded into "Thought for 4s" once it moves on.
  _renderReasoning(m, live) {
    const thinking = live && !!m.thinking;
    return html`<details class="reasoning${live ? ' live' : ''}" ?open=${thinking}>
      <summary>
        <span class="fas fa-fw fa-lightbulb"></span>
        ${thinking
          ? html`<span class="shimmer">Thinking…</span>`
          : html`<span>${thoughtLabel(m.thoughtMs)}</span>`}
        <span class="fas fa-chevron-right chevron"></span>
      </summary>
      <div class="body">${m.reasoning.trim()}</div>
    </details>`;
  }

  // An answer's steps, as Nuxt UI's ChatTool: open while the turn runs (a spinner and shimmering
  // words on a running step, a check or a cross once it ended), folded into one line ("Used 3
  // tools") once the answer is done. The user can open or fold it either way.
  _renderSteps(steps, live) {
    const running = live ? steps.findLast((x) => !x.done) : null;
    return html`<details class="steps" ?open=${live}>
      <summary>
        <span class="fas fa-fw fa-wrench"></span>
        ${running
          ? // Open, the list shows the running step; folded, the line does.
            html`<span class="shimmer when-open">Using tools…</span
              ><span class="shimmer when-closed">${running.label}</span>`
          : html`<span>${stepsLabel(steps)}</span>`}
        <span class="fas fa-chevron-right chevron"></span>
      </summary>
      <div class="steps-body">
        ${steps.map((x) => {
          const going = live && !x.done;
          const icon = going ? 'fa-spinner fa-spin' : x.error ? 'fa-times-circle' : 'fa-check';
          return html`<div
            class="activity-item${x.child ? ' child' : ''}${x.error ? ' failed' : ''}"
            title=${x.why || ''}
          >
            <span class="fas fa-fw ${icon}"></span>
            ${going ? html`<span class="shimmer">${x.label}</span>` : html`<span>${x.label}</span>`}
          </div>`;
        })}
      </div>
    </details>`;
  }

  // An answer is Markdown with OpenUI Lang programs fenced in it (ADR-0027); each program is drawn
  // by <nomad-genui>. A drawing with Query statements (a live card, shared/home-live.mjs) shows
  // the window's Space's data, as it will on the home page.
  _renderAnswer(text, streaming) {
    const segments = splitGenUi(text);
    if (!segments.some((s) => s.type === 'ui')) return unsafeHTML(mdToHtml(text));
    return segments.map((s) =>
      s.type === 'md'
        ? unsafeHTML(mdToHtml(s.text.trim()))
        : html`<div class="genui-block">
            <nomad-genui
              .source=${s.source}
              .streaming=${streaming && !s.closed}
              .disabled=${this.streaming}
              .live=${liveQuery}
              @genui-action=${this._onGenUiAction}
            ></nomad-genui>
            ${s.closed && !streaming ? this._renderPin(s.source) : ''}
          </div>`
    );
  }

  // Pin to Home under a finished drawing (ADR-0048): it becomes a card on the home page.
  _renderPin(source) {
    const state = this._pins.get(source);
    if (state?.error) {
      return html`<div class="genui-pin error" title=${state.error}>
        <span class="fas fa-fw fa-exclamation-circle"></span> Couldn’t pin it: ${state.error}
      </div>`;
    }
    if (state?.id) {
      return html`<button
        class="msg-action genui-pin pinned"
        title="Open your home page"
        @click=${() => bg.views.createTab('nomad://desktop/', { setActive: true })}
      >
        <span class="fas fa-fw fa-check"></span> Pinned to Home
      </button>`;
    }
    return html`<button
      class="msg-action genui-pin"
      title="Keep this on your home page as a card"
      ?disabled=${!!state?.busy}
      @click=${() => this._pinToHome(source)}
    >
      <span class="fas fa-fw fa-thumbtack"></span> Pin to Home
    </button>`;
  }

  async _pinToHome(source) {
    const set = (v) => {
      this._pins = new Map(this._pins).set(source, v);
    };
    set({ busy: true });
    try {
      const card = await bg.aiShell.pinToHome({ source, chatId: this.sessionId });
      set({ id: card.id });
    } catch (e) {
      set({ error: String(e?.message || e).replace(/^Error: /, '') });
    }
  }

  // A link in an answer: a page opens in a new tab next to this one, a Note, Job, Mod or the AI's
  // memory opens its nomad:// page (shared/item-links.mjs). The shell window never navigates itself.
  // A middle click opens it without leaving the tab the user is on.
  _onAnswerClick(e) {
    const a = e.composedPath().find((el) => el.tagName === 'A');
    if (!a || !this.renderRoot.contains(a)) return;
    e.preventDefault();
    if (e.type === 'auxclick' && e.button !== 1) return;
    const link = parseItemLink(a.getAttribute('href'));
    if (!link) return;
    bg.views.createTab(link.url, { setActive: e.type === 'click' && !e.metaKey && !e.ctrlKey });
  }

  // A Button or link in a drawn answer. @ToAssistant sends its message as the user's next one;
  // @OpenUrl opens a web or hyper:// page, or a link to one of the user's things, in a new tab. Only on a click, and never mid-turn.
  async _onGenUiAction(e) {
    for (const step of e.detail?.steps || []) {
      if (step.type === 'open_url') {
        // A web or hyper:// page, or one of the user's things (a Note, a Job, …).
        const link = parseItemLink(step.url);
        if (link) bg.views.createTab(link.url, { setActive: true });
      } else if (step.type === 'continue_conversation' && step.message.trim()) {
        if (this.streaming) return;
        this.draft = step.message.trim();
        await this._send();
      }
    }
  }

  // The last message, when it is a finished answer or a failure: its actions show without a hover.
  _isLatestAnswer(i) {
    return (
      i === this.messages.length - 1 && !this.streaming && this.messages[i].role !== 'user'
    );
  }

  // Where asking again starts: the user's last message (and any sent right before it, steered in),
  // and the messages before them. null when there is none.
  _retryBase() {
    const msgs = this.messages;
    let i = msgs.length - 1;
    while (i >= 0 && msgs[i].role !== 'user') i--;
    if (i < 0) return null;
    let j = i;
    while (j > 0 && msgs[j - 1].role === 'user') j--;
    const texts = msgs
      .slice(j, i + 1)
      .map((m) =>
        m.images?.length ? { content: (m.content || '').trim(), images: m.images } : (m.content || '').trim()
      )
      .filter(Boolean);
    return texts.length ? { before: msgs.slice(0, j), texts } : null;
  }

  // Regenerate (or Retry) the last answer. Not while a turn runs, and not over edits the answer
  // made and the user kept: its Checkpoint would go with it, so they Revert first.
  _canRegenerate() {
    if (this.streaming || this._followingJob) return false;
    const last = this.messages[this.messages.length - 1];
    if (!last || (last.role !== 'assistant' && last.role !== 'error')) return false;
    if (last.files?.length && !last.reverted) return false;
    return !!this._retryBase();
  }

  _lastFailed() {
    return this.messages[this.messages.length - 1]?.role === 'error' && this._canRegenerate();
  }

  async _regenerate() {
    if (!this._canRegenerate()) return;
    const base = this._retryBase();
    this.messages = base.before;
    await this._runTurn(base.texts);
  }

  // A prompt is copied as typed, an answer as the Markdown it arrived in.
  async _copyMessage(m, i) {
    await writeClipboard((m.content || '').trim());
    this._copied = i;
    clearTimeout(this._copiedTimer);
    this._copiedTimer = setTimeout(() => (this._copied = null), 1500);
  }

  // A message sent while the assistant works, until its next step reads it.
  // Send now stops what the assistant is doing at this moment, so it reads the message at once.
  // A message waiting while the assistant works. Text goes at its next step; one with pictures
  // when this answer ends, or at once with Send now, which stops the answer.
  _renderQueued(q) {
    const pictures = waitsForTurn(q);
    return html`
      ${pictures
        ? html`<div class="screenshots user queued">
            ${q.images.map((src, j) => html`<img class="screenshot" src=${src} alt="Your picture ${j + 1}" />`)}
          </div>`
        : ''}
      ${q.text ? html`<div class="msg user queued">${q.text}</div>` : ''}
      <div class="queued-note">
        ${q.now
          ? html`<span class="fas fa-fw fa-spinner fa-spin"></span> Sending now…`
          : this._followingJob
            ? html`<span class="far fa-fw fa-clock"></span> Sent when the Job is done`
            : html`<span class="far fa-fw fa-clock"></span>
              ${pictures ? 'Sent when the assistant is done' : 'Queued for the assistant\'s next step'}
              <button
                class="msg-action send-now"
                title=${pictures
                  ? 'Stop the assistant’s answer and send this now'
                  : 'Stop what the assistant is doing and send this now'}
                @click=${() => this._sendNow(q.id)}
              >
                <span class="fas fa-fw fa-paper-plane"></span> Send now
              </button>`}
        <button
          class="msg-action"
          title="Take back this message"
          aria-label="Take back this message"
          @click=${() => this._unqueue(q.id)}
        >
          <span class="fas fa-fw fa-times"></span>
        </button>
      </div>
    `;
  }

  _renderCheckpoint(m, i) {
    const n = m.files.length;
    return html`
      <div class="checkpoint ${m.reverted ? 'reverted' : ''}">
        <div class="checkpoint-header">
          <span class="fas fa-fw fa-file-alt"></span>
          <span class="label">${n === 1 ? '1 file changed' : `${n} files changed`}</span>
          ${m.reverted
            ? html`<span class="reverted-label">Reverted</span>`
            : html`<button
                class="revert-btn"
                @click=${() => this._revertTurn(i)}
                ?disabled=${this.streaming}
              >
                <span class="fas fa-undo"></span> Revert
              </button>`}
        </div>
        <div class="checkpoint-files">
          ${m.files.map(
            (f) => html`<div class="checkpoint-file" title=${f.drive ? f.drive + f.path : f.path}>
              <span class="fas fa-fw fa-${f.priorContent === null ? 'plus' : 'pen'}"></span>
              <span class="path">${f.path}</span>
              ${f.drive && f.drive !== this._driveBase
                ? html`<span class="checkpoint-drive"
                    >in
                    ${f.drive.replace(
                      /^hyper:\/\/([0-9a-f]{6})[0-9a-f]{58}$/i,
                      'hyper://$1…'
                    )}</span
                  >`
                : ''}
            </div>`
          )}
        </div>
      </div>
    `;
  }

  // — pictures —

  _hasDraft() {
    return !!this.draft.trim() || this._attachments.length > 0;
  }

  _pickImages() {
    this.renderRoot?.querySelector('.file-input')?.click();
  }

  async _onFilesPicked(e) {
    const input = e.target;
    const files = Array.from(input.files || []);
    input.value = '';
    await this._addImageFiles(files);
  }

  // A pasted picture (a screenshot, a copied image) is added. Text pastes as usual; a copied
  // picture that also carries text (an image copied from a page) adds the picture only.
  async _onPaste(e) {
    const files = Array.from(e.clipboardData?.files || []).filter(isImageFile);
    if (!files.length) return;
    e.preventDefault();
    await this._addImageFiles(files);
  }

  _isFileDrag(e) {
    return Array.from(e.dataTransfer?.types || []).includes('Files');
  }

  // A file dragged over the sidebar shows where to drop it. The shell window opens dropped files
  // as tabs (index.js), so a drop here stops there.
  _onDragEnter(e) {
    if (!this._isFileDrag(e)) return;
    e.preventDefault();
    this._dragDepth += 1;
    this._dropping = true;
  }

  _onDragOver(e) {
    if (!this._isFileDrag(e)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = !this.activeTab ? 'none' : 'copy';
  }

  _onDragLeave(e) {
    if (!this._isFileDrag(e)) return;
    this._dragDepth = Math.max(0, this._dragDepth - 1);
    if (!this._dragDepth) this._dropping = false;
  }

  async _onDrop(e) {
    if (!this._isFileDrag(e)) return;
    e.preventDefault();
    e.stopPropagation();
    this._dragDepth = 0;
    this._dropping = false;
    if (!this.activeTab || this._sessionsOpen) return;
    await this._addImageFiles(Array.from(e.dataTransfer.files || []));
  }

  async _addImageFiles(files) {
    if (!files.length || this._attaching) return;
    this._attaching = true;
    this._attachNote = '';
    try {
      const { urls, skipped } = await readImageFiles(files, roomFor(this._attachments.length));
      this._attachments = [...this._attachments, ...urls].slice(0, MAX_IMAGES);
      this._attachNote = skippedText(skipped);
    } finally {
      this._attaching = false;
    }
    await this.updateComplete;
    this.renderRoot?.querySelector('.input')?.focus();
  }

  _removeAttachment(i) {
    this._attachments = this._attachments.filter((_, j) => j !== i);
    this._attachNote = '';
  }

  _turnOnVision() {
    this._onVisionChange({ target: { checked: true } });
  }

  // — events —

  _onInput(e) {
    this.draft = e.target.value;
    this._dictation.edited(this.draft);
    this._autosize();
  }

  _onDictate() {
    this._dictNote = '';
    this._dictation.toggle();
    this.renderRoot?.querySelector('.input')?.focus();
  }

  _renderDictation() {
    const d = this._dictation;
    if (d.state === 'offer') {
      return html`<div class="attach-note dictation-offer" role="group" aria-label="Download speech recognition">
        <span class="fas fa-fw fa-microphone"></span>
        <span>
          ${d.offerText()}
          <span class="offer-actions">
            <button class="btn-small primary" @click=${() => d.answerOffer(true)}>Download</button>
            <button class="btn-small" @click=${() => d.answerOffer(false)}>Not now</button>
          </span>
        </span>
      </div>`;
    }
    if (!this._dictNote) return '';
    return html`<div class="attach-note warn">
      <span class="fas fa-fw fa-microphone-slash"></span>
      <span>${this._dictNote}</span>
      <button
        class="link-btn"
        title="Hide this note"
        aria-label="Hide this note"
        @click=${() => {
          this._dictNote = '';
          this.requestUpdate();
        }}
      >
        <span class="fas fa-times"></span>
      </button>
    </div>`;
  }

  // The input grows with its text, up to its CSS max-height, then scrolls.
  _autosize() {
    const el = this.renderRoot?.querySelector('.input');
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }

  async _useSuggestion(text) {
    this.draft = text;
    await this.updateComplete;
    const el = this.renderRoot.querySelector('.input');
    el?.focus();
    el?.setSelectionRange(text.length, text.length);
  }

  _onKeydown(e) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      this._send();
    }
  }

  async _send() {
    // Sending while dictating sends what was said, once its last words are in.
    if (this._dictation.active) await this._dictation.stop();
    const text = this.draft.trim();
    const images = this._attachments;
    if ((!text && !images.length) || !this.activeTab || this._attaching) return;
    // While a turn runs, text steers it; a message with pictures waits for it to end.
    if (this.streaming) return images.length ? this._queueForNextTurn(text, images) : this._steer(text);
    this.draft = '';
    this._attachments = [];
    this._attachNote = '';
    await this._runTurn([images.length ? { content: text, images } : text]);
  }

  // A message sent while the assistant works. bg's turn reads it at its next step: after the tool
  // it's running, or before it would stop (bg/ai/steering.mjs). Its `steer` event puts it in the
  // transcript. One it never reads is sent as the next turn when this one ends.
  async _steer(text) {
    const item = { id: `s_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`, text };
    this._queued = [...this._queued, item];
    this.draft = '';
    await this.updateComplete;
    this._autosize();
    this._scrollToBottom();
    // A Job's run can't be steered: the message waits for the run to end, then goes as the next turn.
    if (this._followingJob) return;
    try {
      await bg.aiShell.steer(this._turnId, item.id, text);
    } catch (e) {
      console.warn('[ai-sidebar] steer failed', e);
    }
  }

  // A message with pictures, sent while the assistant works. Steering takes text only, so it
  // waits in the queue and goes as the next turn when this one ends (lib/ai-images.ts afterTurn).
  async _queueForNextTurn(text, images) {
    const item = { id: `s_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`, text, images };
    this._queued = [...this._queued, item];
    this.draft = '';
    this._attachments = [];
    this._attachNote = '';
    await this.updateComplete;
    this._autosize();
    this._scrollToBottom();
  }

  async _sendNow(id) {
    const item = this._queued.find((q) => q.id === id);
    this._queued = this._queued.map((q) => (q.id === id ? { ...q, now: true } : q));
    // One with pictures can't go into this turn: the answer stops, and it goes as the next one.
    if (waitsForTurn(item)) {
      this._stopChat?.();
      return;
    }
    try {
      await bg.aiShell.steerNow(this._turnId, id);
    } catch (e) {
      console.warn('[ai-sidebar] send now failed', e);
    }
  }

  async _unqueue(id) {
    const item = this._queued.find((q) => q.id === id);
    this._queued = this._queued.filter((q) => q.id !== id);
    if (this._followingJob || waitsForTurn(item)) return;
    try {
      await bg.aiShell.unsteer(this._turnId, id);
    } catch {
      /* the turn ended; nothing to take back */
    }
  }

  async _runTurn(texts) {
    if (!texts.length || this.streaming || !this.activeTab) return;

    // Captured once, up front — this turn belongs to THIS session. A tab switch doesn't change
    // that (ADR-0021). The live this.messages only gets touched while isCurrent() holds; the turn
    // always keeps mutating its own local turnMessages regardless, and the final save (in
    // `finally`) always targets turnSessionId, never live state.
    const turnSessionId = this.sessionId;
    // The user just sent this: show the answer as it comes.
    this._followBottom();

    // Draft Mode (ADR-0012): the first time this conversation is used on a writable Drive, start
    // a Draft for it, so the agent's writes there stage privately — the user reviews the whole
    // Draft and Publishes/Discards.
    const tabDrive = this._writable ? this._driveBase : null;
    if (tabDrive && !this._draftDrives.has(tabDrive)) {
      this._draftDrives.add(tabDrive);
      try {
        await bg.fs.beginDraft(this._driveUrl);
      } catch (e) {
        console.warn('[ai-sidebar] beginDraft failed', e);
      }
    }

    // Each is the text the user sent, or { content, images } for a message with pictures.
    const messages = [
      ...this.messages,
      ...texts.map((t) =>
        typeof t === 'string' ? { role: 'user', content: t } : { role: 'user', content: t.content, images: t.images }
      ),
    ];
    // 'error' is a UI-only pseudo-role (a failed turn's bubble) — the runtime only accepts
    // system/user/assistant/tool/developer, so a past failure must never be replayed as history.
    // The user's pictures go too (an answer's screenshots don't); the oldest are left out once the
    // chat's pictures pass the budget (lib/ai-images.ts fitImages).
    const history = fitImages(
      mergeUserTurns(
        messages
          .filter((m) => m.role === 'user' || m.role === 'assistant')
          .map((m) =>
            m.role === 'user' && m.images?.length
              ? { role: m.role, content: m.content, images: m.images }
              : // A Job's post says whose it is (shared/ai-chats.mjs).
                { role: m.role, content: historyContent(m) }
          )
      )
    );
    // An earlier turn read the user's private data (ADR-0037).
    const privateData = messages.some((m) => m.privateData === true);
    await this._streamTurn({
      sessionId: turnSessionId,
      messages,
      tabDrive,
      open: (turnId) =>
        bg.aiShell.chat(history, {
          model: this._model || undefined,
          think: this._think,
          effort: this._think ? this._effort || undefined : undefined,
          allowVision: this._visionModel === true,
          auto: this._auto,
          turnId,
          // A page-action confirm can allow similar clicks for the rest of this chat.
          chatId: turnSessionId || undefined,
          privateData,
        }),
    });
  }

  // A Job's run the user watches (bg/ai/job-chat.js): the sidebar draws it like one of its own
  // turns, from the run's start. bg saves its chat; Stop ends the run.
  async _followJob(sessionId, messages) {
    if (this.streaming) return;
    await this._streamTurn({
      sessionId,
      messages,
      job: true,
      open: () => bg.aiShell.followJob(sessionId),
    });
  }

  // Draws one turn of session `sessionId` from the chat stream open(turnId) returns, after
  // `messages`. `job`: a Job's run (_followJob), which can't be steered, keeps no Checkpoint and
  // is saved by bg.
  async _streamTurn({ sessionId: turnSessionId, messages, open, tabDrive = null, job = false }) {
    const isCurrent = () => this.sessionId === turnSessionId;
    // The Job a session's chat belongs to stays on it when it's saved.
    const turnJob = isCurrent() ? this._sessionJob : null;
    this.streaming = true;
    this._followingJob = job;
    const turnId = `t_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    this._turnId = turnId;

    let turnMessages = messages;
    let assistantIdx = turnMessages.length;
    // one Checkpoint per assistant turn: files[] captures {path, priorContent}
    turnMessages = [...turnMessages, { role: 'assistant', content: '', reasoning: '', files: [] }];
    this.messages = turnMessages;
    await this.updateComplete;

    // Mirror the turn's local state into the live UI — but only while we're still looking at the
    // tab this turn started on; otherwise this.messages belongs to whatever tab is active now.
    const sync = () => {
      if (!isCurrent()) return;
      this.messages = turnMessages;
      this.requestUpdate();
    };

    // The answer being written, changed by `patch`.
    const patchAnswer = (patch) => {
      const cur = turnMessages[assistantIdx];
      if (!cur) return;
      turnMessages = [...turnMessages];
      turnMessages[assistantIdx] = { ...cur, ...patch };
    };
    // How long the model thinks, for "Thought for 4s" (shared/ai-steps.mjs). Each answer has its own.
    let clock = thinkClock();
    // The model did something other than think: a stretch of thinking, if any, ended.
    const stopThinking = () => {
      if (!clock.thinking) return;
      patchAnswer({ thinking: false, thoughtMs: clock.stop() });
    };

    const onToolEvent = (e) => {
      if (['start', 'end', 'detail', 'note'].includes(e.phase)) {
        // A step of the turn (AG-UI's TOOL_CALL_START / _END). A call made inside `execute` ends
        // before `execute` does, so several steps can run at once. A page action names the control
        // once it has found it ("Clicking button “Sign in”") with a `detail`. The answer keeps them.
        const cur = turnMessages[assistantIdx];
        const steps = applyToolEvent(cur?.steps || [], e);
        if (cur && steps !== cur.steps) {
          if (e.phase === 'start') stopThinking();
          patchAnswer({ steps });
        }
      } else if (e.phase === 'private') {
        // The turn read the user's private data (ADR-0037): the answer keeps it, so the chat's next
        // turn asks before sending a request to a site the user didn't name from its start.
        const msg = turnMessages[assistantIdx];
        if (msg && !msg.privateData) {
          turnMessages = [...turnMessages];
          turnMessages[assistantIdx] = { ...msg, privateData: true };
        }
      } else if (e.phase === 'write' && e.path && !job) {
        // Each file keeps its drive: the assistant can write to any drive the user names.
        const msg = turnMessages[assistantIdx];
        const drive = e.drive || tabDrive || this._driveBase;
        if (msg && !msg.files.some((f) => f.path === e.path && f.drive === drive)) {
          turnMessages = [...turnMessages];
          turnMessages[assistantIdx] = {
            ...msg,
            files: [...msg.files, { drive, path: e.path, priorContent: e.priorContent ?? null }],
          };
        }
      } else if (e.phase === 'suggest' && e.suggestion && !job) {
        // A Job or a secret the assistant suggests (app/lib/ai-suggestions.ts): a card under the
        // answer, kept with it.
        const msg = turnMessages[assistantIdx];
        const s = cleanSuggestion(e.suggestion);
        if (msg && s && (msg.suggestions || []).length < MAX_SUGGESTIONS) {
          turnMessages = [...turnMessages];
          turnMessages[assistantIdx] = { ...msg, suggestions: [...(msg.suggestions || []), s] };
        }
      } else if (e.phase === 'screenshot' && e.imageDataUrl) {
        // The model only gets a text description back from the tool call — show the actual
        // image to the human here, since otherwise nobody but the model ever sees it.
        const msg = turnMessages[assistantIdx];
        if (msg) {
          turnMessages = [...turnMessages];
          turnMessages[assistantIdx] = { ...msg, images: [...(msg.images || []), e.imageDataUrl] };
        }
      }
      sync();
    };

    const onReasoning = (chunk) => {
      const cur = turnMessages[assistantIdx];
      if (!cur) return;
      clock.think();
      patchAnswer({ reasoning: (cur.reasoning || '') + chunk, thinking: true });
      sync();
    };

    // The turn read messages the user sent while it ran: they go in the transcript where the model
    // read them, and what it writes from here on is a new answer (with its own Checkpoint).
    const onSteer = (e) => {
      const ids = Array.isArray(e?.ids) ? e.ids : [];
      const sent = (Array.isArray(e?.texts) ? e.texts : []).filter((t) => typeof t === 'string');
      if (this._turnId === turnId) this._queued = this._queued.filter((q) => !ids.includes(q.id));
      if (!sent.length) return;
      const cur = turnMessages[assistantIdx];
      const unused =
        cur &&
        cur.role === 'assistant' &&
        !(cur.content || '').trim() &&
        !(cur.reasoning || '').trim() &&
        !cur.files?.length &&
        !cur.images?.length;
      if (!unused) {
        stopThinking();
        if (cur.steps?.length) patchAnswer({ steps: finishSteps(cur.steps) });
      }
      turnMessages = unused ? turnMessages.slice(0, assistantIdx) : [...turnMessages];
      for (const content of sent) turnMessages.push({ role: 'user', content });
      assistantIdx = turnMessages.length;
      turnMessages.push({ role: 'assistant', content: '', reasoning: '', files: [] });
      clock = thinkClock();
      sync();
    };

    let stopped = false;
    let failed = false;
    let iterator = null;
    try {
      const eventTarget = fromEventStream(open(turnId));
      eventTarget.addEventListener('tool', (e) => onToolEvent(e));
      eventTarget.addEventListener('steer', (e) => onSteer(e));
      eventTarget.addEventListener('reasoning', (e) => onReasoning(e.text));
      iterator = streamToAsyncIterator(eventTarget);
      this._stopChat = () => {
        stopped = true;
        // Closing a Job's stream only stops following it: the run itself is told to stop.
        if (job) bg.aiShell.stopJob(turnSessionId).catch(() => {});
        iterator.return?.();
      };

      let lastPaint = performance.now();
      while (true) {
        const { value: chunk, done } = await iterator.next();
        if (done) break;
        stopThinking();
        const cur = turnMessages[assistantIdx];
        patchAnswer({
          content: (cur.content || '') + chunk,
          // Words arrived: the tools before them are done.
          ...(cur.steps?.length ? { steps: finishSteps(cur.steps) } : {}),
        });
        const now = performance.now();
        if (now - lastPaint >= 16) {
          sync();
          await this.updateComplete;
          await new Promise((r) => requestAnimationFrame(r));
          lastPaint = performance.now();
        }
      }
      sync();
      await this.updateComplete;
    } catch (err) {
      failed = true;
      if (!stopped) {
        const steps = savedSteps(finishSteps(turnMessages[assistantIdx]?.steps || []));
        turnMessages = [...turnMessages];
        turnMessages[assistantIdx] = {
          role: 'error',
          content: `Error: ${err.message}`,
          files: turnMessages[assistantIdx]?.files || [],
          // What it did before it failed.
          ...(steps.length ? { steps } : {}),
        };
      }
    } finally {
      iterator?.return?.();
      this._stopChat = null;
      // Messages the turn never read. After an answer they go as the next turn; after a Stop or an
      // error they go back in the input, pictures too, for the user to send or not
      // (lib/ai-images.ts afterTurn).
      const left = this._turnId === turnId ? this._queued : [];
      if (this._turnId === turnId) {
        this._queued = [];
        this._turnId = null;
      }
      if (isCurrent()) {
        this.streaming = false;
        this._followingJob = false;
      }
      // The turn's answers as they're kept: steps in their saved shape, how long each thought, no
      // live flags. (A steered turn wrote more than one.)
      stopThinking();
      turnMessages = turnMessages.map((m, i) => {
        if (i < messages.length || m.role !== 'assistant') return m;
        const { thinking, steps, ...settled } = m;
        const kept = savedSteps(finishSteps(steps || []));
        return kept.length ? { ...settled, steps: kept } : settled;
      });
      const cur = turnMessages[assistantIdx];
      if (stopped && cur && cur.role === 'assistant' && !cur.content) {
        turnMessages = [...turnMessages];
        turnMessages[assistantIdx] = { ...cur, content: '_Stopped._' };
      }
      sync();
      if (!job) await this._saveSession(turnSessionId, turnMessages, turnJob);
      // A Job posted in this chat while the answer was being written.
      if (this._pendingPosts?.length) {
        const posts = this._pendingPosts;
        this._pendingPosts = [];
        if (isCurrent()) await this._addPosts(posts);
      }
      // A Send now for pictures stopped this turn to send them, but not into another chat.
      const plan = afterTurn(isCurrent() ? left : left.map(({ now, ...q }) => q), {
        answered: !stopped && !failed && isCurrent(),
        room: roomFor(this._attachments.length),
      });
      if (plan && 'send' in plan) {
        this._runTurn(plan.send);
      } else if (plan) {
        const { text, images, dropped } = plan.back;
        this.draft = [text, this.draft.trim()].filter(Boolean).join('\n\n');
        if (images.length) this._attachments = [...this._attachments, ...images];
        if (dropped) this._attachNote = skippedText({ tooMany: dropped });
        await this.updateComplete;
        this._autosize();
      }
    }
  }

  _stop() {
    if (this._stopChat) this._stopChat();
  }

  async _addPosts(posts) {
    let next = this.messages;
    for (const p of posts) next = addJobPost(next, p);
    if (next === this.messages) return;
    this.messages = next;
    this._followBottom();
    await this._saveSession(this.sessionId, this.messages, this._sessionJob);
  }

  async _revertTurn(msgIndex) {
    const msg = this.messages[msgIndex];
    if (!msg || !msg.files || msg.reverted || this.streaming) return;
    const sessionId = this.sessionId;
    for (const f of [...msg.files].reverse()) {
      const base = f.drive;
      if (!base) continue;
      try {
        const fileUrl = base + f.path;
        const prior = f.priorContent;
        if (prior === null) {
          await bg.fs.unlink(fileUrl);
        } else if (typeof prior === 'string') {
          await bg.fs.writeFile(fileUrl, prior);
        } else if (prior && typeof prior.base64 === 'string') {
          // A binary file (bg/ai/drive-write.ts priorContent).
          await bg.fs.writeFile(fileUrl, prior.base64, { encoding: 'base64' });
        } else {
          // A binary file too big to keep in the chat: the drive's version history has it.
          console.warn('[ai-sidebar] revert skipped a large binary file', f.path);
          continue;
        }
        // Mirrors the 'write' tool-event tap in a live turn — lets editor/explorer reload the
        // affected buffer/listing after a revert, same as after the original write.
        await bg.aiShell.notifyAgentWroteFile(f.path, base);
      } catch (e) {
        console.error('[ai-sidebar] revert failed for', f.path, e);
      }
    }
    // Switched sessions mid-revert: the files were still restored above, but the live transcript
    // is another session now — leave it alone.
    if (this.sessionId !== sessionId) return;
    msg.reverted = true;
    this.messages = [...this.messages];
    await this._saveSession(sessionId, this.messages, this._sessionJob);
    this.requestUpdate();
  }

  _scrollToBottom() {
    const el = this.renderRoot?.querySelector('.messages');
    if (el) {
      el.scrollTop = el.scrollHeight;
      this._lastScrollTop = el.scrollTop;
    }
  }

  _followBottom() {
    this._atBottom = true;
    this._showJump = false;
  }

  // Near the bottom, the chat follows the answer again. Scrolling up stops it. Growing content
  // fires no scroll event, and a smooth scroll down (Jump) only moves down, so neither stops it.
  _onMessagesScroll(e) {
    const el = e.currentTarget;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
    if (near) this._atBottom = true;
    else if (el.scrollTop < this._lastScrollTop - 2) this._atBottom = false;
    this._lastScrollTop = el.scrollTop;
    const show = !near && !this._atBottom;
    if (show !== this._showJump) this._showJump = show;
  }

  _jumpToBottom() {
    const el = this.renderRoot?.querySelector('.messages');
    this._followBottom();
    el?.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  }
}

customElements.define('shell-window-ai-sidebar', ShellWindowAiSidebar);
