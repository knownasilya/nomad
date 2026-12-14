// My Library → Sharing, in a shared Space (#302, ADR-0057):
//  - <space-apps-access>: who edits each app (drive) of the Space. An owner picks a level for
//    everyone who can edit the Space and, where it differs, for each of them.
//  - <space-proposals>: changes sent for approval. Someone who edits the app reviews each file and
//    publishes or declines; the sender sees theirs, withdraws one, or reopens a declined one as a Draft.
// Rules: shared/space-apps.mjs (levels copied below); I/O: bg/hyper/space-apps.ts.
import { LitElement, html, css } from 'nomad://app-stdlib/vendor/lit-element/lit-element.js';
import { repeat } from 'nomad://app-stdlib/vendor/lit-element/lit-html/directives/repeat.js';
import * as toast from 'nomad://app-stdlib/js/com/toast.js';
import sharingCSS from '../../css/views/sharing.css.js';

// Keep equal to APP_LEVELS / LEVEL_LABELS in shared/space-apps.mjs (tests/unit/space-apps.test.js).
export const LEVELS = ['edit', 'approve', 'view'];
export const LEVEL_LABELS = { edit: 'Can edit', approve: 'Edits need approval', view: 'Can view' };

const extraCSS = css`
  .app-row {
    flex-wrap: wrap;
  }
  .people {
    flex-basis: 100%;
    margin: 8px 0 2px 30px;
    display: grid;
    grid-template-columns: minmax(120px, max-content) max-content;
    gap: 6px 14px;
    align-items: center;
    font-size: 13px;
  }
  select {
    font: inherit;
    font-size: 13px;
    padding: 4px 6px;
    border-radius: 6px;
    border: 1px solid var(--border-color--default);
    background: var(--bg-color--default);
    color: var(--text-color--default);
  }
  .files {
    flex-basis: 100%;
    margin: 8px 0 2px 30px;
  }
  .file {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 4px 0;
    font-size: 13px;
  }
  .file code {
    font-family: var(--code-font);
    font-size: 12px;
  }
  .op {
    font-size: 11px;
    padding: 1px 6px;
    border-radius: 8px;
    background: var(--bg-color--semi-light);
    color: var(--text-color--light);
  }
  .op.del {
    color: var(--red, #c33);
  }
  pre {
    margin: 4px 0 10px;
    max-height: 320px;
    overflow: auto;
    padding: 8px 10px;
    border-radius: 6px;
    border: 1px solid var(--border-color--very-light);
    background: var(--bg-color--light);
    font-family: var(--code-font);
    font-size: 12px;
    line-height: 1.45;
    white-space: pre-wrap;
    word-break: break-word;
  }
  .row.focus {
    box-shadow: inset 3px 0 0 var(--blue, #2864dc);
  }
  .status-approved {
    color: var(--green, #1f9d4d);
  }
  .status-declined {
    color: var(--red, #c33);
  }
`;

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

export class SpaceAppsAccess extends LitElement {
  static get properties() {
    return {
      state: { type: Object },
      open: { type: String }, // the app whose people are shown
      busy: { type: Boolean },
    };
  }

  static get styles() {
    return [sharingCSS, extraCSS];
  }

  constructor() {
    super();
    this.state = undefined;
    this.open = '';
    this.busy = false;
    const m = /^#app=([0-9a-f]{64})$/.exec(location.hash || '');
    if (m) this.open = m[1];
    this.load();
    try {
      nomad.vault.watchSpaceShare().addEventListener('changed', () => this.load());
    } catch {}
  }

  async load() {
    try {
      this.state = await nomad.vault.listAppAccess();
    } catch {
      this.state = null;
    }
  }

  async save(app, next) {
    this.busy = true;
    try {
      await nomad.vault.setAppAccess(`hyper://${app.drive}/`, next);
      toast.create(`Saved who edits ${app.title}`);
      await this.load();
    } catch (e) {
      toast.create(e.message || String(e), 'error');
    } finally {
      this.busy = false;
    }
  }

  summary(app) {
    const own = Object.keys(app.members || {}).length;
    return `People who can edit the Space: ${LEVEL_LABELS[app.everyone]}${own ? ` · ${plural(own, 'exception', 'exceptions')}` : ''}`;
  }

  render() {
    const st = this.state;
    if (!st || !st.apps?.length) return '';
    return html`
      <link rel="stylesheet" href="nomad://app-stdlib/css/fontawesome.css" />
      <h3 class="section-title"><span class="fas fa-fw fa-th-large"></span> Who edits each app</h3>
      <div class="list">
        ${repeat(
          st.apps,
          (a) => a.drive,
          (a) => html`
            <div class="row app-row">
              <span class="fas fa-fw fa-folder"></span>
              <div class="meta">
                <div class="title">${a.title}</div>
                <div class="sub">
                  ${st.canChange ? this.summary(a) : html`You: ${LEVEL_LABELS[a.mine]}`}
                </div>
              </div>
              ${st.canChange
                ? html`<div class="actions">
                    <select
                      aria-label="Who edits ${a.title}"
                      title="What people who can edit the Space can do in ${a.title}"
                      .value=${a.everyone}
                      ?disabled=${this.busy}
                      @change=${(e) => this.save(a, { everyone: e.target.value, members: a.members })}
                    >
                      ${LEVELS.map((l) => html`<option value=${l} ?selected=${l === a.everyone}>${LEVEL_LABELS[l]}</option>`)}
                    </select>
                    ${st.editors.length
                      ? html`<button
                          class="icon"
                          title=${this.open === a.drive ? 'Hide people' : 'Set it for each person'}
                          aria-label=${this.open === a.drive ? 'Hide people' : `Set who edits ${a.title} for each person`}
                          @click=${() => (this.open = this.open === a.drive ? '' : a.drive)}
                        >
                          <span class="fas fa-fw fa-${this.open === a.drive ? 'chevron-up' : 'user-cog'}"></span>
                        </button>`
                      : ''}
                  </div>`
                : ''}
              ${st.canChange && this.open === a.drive
                ? html`<div class="people">
                    ${st.editors.map(
                      (m) => html`
                        <span>${m.name}${m.me ? ' (you)' : ''}</span>
                        <select
                          aria-label="What ${m.name} can do in ${a.title}"
                          title="What ${m.name} can do in ${a.title}"
                          ?disabled=${this.busy}
                          @change=${(e) => {
                            const members = { ...(a.members || {}) };
                            if (e.target.value === '') delete members[m.memberId];
                            else members[m.memberId] = e.target.value;
                            this.save(a, { everyone: a.everyone, members });
                          }}
                        >
                          <option value="" ?selected=${!a.members?.[m.memberId]}>Same as everyone (${LEVEL_LABELS[a.everyone]})</option>
                          ${LEVELS.map(
                            (l) => html`<option value=${l} ?selected=${a.members?.[m.memberId] === l}>${LEVEL_LABELS[l]}</option>`
                          )}
                        </select>
                      `
                    )}
                    <span class="sub" style="grid-column: 1 / -1">
                      Owners always edit. People who can only view the Space only view its apps.
                    </span>
                  </div>`
                : ''}
            </div>
          `
        )}
      </div>
    `;
  }
}
customElements.define('space-apps-access', SpaceAppsAccess);

export class SpaceProposals extends LitElement {
  static get properties() {
    return {
      state: { type: Object },
      open: { type: String }, // the proposal whose files are shown
      files: { type: Object }, // `${id}:${path}` -> nomad.vault.proposalFile() result
      busy: { type: String },
    };
  }

  static get styles() {
    return [sharingCSS, extraCSS];
  }

  constructor() {
    super();
    this.state = undefined;
    this.files = {};
    this.busy = '';
    const m = /^#proposal=([0-9a-z]+)$/.exec(location.hash || '');
    this.open = m ? m[1] : '';
    this.load();
    try {
      nomad.vault.watchSpaceShare().addEventListener('changed', () => this.load());
    } catch {}
  }

  async load() {
    try {
      this.state = await nomad.vault.listProposals();
    } catch {
      this.state = { incoming: [], mine: [] };
    }
  }

  updated(changed) {
    if (changed.has('state') && this.open && !this._scrolled) {
      const el = this.shadowRoot.querySelector('.row.focus');
      if (el) {
        el.scrollIntoView({ block: 'center' });
        this._scrolled = true;
      }
    }
  }

  async showFile(p, path) {
    const key = p.id + ':' + path;
    if (this.files[key]) {
      const { [key]: _, ...rest } = this.files;
      this.files = rest;
      return;
    }
    try {
      this.files = { ...this.files, [key]: await nomad.vault.proposalFile(p.id, path) };
    } catch (e) {
      toast.create(e.message || String(e), 'error');
    }
  }

  async act(p, fn, okMsg) {
    this.busy = p.id;
    try {
      await fn();
      if (okMsg) toast.create(okMsg, 'success');
      await this.load();
    } catch (e) {
      toast.create(e.message || String(e), 'error');
    } finally {
      this.busy = '';
    }
  }

  renderFiles(p) {
    return html`<div class="files">
      ${p.changes.map((c) => {
        const f = this.files[p.id + ':' + c.path];
        return html`
          <div class="file">
            <span class="op ${c.op}">${c.op === 'del' ? 'Deleted' : 'Changed'}</span>
            <code>${c.path}</code>
            ${c.op === 'put' && p.status === 'open'
              ? html`<button class="link-btn" @click=${() => this.showFile(p, c.path)}>${f ? 'Hide' : 'Show'}</button>`
              : ''}
          </div>
          ${f
            ? f.text != null
              ? html`<pre aria-label="New ${c.path}">${f.text}</pre>
                  ${f.current != null && f.current !== f.text
                    ? html`<details>
                        <summary class="sub">What it says now</summary>
                        <pre aria-label="Current ${c.path}">${f.current}</pre>
                      </details>`
                    : !f.existed
                    ? html`<div class="sub">A new file.</div>`
                    : ''}`
              : html`<div class="sub">${Math.ceil(f.size / 1024)} KB, not text.</div>`
            : ''}
        `;
      })}
    </div>`;
  }

  render() {
    const st = this.state;
    if (!st) return '';
    const { incoming = [], mine = [] } = st;
    if (!incoming.length && !mine.length) return '';
    return html`
      <link rel="stylesheet" href="nomad://app-stdlib/css/fontawesome.css" />
      ${incoming.length
        ? html`
            <h3 class="section-title attention"><span class="fas fa-fw fa-bell"></span> Changes waiting for approval</h3>
            <div class="list">
              ${repeat(
                incoming,
                (p) => p.id,
                (p) => html`
                  <div class="row app-row ${this.open === p.id ? 'focus' : ''}">
                    <span class="fas fa-fw fa-paper-plane"></span>
                    <div class="meta">
                      <div class="title">${p.name || 'Someone'} sent changes to ${p.title || 'a drive'}</div>
                      <div class="sub">
                        ${p.note ? html`“${p.note}” · ` : ''}${plural(p.changes.length, 'file', 'files')}
                        ${p.canAnswer ? '' : ' · Publish them from a computer that writes this drive.'}
                      </div>
                    </div>
                    <div class="actions">
                      <button
                        class="icon"
                        title=${this.open === p.id ? 'Hide the files' : 'Show the files'}
                        aria-label=${this.open === p.id ? 'Hide the files' : 'Show the files'}
                        @click=${() => (this.open = this.open === p.id ? '' : p.id)}
                      >
                        <span class="fas fa-fw fa-${this.open === p.id ? 'chevron-up' : 'list'}"></span>
                      </button>
                      <button
                        ?disabled=${this.busy === p.id}
                        @click=${() => this.act(p, () => nomad.vault.answerProposal(p.id, { approve: false }), 'Declined')}
                      >
                        Decline
                      </button>
                      ${p.canAnswer
                        ? html`<button
                            class="primary"
                            ?disabled=${this.busy === p.id}
                            @click=${() => this.act(p, () => nomad.vault.answerProposal(p.id, { approve: true }), 'Published')}
                          >
                            Publish
                          </button>`
                        : ''}
                    </div>
                    ${this.open === p.id ? this.renderFiles(p) : ''}
                  </div>
                `
              )}
            </div>
          `
        : ''}
      ${mine.length
        ? html`
            <h3 class="section-title"><span class="fas fa-fw fa-paper-plane"></span> Changes you sent</h3>
            <div class="list">
              ${repeat(
                mine,
                (p) => p.id,
                (p) => html`
                  <div class="row app-row">
                    <span class="fas fa-fw fa-${p.status === 'approved' ? 'check' : p.status === 'declined' ? 'times' : 'hourglass-half'} status-${p.status}"></span>
                    <div class="meta">
                      <div class="title">${p.title || 'A drive'}: ${plural(p.changes.length, 'file', 'files')}</div>
                      <div class="sub">
                        ${p.status === 'open'
                          ? 'Waiting for someone who can edit it'
                          : p.status === 'approved'
                          ? `Published${p.answeredByName ? ` by ${p.answeredByName}` : ''}`
                          : `Declined${p.answeredByName ? ` by ${p.answeredByName}` : ''}${p.reason ? `: “${p.reason}”` : ''}`}
                      </div>
                    </div>
                    <div class="actions">
                      ${p.status === 'open'
                        ? html`<button
                            ?disabled=${this.busy === p.id}
                            title="Take them back into your Draft"
                            @click=${() => this.act(p, () => nomad.vault.withdrawProposal(p.id), 'Back in your Draft')}
                          >
                            Withdraw
                          </button>`
                        : p.status === 'declined'
                        ? html`<button
                            ?disabled=${this.busy === p.id}
                            title="Put these changes back in your Draft to work on them"
                            @click=${() => this.act(p, () => nomad.vault.reopenProposal(p.id), 'Back in your Draft')}
                          >
                            Reopen as Draft
                          </button>`
                        : ''}
                    </div>
                  </div>
                `
              )}
            </div>
          `
        : ''}
    `;
  }
}
customElements.define('space-proposals', SpaceProposals);
