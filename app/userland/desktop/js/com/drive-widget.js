/* globals nomad */
// <home-drive-widget>: a drive's own widget on the home page (ADR-0060), the drive's page in a
// sandboxed frame. `widget` is the card's (shared/drive-widgets.mjs widgetRef, followed by what the
// drive lists now); how it stays fresh is the drive's choice:
//
// - live:   loaded again soon after the drive changes (nomad.fs.watch), at most every 10 seconds,
//           unless the widget says it updates itself (`reload: false`).
// - polled: loaded again every `interval` seconds while the page shows, and when it shows again
//           after it was due.
// - static: loaded once; refresh() loads it again.
//
// The frame is the drive's origin, never this page's, so it can't reach the page, and its sandbox
// keeps it from opening dialogs or downloads. A link in it opens in a new tab, or in this tab on a
// click. It can ask for another height with parent.postMessage({ nomadWidget: { height } }, '*').
//
// It tells the card how it is with a `widget-state` event: { loading, loadedAt }. The sidebar's shelf
// (nomad://sidebar-widgets) uses it too, with `maxHeight`.

import { LitElement, html, css } from 'nomad://app-stdlib/vendor/lit-element/lit-element.js';
import {
  FRAME_SANDBOX,
  FRAME_ALLOW,
  widgetUrl,
  frameHeight,
  nextLoadAt,
  liveReloadAt,
  heightRequest,
} from '../lib/widget-frame.js';

// A drive watch fires once as it starts; changes in its first second are that.
const WATCH_SETTLE_MS = 1000;

class HomeDriveWidget extends LitElement {
  static get properties() {
    return {
      widget: { type: Object },
      label: { type: String },
      // The tallest it may be, for the sidebar's shelf (shared/sidebar-widgets.mjs); 0 for no limit.
      maxHeight: { type: Number },
    };
  }

  static get styles() {
    return css`
      :host {
        display: block;
      }
      iframe {
        display: block;
        width: 100%;
        border: 0;
        border-radius: 8px;
        background: transparent;
        color-scheme: light dark;
      }
    `;
  }

  constructor() {
    super();
    this.widget = null;
    this.label = '';
    this.maxHeight = 0;
    this.frame = null;
    this.loading = false;
    this.loadedAt = 0;
    this.due = false; // a polled widget that came due while the page was hidden
    this.asked = null; // the height the widget asked for
    this.timer = null;
    this.watcher = null;
    this.armedFor = ''; // the widget the timers and watcher are for
    this.onMessage = this.onMessage.bind(this);
    this.onVisibility = this.onVisibility.bind(this);
  }

  connectedCallback() {
    super.connectedCallback();
    window.addEventListener('message', this.onMessage);
    document.addEventListener('visibilitychange', this.onVisibility);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    window.removeEventListener('message', this.onMessage);
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.disarm();
    this.armedFor = '';
  }

  render() {
    return html`<div class="frame-box"></div>`;
  }

  // The frame is made by hand, so its sandbox and allow are set before it loads anything.
  updated() {
    const w = this.widget;
    if (!w) return;
    const url = widgetUrl(w);
    const key = JSON.stringify([url, w.refresh, w.interval, w.reload]);
    if (!this.frame) {
      const f = document.createElement('iframe');
      f.setAttribute('sandbox', FRAME_SANDBOX);
      f.setAttribute('allow', FRAME_ALLOW);
      f.setAttribute('referrerpolicy', 'no-referrer');
      f.addEventListener('load', () => this.onLoad());
      this.frame = f;
      this.shadowRoot.querySelector('.frame-box').append(f);
    }
    this.frame.title = this.label || w.title || 'Widget';
    this.frame.style.height = `${this.capped(this.asked ?? frameHeight(w))}px`;
    if (key !== this.armedFor) {
      this.armedFor = key;
      this.disarm();
      this.load();
      if (w.refresh === 'live' && w.reload !== false) this.watchDrive(w);
    }
  }

  // Load the widget's page again now (the card's Refresh, or when it is due).
  refresh() {
    if (this.widget) this.load();
  }

  load() {
    clearTimeout(this.timer);
    this.due = false;
    this.loading = true;
    this.emit();
    // Setting src again loads it again, also after the widget followed a link of its own.
    this.frame.src = widgetUrl(this.widget);
  }

  onLoad() {
    if (!this.frame?.src) return;
    this.loading = false;
    this.loadedAt = Date.now();
    this.emit();
    const at = nextLoadAt(this.widget, this.loadedAt);
    if (at != null) {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.whenDue(), Math.max(0, at - Date.now()));
    }
  }

  whenDue() {
    if (document.hidden) this.due = true;
    else this.load();
  }

  onVisibility() {
    if (!document.hidden && this.due) this.load();
  }

  watchDrive(w) {
    const since = Date.now();
    try {
      const watcher = nomad.fs.watch(`hyper://${w.drive}/`);
      watcher.addEventListener('changed', () => {
        if (Date.now() - since < WATCH_SETTLE_MS) return;
        const at = liveReloadAt(this.widget, this.loadedAt, Date.now());
        if (at == null) return;
        clearTimeout(this.timer);
        this.timer = setTimeout(() => this.whenDue(), Math.max(0, at - Date.now()));
      });
      this.watcher = watcher;
    } catch (e) {
      console.log('Could not watch the widget’s drive', e);
    }
  }

  disarm() {
    clearTimeout(this.timer);
    this.timer = null;
    try {
      this.watcher?.close?.();
    } catch (e) {}
    this.watcher = null;
  }

  // A height asked for from inside the frame. Only its own frame's messages count.
  onMessage(e) {
    if (!this.frame || e.source !== this.frame.contentWindow) return;
    const h = heightRequest(e.data);
    if (h == null || h === this.asked) return;
    this.asked = h;
    this.frame.style.height = `${this.capped(h)}px`;
  }

  capped(h) {
    return this.maxHeight > 0 ? Math.min(h, this.maxHeight) : h;
  }

  emit() {
    this.dispatchEvent(
      new CustomEvent('widget-state', { detail: { loading: this.loading, loadedAt: this.loadedAt } })
    );
  }
}

customElements.define('home-drive-widget', HomeDriveWidget);
