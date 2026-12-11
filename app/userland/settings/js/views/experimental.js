import { LitElement, html, css } from 'lit';
import generalCSS from '../../css/views/general.css.js';
import * as toast from '../../../app-stdlib/js/com/toast.js';

// Settings → Experimental: features that are off until the user turns them on. For now, the Linux
// machine (ADR-0050): a small Linux that runs inside Nomad, for the drive terminal's `linux` command.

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

function sizeText(bytes) {
  if (!bytes) return 'nothing';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (bytes < 1024 * 1024 * 1024)
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

class ExperimentalSettingsView extends LitElement {
  static get properties() {
    return { machine: { type: Object }, busy: { type: String } };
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
    this.watching = null;
  }

  async load() {
    this.machine = await nomad.machines.status();
    if (!this.watching) {
      this.watching = nomad.machines.watch();
      this.watching.addEventListener('changed', async () => {
        this.machine = await nomad.machines.status();
      });
    }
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

  renderOn(m) {
    const pct =
      m.progress && m.progress.total
        ? ` ${Math.round((m.progress.loaded / m.progress.total) * 100)}%`
        : '';
    const detail =
      m.state === 'error'
        ? m.error
        : m.state === 'running'
          ? m.running
            ? `${m.running} command${m.running === 1 ? '' : 's'} running`
            : 'It stops by itself after 10 minutes without a command'
          : m.state === 'stopped'
            ? 'It starts with your first command'
            : m.state === 'downloading'
              ? 'From the npm registry and GitHub, checked before it runs'
              : '';
    return html`
      <label>
        <input
          type="checkbox"
          ?checked=${m.net}
          ?disabled=${!!this.busy}
          @click=${this.onToggleNet}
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
      ${this.renderSize(m)}
      <div class="status ${m.state}" role="status">
        <span class="dot"></span>
        <span class="what"
          >${STATE_TEXT[m.state] || m.state}${m.state === 'downloading'
            ? pct
            : ''}
          ${detail ? html`<small>${detail}</small>` : ''}
          ${m.current
            ? html`<small
                >${memoryText(m.current.memoryMiB)} memory,
                ${cpuText(m.current.cpus)}, ${m.current.diskGiB} GB disk</small
              >`
            : ''}</span
        >
        <span class="hint">Using ${sizeText(m.diskBytes)}</span>
      </div>
      <div class="actions">
        ${m.state === 'missing' || m.state === 'error'
          ? html`<button
              class="btn primary"
              ?disabled=${!!this.busy}
              @click=${this.onSetup}
            >
              <span class="fas fa-download"></span> Download
            </button>`
          : ''}
        ${m.state === 'running'
          ? html`<button
              class="btn"
              ?disabled=${!!this.busy}
              @click=${this.onStop}
            >
              <span class="fas fa-stop"></span> Stop
            </button>`
          : ''}
        <button
          class="btn"
          ?disabled=${!!this.busy ||
          m.state === 'downloading' ||
          m.state === 'missing'}
          @click=${this.onReset}
          title="Removes the programs and files you added inside the machine. Your drives are not touched."
        >
          <span class="fas fa-undo"></span> Reset
        </button>
      </div>
      <p class="how">
        To use it, open a drive you can edit, press <code>~</code> (or Ctrl+\`)
        for the terminal, and type <code>linux</code> before a command:
        <code>linux ls -la</code>, <code>linux wc -l *.md</code>. Your AI can
        run commands in it too: from the terminal with <code>?</code>, the AI
        sidebar, the @Assistant in a chat, your phone’s AI panel, and other
        programs on this computer that use Nomad’s AI tools. It asks before
        each command, and a drive it works in is read-only unless you let it
        change files there. When a command needs more memory, processors or
        disk, it can ask you to make the machine bigger. Heavy number work is much slower than on the
        computer itself.
      </p>
    `;
  }

  // Memory, processors and disk (ADR-0050 amendment 4). Memory and processors up to what this
  // computer can give; the disk only grows.
  renderSize(m) {
    const r = m.resources;
    const lim = m.limits;
    if (!r || !lim) return '';
    const off = !!this.busy || m.state === 'downloading';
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
        <label for="linux-memory">Memory</label>
        <span class="field">
          <select
            id="linux-memory"
            ?disabled=${off}
            @change=${(e) => this.onResize({ memoryMiB: +e.target.value })}
          >
            ${memory.map((v) => option(v, r.memoryMiB, memoryText(v)))}
          </select>
          <small
            >Up to ${memoryText(lim.maxMemoryMiB)}, half of this computer’s
            memory. Builds, compilers and big data need more.</small
          >
        </span>
        <label for="linux-cpus">Processors</label>
        <span class="field">
          <select
            id="linux-cpus"
            ?disabled=${off}
            @change=${(e) => this.onResize({ cpus: +e.target.value })}
          >
            ${cpus.map((v) => option(v, r.cpus, cpuText(v)))}
          </select>
          <small
            >Helps programs that do several things at once, like
            <code>make -j</code>. Each one is slower than this computer’s
            own.</small
          >
        </span>
        <label for="linux-disk">Disk</label>
        <span class="field">
          <select
            id="linux-disk"
            ?disabled=${off}
            @change=${(e) => this.onResize({ diskGiB: +e.target.value })}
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

  onResize(change) {
    this.act('resize', () => nomad.machines.resize(change));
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
    this.machine = await nomad.machines.status();
  }

  onToggle(e) {
    const on = e.currentTarget.checked;
    this.act('toggle', async () => {
      await nomad.browser.setSetting('linux_machine', on ? 1 : 0);
      this.machine = await nomad.machines.status();
      if (on) await nomad.machines.setup();
    });
  }

  onToggleNet(e) {
    const on = e.currentTarget.checked;
    this.act('net', () =>
      nomad.browser.setSetting('linux_machine_net', on ? 1 : 0),
    );
  }

  onSetup() {
    this.act('setup', () => nomad.machines.setup());
  }

  onStop() {
    this.act('stop', () => nomad.machines.stop(), 'The Linux machine stopped');
  }

  onReset() {
    if (
      !confirm(
        'Reset the Linux machine? The programs and files you added inside it are removed. Your drives are not touched.',
      )
    )
      return;
    this.act(
      'reset',
      () => nomad.machines.reset(),
      'The Linux machine was reset',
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
