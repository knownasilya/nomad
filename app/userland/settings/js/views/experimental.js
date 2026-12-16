import { LitElement, html, svg, css } from 'lit';
import generalCSS from '../../css/views/general.css.js';
import * as toast from '../../../app-stdlib/js/com/toast.js';

// Settings → Experimental: features that are off until the user turns them on: the drive editor as
// VS Code's workbench (`editor_vscode`, app/userland/editor/vscode-src/), and the Linux machine
// (ADR-0050): a small Linux that runs inside Nomad, for the drive terminal's `linux` command. There
// can be several (amendment 7): each is a card, one open at a time, with its own size, internet,
// graphs and buttons; New machine makes another.

const STATE_TEXT = {
  off: 'Off',
  missing: 'Not downloaded yet',
  downloading: 'Downloading',
  stopped: 'Ready',
  starting: 'Starting',
  running: 'Running',
  error: 'Something went wrong',
};

// The sizes the machine can have (app/bg/machines/resources.ts).
const MEMORY_CHOICES_MIB = [512, 1024, 2048, 3072, 4096];
const CPU_CHOICES = [1, 2, 4, 6, 8, 12, 16];
const DISK_CHOICES_GIB = [4, 8, 16, 32, 64, 128];
const GIB = 1024 * 1024 * 1024;

const memoryText = (mib) =>
  mib < 1024 ? `${mib} MB` : `${+(mib / 1024).toFixed(1)} GB`;
const cpuText = (n) => `${n} processor${n === 1 ? '' : 's'}`;

// Memory and disk use, from MiB.
const mibText = (mib) =>
  mib < 1
    ? `${Math.round(mib * 1024)} KB`
    : mib < 1024
      ? `${Math.round(mib)} MB`
      : `${(mib / 1024).toFixed(1)} GB`;
const pctText = (v) => `${Math.round(v)}%`;

// The graphs' drawing box (scaled to the panel's width).
const CHART_W = 300;
const CHART_H = 64;

function sizeText(bytes) {
  if (!bytes) return 'nothing';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (bytes < 1024 * 1024 * 1024)
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

class ExperimentalSettingsView extends LitElement {
  static get properties() {
    return {
      machine: { type: Object },
      vscodeEditor: { type: Boolean },
      busy: { type: String },
      usage: { type: Object },
      openId: { type: String },
      creating: { type: Object },
      renaming: { type: String },
    };
  }

  static get styles() {
    return [
      generalCSS,
      css`
        .intro {
          color: var(--text-color--light);
          margin: 0 0 16px;
          line-height: 1.5;
        }
        h2 .tag {
          font-size: 11px;
          font-weight: 500;
          letter-spacing: 0.3px;
          text-transform: uppercase;
          padding: 2px 6px;
          margin-left: 6px;
          border-radius: 4px;
          vertical-align: middle;
          color: var(--text-color--light);
          border: 1px solid var(--border-color--default);
        }
        label {
          display: block;
          margin: 10px 0;
          line-height: 1.5;
        }
        label .hint {
          display: block;
          margin-left: 22px;
          color: var(--text-color--light);
        }
        .status {
          display: flex;
          align-items: center;
          gap: 8px;
          margin: 14px 0 10px;
          padding: 10px 12px;
          border-radius: 4px;
          background: var(--bg-color--secondary);
          border: 1px solid var(--border-color--light);
        }
        .status .dot {
          flex: none;
          width: 8px;
          height: 8px;
          border-radius: 50%;
          background: var(--text-color--pretty-light);
        }
        .status.running .dot,
        .status.stopped .dot {
          background: var(--green, #2ca24f);
        }
        .status.starting .dot,
        .status.downloading .dot {
          background: var(--blue);
        }
        .status.error .dot {
          background: var(--red, #d93229);
        }
        .status .what {
          flex: 1;
          min-width: 0;
        }
        .status .what small {
          display: block;
          color: var(--text-color--light);
        }
        .actions {
          display: flex;
          flex-wrap: wrap;
          gap: 8px;
          margin: 10px 0 4px;
        }
        .ports {
          list-style: none;
          padding: 0;
          margin: 10px 0 2px;
        }
        .ports li {
          padding: 3px 0;
        }
        .ports small {
          margin-left: 6px;
          color: var(--text-color--light);
        }
        .how {
          color: var(--text-color--light);
          line-height: 1.5;
          margin: 12px 0 2px;
        }
        .size {
          display: grid;
          grid-template-columns: max-content minmax(0, 1fr);
          align-items: baseline;
          gap: 8px 12px;
          margin: 14px 0 4px;
        }
        .size h3 {
          grid-column: 1 / -1;
          margin: 0;
          font-size: 13px;
          font-weight: 600;
        }
        .size label {
          margin: 0;
          font-weight: 500;
        }
        .size .field select {
          min-width: 140px;
        }
        .size .field small {
          display: block;
          margin-top: 3px;
          font-size: inherit;
          color: var(--text-color--light);
          line-height: 1.4;
        }
        .pending {
          display: flex;
          gap: 6px;
          align-items: baseline;
          margin: 8px 0 0;
          color: var(--text-color--light);
        }
        :host {
          --linux-cpu: #2864dc;
          --linux-memory: #8a3ffc;
          --linux-disk: #1a8a6e;
          --linux-grid: rgba(0, 0, 0, 0.08);
        }
        @media (prefers-color-scheme: dark) {
          :host {
            --linux-cpu: #78a9ff;
            --linux-memory: #be95ff;
            --linux-disk: #3ddbb0;
            --linux-grid: rgba(255, 255, 255, 0.1);
          }
        }
        .usage {
          margin: 14px 0 4px;
        }
        .usage h3 {
          margin: 0 0 8px;
          font-size: 13px;
          font-weight: 600;
        }
        .usage h3 small {
          font-weight: normal;
          color: var(--text-color--light);
          margin-left: 6px;
        }
        .usage .none {
          margin: 0;
          color: var(--text-color--light);
        }
        .graphs {
          display: grid;
          grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
          gap: 10px;
        }
        .graph {
          padding: 10px 12px;
          border-radius: 4px;
          border: 1px solid var(--border-color--light);
          background: var(--bg-color--default);
          min-width: 0;
        }
        .graph header {
          display: flex;
          align-items: baseline;
          justify-content: space-between;
          gap: 8px;
        }
        .graph .name {
          font-weight: 500;
        }
        .graph .now {
          font-size: 18px;
          font-weight: 600;
          font-variant-numeric: tabular-nums;
        }
        .graph.cpu .now {
          color: var(--linux-cpu);
        }
        .graph.memory .now {
          color: var(--linux-memory);
        }
        .graph.disk .now {
          color: var(--linux-disk);
        }
        .graph svg {
          display: block;
          width: 100%;
          height: ${CHART_H}px;
          margin: 6px 0 4px;
        }
        .graph svg .grid {
          stroke: var(--linux-grid);
          stroke-width: 1;
          vector-effect: non-scaling-stroke;
        }
        .graph svg .line {
          fill: none;
          stroke-width: 1.5;
          vector-effect: non-scaling-stroke;
          stroke-linejoin: round;
        }
        .graph svg .area {
          opacity: 0.16;
        }
        .graph.cpu svg .line {
          stroke: var(--linux-cpu);
        }
        .graph.cpu svg .area {
          fill: var(--linux-cpu);
        }
        .graph.memory svg .line {
          stroke: var(--linux-memory);
        }
        .graph.memory svg .area {
          fill: var(--linux-memory);
        }
        .graph small {
          display: flex;
          flex-wrap: wrap;
          justify-content: space-between;
          gap: 0 8px;
          font-size: inherit;
          color: var(--text-color--light);
          font-variant-numeric: tabular-nums;
        }
        .graph small span {
          white-space: nowrap;
        }
        .bar {
          height: 10px;
          margin: 34px 0 30px;
          border-radius: 5px;
          background: var(--linux-grid);
          overflow: hidden;
        }
        .bar span {
          display: block;
          height: 100%;
          min-width: 2px;
          border-radius: 5px;
          background: var(--linux-disk);
        }
        .per-cpu {
          display: flex;
          gap: 2px;
          margin: 0 0 4px;
        }
        .per-cpu span {
          flex: 1;
          height: 4px;
          border-radius: 2px;
          background: var(--linux-grid);
          overflow: hidden;
        }
        .per-cpu span i {
          display: block;
          height: 100%;
          background: var(--linux-cpu);
        }
        .machines-head {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          margin: 16px 0 8px;
        }
        .machines-head h3 {
          margin: 0;
          font-size: 13px;
          font-weight: 600;
        }
        .machines-head h3 small {
          font-weight: normal;
          color: var(--text-color--light);
          margin-left: 6px;
        }
        .machine {
          border: 1px solid var(--border-color--light);
          border-radius: 4px;
          margin: 0 0 8px;
          background: var(--bg-color--default);
        }
        .machine > .status {
          margin: 0;
          border: 0;
          cursor: pointer;
        }
        .machine.open > .status {
          border-bottom: 1px solid var(--border-color--light);
          border-radius: 4px 4px 0 0;
        }
        .machine .status .name {
          font-weight: 600;
        }
        .machine .status .tag,
        .new-machine .tag {
          font-size: 11px;
          font-weight: 500;
          padding: 1px 6px;
          margin-left: 6px;
          border-radius: 4px;
          color: var(--text-color--light);
          border: 1px solid var(--border-color--default);
        }
        .machine .body {
          padding: 2px 12px 10px;
        }
        .icon-btn {
          flex: none;
          border: 0;
          background: transparent;
          color: var(--text-color--light);
          border-radius: 4px;
          width: 26px;
          height: 26px;
          cursor: pointer;
        }
        .icon-btn:hover {
          background: var(--bg-color--light, rgba(0, 0, 0, 0.06));
          color: var(--text-color--default);
        }
        .new-machine {
          border: 1px solid var(--border-color--light);
          border-radius: 4px;
          padding: 10px 12px;
          margin: 0 0 8px;
          background: var(--bg-color--secondary);
        }
        .new-machine h3 {
          margin: 0 0 4px;
          font-size: 13px;
          font-weight: 600;
        }
        .name-field {
          display: flex;
          gap: 8px;
          align-items: center;
          flex-wrap: wrap;
          margin: 10px 0 4px;
        }
        .name-field input[type='text'] {
          min-width: 180px;
        }
        .name-field small {
          flex-basis: 100%;
          color: var(--text-color--light);
        }
        code {
          font-family: var(--code-font, monospace);
          background: var(--bg-color--secondary);
          border: 1px solid var(--border-color--light);
          border-radius: 3px;
          padding: 0 4px;
        }
      `,
    ];
  }

  constructor() {
    super();
    this.machine = null;
    this.busy = '';
    this.usage = null;
    this.watching = null;
    this.loadingUsage = false;
    // The machine whose card is open (one at a time), the new machine form, the one being renamed.
    this.openId = null;
    this.creating = null;
    this.renaming = '';
  }

  async load() {
    this.vscodeEditor = Number(await nomad.browser.getSetting('editor_vscode')) === 1;
    await this.loadStatus();
    if (!this.watching) {
      this.watching = nomad.machines.watch();
      this.watching.addEventListener('changed', async () => {
        await this.loadStatus();
        this.loadUsage();
      });
      this.watching.addEventListener('usage', (e) => {
        if (!e || !e.id || e.id === this.openId) this.loadUsage();
      });
    }
    this.loadUsage();
  }

  async loadStatus() {
    this.machine = await nomad.machines.status();
    const list = (this.machine && this.machine.machines) || [];
    if (!list.some((m) => m.id === this.openId)) {
      const first = list.find((m) => m.isDefault) || list[0];
      this.openId = first ? first.id : null;
    }
  }

  // What the open machine uses (a new read every 2 seconds while it runs).
  async loadUsage() {
    if (this.loadingUsage || !this.openId) return;
    this.loadingUsage = true;
    try {
      this.usage = await nomad.machines.usage(this.openId);
    } catch {
      this.usage = null;
    }
    this.loadingUsage = false;
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    if (this.watching) this.watching.close();
    this.watching = null;
  }

  render() {
    const m = this.machine;
    if (!m) return html``;
    return html`
      <link rel="stylesheet" href="nomad://assets/font-awesome.css" />
      <p class="intro">
        Things we are still trying out. They are off until you turn them on, may
        change or go away, and can be turned off again here.
      </p>
      <div class="form-group">
        <h2>Code editor <span class="tag">Experimental</span></h2>
        <label>
          <input
            type="checkbox"
            ?checked=${this.vscodeEditor}
            @click=${this.onToggleVscode}
          />
          Edit drives in VS Code’s workbench
          <span class="hint"
            >The editor becomes VS Code’s own: its file explorer (pick several
            files, cut, copy, paste, drag), search across files, tabs and split
            editors, and TypeScript’s go to definition across files. Draft Mode,
            View file and Open in Terminal are in it too. Its menus have
            “Open in the Classic Editor”.</span
          >
        </label>
      </div>
      <div class="form-group">
        <h2>Linux machine <span class="tag">Experimental</span></h2>
        <label>
          <input
            type="checkbox"
            ?checked=${m.enabled}
            ?disabled=${!!this.busy}
            @click=${this.onToggle}
          />
          Run Linux programs inside Nomad
          <span class="hint"
            >Adds a <code>linux</code> command to the drive terminal, and lets
            your AI run commands after your yes: a small Alpine Linux that runs
            inside Nomad, with the drive you are in as its folder. It can’t see the rest of this computer. Turning it on
            downloads about 20 MB.</span
          >
        </label>
        ${m.enabled ? this.renderOn(m) : this.renderOff(m)}
      </div>
    `;
  }

  renderOff(m) {
    if (!m.diskBytes) return '';
    return html`
      <p class="how">
        Its files are still on this computer (${sizeText(m.diskBytes)}).
      </p>
      <div class="actions">
        <button
          class="btn"
          ?disabled=${!!this.busy}
          @click=${this.onRemoveFiles}
        >
          <span class="fas fa-trash"></span> Delete its files
        </button>
      </div>
    `;
  }

  // The runtime the machines share (downloaded once), then each machine's card.
  renderOn(m) {
    const list = m.machines || [];
    const pct =
      m.progress && m.progress.total
        ? ` ${Math.round((m.progress.loaded / m.progress.total) * 100)}%`
        : '';
    const shared =
      m.state === 'missing' || m.state === 'downloading' || m.state === 'error'
        ? html`<div class="status ${m.state}" role="status">
            <span class="dot"></span>
            <span class="what"
              >${STATE_TEXT[m.state]}${m.state === 'downloading' ? pct : ''}
              <small
                >${m.state === 'error'
                  ? m.error
                  : m.state === 'downloading'
                    ? 'From the npm registry and GitHub, checked before it runs'
                    : 'Every machine runs on it'}</small
              ></span
            >
            ${m.state !== 'downloading'
              ? html`<button
                  class="btn primary"
                  ?disabled=${!!this.busy}
                  @click=${this.onSetup}
                >
                  <span class="fas fa-download"></span> Download
                </button>`
              : ''}
          </div>`
        : '';
    const full = list.length >= (m.maxMachines || 8);
    return html`
      ${shared}
      <div class="machines-head">
        <h3>
          Machines
          <small
            >${list.length === 1
              ? 'Make more to keep programs apart, each with its own disk, size and internet'
              : `${list.length} of ${m.maxMachines}. Each has its own disk, size and internet.`}</small
          >
        </h3>
        <button
          class="btn"
          ?disabled=${!!this.busy || full || !!this.creating}
          title=${full
            ? `This computer keeps at most ${m.maxMachines} machines`
            : 'Make another Linux machine'}
          @click=${this.onNew}
        >
          <span class="fas fa-plus"></span> New machine
        </button>
      </div>
      ${this.creating ? this.renderNew(m) : ''}
      ${list.map((x) => this.renderMachine(m, x, list.length))}
      <p class="how">
        To use it, open a drive you can edit, press <code>~</code> (or Ctrl+\`)
        for the terminal, and type <code>linux</code> before a command:
        <code>linux ls -la</code>, <code>linux wc -l *.md</code>.
        ${list.length > 1
          ? html`Lines run on the default machine;
              <code>linux @name ls</code> runs one on another, and
              <code>linux @name</code> switches the terminal to it.`
          : ''}
        Your AI can
        run commands in it too: from the terminal with <code>?</code>, the AI
        sidebar, the @Assistant in a chat, your phone’s AI panel, and other
        programs on this computer that use Nomad’s AI tools. It asks before
        each command, and a drive it works in is read-only unless you let it
        change files there. When a command needs more memory, processors or
        disk, it can ask you to make the machine bigger. Heavy number work is much slower than on the
        computer itself.
      </p>
      <p class="how">
        <code>docker</code> and <code>docker compose</code> work in it, with no
        Docker installed: each container runs as its own small machine beside
        this one (<a href="https://github.com/taeold/unoci">unoci</a>), from
        linux/arm64 images it downloads while the internet is on. Run them in
        the folder with your <code>compose.yaml</code>; the folder is copied
        for each command, so a bind mount sees your files as of the last
        docker command. A published port never takes one of this computer’s
        own ports: <code>8080:80</code> is
        <code>host.docker.internal:8080</code> inside the machine, and a free
        port on this computer, listed with the machine and in <code>docker ps</code>.
        Containers keep running until
        <code>docker compose down</code>, Stop, or you quit Nomad.
      </p>
    `;
  }

  // The new machine form: a name, its size and its internet switch.
  renderNew(m) {
    const c = this.creating;
    const main = (m.machines || [])[0];
    const lim = (main && main.limits) || { maxMemoryMiB: 1024, maxCpus: 1, maxDiskGiB: 4 };
    const option = (v, current, text) =>
      html`<option value=${v} ?selected=${v === current}>${text}</option>`;
    return html`<form class="new-machine" @submit=${this.onCreate}>
      <h3>New machine</h3>
      <div class="name-field">
        <label for="new-machine-name">Name</label>
        <input
          id="new-machine-name"
          type="text"
          maxlength="24"
          placeholder="build"
          .value=${c.name}
          @input=${(e) => (this.creating = { ...c, name: e.target.value })}
          autofocus
        />
        <small
          >One word: letters, digits, <code>-</code> and <code>_</code>. You
          and your AI pick it by this name: <code>linux @${c.name || 'build'} make</code>.</small
        >
      </div>
      <div class="size">
        <label for="new-machine-memory">Memory</label>
        <span class="field">
          <select
            id="new-machine-memory"
            @change=${(e) => (this.creating = { ...c, memoryMiB: +e.target.value })}
          >
            ${MEMORY_CHOICES_MIB.filter((v) => v <= lim.maxMemoryMiB).map((v) =>
              option(v, c.memoryMiB, memoryText(v)),
            )}
          </select>
        </span>
        <label for="new-machine-cpus">Processors</label>
        <span class="field">
          <select
            id="new-machine-cpus"
            @change=${(e) => (this.creating = { ...c, cpus: +e.target.value })}
          >
            ${CPU_CHOICES.filter((v) => v <= lim.maxCpus).map((v) =>
              option(v, c.cpus, cpuText(v)),
            )}
          </select>
        </span>
        <label for="new-machine-disk">Disk</label>
        <span class="field">
          <select
            id="new-machine-disk"
            @change=${(e) => (this.creating = { ...c, diskGiB: +e.target.value })}
          >
            ${DISK_CHOICES_GIB.filter((v) => v <= Math.max(4, lim.maxDiskGiB)).map((v) =>
              option(v, c.diskGiB, `${v} GB`),
            )}
          </select>
          <small>It takes only what it holds, and can grow later.</small>
        </span>
      </div>
      <label>
        <input
          type="checkbox"
          .checked=${c.net}
          @change=${(e) => (this.creating = { ...c, net: e.target.checked })}
        />
        Let it use the internet
        <span class="hint"
          >Public sites only, never this computer or your home network.</span
        >
      </label>
      <div class="actions">
        <button
          type="submit"
          class="btn primary"
          ?disabled=${!!this.busy || !String(c.name || '').trim()}
        >
          <span class="fas fa-plus"></span> Make it
        </button>
        <button type="button" class="btn" @click=${() => (this.creating = null)}>
          Cancel
        </button>
      </div>
    </form>`;
  }

  // One machine: a row with its state (click to open), and when open its settings, graphs and buttons.
  renderMachine(all, m, count) {
    const open = this.openId === m.id;
    const detail =
      m.state === 'error'
        ? m.error
        : m.state === 'running'
          ? m.running
            ? `${m.running} command${m.running === 1 ? '' : 's'} running`
            : 'It stops by itself after 10 minutes without a command'
          : m.state === 'stopped'
            ? 'It starts with its first command'
            : m.state === 'missing' || m.state === 'downloading'
              ? 'It starts once Linux is downloaded'
              : '';
    const r = m.current || m.resources;
    return html`<section class="machine ${open ? 'open' : ''}" aria-label="Linux machine ${m.name}">
      <div
        class="status ${m.state}"
        role="status"
        @click=${(e) => {
          if (e.target.closest('button')) return;
          this.onOpen(m.id);
        }}
      >
        <span class="dot"></span>
        <span class="what"
          ><span class="name">${m.name}</span>${m.isDefault && count > 1
            ? html`<span class="tag">Default</span>`
            : ''}
          · ${STATE_TEXT[m.state] || m.state}
          ${detail ? html`<small>${detail}</small>` : ''}
          <small
            >${memoryText(r.memoryMiB)} memory, ${cpuText(r.cpus)},
            ${r.diskGiB} GB disk · ${m.net ? 'internet on' : 'no internet'}${m.containers
              ? ` · ${m.containers === 1 ? '1 container' : `${m.containers} containers`}`
              : ''}</small
          ></span
        >
        <span class="hint">Using ${sizeText(m.diskBytes)}</span>
        <button
          class="icon-btn"
          title=${open ? `Close ${m.name}` : `Open ${m.name}`}
          aria-label=${open ? `Close ${m.name}` : `Open ${m.name}`}
          aria-expanded=${open ? 'true' : 'false'}
          @click=${() => this.onOpen(m.id)}
        >
          <span class="fas fa-chevron-${open ? 'up' : 'down'}"></span>
        </button>
      </div>
      ${open ? this.renderMachineBody(all, m, count) : ''}
    </section>`;
  }

  renderMachineBody(all, m, count) {
    return html`<div class="body">
      ${this.renaming === m.id
        ? html`<form
            class="name-field"
            @submit=${(e) => this.onRename(e, m)}
          >
            <label for="rename-${m.id}">Name</label>
            <input
              id="rename-${m.id}"
              type="text"
              maxlength="24"
              .value=${m.name}
              autofocus
            />
            <button type="submit" class="btn primary" ?disabled=${!!this.busy}>
              Save
            </button>
            <button type="button" class="btn" @click=${() => (this.renaming = '')}>
              Cancel
            </button>
          </form>`
        : ''}
      <label>
        <input
          type="checkbox"
          ?checked=${m.net}
          ?disabled=${!!this.busy}
          @click=${(e) => this.onToggleNet(e, m)}
        />
        Let it use the internet
        <span class="hint"
          >Needed to install programs (<code>sudo apk add python3</code>) and to
          download anything. It reaches public sites only, never this computer
          or your home network. Anything a program can read in the drive it
          could also send out, so leave this off for drives you keep
          private.</span
        >
      </label>
      ${this.renderSize(all, m)}
      ${this.renderUsage(all, m)}
      ${m.ports && m.ports.length
        ? html`<ul class="ports">
            ${m.ports.map(
              (p) => html`<li>
                <a href="http://localhost:${p.port}/" target="_blank"
                  >localhost:${p.port}</a
                >
                <small
                  >${p.service} · ${p.asked !== p.port
                    ? html`<code>host.docker.internal:${p.asked}</code> in the
                        machine · `
                    : ''}port ${p.container} in the container</small
                >
              </li>`
            )}
          </ul>`
        : ''}
      <div class="actions">
        ${m.state === 'running'
          ? html`<button
              class="btn"
              ?disabled=${!!this.busy}
              @click=${() => this.onStop(m)}
            >
              <span class="fas fa-stop"></span> Stop
            </button>`
          : ''}
        ${m.containers
          ? html`<button
              class="btn"
              ?disabled=${!!this.busy}
              @click=${() => this.onStopContainers(m)}
              title="Stops the containers docker started. Their images and named volumes stay."
            >
              <span class="fas fa-cubes"></span> Stop
              ${m.containers === 1 ? '1 container' : `${m.containers} containers`}
            </button>`
          : ''}
        <button
          class="btn"
          ?disabled=${!!this.busy}
          @click=${() => (this.renaming = m.id)}
        >
          <span class="fas fa-pen"></span> Rename
        </button>
        ${count > 1 && !m.isDefault
          ? html`<button
              class="btn"
              ?disabled=${!!this.busy}
              @click=${() => this.onMakeDefault(m)}
              title="The terminal and your AI use the default machine unless they name another"
            >
              <span class="fas fa-star"></span> Make default
            </button>`
          : ''}
        <button
          class="btn"
          ?disabled=${!!this.busy ||
          m.state === 'downloading' ||
          m.state === 'missing'}
          @click=${() => this.onReset(m)}
          title="Removes the programs and files you added inside the machine. Your drives are not touched."
        >
          <span class="fas fa-undo"></span> Reset
        </button>
        ${m.id !== 'main'
          ? html`<button
              class="btn"
              ?disabled=${!!this.busy}
              @click=${() => this.onDelete(m)}
              title="Deletes this machine, its disk and its containers"
            >
              <span class="fas fa-trash"></span> Delete
            </button>`
          : ''}
      </div>
    </div>`;
  }

  // Memory, processors and disk (ADR-0050 amendment 4). Memory and processors up to what this
  // computer can give; the disk only grows.
  renderSize(all, m) {
    const r = m.resources;
    const lim = m.limits;
    if (!r || !lim) return '';
    const off = !!this.busy || m.state === 'downloading';
    const id = (what) => `linux-${what}-${m.id}`;
    const memory = MEMORY_CHOICES_MIB.filter(
      (v) => v <= lim.maxMemoryMiB || v === r.memoryMiB,
    );
    const cpus = CPU_CHOICES.filter((v) => v <= lim.maxCpus || v === r.cpus);
    const floor = Math.max(r.diskGiB, Math.ceil((m.diskSize || 0) / GIB));
    const disk = DISK_CHOICES_GIB.filter(
      (v) => v >= floor && (v <= lim.maxDiskGiB || v === r.diskGiB),
    );
    const option = (v, current, text) =>
      html`<option value=${v} ?selected=${v === current}>${text}</option>`;
    return html`
      <div class="size">
        <h3>Size</h3>
        <label for=${id('memory')}>Memory</label>
        <span class="field">
          <select
            id=${id('memory')}
            ?disabled=${off}
            @change=${(e) => this.onResize(m, { memoryMiB: +e.target.value })}
          >
            ${memory.map((v) => option(v, r.memoryMiB, memoryText(v)))}
          </select>
          <small
            >Up to ${memoryText(lim.maxMemoryMiB)}, half of this computer’s
            memory${(all.machines || []).length > 1
              ? ', for all the machines running at once: an idle one stops to make room'
              : ''}. Builds, compilers and big data need more.</small
          >
        </span>
        <label for=${id('cpus')}>Processors</label>
        <span class="field">
          <select
            id=${id('cpus')}
            ?disabled=${off}
            @change=${(e) => this.onResize(m, { cpus: +e.target.value })}
          >
            ${cpus.map((v) => option(v, r.cpus, cpuText(v)))}
          </select>
          <small
            >Helps programs that do several things at once, like
            <code>make -j</code>. Each one is slower than this computer’s
            own.</small
          >
        </span>
        <label for=${id('disk')}>Disk</label>
        <span class="field">
          <select
            id=${id('disk')}
            ?disabled=${off}
            @change=${(e) => this.onResize(m, { diskGiB: +e.target.value })}
          >
            ${disk.map((v) => option(v, r.diskGiB, `${v} GB`))}
          </select>
          <small
            >Where the programs you install go. It takes only what it holds,
            and can grow but not shrink; Reset empties it.</small
          >
        </span>
      </div>
      ${m.restartPending
        ? html`<p class="pending" role="status">
            <span class="fas fa-sync-alt" aria-hidden="true"></span>
            <span
              >It restarts with the new size when its commands finish. What you
              installed stays.</span
            >
          </p>`
        : ''}
    `;
  }

  // Graphs of what it uses: processors and memory over the last 3 minutes, and the disk now.
  renderUsage(all, m) {
    if (m.state === 'missing' || m.state === 'downloading') return '';
    const u = this.usage && this.usage.id === m.id ? this.usage : null;
    const points = (u && u.running && u.history) || [];
    const minutes = Math.round(((u && u.historyMs) || 180000) / 60000);
    if (m.state !== 'running' || !points.length) {
      return html`<div class="usage">
        <h3>Usage</h3>
        <p class="none">
          ${m.state === 'running'
            ? 'Reading what it uses…'
            : 'Graphs of its processors, memory and disk show here while it runs.'}
        </p>
      </div>`;
    }
    const last = points[points.length - 1];
    const end = last.at;
    const start = end - u.historyMs;
    const cpuPts = points.map((p) => [p.at, p.cpu]);
    const memPts = points.map((p) => [p.at, p.memoryUsedMiB]);
    const lastCpu = [...points].reverse().find((p) => p.cpu != null);
    const cpuNow = lastCpu ? lastCpu.cpu : null;
    const cpuPeak = Math.max(0, ...points.map((p) => p.cpu || 0));
    const memTotal = last.memoryTotalMiB || 0;
    const memNow = last.memoryUsedMiB;
    const memPeak = Math.max(0, ...points.map((p) => p.memoryUsedMiB || 0));
    const cpus = u.cpus || 1;
    const perCpu = lastCpu && lastCpu.cpus && lastCpu.cpus.length > 1 ? lastCpu.cpus : null;
    const diskPct =
      last.diskTotalMiB ? (last.diskUsedMiB / last.diskTotalMiB) * 100 : null;
    return html`<div class="usage">
      <h3>Usage <small>last ${minutes} minutes</small></h3>
      <div class="graphs">
        <section
          class="graph cpu"
          aria-label="Processors: ${cpuNow == null
            ? 'reading'
            : pctText(cpuNow)} now, at most ${pctText(cpuPeak)} in the last ${minutes} minutes"
        >
          <header>
            <span class="name">Processors</span>
            <span class="now">${cpuNow == null ? '–' : pctText(cpuNow)}</span>
          </header>
          ${this.chart(cpuPts, start, end, 100)}
          ${perCpu
            ? html`<div class="per-cpu" aria-hidden="true">
                ${perCpu.map(
                  (v) => html`<span><i style="width:${Math.round(v)}%"></i></span>`,
                )}
              </div>`
            : ''}
          <small
            ><span>${cpuText(cpus)}</span
            ><span>peak ${pctText(cpuPeak)}</span></small
          >
        </section>
        <section
          class="graph memory"
          aria-label="Memory: ${memNow == null ? 'unknown' : mibText(memNow)} of ${mibText(
            memTotal,
          )} used now, at most ${mibText(memPeak)} in the last ${minutes} minutes"
        >
          <header>
            <span class="name">Memory</span>
            <span class="now">${memNow == null ? '–' : mibText(memNow)}</span>
          </header>
          ${this.chart(memPts, start, end, memTotal || 1)}
          <small
            ><span>of ${mibText(memTotal)}</span
            ><span>peak ${mibText(memPeak)}</span></small
          >
        </section>
        <section
          class="graph disk"
          aria-label="Disk: ${last.diskUsedMiB == null
            ? 'unknown'
            : mibText(last.diskUsedMiB)} of ${last.diskTotalMiB == null
            ? 'unknown'
            : mibText(last.diskTotalMiB)} used"
        >
          <header>
            <span class="name">Disk</span>
            <span class="now"
              >${last.diskUsedMiB == null ? '–' : mibText(last.diskUsedMiB)}</span
            >
          </header>
          <div class="bar" aria-hidden="true">
            <span style="width:${diskPct == null ? 0 : Math.min(100, diskPct).toFixed(1)}%"></span>
          </div>
          <small
            ><span
              >of ${last.diskTotalMiB == null ? '–' : mibText(last.diskTotalMiB)}</span
            ><span>${diskPct == null ? '' : `${pctText(diskPct)} full`}</span></small
          >
        </section>
      </div>
    </div>`;
  }

  // A line over time, 0 to `max`, from `start` to `end`; a missing value breaks the line.
  chart(pts, start, end, max) {
    const span = Math.max(1, end - start);
    const x = (t) => (((t - start) / span) * CHART_W).toFixed(1);
    const y = (v) =>
      (CHART_H - Math.min(1, Math.max(0, v / max)) * (CHART_H - 2) - 1).toFixed(1);
    const runs = [];
    let cur = [];
    for (const [t, v] of pts) {
      if (t < start) continue;
      if (v == null) {
        if (cur.length) runs.push(cur);
        cur = [];
      } else cur.push([x(t), y(v)]);
    }
    if (cur.length) runs.push(cur);
    const line = (r) =>
      r.length === 1
        ? `M${r[0][0]},${r[0][1]}h1`
        : r.map(([px, py], i) => `${i ? 'L' : 'M'}${px},${py}`).join('');
    const area = (r) =>
      `M${r[0][0]},${CHART_H}` +
      r.map(([px, py]) => `L${px},${py}`).join('') +
      `L${r[r.length - 1][0]},${CHART_H}Z`;
    return html`<svg
      viewBox="0 0 ${CHART_W} ${CHART_H}"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      ${svg`
        <line class="grid" x1="0" x2="${CHART_W}" y1="${y(max / 2)}" y2="${y(max / 2)}"></line>
        <line class="grid" x1="0" x2="${CHART_W}" y1="${CHART_H - 0.5}" y2="${CHART_H - 0.5}"></line>
        ${runs.map((r) => svg`<path class="area" d="${area(r)}"></path>`)}
        ${runs.map((r) => svg`<path class="line" d="${line(r)}"></path>`)}
      `}
    </svg>`;
  }

  onResize(m, change) {
    this.act('resize', () => nomad.machines.resize(m.id, change));
  }

  onOpen(id) {
    if (this.openId === id) return;
    this.openId = id;
    this.renaming = '';
    this.usage = null;
    this.loadUsage();
  }

  onNew() {
    this.creating = { name: '', memoryMiB: 1024, cpus: 1, diskGiB: 4, net: false };
  }

  onCreate(e) {
    e.preventDefault();
    const c = this.creating;
    if (!c) return;
    this.act('create', async () => {
      const id = await nomad.machines.create({
        name: String(c.name || '').trim(),
        memoryMiB: c.memoryMiB,
        cpus: c.cpus,
        diskGiB: c.diskGiB,
        net: !!c.net,
      });
      this.creating = null;
      this.openId = id;
      this.usage = null;
    }, `Made the Linux machine ${String(c.name || '').trim()}`);
  }

  onRename(e, m) {
    e.preventDefault();
    const name = String(e.currentTarget.querySelector('input').value || '').trim();
    if (!name || name === m.name) {
      this.renaming = '';
      return;
    }
    this.act('rename', async () => {
      await nomad.machines.update(m.id, { name });
      this.renaming = '';
    }, `Renamed it ${name}`);
  }

  onMakeDefault(m) {
    this.act(
      'default',
      () => nomad.machines.update(m.id, { makeDefault: true }),
      `${m.name} is the default machine`,
    );
  }

  onDelete(m) {
    if (
      !confirm(
        `Delete the Linux machine ${m.name}? Its disk, the programs and files in it, and its containers are deleted. Your drives are not touched.`,
      )
    )
      return;
    this.act('delete', () => nomad.machines.remove(m.id), `Deleted ${m.name}`);
  }

  async act(name, fn, done) {
    if (this.busy) return;
    this.busy = name;
    try {
      await fn();
      if (done) toast.create(done);
    } catch (err) {
      toast.create(err.message || String(err), 'error');
    }
    this.busy = '';
    await this.loadStatus();
  }

  onToggle(e) {
    const on = e.currentTarget.checked;
    this.act('toggle', async () => {
      await nomad.browser.setSetting('linux_machine', on ? 1 : 0);
      await this.loadStatus();
      if (on) await nomad.machines.setup();
    });
  }

  async onToggleVscode(e) {
    const on = e.currentTarget.checked;
    try {
      await nomad.browser.setSetting('editor_vscode', on ? 1 : 0);
      this.vscodeEditor = on;
      toast.create(on ? 'Drives open in VS Code’s workbench' : 'Drives open in the classic editor');
    } catch (err) {
      toast.create(err.message || String(err), 'error');
    }
  }

  onToggleNet(e, m) {
    const on = e.currentTarget.checked;
    this.act('net', () => nomad.machines.update(m.id, { net: on }));
  }

  onSetup() {
    this.act('setup', () => nomad.machines.setup());
  }

  onStop(m) {
    this.act('stop', () => nomad.machines.stop(m.id), `${m.name} stopped`);
  }

  onStopContainers(m) {
    this.act(
      'containers',
      () => nomad.machines.stopContainers(m.id),
      'The containers stopped',
    );
  }

  onReset(m) {
    if (
      !confirm(
        `Reset the Linux machine ${m.name}? The programs and files you added inside it are removed. Your drives are not touched.`,
      )
    )
      return;
    this.act(
      'reset',
      () => nomad.machines.reset(m.id),
      `${m.name} was reset`,
    );
  }

  onRemoveFiles() {
    this.act(
      'remove',
      () => nomad.machines.removeFiles(),
      'Its files were deleted',
    );
  }
}

customElements.define('experimental-settings-view', ExperimentalSettingsView);
