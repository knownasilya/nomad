// Site info's Online tab: what keeps this drive reachable while this computer is off. A drive is
// served only by the devices that have it, so this lists the user's always-on Peers (ADR-0038) and
// whether each keeps the drive, with its Space or on its own (shared/peers.mjs keepsDrive), and
// lets the user keep it on a Peer by itself (`extra` in the Peer's hold). Above that, the Family only
// switch (ADR-0054): the drive syncs only with the user's Devices and the people in its Space.

import { LitElement, html } from 'lit';
import { repeat } from 'lit/directives/repeat.js';
import * as toast from '../../../app-stdlib/js/com/toast.js';
import css from '../../css/com/drive-online.css.js';

class DriveOnline extends LitElement {
  static get properties() {
    return {
      url: { type: String },
      info: { type: Object },
      saved: { type: Boolean },
      state: { type: Object },
      family: { type: Object },
      busy: { type: String },
    };
  }

  static get styles() {
    return [css];
  }

  constructor() {
    super();
    this.url = '';
    this.info = undefined;
    this.saved = false;
    this.state = undefined;
    this.family = undefined;
    this.busy = '';
  }

  updated(changed) {
    if (changed.has('url') && this.url) this.load();
    this.dispatchEvent(new CustomEvent('resized', { bubbles: true, composed: true }));
  }

  async load() {
    const [peers, family] = await Promise.all([
      nomad.vault.drivePeers(this.url).catch((e) => {
        console.error(e);
        return { space: null, peers: [] };
      }),
      nomad.vault.familyDrive(this.url).catch((e) => {
        console.error(e);
        return null;
      }),
    ]);
    this.state = peers;
    this.family = family;
  }

  // This computer hosts the drive for its owner (can't write it, kept in the library), and hosting
  // is paused while battery saver is on (bg/hyper/hosting-pause.ts).
  get hostingPaused() {
    return !this.info?.writable && this.saved && this.state?.hostingPaused === 'battery-saver';
  }

  get keptBy() {
    return (this.state?.peers || []).filter((p) => p.keeps);
  }

  render() {
    const st = this.state;
    if (!st) return html`<div class="hint">Loading…</div>`;
    const kept = this.keptBy;
    const here = this.info?.writable || this.saved;
    return html`
      <link rel="stylesheet" href="nomad://assets/font-awesome.css" />
      ${this.renderFamily()}
      <div class="heading">Online</div>
      ${kept.length
        ? html`
            <div class="card ok">
              <span class="fas fa-fw fa-check-circle"></span>
              <div>
                <strong>Online when this computer is off.</strong>
                ${kept.map((p) => p.name).join(', ')} ${kept.length === 1 ? 'keeps' : 'keep'} a full copy and
                share${kept.length === 1 ? 's' : ''} it.
              </div>
            </div>
          `
        : html`
            <div class="card warn">
              <span class="fas fa-fw fa-exclamation-circle"></span>
              <div>
                <strong>${here ? 'Only your open devices share it.' : 'Only the devices that have it share it.'}</strong>
                ${here
                  ? 'When this computer is off and no one else has it open, the link won’t open for anyone.'
                  : 'It opens when one of them is online.'}
              </div>
            </div>
          `}

      <div class="list">
        <div class="item">
          <span class="fas fa-fw fa-laptop muted"></span>
          <div class="grow">
            <div>This computer</div>
            <div class="hint">
              ${this.hostingPaused
                ? 'Hosting paused while battery saver is on. Shares it again when it’s off.'
                : here
                  ? 'Shares it while Nomad is open'
                  : 'Shares the parts you opened, while this tab is open'}
            </div>
          </div>
        </div>
        ${repeat(st.peers, (p) => p.key, (p) => this.renderPeer(p))}
      </div>

      ${st.peers.length
        ? !st.space
          ? html`<div class="hint foot">
              A Peer finds drives through your library. Add this drive to your library to keep it on one.
            </div>`
          : ''
        : html`
            <div class="hint foot">
              An always-on Peer is Nomad running on a computer that stays on, like a home server. It keeps
              your drives online while your laptop sleeps.
              <a href="#" @click=${this.onOpenDevices}>Set one up in Settings, Devices</a>.
            </div>
          `}
    `;
  }

  // Who can get a copy: anyone with the link, or only the family.
  renderFamily() {
    const f = this.family;
    if (!f) return '';
    const on = !!f.on;
    const title = !f.canChange
      ? f.reason
      : on
        ? 'Let anyone with the link sync this drive'
        : `Sync this drive only with ${f.words}`;
    return html`
      <div class="heading">Who can get a copy</div>
      <div class="list">
        <div class="item">
          <span class="fas fa-fw ${on ? 'fa-user-shield family-on' : 'fa-link muted'}"></span>
          <div class="grow">
            <div>Family only</div>
            <div class="hint">
              ${on
                ? html`Only ${f.words} can sync it. Its link opens nothing for anyone else.`
                : html`Anyone who has its link can sync a copy.`}
            </div>
          </div>
          <label class="toggle" title=${title}>
            <input
              type="checkbox"
              aria-label=${title}
              .checked=${on}
              ?disabled=${!f.canChange || this.busy === 'family'}
              @change=${(e) => this.onFamily(e.target.checked)}
            />
            <span class="switch"></span>
          </label>
        </div>
      </div>
      ${!f.canChange && f.reason ? html`<div class="hint foot">${f.reason}.</div>` : ''}
      ${on
        ? html`<div class="hint foot">
            Their devices need this version of Nomad to sync it. Anyone who synced it before keeps
            what they have.
          </div>`
        : ''}
    `;
  }

  async onFamily(on) {
    this.busy = 'family';
    try {
      this.family = await nomad.vault.setFamilyDrive(this.url, on);
      toast.create(
        on ? `Only ${this.family.words} can sync this drive now` : 'Anyone with the link can sync this drive again',
        'success',
        3000
      );
    } catch (err) {
      toast.create(err.message || String(err), 'error');
    } finally {
      this.busy = '';
      await this.load();
    }
  }

  renderPeer(p) {
    const viaSpace = p.keeps === 'space';
    const on = !!p.keeps;
    const disabled = viaSpace || !this.state.space || this.busy === p.key;
    const title = viaSpace
      ? `${p.name} keeps everything in ${this.state.space?.name || 'this Space'}`
      : on
        ? `Stop keeping this drive on ${p.name}`
        : `Keep this drive online on ${p.name}`;
    return html`
      <div class="item">
        <span class="fas fa-fw fa-server muted"></span>
        <div class="grow">
          <div>${p.name}</div>
          <div class="hint">
            ${p.summary}${viaSpace ? html` · Kept with ${this.state.space?.name || 'its Space'}` : ''}
          </div>
        </div>
        <label class="toggle" title=${title}>
          <input
            type="checkbox"
            aria-label=${title}
            .checked=${on}
            ?disabled=${disabled}
            @change=${(e) => this.onToggle(p, e.target.checked)}
          />
          <span class="switch"></span>
        </label>
      </div>
    `;
  }

  async onToggle(p, on) {
    this.busy = p.key;
    try {
      await nomad.vault.setPeerDrive(p.key, this.url, on);
      toast.create(on ? `${p.name} will keep this drive online` : `${p.name} stops keeping this drive`, 'success', 2500);
    } catch (err) {
      toast.create(err.message || String(err), 'error');
    } finally {
      this.busy = '';
      await this.load();
    }
  }

  onOpenDevices(e) {
    e.preventDefault();
    nomad.browser.openUrl('nomad://settings/?view=devices', { setActive: true });
    nomad.browser.toggleSiteInfo(false);
  }
}

customElements.define('drive-online', DriveOnline);
