// nomad://objects/[?drive=<key or url>[&name=<object>]] — the Objects Inspector: devtools for the
// durable objects (nomad.objects, ADR-0052) this Device runs. For each object: its raw state, now or
// right after any message (time travel), every message in fold order with what it did, the pending
// alarms (with Fire now), its code, and a form to make a call by hand. Site info's Tools menu opens
// it on the drive's objects.
//
// Backend: the internal nomad.objectsDevtools API (bg/web-apis/bg/objects-devtools.ts →
// app/bg/objects/). Vanilla JS (served as-is, no bundle), styled with the app-stdlib tokens like
// nomad://versions.

const params = new URLSearchParams(location.search);

const state = {
  drive: driveKey(params.get('drive') || ''),
  name: params.get('name') || '',
  tab: params.get('tab') || 'state',
  list: [], // every object open or kept on this Device
  driveNames: [], // names in ?drive's /objects/
  loadingList: true,
  detail: null, // inspect() result for the selected object
  loading: false,
  error: '',
  upTo: null, // a message id: show the state right after it
  callAction: '',
  callArgs: '{}',
  callResult: null, // { ok, text }
  busy: false,
  toast: '',
};

function driveKey(s) {
  const m = /^(?:hyper:\/\/)?([0-9a-f]{64})(?:[/?#]|$)/i.exec(String(s).trim());
  return m ? m[1].toLowerCase() : '';
}

const shortKey = (k) => (k ? k.slice(0, 6) + '…' : '');
const api = () => nomad.objectsDevtools;

// --- loading --------------------------------------------------------------------------------------

async function loadList() {
  try {
    state.list = await api().list();
    state.driveNames = state.drive ? await api().namesIn(state.drive) : [];
    // A drive with one object: open it.
    if (state.drive && !state.name && state.driveNames.length === 1) select(state.drive, state.driveNames[0], { replace: true });
  } catch (err) {
    state.error = err.message || String(err);
  }
  state.loadingList = false;
  render();
}

async function loadDetail({ quiet = false } = {}) {
  if (!state.drive || !state.name) {
    state.detail = null;
    render();
    return;
  }
  if (!quiet) {
    state.loading = true;
    render();
  }
  try {
    state.detail = await api().inspect(state.drive, state.name, state.upTo);
    if (state.upTo && !state.detail.upTo) state.upTo = null; // that message is gone
    if (!state.callAction && state.detail.actions?.length) state.callAction = state.detail.actions[0];
    state.error = '';
  } catch (err) {
    state.detail = null;
    state.error = err.message || String(err);
  }
  state.loading = false;
  render();
}

function select(drive, name, { replace = false } = {}) {
  state.drive = drive;
  state.name = name;
  state.upTo = null;
  state.callAction = '';
  state.callResult = null;
  const u = new URL(location.href);
  u.searchParams.set('drive', drive);
  if (name) u.searchParams.set('name', name);
  else u.searchParams.delete('name');
  if (replace) history.replaceState(null, '', u);
  else history.pushState(null, '', u);
  loadDetail();
}

function setTab(tab) {
  state.tab = tab;
  const u = new URL(location.href);
  u.searchParams.set('tab', tab);
  history.replaceState(null, '', u);
  render();
}

window.addEventListener('popstate', () => {
  const p = new URLSearchParams(location.search);
  state.drive = driveKey(p.get('drive') || '');
  state.name = p.get('name') || '';
  state.tab = p.get('tab') || 'state';
  state.upTo = null;
  loadList();
  loadDetail();
});

// Live: re-read when the selected object changes (debounced), and the list now and then.
let detailTimer = null;
let listTimer = null;
function onChanged(e) {
  const d = e?.detail || e || {};
  if (d.drive === state.drive && d.name === state.name && !detailTimer) {
    detailTimer = setTimeout(() => {
      detailTimer = null;
      loadDetail({ quiet: true });
    }, 300);
  }
  if (!listTimer) {
    listTimer = setTimeout(() => {
      listTimer = null;
      loadList();
    }, 1000);
  }
}

// --- actions --------------------------------------------------------------------------------------

function toast(text) {
  state.toast = text;
  render();
  setTimeout(() => {
    if (state.toast === text) {
      state.toast = '';
      render();
    }
  }, 3000);
}

async function runCall() {
  state.busy = true;
  state.callResult = null;
  render();
  try {
    const r = await api().call(state.drive, state.name, state.callAction, state.callArgs);
    state.callResult = r.error
      ? { ok: false, text: `Refused: ${r.error}` }
      : { ok: true, text: `Applied as message #${r.seq}` };
  } catch (err) {
    state.callResult = { ok: false, text: err.message || String(err) };
  }
  state.busy = false;
  await loadDetail({ quiet: true });
}

async function fireAlarm(key) {
  state.busy = true;
  render();
  try {
    const r = await api().fireAlarm(state.drive, state.name, key);
    toast(r.error ? `The alarm ran and was refused: ${r.error}` : `Alarm “${key}” ran`);
  } catch (err) {
    toast(err.message || String(err));
  }
  state.busy = false;
  await loadDetail({ quiet: true });
}

async function stopKeeping() {
  await api().forget(state.drive, state.name);
  toast('This Device won’t open it at start any more');
  loadList();
}

function travel(id) {
  state.upTo = id;
  state.tab = 'state';
  loadDetail({ quiet: true });
}

// --- DOM helpers ----------------------------------------------------------------------------------

function el(tag, attrs = {}, children = []) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k === 'class') n.className = v;
    else if (k === 'value') n.value = v;
    else n.setAttribute(k, v === true ? '' : v);
  }
  for (const c of [].concat(children)) {
    if (c === null || c === undefined || c === false) continue;
    n.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return n;
}

const icon = (name, extra = '') => el('span', { class: `fas fa-fw fa-${name} ${extra}`, 'aria-hidden': 'true' });

function iconBtn(name, label, onclick, attrs = {}) {
  return el('button', { class: 'icon-btn', title: label, 'aria-label': label, onclick, ...attrs }, [icon(name)]);
}

function notice(title, text) {
  return el('div', { class: 'notice' }, [el('h3', {}, [title]), el('p', {}, [text])]);
}

const timeFmt = (t) =>
  new Date(t).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' });

function relTime(t) {
  const s = Math.round((t - Date.now()) / 1000);
  const a = Math.abs(s);
  const span = a < 60 ? `${a}s` : a < 3600 ? `${Math.round(a / 60)} min` : a < 86400 ? `${Math.round(a / 3600)} h` : `${Math.round(a / 86400)} d`;
  return s >= 0 ? `in ${span}` : `${span} ago`;
}

function short(value, max = 80) {
  const t = value === undefined ? '' : JSON.stringify(value);
  return t.length > max ? t.slice(0, max - 1) + '…' : t;
}

// A collapsible JSON tree: objects and arrays open to depth 2.
function tree(value, depth = 0, key = null) {
  const label = key === null ? null : el('span', { class: 'k' }, [key, ': ']);
  if (value && typeof value === 'object') {
    const entries = Array.isArray(value) ? value.map((v, i) => [String(i), v]) : Object.entries(value);
    const summary = Array.isArray(value) ? `Array(${entries.length})` : `{${entries.length}}`;
    if (!entries.length) return el('div', { class: 'leaf' }, [label, el('span', { class: 'p' }, [Array.isArray(value) ? '[]' : '{}'])]);
    const d = el('details', { open: depth < 2 }, [
      el('summary', {}, [label, el('span', { class: 'p' }, [summary])]),
      el('div', { class: 'kids' }, entries.map(([k, v]) => tree(v, depth + 1, k))),
    ]);
    return d;
  }
  const cls = value === null ? 'null' : typeof value;
  return el('div', { class: 'leaf' }, [label, el('span', { class: 'v ' + cls }, [JSON.stringify(value)])]);
}

// --- rendering ------------------------------------------------------------------------------------

function groups() {
  // Drives with the objects open here, plus ?drive's own names.
  const byDrive = new Map();
  for (const o of state.list) {
    if (!byDrive.has(o.drive)) byDrive.set(o.drive, { drive: o.drive, title: o.title, items: new Map() });
    const g = byDrive.get(o.drive);
    if (o.title) g.title = o.title;
    g.items.set(o.name, o);
  }
  if (state.drive) {
    if (!byDrive.has(state.drive)) byDrive.set(state.drive, { drive: state.drive, title: '', items: new Map() });
    const g = byDrive.get(state.drive);
    for (const n of state.driveNames) if (!g.items.has(n)) g.items.set(n, { drive: state.drive, name: n, open: false });
    if (state.name && !g.items.has(state.name)) g.items.set(state.name, { drive: state.drive, name: state.name, open: false });
  }
  const out = [...byDrive.values()];
  out.sort((a, b) => (a.drive === state.drive ? -1 : b.drive === state.drive ? 1 : (a.title || a.drive).localeCompare(b.title || b.drive)));
  return out;
}

function renderSidebar() {
  const gs = groups();
  return el('aside', {}, [
    state.loadingList
      ? el('div', { class: 'quiet pad' }, ['Loading…'])
      : !gs.length
        ? el('div', { class: 'quiet pad' }, ['No objects are open on this Device. Open a page that uses nomad.objects, or pick Objects in a drive’s site info (Tools).'])
        : null,
    ...gs.map((g) =>
      el('section', { class: 'group' }, [
        el('h2', {}, [
          el('a', { class: 'drive-link', href: `hyper://${g.drive}/`, target: '_blank', title: `Open ${g.title || 'the drive'} (hyper://${shortKey(g.drive)})` }, [
            el('span', { class: 'drive-title' }, [g.title || shortKey(g.drive)]),
            icon('external-link-alt', 'drive-link-icon'),
          ]),
        ]),
        el(
          'ul',
          {},
          [...g.items.values()]
            .sort((a, b) => a.name.localeCompare(b.name))
            .map((o) => {
              const selected = o.drive === state.drive && o.name === state.name;
              const status = !o.open ? 'closed' : o.error ? 'error' : o.ready ? 'ok' : 'closed';
              return el('li', {}, [
                el(
                  'a',
                  {
                    href: `?drive=${o.drive}&name=${encodeURIComponent(o.name)}`,
                    class: selected ? 'selected' : '',
                    'aria-current': selected ? 'page' : null,
                    onclick: (e) => {
                      e.preventDefault();
                      select(o.drive, o.name);
                    },
                  },
                  [
                    el('span', { class: 'dot ' + status, title: status === 'ok' ? 'Running' : status === 'error' ? o.error : 'Not open' }),
                    el('span', { class: 'name' }, [o.name]),
                    o.open && o.messages !== undefined ? el('span', { class: 'quiet count' }, [String(o.messages)]) : null,
                  ]
                ),
              ]);
            })
        ),
      ])
    ),
  ]);
}

function stat(label, value, title) {
  return el('div', { class: 'stat', title }, [el('div', { class: 'label' }, [label]), el('div', { class: 'value' }, [value])]);
}

function renderHead(d) {
  const i = d.info;
  const refused = d.entries.filter((e) => e.outcome === 'rejected').length;
  const kept = state.list.find((o) => o.drive === state.drive && o.name === state.name)?.kept;
  return el('div', { class: 'obj-head' }, [
    el('div', { class: 'title-row' }, [
      el('h1', {}, [state.name]),
      el('span', { class: 'quiet', title: state.drive }, [d.title || shortKey(state.drive)]),
      el('div', { class: 'spacer' }),
      kept ? el('button', { class: 'btn', onclick: stopKeeping, title: 'Don’t open this object when Nomad starts' }, ['Stop keeping']) : null,
      el('a', { class: 'btn', href: `hyper://${state.drive}/`, target: '_blank' }, [icon('external-link-alt'), 'Open drive']),
      iconBtn('sync-alt', 'Reload', () => loadDetail({ quiet: true })),
    ]),
    el('div', { class: 'stats' }, [
      stat('Status', i.ready ? 'Running' : i.error ? 'Code error' : 'Not ready'),
      stat('This Device', i.writable ? 'Writes the drive' : 'Visitor', d.me || ''),
      stat('Alarms run on', i.writable ? (i.host ? 'This Device' : 'Another Writer') : 'A Writer', 'The host: the Writer with the lowest key that has this object open'),
      stat('Peers', `${i.peers} · ${i.writersOnline} writing`, 'Devices with this object open, and how many of them write the drive'),
      stat('Messages', `${d.entries.length}${refused ? ` · ${refused} refused` : ''}`),
      stat('Alarms', String(d.alarms.length)),
    ]),
  ]);
}

function renderTabs(d) {
  const tabs = [
    ['state', 'State'],
    ['messages', `Messages (${d.entries.length})`],
    ['alarms', `Alarms (${d.alarms.length})`],
    ['code', 'Code'],
    ['call', 'Call'],
  ];
  return el(
    'nav',
    { class: 'tabs', role: 'tablist' },
    tabs.map(([id, label]) =>
      el('button', { class: 'tab', role: 'tab', 'aria-selected': String(state.tab === id), onclick: () => setTab(id) }, [label])
    )
  );
}

function who(e, me) {
  if (e.alarm) return el('span', { class: 'who alarm' }, [icon('clock'), ' alarm']);
  const key = el('span', { class: 'mono', title: e.writer }, [shortKey(e.writer)]);
  const mine = me && e.writer === me ? el('span', { class: 'quiet' }, [' (this Device)']) : null;
  if (e.relayed) return el('span', { class: 'who' }, ['visitor via ', key, mine]);
  return el('span', { class: 'who' }, [key, mine]);
}

function outcome(e) {
  const map = { applied: ['ok', 'Applied'], rejected: ['bad', 'Refused'], stale: ['quiet', 'Stale alarm'], duplicate: ['quiet', 'Duplicate'] };
  const [cls, text] = map[e.outcome] || ['quiet', e.outcome];
  return el('span', { class: 'badge ' + cls, title: e.error || null }, [text]);
}

function renderState(d) {
  const at = state.upTo ? d.entries.find((e) => e.id === state.upTo) : null;
  return el('div', {}, [
    at
      ? el('div', { class: 'banner' }, [
          icon('history'),
          el('span', {}, [`The state right after message #${at.seq}, `, el('code', {}, [at.action]), ` at ${timeFmt(at.at)}.`]),
          el('button', { class: 'btn', onclick: () => travel(null) }, ['Back to now']),
        ])
      : el('p', { class: 'quiet hint' }, ['The whole state, as the code keeps it (not what view() shows a page). Click a message to see the state right after it.']),
    d.state === null ? notice('No state', d.error || 'The code didn’t load.') : el('div', { class: 'tree' }, [tree(d.state)]),
  ]);
}

function renderMessages(d) {
  if (!d.entries.length) return notice('No messages yet', 'Calls to this object show here, in the order every Device runs them.');
  const rows = [...d.entries].reverse();
  return el('div', { class: 'rows' }, [
    ...rows.map((e) =>
      el(
        'button',
        {
          class: 'row msg' + (state.upTo === e.id ? ' current' : ''),
          onclick: () => travel(e.id),
          title: 'Show the state right after this message',
        },
        [
          el('span', { class: 'seq mono' }, ['#' + e.seq]),
          el('div', { class: 'main' }, [
            el('div', {}, [el('code', {}, [e.action]), ' ', el('span', { class: 'mono args' }, [short(e.args)])]),
            el('div', { class: 'quiet small' }, [timeFmt(e.at), ' · ', who(e, d.me)]),
            e.error ? el('div', { class: 'bad small' }, [e.error]) : null,
          ]),
          outcome(e),
        ]
      )
    ),
  ]);
}

function renderAlarms(d) {
  if (!d.alarms.length) return notice('No alarms', 'An action sets one with ctx.schedule(at, action, args, key).');
  const canFire = d.info.writable;
  return el('div', { class: 'rows' }, [
    ...d.alarms.map((a) =>
      el('div', { class: 'row' }, [
        icon('clock', 'quiet'),
        el('div', { class: 'main' }, [
          el('div', {}, [el('code', {}, [a.action]), ' ', el('span', { class: 'mono args' }, [short(a.args)])]),
          el('div', { class: 'quiet small' }, [el('span', { class: 'mono' }, [a.key]), ` · due ${timeFmt(a.at)} (${relTime(a.at)})`]),
        ]),
        el(
          'button',
          {
            class: 'btn',
            disabled: !canFire || state.busy,
            title: canFire ? 'Run this alarm now instead of waiting' : 'Only a Device that writes this drive can fire an alarm',
            onclick: () => fireAlarm(a.key),
          },
          [icon('play'), 'Fire now']
        ),
      ])
    ),
  ]);
}

function renderCode(d) {
  if (d.code === null) return notice('No code', `This drive has no /objects/${state.name}.js.`);
  return el('div', {}, [
    d.error ? el('div', { class: 'banner bad' }, [icon('exclamation-triangle'), el('span', {}, [d.error])]) : null,
    el('div', { class: 'code-head' }, [
      el('span', { class: 'mono quiet' }, [`/objects/${state.name}.js`]),
      el('div', { class: 'spacer' }),
      el('a', { class: 'btn', href: `hyper://${state.drive}/objects/${encodeURIComponent(state.name)}.js`, target: '_blank' }, [icon('external-link-alt'), 'Open file']),
    ]),
    el('pre', { class: 'code' }, [d.code]),
  ]);
}

function renderCall(d) {
  const listId = 'actions-list';
  return el('div', { class: 'call' }, [
    el('p', { class: 'quiet hint' }, [
      d.info.writable
        ? 'Runs as this Device, like a call from one of the drive’s pages. It’s a real message: every Device sees it.'
        : 'This Device doesn’t write the drive, so the call goes to a Writer online, as a visitor’s.',
    ]),
    el('label', { for: 'call-action' }, ['Action']),
    el('input', {
      id: 'call-action',
      list: listId,
      value: state.callAction,
      autocomplete: 'off',
      oninput: (e) => (state.callAction = e.target.value),
    }),
    el('datalist', { id: listId }, (d.actions || []).map((a) => el('option', { value: a }))),
    el('label', { for: 'call-args' }, ['Arguments (JSON)']),
    el('textarea', { id: 'call-args', rows: '6', spellcheck: 'false', oninput: (e) => (state.callArgs = e.target.value) }, [state.callArgs]),
    el('div', { class: 'call-row' }, [
      el('button', { class: 'btn primary', disabled: state.busy || !state.callAction || !d.info.ready, onclick: runCall }, [icon('play'), 'Call']),
      state.callResult ? el('span', { class: state.callResult.ok ? 'ok' : 'bad', role: 'status' }, [state.callResult.text]) : null,
    ]),
  ]);
}

function renderMain() {
  if (!state.name) {
    if (state.drive && !state.loadingList && !state.driveNames.length)
      return notice('No objects in this drive', 'An object is a file in the drive’s /objects/ folder, such as /objects/orders.js.');
    return notice('Pick an object', 'Objects this Device runs are on the left.');
  }
  if (state.loading && !state.detail) return el('div', { class: 'quiet pad' }, [icon('circle-notch', 'fa-spin'), ' Opening the object…']);
  if (state.error && !state.detail) return notice('Couldn’t open this object', state.error);
  const d = state.detail;
  if (!d) return null;
  const body = { state: renderState, messages: renderMessages, alarms: renderAlarms, code: renderCode, call: renderCall }[state.tab] || renderState;
  return el('div', {}, [renderHead(d), d.error && state.tab !== 'code' ? el('div', { class: 'banner bad' }, [icon('exclamation-triangle'), el('span', {}, [d.error])]) : null, renderTabs(d), el('div', { class: 'panel' }, [body(d)])]);
}

function render() {
  const app = document.getElementById('app');
  const tabNames = { state: 'State', messages: 'Messages', alarms: 'Alarms', code: 'Code', call: 'Call' };
  document.title = [state.name, state.name ? tabNames[state.tab] : '', 'Objects Inspector'].filter(Boolean).join(' · ');
  // Keep focus and caret in the call form across renders.
  const focused = document.activeElement?.id;
  const sel = focused && document.activeElement.selectionStart;
  app.replaceChildren(
    el('header', {}, [
      el('div', { class: 'brand' }, [el('img', { src: 'asset:favicon:nomad://objects/', alt: '' }), 'Objects Inspector']),
      el('div', { class: 'spacer' }),
      el('a', { class: 'btn', href: 'https://nomad.pages.dev/docs/api/apis/nomad.objects/', target: '_blank' }, [icon('book'), 'Docs']),
    ]),
    el('div', { class: 'layout' }, [renderSidebar(), el('main', {}, [renderMain()])]),
    state.toast ? el('div', { class: 'toast', role: 'status' }, [state.toast]) : null
  );
  if (focused) {
    const n = document.getElementById(focused);
    if (n) {
      n.focus();
      if (typeof sel === 'number' && n.setSelectionRange) n.setSelectionRange(sel, sel);
    }
  }
}

render();
loadList();
loadDetail();
try {
  const events = api().watch();
  events.addEventListener('changed', onChanged);
} catch {}
setInterval(() => {
  if (state.tab === 'alarms') render(); // "in 3 min" moves
}, 15000);
