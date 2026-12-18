import { LitElement, html } from 'lit';
import viewCSS from '../../css/views/devices.css.js';
import * as toast from '../../../app-stdlib/js/com/toast.js';

// Devices settings subpage — manage the Devices linked to your Vault (the identity-level store
// that lets all your Devices read and edit all your Spaces). Backed by nomad.vault.
// See ~/maintained/nomad/docs/multi-device-protocol.md and ADR-0006 / ADR-0007.
class DevicesView extends LitElement {
  static get properties() {
    return {
      loading: { type: Boolean },
      error: { type: String },
      hasVault: { type: Boolean },
      canJoin: { type: Boolean },
      thisDevice: { type: Object },
      devices: { type: Array },
      pending: { type: Array },
      inviteCode: { type: String },
      busy: { type: Boolean },
      migrating: { type: Boolean },
      migrateProgress: { type: Object },
      editingKey: { type: String },
      editName: { type: String },
      confirmingKey: { type: String },
      sync: { type: Object },
      shareTabs: { type: Boolean },
      peers: { type: Array },
      peerInvite: { type: String },
      confirmingPeer: { type: String },
    };
  }

  static get styles() {
    return viewCSS;
  }

  constructor() {
    super();
    this.loading = true;
    this.error = '';
    this.hasVault = false;
    this.canJoin = true; // a solo Vault (no other Device) can still join another one
    this.thisDevice = null;
    this.devices = [];
    this.pending = [];
    this.inviteCode = '';
    this.busy = false;
    this.migrating = false;
    this.migrateProgress = null;
    this.editingKey = '';
    this.editName = '';
    this.confirmingKey = '';
    this.sync = null; // nomad.vault.getSyncStatus(): { connections, vault, spaces }
    this.shareTabs = true; // the sync_open_tabs setting (bg/ui/open-tabs.js)
    this.peers = []; // nomad.vault.listPeers(): always-on Peers (ADR-0038)
    this.peerInvite = ''; // an invite code shown as a `nomad-peer join` command
    this.confirmingPeer = '';
    this._pendingStream = null;
    this._pollTimer = null;
  }

  async load() {
    this.loading = true;
    this.error = '';
    try {
      const status = await nomad.vault.getStatus();
      this.hasVault = status.hasVault;
      this.canJoin = status.canJoin !== false;
      this.thisDevice = status.thisDevice;
      this.shareTabs = Number(await nomad.browser.getSetting('sync_open_tabs')) !== 0;
      if (this.hasVault) {
        await this._refresh();
        this._watchPending();
        this._startPolling();
      }
    } catch (e) {
      this.error = e.message || String(e);
    } finally {
      this.loading = false;
      this.requestUpdate();
    }
  }

  unload() {
    if (this._pendingStream) {
      try {
        this._pendingStream.close();
      } catch {}
      this._pendingStream = null;
    }
    this._stopPolling();
  }

  // Poll for incoming pairing requests (and device-list changes) while the page is open. The
  // event-stream watch above should cover this, but polling guarantees the request list updates
  // live without a manual refresh.
  _startPolling() {
    if (this._pollTimer) return;
    this._pollTimer = setInterval(() => {
      // Don't clobber an in-progress rename/remove interaction.
      if (this.editingKey || this.confirmingKey || this.busy) return;
      this._refresh().catch(() => {});
    }, 3000);
  }

  _stopPolling() {
    if (this._pollTimer) {
      clearInterval(this._pollTimer);
      this._pollTimer = null;
    }
  }

  async _refresh() {
    this.devices = (await nomad.vault.listDevices()) || [];
    this.pending = (await nomad.vault.listPendingRequests()) || [];
    this.sync = await nomad.vault.getSyncStatus().catch(() => null);
    this.peers = (await nomad.vault.listPeers().catch(() => [])) || [];
    this.requestUpdate();
  }

  _watchPending() {
    if (this._pendingStream) return;
    try {
      this._pendingStream = nomad.vault.watchPendingRequests();
      this._pendingStream.addEventListener('changed', () => this._refresh());
    } catch {
      // fall back to no live updates; manual reload still works
    }
  }

  // rendering
  // =

  render() {
    return html`
      <link rel="stylesheet" href="nomad://assets/font-awesome.css" />
      ${this.loading
        ? html`<div class="loading">
            <span class="spinner"></span> Loading devices…
          </div>`
        : this.error
        ? html`<div class="message error">
            <span class="fas fa-fw fa-exclamation-circle"></span>
            <span>${this.error}</span>
          </div>`
        : this.hasVault
        ? this.renderLinked()
        : this.renderSetup()}
    `;
  }

  // No Vault yet on this device: either set one up or join an identity from another device.
  renderSetup() {
    return html`
      <div class="section">
        <h2>Devices</h2>
        <p class="hint">
          Linking devices lets every device you own read and edit all your spaces and
          drives. Your spaces are grouped under a private <strong>Vault</strong> that every
          linked device is a writer of.
        </p>
        <div class="actions">
          <button class="btn primary" ?disabled=${this.migrating} @click=${this.onClickSetup}>
            ${this.migrating
              ? html`<span class="spinner"></span> Setting up…`
              : html`<span class="fas fa-fw fa-laptop-house"></span> Set up this device`}
          </button>
        </div>
      </div>

      <div class="section">
        <h2>Join from another device</h2>
        <p class="hint">
          Already set up on another device? Paste an invite code from it to link this device.
        </p>
        ${this.renderJoinForm()}
      </div>
    `;
  }

  renderLinked() {
    return html`
      <div class="section">
        <h2>Your devices</h2>
        ${this.renderDeviceList()}
      </div>

      <div class="section">
        <h2>Always-on Peers</h2>
        ${this.renderPeers()}
      </div>

      <div class="section">
        <h2>Open tabs</h2>
        <label class="check">
          <input type="checkbox" .checked=${this.shareTabs} @change=${this.onShareTabsChange} />
          Share this device's open tabs with your other devices
        </label>
        <p class="hint">
          Your other devices list them in
          <a href="nomad://history/#devices">History → Tabs From Other Devices</a>, grouped by
          space. Closing a tab here never closes it anywhere else. Turning this off removes this
          device's tabs from them.
        </p>
      </div>

      <div class="section">
        <h2>Sync status</h2>
        ${this.renderSync()}
      </div>

      ${this.pending && this.pending.length
        ? html`<div class="section">
            <h2>Pending requests</h2>
            ${this.renderPending()}
          </div>`
        : ''}

      <div class="section">
        <h2>Add a device</h2>
        <p class="hint">
          Generate an invite code, then enter it on your other device. You'll approve the
          request here before it gains access.
        </p>
        ${this.inviteCode ? this.renderInvite() : html`
          <div class="actions">
            <button class="btn primary" ?disabled=${this.busy} @click=${this.onClickCreateInvite}>
              <span class="fas fa-fw fa-plus"></span> Create invite code
            </button>
          </div>
        `}
      </div>

      ${this.canJoin
        ? html`<div class="section">
            <h2>Join from another device</h2>
            <p class="hint">
              Already set up on another device? Paste an invite code from it. Your notes and Reader
              subscriptions on this device come along.
            </p>
            ${this.renderJoinForm()}
          </div>`
        : ''}
    `;
  }

  onShareTabsChange(e) {
    const on = e.currentTarget.checked;
    this.shareTabs = on;
    nomad.browser.setSetting('sync_open_tabs', on ? 1 : 0);
    toast.create(on ? 'Sharing this device’s open tabs' : 'This device’s open tabs are no longer shared');
  }

  // Connection and replication state of the Vault and each Space. A Space listed on only one side
  // (here vs the Vault index) is the usual reason another Device sees an empty Space.
  renderSync() {
    const s = this.sync;
    if (!s) return html`<div class="empty-state">Checking sync status…</div>`;
    return html`
      <div class="list">
        <div class="row">
          <span class="icon fas fa-fw fa-network-wired"></span>
          <div class="body">
            <div class="name">Network</div>
            <div class="meta">
              ${s.connections === 0
                ? html`<span class="tag warn">No peers connected</span>`
                : html`${s.connections} peer connection${s.connections === 1 ? '' : 's'}`}
            </div>
          </div>
        </div>
        ${s.vault ? this.renderSyncRow('fa-key', 'Vault', s.vault, []) : ''}
        ${s.spaces.map((sp) =>
          this.renderSyncRow('fa-layer-group', sp.name || 'Space', sp, [
            !sp.here ? html`<span class="tag warn">Not on this device</span>` : '',
            !sp.inVault ? html`<span class="tag warn">Not shared in Vault</span>` : '',
            sp.movedTo ? html`<span class="tag">Moved to <code>${sp.movedTo.slice(0, 8)}…</code></span>` : '',
            sp.driveCount !== null && sp.driveCount !== undefined
              ? html`<span class="tag">${sp.driveCount} drive${sp.driveCount === 1 ? '' : 's'}</span>`
              : '',
          ])
        )}
      </div>
      <p class="hint">
        Each of your devices should list the same spaces, with the same key. Synced means this
        device has everything its connected peers have.
      </p>
    `;
  }

  renderSyncRow(icon, name, st, tags) {
    const key = st.key || st.rootDriveKey || '';
    let state;
    if (st.loaded === false) state = html`<span class="tag">Not loaded</span>`;
    else if (st.peers === 0) state = html`<span class="tag warn">No peers</span>`;
    else if (st.remoteLength > st.length) state = html`<span class="tag warn">Syncing ${st.length}/${st.remoteLength}</span>`;
    else state = html`<span class="tag ok">Synced · ${st.peers} peer${st.peers === 1 ? '' : 's'}</span>`;
    return html`
      <div class="row">
        <span class="icon fas fa-fw ${icon}"></span>
        <div class="body">
          <div class="name">${name} <code class="key" title=${key}>${key.slice(0, 8)}…</code></div>
          <div class="meta">
            ${state}
            ${st.loaded === false ? '' : html`<span class="tag">${st.writable ? 'Writable' : 'Read-only'}</span>`}
            ${tags}
          </div>
        </div>
      </div>
    `;
  }

  // Whether this Device has a live channel to `d` right now (hyper/device-presence.js).
  renderConnected(d) {
    const connected = this.sync?.connectedDevices;
    if (!connected) return '';
    return connected.includes(d.key)
      ? html`<span class="tag ok">Connected</span>`
      : html`<span class="tag">Not connected</span>`;
  }

  // The Nomad version a Device runs (its record's `version`, written by that Device itself; this
  // Device's comes live from getStatus). Flagged when it isn't the version this Device runs.
  _deviceVersion(d) {
    const thisKey = this.thisDevice?.key;
    return d.key && d.key === thisKey ? this.thisDevice?.version || d.version : d.version;
  }

  _isVersionMismatch(d) {
    const mine = this.thisDevice?.version;
    const theirs = this._deviceVersion(d);
    return !!mine && !!theirs && theirs !== mine;
  }

  renderVersion(d) {
    const version = this._deviceVersion(d);
    if (!version) return html`<span class="tag" title="Update Nomad on this device to see its version">Version unknown</span>`;
    return this._isVersionMismatch(d)
      ? html`<span class="tag warn" title="This device runs v${this.thisDevice.version}">v${version} · different version</span>`
      : html`<span class="tag">v${version}</span>`;
  }

  // The Spaces a Device says it has (its record's `spaces`, written by that Device itself). A Device
  // that hasn't published them yet — one that just joined, or one running an older Nomad — says so
  // instead of showing nothing (#348).
  renderDeviceSpaces(d) {
    if (!Array.isArray(d.spaces))
      return html`<div
        class="meta"
        title="This device hasn't published its Spaces to your Vault yet. Keep Nomad open on it until it syncs, or update it."
      >
        Spaces: not published yet
      </div>`;
    if (!d.spaces.length) return html`<div class="meta">No spaces</div>`;
    return html`<div class="meta">Spaces: ${d.spaces.map((sp) => sp.name || 'Space').join(', ')}</div>`;
  }

  renderDeviceList() {
    if (!this.devices || this.devices.length === 0) {
      return html`<div class="empty-state">
        This is your only device. Add another to sync your spaces.
      </div>`;
    }
    const thisKey = this.thisDevice?.key;
    const mismatched = this.devices.filter((d) => this._isVersionMismatch(d));
    return html`
      ${mismatched.length
        ? html`<div class="message warning">
            <span class="fas fa-fw fa-exclamation-triangle"></span>
            <span>
              ${mismatched.map((d) => d.name).join(', ')}
              ${mismatched.length === 1 ? 'runs' : 'run'} a different version of Nomad than this
              device (v${this.thisDevice.version}). Update your devices to the same version so they
              sync the same way.
            </span>
          </div>`
        : ''}
      <div class="list">
        ${this.devices.map(
          (d) => html`
            <div class="row">
              <span class="icon fas fa-fw ${d.platform === 'mobile' ? 'fa-mobile-alt' : 'fa-laptop'}"></span>
              ${this.editingKey === d.key
                ? html`
                    <input
                      class="rename-input"
                      .value=${this.editName}
                      ?disabled=${this.busy}
                      @input=${(e) => { this.editName = e.target.value; }}
                      @keydown=${(e) => { if (e.key === 'Enter') this.onSaveRename(d); if (e.key === 'Escape') this.onCancelEdit(); }}
                    />
                    <div class="actions">
                      <button class="btn primary" ?disabled=${this.busy} @click=${() => this.onSaveRename(d)}>Save</button>
                      <button class="btn" ?disabled=${this.busy} @click=${this.onCancelEdit}>Cancel</button>
                    </div>
                  `
                : html`
                    <div class="body">
                      <div class="name">
                        ${d.name}
                        ${d.key && d.key === thisKey ? html`<span class="tag this">This device</span>` : ''}
                      </div>
                      <div class="meta">
                        Added ${this._formatDate(d.addedAt)} · <span class="tag">${d.platform}</span>
                        ${this.renderVersion(d)}
                        ${d.key && d.key === thisKey ? '' : this.renderConnected(d)}
                      </div>
                      ${this.renderDeviceSpaces(d)}
                    </div>
                    ${this.confirmingKey === d.key
                      ? html`<div class="actions">
                          <button class="btn" ?disabled=${this.busy} @click=${() => this.onConfirmRemove(d)}>
                            ${this.busy ? html`<span class="spinner"></span>` : 'Confirm remove'}
                          </button>
                          <button class="btn" ?disabled=${this.busy} @click=${() => { this.confirmingKey = ''; this.requestUpdate(); }}>Cancel</button>
                        </div>`
                      : html`<div class="actions">
                          <button class="btn" ?disabled=${this.busy} @click=${() => this.onStartRename(d)} title="Rename">
                            <span class="fas fa-pen"></span>
                          </button>
                          ${d.key && d.key === thisKey
                            ? ''
                            : html`<button class="btn" ?disabled=${this.busy} @click=${() => { this.confirmingKey = d.key; this.requestUpdate(); }} title="Remove this device">
                                <span class="fas fa-times"></span> Remove
                              </button>`}
                        </div>`}
                  `}
            </div>
          `
        )}
      </div>
      <p class="hint">
        Removing a device stops it from making further changes. It can't un-share data the
        device already synced, and that device keeps its local copies.
      </p>
    `;
  }

  // Always-on Peers (ADR-0038): machines that keep a full copy online and never write.
  renderPeers() {
    return html`
      <p class="hint">
        A Peer is a machine that stays on, like a NAS or a small server, running
        <code>nomad-peer</code>. It keeps a copy of your Spaces online so your devices, and the people
        you share a Space with, sync while your computers sleep. It can read what it keeps, but it
        can't change anything. Use disk encryption on that machine.
        <a href="https://nomad.pages.dev/docs/api/help/always-on-peer/" target="_blank">How to run a Peer</a>
      </p>
      ${this.peers.length
        ? html`<div class="list">${this.peers.map((p) => this.renderPeer(p))}</div>`
        : ''}
      ${this.peerInvite
        ? html`
            <p class="hint">In the Nomad folder on the Peer, run this, then approve its request here:</p>
            <div class="invite-code">
              <code>node peer/index.mjs join ${this.peerInvite}</code>
              <button class="btn" @click=${this.onCopyPeerCommand} title="Copy command" aria-label="Copy command">
                <span class="far fa-copy"></span>
              </button>
            </div>
            <div class="actions">
              <button class="btn" @click=${() => { this.peerInvite = ''; this.requestUpdate(); }}>Done</button>
            </div>
          `
        : html`<div class="actions">
            <button class="btn" ?disabled=${this.busy} @click=${this.onAddPeer}>
              <span class="fas fa-fw fa-server"></span> Add an always-on Peer
            </button>
          </div>`}
    `;
  }

  renderPeer(p) {
    return html`
      <div class="row peer">
        <span class="icon fas fa-fw fa-server"></span>
        <div class="body">
          <div class="name">${p.name}</div>
          <div class="meta">
            <span class="tag ${p.online ? 'ok' : ''}">${p.summary}</span>
            Added ${this._formatDate(p.addedAt)}
          </div>
          ${p.spaces && p.spaces.length
            ? html`<div class="peer-spaces">
                <span class="meta">Keep online:</span>
                ${p.spaces.map(
                  (sp) => html`<label class="check">
                    <input
                      type="checkbox"
                      .checked=${sp.kept}
                      ?disabled=${this.busy}
                      @change=${(e) => this.onPeerSpace(p, sp, e.currentTarget.checked)}
                    />
                    ${sp.name}
                  </label>`
                )}
              </div>`
            : ''}
        </div>
        ${this.confirmingPeer === p.key
          ? html`<div class="actions">
              <button class="btn" ?disabled=${this.busy} @click=${() => this.onRemovePeer(p)}>Confirm remove</button>
              <button class="btn" ?disabled=${this.busy} @click=${() => { this.confirmingPeer = ''; this.requestUpdate(); }}>Cancel</button>
            </div>`
          : html`<div class="actions">
              <button class="btn" ?disabled=${this.busy} @click=${() => { this.confirmingPeer = p.key; this.requestUpdate(); }} title="Remove this Peer">
                <span class="fas fa-times"></span> Remove
              </button>
            </div>`}
      </div>
      ${this.confirmingPeer === p.key
        ? html`<p class="hint">
            The Peer stops and deletes its copies once it sees this. A Peer that's been stolen
            keeps what it already copied.
          </p>`
        : ''}
    `;
  }

  renderPending() {
    return html`
      <div class="list">
        ${this.pending.map(
          (r) => html`
            <div class="row">
              <span class="icon fas fa-fw ${r.platform === 'peer' ? 'fa-server' : 'fa-user-clock'}"></span>
              <div class="body">
                <div class="name">${r.name}</div>
                <div class="meta">Requested ${this._formatDate(r.requestedAt)} · ${r.platform === 'peer' ? 'always-on Peer' : r.platform}</div>
                ${r.platform === 'peer'
                  ? html`<div class="meta">
                      It will keep a full copy of your Vault and Spaces and can read them. It can't
                      change anything, add a device, or act as you.
                    </div>`
                  : ''}
              </div>
              <div class="actions">
                <button class="btn primary" ?disabled=${this.busy} @click=${() => this.onClickApprove(r)}>
                  Approve
                </button>
                <button class="btn" ?disabled=${this.busy} @click=${() => this.onClickDeny(r)}>
                  Deny
                </button>
              </div>
            </div>
          `
        )}
      </div>
    `;
  }

  renderInvite() {
    return html`
      <div class="invite-code">
        <code>${this.inviteCode}</code>
        <button class="btn" @click=${this.onClickCopy} title="Copy">
          <span class="far fa-copy"></span>
        </button>
      </div>
      <div class="qr">
        <!-- TODO(phase-4): render QR of this.inviteCode for desktop->mobile scanning (needs a qrcode lib bundled into settings userland) -->
        <p class="hint">Enter this code on your other device to request access.</p>
      </div>
      <div class="actions">
        <button class="btn" @click=${() => { this.inviteCode = ''; this.requestUpdate(); }}>Done</button>
      </div>
    `;
  }

  renderJoinForm() {
    return html`
      <div class="join-form">
        <input
          type="text"
          placeholder="Paste invite code"
          .value=${this._joinCode || ''}
          @input=${(e) => { this._joinCode = e.target.value; }}
          ?disabled=${this.busy}
        />
        <button class="btn primary" ?disabled=${this.busy} @click=${this.onClickJoin}>
          ${this.busy ? html`<span class="spinner"></span>` : 'Join'}
        </button>
      </div>
    `;
  }

  _formatDate(iso) {
    if (!iso) return 'unknown';
    try {
      return new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
    } catch {
      return iso;
    }
  }

  // events
  // =

  async onClickSetup() {
    this.migrating = true;
    this.error = '';
    try {
      // Create the Vault for this identity (drives are already collaborative from birth, so there is
      // nothing to migrate). createInvite ensures the Vault exists and records this Device in it.
      await nomad.vault.createInvite();
      toast.create('This device is set up. You can now add more devices.', 'success');
      await this.load();
    } catch (e) {
      this.error = e.message || String(e);
    } finally {
      this.migrating = false;
      this.migrateProgress = null;
      this.requestUpdate();
    }
  }

  async onClickCreateInvite() {
    this.busy = true;
    try {
      const { code } = await nomad.vault.createInvite();
      this.inviteCode = code;
    } catch (e) {
      toast.create(e.message || String(e), 'error');
    } finally {
      this.busy = false;
      this.requestUpdate();
    }
  }

  onClickCopy() {
    try {
      navigator.clipboard.writeText(this.inviteCode);
      toast.create('Invite code copied');
    } catch {}
  }

  async onClickApprove(req) {
    this.busy = true;
    try {
      await nomad.vault.approveDevice(req.deviceKey);
      toast.create(`Approved ${req.name}`, 'success');
      await this._refresh();
    } catch (e) {
      toast.create(e.message || String(e), 'error');
    } finally {
      this.busy = false;
      this.requestUpdate();
    }
  }

  async onClickDeny(req) {
    this.busy = true;
    try {
      await nomad.vault.denyDevice(req.deviceKey);
      await this._refresh();
    } catch (e) {
      toast.create(e.message || String(e), 'error');
    } finally {
      this.busy = false;
      this.requestUpdate();
    }
  }

  async onAddPeer() {
    this.busy = true;
    try {
      const { code } = await nomad.vault.createInvite();
      this.peerInvite = code;
    } catch (e) {
      toast.create(e.message || String(e), 'error');
    } finally {
      this.busy = false;
      this.requestUpdate();
    }
  }

  onCopyPeerCommand() {
    try {
      navigator.clipboard.writeText(`node peer/index.mjs join ${this.peerInvite}`);
      toast.create('Command copied');
    } catch {}
  }

  async onPeerSpace(peer, space, on) {
    this.busy = true;
    try {
      await nomad.vault.setPeerSpace(peer.key, space.rootDriveKey, on);
      toast.create(on ? `${peer.name} keeps ${space.name} online` : `${peer.name} no longer keeps ${space.name}`);
      await this._refresh();
    } catch (e) {
      toast.create(e.message || String(e), 'error');
    } finally {
      this.busy = false;
      this.requestUpdate();
    }
  }

  async onRemovePeer(peer) {
    this.busy = true;
    try {
      await nomad.vault.removePeer(peer.key);
      this.confirmingPeer = '';
      toast.create(`Removed ${peer.name}`);
      await this._refresh();
    } catch (e) {
      toast.create(e.message || String(e), 'error');
    } finally {
      this.busy = false;
      this.requestUpdate();
    }
  }

  onStartRename(device) {
    this.editingKey = device.key;
    this.editName = device.name;
    this.confirmingKey = '';
    this.requestUpdate();
  }

  onCancelEdit() {
    this.editingKey = '';
    this.editName = '';
    this.requestUpdate();
  }

  async onSaveRename(device) {
    const trimmed = (this.editName || '').trim();
    if (!trimmed || trimmed === device.name) {
      this.onCancelEdit();
      return;
    }
    this.busy = true;
    try {
      await nomad.vault.renameDevice(device.key, trimmed);
      this.editingKey = '';
      this.editName = '';
      toast.create('Device renamed');
      await this._refresh();
    } catch (e) {
      toast.create(e.message || String(e), 'error');
    } finally {
      this.busy = false;
      this.requestUpdate();
    }
  }

  async onConfirmRemove(device) {
    this.busy = true;
    try {
      await nomad.vault.removeDevice(device.key);
      this.confirmingKey = '';
      toast.create(`Removed ${device.name}`);
      await this._refresh();
    } catch (e) {
      toast.create(e.message || String(e), 'error');
    } finally {
      this.busy = false;
      this.requestUpdate();
    }
  }

  async onClickJoin() {
    if (!this._joinCode) return;
    this.busy = true;
    this.error = '';
    try {
      await nomad.vault.submitInvite(this._joinCode.trim());
      toast.create('Request sent. Approve it on your other device.', 'success');
      this._joinCode = '';
      await this.load();
    } catch (e) {
      toast.create(e.message || String(e), 'error');
    } finally {
      this.busy = false;
      this.requestUpdate();
    }
  }
}
customElements.define('devices-view', DevicesView);
