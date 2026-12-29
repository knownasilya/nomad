// The MutationObserver the WebMCP polyfill gets (model-context.js), so that a page's own changes
// don't cost it a read of the whole page.
//
// The polyfill makes tools from forms with `toolname`. To notice them it watches every change of
// every attribute, text and element, and after each batch it walks every element on the page. On a
// page of 10,000 elements that added about 40 ms of work to each key in an editor. This observer
// runs the polyfill's walk after a pause, at most once in a while, and until the page has a form
// with `toolname` it watches only added elements and the two attributes that make a form a tool.
//
// It runs in the page's main world from its toString(), so it must use nothing outside itself.
export function makeFormWatchObserver(win: any): typeof MutationObserver {
  const FIRST_WAIT_MS = 50; // after a quiet spell, so tools on a new page show quickly
  const GAP_MS = 1000; // between two walks of a page with no tool form
  const FORM_GAP_MS = 250; // and of one that has some: its fields are the tool's inputs
  const TOOL_ATTRS = ['toolname', 'tooldescription'];
  const FORM = 'form[toolname]';

  const Native = win.MutationObserver as typeof MutationObserver;
  const now = () => win.performance.now();
  // Taken now, so a page that wraps them later changes nothing here.
  const later = win.setTimeout.bind(win);

  // The polyfill gives one callback to an observer per document and open shadow root, and one call
  // of it walks them all, so the wait belongs to the callback.
  const jobs = new WeakMap<MutationCallback, any>();
  const jobOf = (cb: MutationCallback) => {
    let job = jobs.get(cb);
    if (!job) {
      job = { observers: new Set(), changed: new Set(), last: -Infinity, waiting: false };
      jobs.set(cb, job);
    }
    return job;
  };

  class FormWatchObserver {
    cb: MutationCallback;
    inner: MutationObserver;
    target: Node | null = null;
    opts: MutationObserverInit = {};
    full = false;

    constructor(cb: MutationCallback) {
      this.cb = cb;
      this.inner = new Native((records) => {
        const job = jobOf(cb);
        // Which forms changed only matters where there are tool forms.
        if (this.full) for (const r of records) job.changed.add(r.target);
        this.schedule();
      });
    }

    observe(target: Node, opts: MutationObserverInit) {
      this.target = target;
      this.opts = opts;
      jobOf(this.cb).observers.add(this);
      this.full = this.hasForm();
      this.watch();
    }

    disconnect() {
      this.inner.disconnect();
      this.target = null;
      jobOf(this.cb).observers.delete(this);
    }

    takeRecords() {
      return this.inner.takeRecords();
    }

    hasForm() {
      return !!(this.target as ParentNode | null)?.querySelector?.(FORM);
    }

    watch() {
      this.inner.disconnect();
      if (!this.target) return;
      this.inner.observe(
        this.target,
        this.full ? this.opts : { childList: true, subtree: true, attributes: true, attributeFilter: TOOL_ATTRS }
      );
    }

    schedule() {
      const job = jobOf(this.cb);
      if (job.waiting) return;
      job.waiting = true;
      let anyForm = false;
      for (const o of job.observers) if (o.full) anyForm = true;
      const gap = anyForm ? FORM_GAP_MS : GAP_MS;
      later(() => {
        job.waiting = false;
        const records = [...job.changed].map((target) => ({ target }));
        job.changed.clear();
        for (const o of [...job.observers]) {
          const full = o.hasForm();
          if (full === o.full) continue;
          o.full = full;
          o.watch();
        }
        this.cb.call(this as any, records as any, this as any);
        job.last = now();
      }, Math.max(FIRST_WAIT_MS, job.last + gap - now()));
    }
  }
  return FormWatchObserver as any;
}
