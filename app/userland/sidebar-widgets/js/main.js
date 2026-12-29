/* globals nomad */
// nomad://sidebar-widgets: the shelf of drive widgets pinned to the sidebar (ADR-0060 amendment 2).
// It is shown in a view of its own over a gap the sidebar keeps under its pinned tiles
// (bg/ui/subwindows/sidebar-shelf.ts), never inside the shell window.
//
// Each widget is a header (the drive's icon, the widget's title and the drive's name, Refresh and
// More on hover, a chevron) and, when open, the drive's page in a sandboxed frame, drawn by the home
// page's own <home-drive-widget>. A click on the header folds or opens it, on this computer only;
// a folded widget's page isn't loaded at all. The page tells bg how tall it is, and the sidebar
// sizes the gap to that.

import { LitElement, html } from 'nomad://app-stdlib/vendor/lit-element/lit-element.js';
import { repeat } from 'nomad://app-stdlib/vendor/lit-element/lit-html/directives/repeat.js';
import 'nomad://desktop/js/com/drive-widget.js';

const SIDEBAR_MAX_HEIGHT = 320; // shared/sidebar-widgets.mjs

class SidebarShelf extends LitElement {
  static get properties() {
    return {
      widgets: { type: Array },
      writable: { type: Boolean },
    };
  }

  // Light DOM, so the page's stylesheet (and Font Awesome) reach it.
  createRenderRoot() {
    return this;
  }

  constructor() {
    super();
    this.widgets = [];
    this.writable = true;
    this.loading = new Set(); // keys of widgets whose page is loading
    this.menuFor = '';
    this.sentHeight = -1;
    this.heightFrame = 0;
  }

  connectedCallback() {
    super.connectedCallback();
    this.load();
    try {
      const events = nomad.sidebarWidgets.watch();
      events.addEventListener('changed', () => this.load());
    } catch (e) {
      console.log('Could not watch the sidebar’s widgets', e);
    }
    this.resizer = new ResizeObserver(() => this.reportHeight());
    this.resizer.observe(this);
    // Dark and light follow the computer, as the sidebar does.
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => this.requestUpdate());
  }

  async load() {
    try {
      const state = await nomad.sidebarWidgets.list();
      this.widgets = state.widgets || [];
      this.writable = state.writable !== false;
    } catch (e) {
      console.log('Could not read the sidebar’s widgets', e);
    }
  }

  // How tall the shelf is, for the gap the sidebar keeps. Once a frame, and only when it changed.
  reportHeight() {
    cancelAnimationFrame(this.heightFrame);
    this.heightFrame = requestAnimationFrame(() => {
      const h = Math.ceil(this.getBoundingClientRect().height);
      if (h === this.sentHeight) return;
      this.sentHeight = h;
      nomad.sidebarWidgets.setHeight(h).catch(() => {});
    });
  }

  render() {
    document.title = 'Sidebar widgets';
    return html`<div class="shelf" role="list" aria-label="Widgets pinned to the sidebar">
      ${repeat(
        this.widgets,
        (w) => w.key,
        (w) => this.renderWidget(w)
      )}
    </div>`;
  }

  renderWidget(w) {
    const open = !w.folded;
    const title = w.title || 'Widget';
    const from = w.driveTitle || '';
    return html`<div class="w" role="listitem">
      <div
        class="w-head ${this.menuFor === w.key ? 'menu-open' : ''}"
        role="button"
        tabindex="0"
        aria-expanded=${open ? 'true' : 'false'}
        title=${open ? `Fold ${title}` : `Open ${title}`}
        @click=${(e) => this.onHeadClick(e, w)}
        @keydown=${(e) => this.onHeadKey(e, w)}
        @contextmenu=${(e) => this.onMenu(e, w)}
      >
        <img class="w-icon" src="asset:favicon:hyper://${w.drive}/" alt="" aria-hidden="true" />
        <span class="w-title">${title}${from ? html`<small>${from}</small>` : ''}</span>
        ${open && !w.gone
          ? html`<button
              class="w-btn"
              title="Refresh"
              aria-label=${`Refresh ${title}`}
              @click=${(e) => this.onRefresh(e, w)}
            >
              <span class="fas fa-redo-alt" aria-hidden="true"></span>
            </button>`
          : ''}
        <button
          class="w-btn"
          title="More"
          aria-label=${`More for ${title}`}
          aria-haspopup="menu"
          @click=${(e) => this.onMenu(e, w)}
        >
          <span class="fas fa-ellipsis-h" aria-hidden="true"></span>
        </button>
        <span class="w-chev fas fa-chevron-${open ? 'down' : 'right'}" aria-hidden="true"></span>
      </div>
      ${open ? this.renderBody(w) : ''}
    </div>`;
  }

  renderBody(w) {
    if (w.gone) {
      return html`<div class="w-body">
        <div class="w-gone">
          Its drive doesn’t offer this widget anymore.
          ${this.writable
            ? html`<div><button @click=${() => this.unpin(w)}>Unpin From Sidebar</button></div>`
            : ''}
        </div>
      </div>`;
    }
    const widget = { ...w, src: w.frame.src, height: w.frame.height };
    return html`<div class="w-body ${this.loading.has(w.key) ? 'loading' : ''}">
      <home-drive-widget
        data-key=${w.key}
        .widget=${widget}
        .label=${w.title}
        .maxHeight=${SIDEBAR_MAX_HEIGHT}
        @widget-state=${(e) => this.onWidgetState(w, e.detail)}
      ></home-drive-widget>
    </div>`;
  }

  onHeadClick(e, w) {
    if (e.target.closest('button')) return;
    this.toggle(w);
  }

  onHeadKey(e, w) {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      this.toggle(w);
    }
  }

  toggle(w) {
    // Shown at once; the list comes back the same from bg.
    this.widgets = this.widgets.map((x) => (x.key === w.key ? { ...x, folded: !w.folded } : x));
    nomad.sidebarWidgets.fold(w.key, !w.folded).catch((err) => console.log(err));
  }

  onRefresh(e, w) {
    e.stopPropagation();
    this.widgetEl(w)?.refresh();
  }

  async onMenu(e, w) {
    e.preventDefault();
    e.stopPropagation();
    this.menuFor = w.key;
    this.requestUpdate();
    try {
      // Under the ⋯ button, or where the header was right-clicked.
      const btn = e.currentTarget.closest('button');
      const r = btn?.getBoundingClientRect();
      const at = r ? { x: r.left, y: r.bottom + 2 } : { x: e.clientX, y: e.clientY };
      const pick = await nomad.sidebarWidgets.showMenu(w.key, at);
      if (pick === 'refresh') this.widgetEl(w)?.refresh();
    } finally {
      this.menuFor = '';
      this.requestUpdate();
    }
  }

  unpin(w) {
    nomad.sidebarWidgets.unpin(w.key).catch((err) => console.log(err));
  }

  onWidgetState(w, detail) {
    const was = this.loading.has(w.key);
    if (detail?.loading) this.loading.add(w.key);
    else this.loading.delete(w.key);
    if (was !== this.loading.has(w.key)) this.requestUpdate();
  }

  widgetEl(w) {
    return [...this.querySelectorAll('home-drive-widget')].find((el) => el.dataset.key === w.key);
  }
}

customElements.define('sidebar-shelf', SidebarShelf);
