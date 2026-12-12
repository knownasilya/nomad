import { PERMS, PERM_ICONS, renderPermDesc, getPermId, getPermParam } from '../../lib/permissions';
import { LitElement, html, css } from 'lit';
import prettyHash from 'pretty-hash';
import * as bg from './bg-process-rpc';
import buttonsCSS from './buttons.css';
import { PRIVATE_GRANT_DURATIONS } from '../../lib/private-grant-durations.mjs';

const IS_DRIVE_KEY_REGEX = /^[0-9a-f]{64}$/i;

// A prompt the site didn't ask for: the user's own AI wants it (ADR-0037). The site in the tab may
// even be the one trying to talk the AI into it, so the usual "trust this page" line would mislead.
const AI_ASKS = {
  aiSendData: {
    lead: 'The AI assistant wants to:',
    caution: "Only click 'Allow' if you asked the assistant to use this site.",
  },
  // The AI using one of the user's secrets (ADR-0033): the site in the tab didn't ask for it.
  aiSecretUse: {
    lead: 'The AI assistant wants to:',
    caution: "Only click 'Allow' if you asked the assistant to use this secret.",
  },
  // createDrive (bg/ai/create-drive.mjs): the drive goes in the user's library, not the site's.
  aiCreateDrive: {
    lead: 'The AI assistant wants to:',
  },
  // runLinux (ADR-0050 amendment 1): a command in the user's own Linux machine, not the site's.
  aiLinuxRun: {
    lead: 'The AI assistant wants to:',
    caution: "Only click 'Allow' if you asked the assistant for this and the command looks right.",
  },
  // growLinuxMachine (ADR-0050 amendment 4): the user's own machine, not the site's.
  aiLinuxGrow: {
    lead: 'The AI assistant wants to:',
  },
  // A Job on a run the user watches (ADR-0038): the page may be the one asking it to go further.
  jobPage: {
    lead: 'Your AI Job wants to:',
    caution: "Only click 'Allow' if this Job should use this site by itself.",
  },
  // A risky click on such a run (aiPageAction with `job`).
  jobAction: {
    lead: 'Your AI Job wants to:',
    caution: "Only click 'Allow' if this Job should do this.",
  },
};

// The request an aiSendData or aiSecretUse prompt is for (egress.mjs requestPreview): one line with
// its method and URL, a warning when it sends one of the user's secrets, and the rest (the whole
// URL, headers, body, where each secret goes) behind Details so the prompt stays small.
const REQUEST_PERMS = new Set(['aiSendData', 'aiSecretUse']);

function requestOf(permId, opts) {
  const r = REQUEST_PERMS.has(permId) ? opts?.request : null;
  if (!r || typeof r !== 'object' || typeof r.url !== 'string') return null;
  // A URL secret is the whole URL: the request has none of its own.
  return r.url || r.secrets?.length ? r : null;
}

const count = (n) => Number(n || 0).toLocaleString();

function hasMore(r) {
  return r.url.length > 34 || r.urlLength || r.headers?.length || r.body != null || r.secrets?.length;
}

const codes = (names) => names.map((n, i) => html`${i ? ', ' : ''}<code>${n}</code>`);

// What the yes covers, in the prompt's own terms.
function coversText(permId, permParam, r) {
  if (permId === 'aiSecretUse') {
    const hosts = r.secretDetails?.find((d) => d.name === permParam)?.hosts || [];
    return `Allowing lets the AI use ${permParam} for the rest of this answer${
      hosts.length ? `, only with ${hosts.join(', ')}` : ''
    }.`;
  }
  return `Allowing covers every request to ${permParam} for the rest of this answer.`;
}

function renderRequest(r, { permId, permParam, onToggle }) {
  const verb = r.kind === 'tab' ? 'Open' : r.method || 'GET';
  const bodyLabel = { json: 'Body (JSON)', form: 'Body (form)' }[r.bodyType] || 'Body';
  const bodySize = r.bodyLength || (r.body || '').length;
  const secrets = r.secrets || [];
  const details = r.secretDetails || [];
  return html`<div class="request">
    <div class="request-line" title=${r.url || 'The URL is one of your secrets'}>
      <span class="method">${verb}</span
      ><span class="url ${r.url ? '' : 'none'}">${r.url || 'URL from your secret'}</span>
    </div>
    ${secrets.length
      ? html`<div class="secret-warning">
          <i
            class="fas fa-exclamation-triangle"
            role="img"
            title="This request sends a secret"
            aria-label="Warning: this request sends a secret"
          ></i>
          <span
            >Sends your ${secrets.length > 1 ? 'secrets' : 'secret'} ${codes(secrets)}. Open
            Details to see where.</span
          >
        </div>`
      : ''}
    ${hasMore(r)
      ? html`<details @toggle=${onToggle}>
          <summary>Details</summary>
          <dl>
            ${r.url
              ? html`<dt>${r.kind === 'tab' ? 'Opens a tab at' : 'URL'}</dt>
                  <dd><code class="block url">${r.url}${r.urlLength ? '…' : ''}</code></dd>
                  ${r.urlLength
                    ? html`<dd class="cut">
                        Showing ${count(r.url.length)} of ${count(r.urlLength)} characters
                      </dd>`
                    : ''}`
              : ''}
            ${r.headers?.length
              ? html`<dt>Headers</dt>
                  <dd>
                    <code class="block"
                      >${r.headers.map((h) => html`<div><b>${h.name}:</b> ${h.value}</div>`)}</code
                    >
                  </dd>`
              : ''}
            ${r.body != null
              ? html`<dt>${bodyLabel}, ${count(bodySize)} characters</dt>
                  <dd>
                    <pre class="block">${r.body}${r.bodyLength ? '\n…' : ''}</pre>
                  </dd>
                  ${r.bodyLength
                    ? html`<dd class="cut">Showing the first ${count(r.body.length)}</dd>`
                    : ''}`
              : ''}
            ${secrets.length
              ? html`<dt class="warn">
                    <i class="fas fa-exclamation-triangle" aria-hidden="true"></i> Your
                    ${secrets.length > 1 ? 'secrets' : 'secret'}
                  </dt>
                  ${secrets.map((name) => {
                    const d = details.find((x) => x.name === name);
                    return html`<dd class="secret">
                      <code>${name}</code>
                      ${d?.sentAs ? html`goes in ${d.sentAs}` : ''}${d?.hosts?.length
                        ? html`, only to ${d.hosts.join(', ')}`
                        : ''}.
                    </dd>`;
                  })}
                  <dd class="cut">Nomad adds the value; the AI never sees it.</dd>`
              : ''}
          </dl>
          <p class="covers">${coversText(permId, permParam, r)}</p>
        </details>`
      : ''}
  </div>`;
}

// The lengths a prompt offers in its "Allow for" select: the ones the asker listed in `durations`
// (minutes) that we have a label for, in our order. Only the private-drive guard offers them today.
function durationsOf(opts) {
  const want = Array.isArray(opts?.durations) ? opts.durations : [];
  return PRIVATE_GRANT_DURATIONS.filter((d) => want.includes(d.minutes));
}

// A label with `code` in backticks (a command the AI would run): the code as <code>.
function withCode(label) {
  const parts = String(label).split('`');
  if (parts.length < 3) return label;
  return parts.map((part, i) => (i % 2 ? html`<code>${part}</code>` : part));
}

// A Job's own click asks under aiPageAction with `job` set: it reads as the Job's, like jobPage.
// Any other prompt that says what the assistant is doing (`doing`, ADR-0055) is the assistant's,
// even one a site could ask too (modifyDrive): the site in the tab didn't ask for it.
const ASSISTANT_ASKS = {
  lead: 'The AI assistant wants to:',
  caution: "Only click 'Allow' if you asked the assistant for this.",
};
function aiAsk(permId, opts) {
  return (
    AI_ASKS[permId] ||
    (permId === 'aiPageAction' && opts?.job ? AI_ASKS.jobAction : null) ||
    (doingOf(opts) ? ASSISTANT_ASKS : null)
  );
}

// What the assistant says it is doing, one short line in its own words (bg/ai/auto-mode.ts).
function doingOf(opts) {
  const d = typeof opts?.doing === 'string' ? opts.doing.trim() : '';
  return d.length > 200 ? d.slice(0, 199) + '…' : d;
}

class PermPrompt extends LitElement {
  constructor() {
    super();
    this.resolve = null;
    this.url = null;
    this.permId = null;
    this.permParam = null;
    this.permOpts = null;
    this.isPermExperimental = false;
    this.allowSimilar = false;
    // With `wider` beside `similar`, the yes is one of three: 'once', 'similar' or 'wider'.
    this.keep = 'once';
    this.durations = [];
    this.duration = 0;

    // export interface
    window.isPromptActive = false;
    window.runPrompt = this.runPrompt.bind(this);
    window.clickAccept = () => this.shadowRoot.querySelector('.prompt-accept').click();
    window.clickReject = () => this.shadowRoot.querySelector('.prompt-reject').click();

    this.fetchBrowserInfo();
  }

  async fetchBrowserInfo() {
    // fetch platform information
    var { platform } = await bg.beakerBrowser.getInfo();
    window.platform = platform;
    if (platform === 'darwin') {
      document.body.classList.add('darwin');
    }
    if (platform === 'win32') {
      document.body.classList.add('win32');
    }
  }

  async runPrompt({ permission, url, opts, overFullscreen }) {
    window.isPromptActive = true;

    // lookup the perm description. auto-deny if it's not a known perm.
    this.url = url;
    // Over a page in fullscreen there's no location bar, so the prompt names the site itself.
    this.siteName = overFullscreen ? siteNameOf(url) : '';
    this.permId = getPermId(permission);
    this.permParam = getPermParam(permission);
    this.permOpts = opts || {};
    this.allowSimilar = false;
    this.keep = 'once';
    this.durations = durationsOf(this.permOpts);
    this.duration = this.durations[0]?.minutes || 0;
    const PERM = PERMS[this.permId];
    if (!PERM) return false;
    this.isPermExperimental = PERM.experimental;
    this.isPermDangerous = !!PERM.dangerous;

    // fetch dat title if needed
    if (!this.permOpts.title && IS_DRIVE_KEY_REGEX.test(this.permParam)) {
      let driveKey = this.permParam;
      let driveInfo;
      try {
        driveInfo = await bg.fs.getInfo(driveKey);
      } catch (e) {
        /* ignore */
      }
      this.permOpts.title =
        driveInfo && driveInfo.title ? driveInfo.title : prettyHash(this.permParam);
    }

    // create the prompt
    await this.requestUpdate();
    this.fitHeight();

    // setup promise
    return new Promise((resolve) => {
      this.resolve = resolve;
    }).then((v) => {
      window.isPromptActive = false;
      return v;
    });
  }

  render() {
    return html`
      <link rel="stylesheet" href="nomad://assets/font-awesome.css" />
      <div class="wrapper" @contextmenu=${this.onContextMenu}>
        ${doingOf(this.permOpts)
          ? html`<p class="doing">
              <i
                class="fas fa-robot"
                role="img"
                title="What the assistant says it is doing"
                aria-label="What the assistant says it is doing"
              ></i>
              <span>${doingOf(this.permOpts)}</span>
            </p>`
          : ''}
        <p>
          ${aiAsk(this.permId, this.permOpts)?.lead ||
          (this.siteName ? `${this.siteName} wants to:` : 'This site wants to:')}
        </p>
        <p class="perm">
          <i class="${PERM_ICONS[this.permId]}"></i>
          ${renderPermDesc({
            bg,
            html,
            url: this.url,
            permId: this.permId,
            permParam: this.permParam,
            permOpts: this.permOpts,
          })}
        </p>
        ${requestOf(this.permId, this.permOpts)
          ? renderRequest(requestOf(this.permId, this.permOpts), {
              permId: this.permId,
              permParam: this.permParam,
              onToggle: () => this.fitHeight(),
            })
          : ''}
        ${this.permOpts?.similar && this.permOpts?.wider
          ? html`<div class="keep" role="radiogroup" aria-label="How long to allow">
              ${[
                ['once', 'Only this time'],
                ['similar', this.permOpts.similar],
                ['wider', this.permOpts.wider],
              ].map(
                ([value, label]) => html`<label class="similar">
                  <input
                    type="radio"
                    name="keep"
                    value=${value}
                    .checked=${this.keep === value}
                    @change=${() => {
                      this.keep = value;
                    }}
                  />
                  <span>${withCode(label)}</span>
                </label>`
              )}
            </div>`
          : this.permOpts?.similar
          ? html`<label class="similar">
              <input
                type="checkbox"
                .checked=${this.allowSimilar}
                @change=${(e) => {
                  this.allowSimilar = e.target.checked;
                }}
              />
              <span>${withCode(this.permOpts.similar)}</span>
            </label>`
          : ''}
        ${this.durations.length
          ? html`<label class="duration">
              <span>Allow for</span>
              <select
                .value=${String(this.duration)}
                @change=${(e) => {
                  this.duration = Number(e.target.value);
                }}
              >
                ${this.durations.map(
                  (d) =>
                    html`<option value=${String(d.minutes)} ?selected=${d.minutes === this.duration}>
                      ${d.label}
                    </option>`
                )}
              </select>
            </label>
            <p class="duration-note">You can end it sooner in this site's Permissions.</p>`
          : ''}

        <div class="prompt-btns">
          <button class="btn prompt-reject" @click=${this.onClickDecision(false)}>Block</button>
          <button class="btn primary prompt-accept" @click=${this.onClickDecision(true)}>
            Allow
          </button>
        </div>

        ${this.isPermExperimental
          ? html` <div class="perm-experimental">
              <i class="fa fa-info-circle"></i>
              <span
                >This page is requesting an experimental feature. Only click 'Allow' if you trust
                this page.</span
              >
            </div>`
          : ''}
        ${this.isPermDangerous
          ? html` <div class="perm-experimental">
              <i class="fa fa-info-circle"></i>
              <span
                >${aiAsk(this.permId, this.permOpts)?.caution || "Only click 'Allow' if you trust this page."}</span
              >
            </div>`
          : ''}
      </div>
    `;
  }

  // The prompt's window is as tall as what it shows: again when Details opens or closes.
  fitHeight() {
    var height = this.shadowRoot.querySelector('div').clientHeight | 0;
    bg.permPrompt.resizeSelf({ height });
  }

  onContextMenu(e) {
    e.preventDefault(); // disable context menu
  }

  // Allow with "allow similar" checked answers 'similar' (page control, ADR-0028). With a `wider`
  // choice too, Allow answers the choice picked: 'similar', 'wider', or true for only this time
  // (a Linux command, bg/ai/linux-run.ts). Allow on a prompt with an "Allow for" select answers the
  // minutes picked (private-drive-guard.ts).
  onClickDecision(v) {
    return (e) => {
      if (v && this.durations.length) return this.resolve(this.duration || true);
      if (this.permOpts?.similar && this.permOpts?.wider) {
        return this.resolve(v && this.keep !== 'once' ? this.keep : v);
      }
      this.resolve(v && this.allowSimilar ? 'similar' : v);
    };
  }
}
PermPrompt.styles = [
  buttonsCSS,
  css`
    .wrapper {
      padding: 16px;
    }

    a {
      cursor: pointer;
      color: blue;
    }

    a:hover {
      text-decoration: underline;
    }

    p {
      margin-top: 0;
      font-weight: 500;
      font-size: 12.5px;
      word-break: break-word;
    }

    p.perm {
      font-weight: 400;
    }

    /* The assistant's own few words on what it is doing: first, small and quiet. */
    p.doing {
      display: flex;
      align-items: baseline;
      gap: 6px;
      margin: -2px 0 10px;
      padding-bottom: 8px;
      border-bottom: 1px solid #e6e6e8;
      font-weight: 400;
      font-size: 12px;
      line-height: 1.35;
      color: #555;
    }

    p.doing i {
      flex: none;
      color: #2864dc;
      font-size: 11.5px;
    }

    p.perm::first-letter {
      text-transform: uppercase;
    }

    p.perm i {
      margin-right: 3px;
      color: #777;
      font-size: 13px;
    }

    .perm-experimental {
      display: flex;
      background: #dfe8fa;
      color: #335291;
      font-size: 12.5px;
      padding: 10px;
      margin: 15px -15px -15px;
    }

    .perm-experimental i {
      color: #335291;
      padding-right: 8px;
      padding-top: 5px;
    }

    .similar {
      display: flex;
      align-items: flex-start;
      gap: 6px;
      margin: -4px 0 12px;
      font-size: 12px;
      line-height: 1.35;
      cursor: pointer;
    }

    .similar input {
      margin: 1px 0 0;
    }

    .keep {
      margin: -4px 0 12px;
    }

    .keep .similar {
      margin: 0 0 6px;
    }

    .similar code {
      font-size: 11.5px;
      padding: 0 3px;
      border-radius: 3px;
      background: rgba(0, 0, 0, 0.06);
      word-break: break-all;
    }

    .duration {
      display: flex;
      align-items: center;
      gap: 8px;
      margin: -4px 0 12px;
      font-size: 12px;
    }

    .duration-note {
      margin: -6px 0 12px;
      font-weight: 400;
      font-size: 11.5px;
      color: #777;
    }

    .duration select {
      font: inherit;
      font-size: 12px;
      padding: 3px 6px;
      border: 1px solid #ccc;
      border-radius: 3px;
      background: #fff;
      color: inherit;
    }

    .duration select:focus-visible {
      outline: 2px solid #2864dc;
      outline-offset: 1px;
    }

    .plan-steps {
      margin: 6px 0;
      padding-left: 22px;
      max-height: 180px;
      overflow-y: auto;
    }

    .plan-steps li {
      margin: 2px 0;
    }

    .plan-what,
    .plan-note {
      color: #777;
    }

    .plan-note {
      display: block;
      font-size: 11.5px;
    }

    .grow-reason {
      display: block;
      margin: 0 0 6px;
      font-style: italic;
    }

    .prompt-btns {
      text-align: right;
    }

    .request {
      margin: -4px 0 12px;
      font-size: 12px;
    }

    .request-line {
      display: flex;
      align-items: baseline;
      gap: 6px;
      padding: 5px 7px;
      border: 1px solid #ddd;
      border-radius: 3px;
      background: #f7f7f8;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 11.5px;
    }

    .request-line .method {
      flex: none;
      font-weight: 600;
      color: #555;
    }

    .request-line .url {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    details {
      margin-top: 6px;
    }

    summary {
      cursor: pointer;
      color: #555;
      user-select: none;
      width: max-content;
    }

    summary:focus-visible {
      outline: 2px solid #2864dc;
      outline-offset: 2px;
      border-radius: 2px;
    }

    dl {
      margin: 6px 0 0;
    }

    dt {
      margin-top: 8px;
      color: #666;
      font-size: 11.5px;
    }

    dd {
      margin: 3px 0 0;
    }

    dd.cut,
    .covers {
      color: #777;
      font-size: 11.5px;
    }

    .covers {
      margin: 8px 0 0;
      font-weight: 400;
    }

    .block {
      display: block;
      margin: 0;
      padding: 5px 7px;
      max-height: 120px;
      overflow: auto;
      border: 1px solid #e3e3e3;
      border-radius: 3px;
      background: #f7f7f8;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 11px;
      line-height: 1.4;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }

    code.block.url {
      word-break: break-all;
    }

    code.block div + div {
      margin-top: 2px;
    }

    .request-line .url.none {
      font-family: inherit;
      font-style: italic;
      color: #666;
    }

    .secret-warning {
      display: flex;
      align-items: baseline;
      gap: 6px;
      margin-top: 6px;
      padding: 5px 7px;
      border: 1px solid #f0d58c;
      border-radius: 3px;
      background: #fff8e1;
      color: #6b4e00;
      line-height: 1.35;
    }

    .secret-warning i,
    dt.warn i {
      color: #c58a00;
    }

    dd.secret {
      line-height: 1.4;
    }

    @media (prefers-color-scheme: dark) {
      a {
        color: #8ab4f8;
      }

      p.doing {
        color: #bbb;
        border-bottom-color: #3a3a3e;
      }

      p.doing i {
        color: #8ab4f8;
      }

      p.perm i,
      .duration-note,
      .plan-what,
      .plan-note,
      summary,
      dt,
      dd.cut,
      .covers,
      .request-line .method {
        color: #aaa;
      }

      .request-line,
      .block {
        background: #232325;
        border-color: #4a4a4e;
      }

      .similar code {
        background: rgba(255, 255, 255, 0.1);
      }

      summary:focus-visible,
      .duration select:focus-visible {
        outline-color: #8ab4f8;
      }

      .duration select {
        background: #232325;
        border-color: #4a4a4e;
        color: #ddd;
        color-scheme: dark;
      }

      .request-line .url.none {
        color: #aaa;
      }

      .secret-warning {
        background: #3a3120;
        border-color: #6b5520;
        color: #f1d9a0;
      }

      .secret-warning i,
      dt.warn i {
        color: #f0b429;
      }

      .perm-experimental,
      .perm-experimental i {
        background: #2a3550;
        color: #b9c9ee;
      }

      code {
        color: #ddd;
      }
    }

    .prompt-btns button {
      margin-left: 5px;
    }
  `,
];

customElements.define('perm-prompt', PermPrompt);

// The site's host for the prompt's lead line ('example.com wants to:'), or '' when there's none.
function siteNameOf(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'hyper:' && u.hostname.length === 64 ? prettyHash(u.hostname) : u.hostname;
  } catch {
    return '';
  }
}
