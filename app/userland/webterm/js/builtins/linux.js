// `linux {command}`: runs the line in the experimental Linux machine (bg/machines, ADR-0050), with
// the terminal's drive mounted as its folder. The output is drawn as it arrives. Off until the user
// turns it on in Settings → Experimental.

import { html } from 'nomad://app-stdlib/vendor/lit-element/lit-element.js';

import { endLine } from '../lib/linux-run.js';

const icon = (name) => html`<span class="fas fa-fw fa-${name}"></span>`;

const SETTINGS = 'nomad://settings/?view=experimental';

// A test seam: `nomad` is frozen in the page.
export const LinuxAPI = { api: () => nomad.machines };

function tipError(message, tip) {
  const err = new Error(message);
  err.tip = tip;
  return err;
}

const settingsLink = () =>
  html`<a class="link" href=${SETTINGS} target="_blank"
    >Settings → Experimental</a
  >`;

export async function linux(opts = {}, command = '') {
  const api = LinuxAPI.api();
  const status = await api.status();
  if (!status.enabled) {
    throw tipError(
      'The Linux machine is off',
      html`Turn it on in ${settingsLink()}`,
    );
  }
  const line = String(command || '').trim();
  if (!line) {
    const net = status.net
      ? 'It can use the internet.'
      : 'It has no internet (change that in Settings).';
    return html`<div class="notice">
      <span class="icon">${icon('terminal')}</span
      ><span
        >Type a command after <code>linux</code>, such as
        <a class="link" data-fill="linux ls -la">linux ls -la</a>. ${net}</span
      >
    </div>`;
  }
  const cwd = this.term.cwd();
  if (!/^hyper:\/\//.test(cwd))
    throw new Error(
      'Linux commands work in a drive. Go to one first: cd hyper://…',
    );

  const pre = document.createElement('pre');
  pre.className = 'linux-out';
  let shown = false;
  let waiting = null;
  if (status.state !== 'running') {
    waiting = document.createElement('div');
    waiting.className = 'faint';
    waiting.textContent =
      status.state === 'missing' || status.state === 'downloading'
        ? 'Downloading the Linux machine…'
        : 'Starting the Linux machine…';
    this.out(waiting);
  }
  const collected = [];
  const signal = this.term.signal;

  const result = await new Promise((resolve, reject) => {
    const run = api.run(line, { cwd });
    const stop = () => {
      try {
        run.close();
      } catch {
        /* already closed */
      }
    };
    const onAbort = () => {
      stop();
      resolve({ killed: true });
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    const settle = (fn, value) => {
      if (signal) signal.removeEventListener('abort', onAbort);
      fn(value);
    };
    run.addEventListener('out', (e) => {
      if (waiting) {
        waiting.remove();
        waiting = null;
      }
      if (!shown) {
        shown = true;
        this.out(pre);
      }
      const span = document.createElement('span');
      if (e.stream === 'stderr') span.className = 'err';
      span.textContent = e.text;
      pre.appendChild(span);
      collected.push(e.text);
      this.term.update();
    });
    run.addEventListener('done', (e) => settle(resolve, e));
    run.addEventListener('error', (e) =>
      settle(
        reject,
        new Error(
          (e && (e.message || (e.details && e.details.message))) ||
            'The Linux machine stopped',
        ),
      ),
    );
  });
  if (waiting) waiting.remove();

  const end = endLine(result);
  this.term.collect(collected.join('') + (end ? `\n(${end})` : ''));
  if (end) this.out(html`<div class="faint">${end}</div>`);
  if (
    result.killed ||
    result.timedOut ||
    result.exitCode ||
    result.signal != null
  ) {
    const err = new Error(end || 'The command failed');
    err.shown = true;
    throw err;
  }
  return undefined;
}
