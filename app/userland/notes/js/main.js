// nomad://notes — Markdown notes that follow the user to each of their Devices, edited the way
// Obsidian edits them: Live Preview, [[note links]], and linked mentions under each note.
//
// Notes come from nomad.vault (bg/web-apis/bg/vault-apps.ts, ADR-0017) and live in the Vault, so the
// user's other Devices (the phone too) read and edit the same notes. Another Device's edit arrives
// on watchAppData(). The record format and the link rules are in shared/vault-apps.mjs; the editor
// is ./editor/ (shared with the phone's Notes).
//
// A note is one Markdown body; its first line is its title. Edits save a moment after typing stops.
// Each save names the version it started from, so an edit made at the same time on another Device
// is never lost: the later one is saved as a conflict copy. A note left empty is never stored, and
// an emptied one is deleted when you leave it. Retitling a note updates the links to it.
//
// A note is the user's, in every Space, or kept only in this Space (ADR-0029). The list shows the
// Space's notes first, under the Space's name, then All Spaces; the toolbar's scope button moves the
// open note between them. A new note is kept in this Space.
//
// Each note has its own address, nomad://notes/<id>, so back and forward move between notes.
// The header's List / Canvas switch swaps the list and the editor for a canvas of every note and
// the links between them (./graph.js, drawn by app-stdlib's canvas); ?view=canvas in the address keeps it across back and
// forward, and the last choice is remembered for the next visit.
//
// A note can have topics (ADR-0035): the bar above its text shows them, adds and removes them, and
// asks the AI to suggest some. This Device's AI also sorts notes by itself once they settle
// (bg/web-apis/bg/note-topics.ts). The Topics dropdown above the list (All by default) shows the
// notes with any of the topics ticked in it, and on the canvas every topic is a hub with its notes
// around it; clicking a hub lists its notes.
// An open note is edited live (ADR-0041, ./live.js): the editor joins the note's session in bg, which
// the same note open on the user's other Devices joins too, and which the AI types into when it edits
// the note. Their edits appear as they happen, with their cursors, and the session saves the note.
// Bundled (scripts/build.js → js/main.build.js), styled with the app-stdlib tokens like nomad://reader.

import { createNoteEditor } from './editor/index.js';
import { keymap } from '@codemirror/view';
import { yCollab, yUndoManagerKeymap } from 'y-codemirror.next';
import { connectLiveNote, canLive, colorFor, setYText } from './live.js';
import { createGraphView } from '../../app-stdlib/js/graph/view.js';
import { noteGraph, noteTexts, noteGraphCounts, topicNodeId } from './graph.js';
import { noteTitle, noteSnippet, makeResolver, linkedIds } from '../../../../shared/vault-apps.mjs';
import { queryWords, matchesWords, matchSnippet, markPieces } from '../../app-stdlib/js/search-match.js';
import { notesPageTitle } from './page-title.js';
import { showAiOrigins } from '../../app-stdlib/js/ai-origin.js';
import { isTopicOn, toggleTopic, keepKnownTopics, matchesTopics, topicFilterLabel } from './topic-filter.js';

const SAVE_DELAY = 700;
const LIVE_LEAVE_RELOAD_MS = 1500; // after leaving a live note with unsaved text (keepLiveText)
const EDITOR_HINT = 'Start typing. The first line is the title. Type [[ to link a note or a file in Assets.';
const VIEW_KEY = 'nomad-notes-view';

const state = {
  notes: [], // stored notes, newest first
  assets: null, // the Space's files, folders and tags in Assets, for [[ (loadAssets)
  query: '',
  loaded: false,
  writable: true, // false while a Device that just joined waits for the Vault
  linked: false, // another Device shares the Vault
  space: null, // this page's Space key, or null
  spaceName: null,
  shared: false, // this Space is shared with other people (ADR-0029)
  canWriteSpace: true, // false for a person who can only view the shared Space
  members: 0,
  ownName: null, // this person's name in the shared Space, for the cursor others see
  topics: [], // the topics ticked in the filter: the list shows notes with any of them; none is All
  // What the AI is doing with topics: { autoTopics, tagging: [noteId], noRuntime }.
  ai: { autoTopics: false, tagging: [], noRuntime: false },
};

// The note in the editor: { id: string | null, body, base, openedTitle, conflictOf, inSpace }. id
// is null until the first save; base is the updatedAt of the version the editor started from;
// inSpace says the note is kept only in this Space.
let draft = null;
let dirty = false; // the editor has text that isn't saved
let saving = null; // the save in flight
let saveTimer = null;
let saveMsg = { kind: 'idle', text: '' };
let banner = null; // { text, originalId } after a conflict copy was made
let mentionsOpen = false; // the user opened Linked mentions; it stays open from note to note
let editor = null;
let view = 'list'; // 'list' (the list and the open note) or 'canvas' (the notes and their links)
let graph = null; // the canvas, made the first time it's shown
// The open note's live session (./live.js): { id, conn, synced, status }. Null while the note is
// new (not saved yet), when this device can't write, or when live editing isn't available.
let live = null;
let me = { name: 'This device', key: '' }; // this device, for the cursor others see
let editorHost = null;
let presenceEl = null;

const app = document.getElementById('app');
let listEl, topicsEl, topicBtn, topicLabel, topicClear, topicOffer, topicMenu, topicSearch, topicOptions, mainEl, searchInput, newBtn, savedEl, layoutEl, graphPane, graphInfo, graphHint;
const viewBtns = new Map();

// ── Boot ─────────────────────────────────────────────────────────────────────

renderShell();
init().catch((err) => {
  mainEl.replaceChildren(notice('exclamation-triangle', 'Notes failed to start', [err.message || String(err)]));
  console.error('[notes] init error:', err);
});

async function init() {
  nomad.vault
    .getThisDevice?.()
    .then((d) => {
      if (d) me = { name: d.name || me.name, key: d.key || '' };
    })
    .catch(() => {});
  await loadNotes();
  state.loaded = true;
  const fromUrl = idFromUrl();
  const params = new URLSearchParams(location.search);
  // A link to a note opens that note; a bare nomad://notes opens the view used last.
  if (params.get('view') === 'canvas') view = 'canvas';
  else if (!fromUrl && !params.has('write') && storedView() === 'canvas') view = 'canvas';
  const first = state.notes.find((n) => n.id === fromUrl) || state.notes[0];
  if (first) await openNote(first.id, { push: false });
  else renderAll();
  // A note just made from a page Highlight opens with ?write: the cursor goes to its end, to type.
  if (first && first.id === fromUrl && new URLSearchParams(location.search).has('write')) {
    history.replaceState(null, '', location.pathname);
    writeAtEnd();
  }
  window.addEventListener('beforeunload', () => {
    save();
  });
  window.addEventListener('popstate', () => {
    const id = idFromUrl();
    const v = viewFromUrl();
    if (v !== view) {
      view = v;
      applyView();
    }
    if (id && (!draft || draft.id !== id)) openNote(id, { push: false });
  });
  watchOtherDevices();
}

function writeAtEnd() {
  if (!editor || !state.writable) return;
  editor.view.dispatch({ selection: { anchor: editor.view.state.doc.length }, scrollIntoView: true });
  editor.focus();
}

function idFromUrl() {
  return decodeURIComponent(location.pathname.replace(/^\/+|\/+$/g, ''));
}

function viewFromUrl() {
  return new URLSearchParams(location.search).get('view') === 'canvas' ? 'canvas' : 'list';
}

function setUrl(id, push) {
  const path = '/' + (id ? encodeURIComponent(id) : '') + (view === 'canvas' ? '?view=canvas' : '');
  if (location.pathname + location.search === path) return;
  if (push) history.pushState(null, '', path);
  else history.replaceState(null, '', path);
}

function storedView() {
  try {
    return localStorage.getItem(VIEW_KEY);
  } catch {
    return null;
  }
}

// The List / Canvas switch. The open note stays open behind the canvas.
function setView(v) {
  if (v === view) return;
  view = v;
  try {
    localStorage.setItem(VIEW_KEY, v);
  } catch {}
  setUrl(draft?.id || null, true);
  applyView();
  if (v === 'list') editor?.focus();
}

// ── Data (nomad.vault) ───────────────────────────────────────────────────────

async function loadNotes() {
  const res = await nomad.vault.listNotes();
  state.notes = res.notes || [];
  state.writable = res.writable !== false;
  state.linked = !!res.linked;
  state.space = res.space || null;
  state.spaceName = res.space ? res.spaceName || 'This Space' : null;
  // A shared Space (ADR-0029): its notes are seen by its members. A new note goes to this Space.
  state.shared = !!res.shared;
  state.canWriteSpace = res.canWriteSpace !== false;
  state.members = res.members || 0;
  state.ownName = res.ownName || null; // this person's name in the shared Space
  state.ai = { autoTopics: false, tagging: [], noRuntime: false, ...(res.ai || {}) };
  // A ticked topic may have gone (its last note lost it, on this Device or another).
  state.topics = keepKnownTopics(state.topics, topicCounts());
  editor?.setNotes(state.notes);
  loadAssets();
}

// The Space's files, folders and tags in Assets, which [[ offers to link (editor/asset-links.js).
async function loadAssets() {
  try {
    const res = await nomad.vault.listAssets();
    state.assets = { assets: (res.assets || []).map(({ id, name, kind, folder, tags }) => ({ id, name, kind, folder, tags })), folders: res.folders || [] };
  } catch {
    state.assets = null;
  }
  editor?.setAssets(state.assets);
}

// Another Device added, edited, or deleted a note. This Device's own saves may not come back here
// (a Vault no other Device writes never sends them), so the page keeps its copy as it saves.
function watchOtherDevices() {
  let events;
  try {
    events = nomad.vault.watchAppData();
  } catch {
    return;
  }
  events.addEventListener('changed', reloadNotes);
}

// Read the notes again and redraw what changed, keeping the open note's editor.
async function reloadNotes() {
  try {
    await loadNotes();
  } catch {
    return;
  }
  if (draft && draft.id) editor?.setTicks(openTicks());
  if (draft && draft.id && !dirty && !saving) {
    const fresh = state.notes.find((n) => n.id === draft.id);
    if (!fresh) {
      // Deleted on another Device.
      draft = null;
      const next = state.notes[0];
      if (next) return openNote(next.id, { push: false });
    } else if (live && live.synced && live.id === draft.id) {
      draft.base = fresh.updatedAt; // the live session already has the text
    } else if (fresh.updatedAt !== draft.base) {
      draft.body = fresh.body;
      draft.base = fresh.updatedAt;
      editor?.setText(fresh.body);
    }
  }
  renderAll({ keepEditor: true });
}

function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, SAVE_DELAY);
}

async function save() {
  clearTimeout(saveTimer);
  if (saving) {
    await saving.catch(() => {});
    return save();
  }
  const target = draft;
  if (!target || !dirty) return;
  dirty = false;
  if (!target.id && !target.body.trim()) return; // an empty new note is never stored

  setSaveMsg('saving', 'Saving…');
  const wasId = target.id;
  saving = nomad.vault.saveNote({
    id: target.id || undefined,
    body: target.body,
    baseUpdatedAt: target.base || undefined,
    inSpace: !!target.inSpace,
  });
  try {
    const note = await saving;
    upsert(note);
    if (wasId && note.id !== wasId) {
      // Another Device saved this note while we edited it: our text is now a conflict copy.
      target.id = note.id;
      target.body = note.body;
      target.conflictOf = wasId;
      target.openedTitle = noteTitle(note.body);
      if (draft === target) {
        editor?.setText(note.body);
        setUrl(note.id, false);
        banner = { text: 'This note changed on another device while you edited it. Your version is saved here, as a copy.', originalId: wasId };
      }
      await loadNotes().catch(() => {});
      renderAll({ keepEditor: true });
    } else if (!wasId) {
      target.id = note.id;
      target.openedTitle = noteTitle(note.body);
      if (draft === target) {
        setUrl(note.id, false);
        renderAround(); // the topic bar, now that it has an id
        startLive({ keepLocal: true }); // stored now, so it can be edited live from here on
      }
    }
    target.base = note.updatedAt;
    setSaveMsg('saved', 'Saved');
  } catch (e) {
    if (draft === target) dirty = true;
    setSaveMsg('error', 'Not saved: ' + (e.message || e));
  } finally {
    saving = null;
  }
  renderList();
  if (dirty && draft === target && saveMsg.kind !== 'error') scheduleSave();
}

function upsert(note) {
  state.notes = [note, ...state.notes.filter((n) => n.id !== note.id)];
  editor?.setNotes(state.notes);
}

// A note whose topics changed: its place in the list stays (its updatedAt didn't change).
function replaceNote(note) {
  state.notes = state.notes.map((n) => (n.id === note.id ? note : n));
}

async function newNote(body = '') {
  await leaveNote();
  view = 'list';
  // A new note is kept in this Space; the scope button shows it in every Space. A person who can
  // only view a shared Space keeps it to themselves.
  draft = { id: null, body, base: null, openedTitle: null, conflictOf: null, inSpace: !!(state.space && state.canWriteSpace) };
  dirty = !!body;
  banner = null;
  setUrl(null, true);
  setSaveMsg('idle', '');
  renderAll();
  editor?.focus();
  if (dirty) save();
}

async function openNote(id, { push = true, heading = '' } = {}) {
  if (draft && draft.id === id) {
    if (heading) editor?.goToHeading(heading);
    return;
  }
  await leaveNote();
  const note = state.notes.find((n) => n.id === id);
  if (!note) {
    renderAll();
    return;
  }
  draft = {
    id: note.id,
    body: note.body,
    base: note.updatedAt,
    openedTitle: noteTitle(note.body),
    conflictOf: note.conflictOf || null,
    inSpace: !!note.space,
  };
  dirty = false;
  banner = null;
  setUrl(note.id, push);
  setSaveMsg('idle', '');
  renderAll();
  if (heading) editor?.goToHeading(heading);
}

// Save the open note before showing another one. An emptied note is deleted, not kept blank. A note
// whose title changed gets the links to it updated (like a rename in Obsidian).
async function leaveNote() {
  const prev = draft;
  if (!prev) return;
  const wasLive = !!(live && live.synced && live.id === prev.id);
  if (wasLive) keepLiveText(prev);
  await save();
  if (!prev.id || !state.writable) return;
  if (!prev.body.trim()) {
    try {
      await nomad.vault.deleteNote(prev.id);
      state.notes = state.notes.filter((n) => n.id !== prev.id);
    } catch (e) {
      console.warn('[notes] could not delete an empty note', e);
    }
    return;
  }
  const title = noteTitle(prev.body);
  if (prev.openedTitle && title !== prev.openedTitle) {
    try {
      const changed = await nomad.vault.renameNoteLinks({ id: prev.id, from: prev.openedTitle, to: title });
      if (changed) {
        await loadNotes();
        if (wasLive) keepLiveText(prev); // the session may not have stored the new title yet
      }
    } catch (e) {
      console.warn('[notes] could not update links to a renamed note', e);
    }
  }
}

async function deleteCurrent() {
  if (!draft) return;
  if (draft.id) {
    const where = state.linked ? ' from all your linked devices' : '';
    if (!confirm(`Delete “${noteTitle(draft.body)}”${where}?`)) return;
    clearTimeout(saveTimer);
    if (saving) await saving.catch(() => {});
    try {
      await nomad.vault.deleteNote(draft.id);
    } catch (e) {
      setSaveMsg('error', 'Not deleted: ' + (e.message || e));
      return;
    }
    state.notes = state.notes.filter((n) => n.id !== draft.id);
  }
  draft = null;
  dirty = false;
  banner = null;
  const next = visibleNotes()[0];
  if (next) openNote(next.id, { push: false });
  else {
    setUrl(null, false);
    renderAll();
  }
}

// The notes with the open note's unsaved text in place of its stored text.
function liveNotes() {
  if (!draft) return state.notes;
  const stored = draft.id ? state.notes.find((n) => n.id === draft.id) : null;
  const others = state.notes.filter((n) => n.id !== draft.id);
  return [{ ...(stored || {}), id: draft.id || '', body: draft.body, updatedAt: '￿' }, ...others];
}

// A note picked on the canvas opens in the list view; back returns to the canvas. A topic's hub
// lists that topic's notes.
async function openFromCanvas(id) {
  if (id.startsWith('topic:')) {
    const t = topicCounts().find((x) => topicNodeId(x.topic) === id);
    if (!t) return;
    state.topics = [t.topic];
    view = 'list';
    setUrl(draft?.id || null, true);
    applyView();
    renderList();
    return;
  }
  view = 'list';
  if (draft && draft.id === id) {
    setUrl(id, true);
    applyView();
    editor?.focus();
    return;
  }
  await openNote(id);
}

// Follow a link from the editor. A link to a note that doesn't exist yet creates it.
async function openLink(link) {
  if (link.kind === 'url') {
    openInTab(link.href);
    return;
  }
  const target = makeResolver(liveNotes())(link.target);
  if (target && target.id) {
    openNote(target.id, { heading: link.heading });
    return;
  }
  if (!state.writable) return;
  await newNote(`# ${link.target}\n\n`);
}

// ── Render ───────────────────────────────────────────────────────────────────

// The header is built once, so typing in the search box never loses focus to a re-render.
function renderShell() {
  searchInput = el('input', {
    type: 'search',
    placeholder: 'Search notes',
    title: 'Search notes (/)',
    'aria-label': 'Search notes',
    oninput: (e) => setQuery(e.target.value),
    onkeydown: (e) => {
      if (e.key === 'Escape') {
        searchInput.value = '';
        setQuery('');
      } else if (e.key === 'Enter' && view === 'canvas') {
        graph?.fit(); // to what matches
      }
    },
  });
  // "/" goes to the search box, as on many sites, unless you're typing somewhere.
  window.addEventListener('keydown', (e) => {
    if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.target.closest?.('input, textarea, [contenteditable], .cm-editor')) return;
    e.preventDefault();
    searchInput.focus();
    searchInput.select();
  });
  newBtn = el('button', { class: 'btn primary', onclick: () => newNote() }, [icon('plus'), ' New note']);
  const switcher = el('div', { class: 'view-switch', role: 'group', 'aria-label': 'View' }, [
    viewButton('list', 'list-ul', 'List'),
    viewButton('canvas', 'project-diagram', 'Canvas'),
  ]);

  const header = el('header', {}, [
    el('div', { class: 'brand' }, [el('img', { src: 'asset:favicon:nomad://notes/', alt: '' }), 'Notes']),
    el('div', { class: 'search-ctrl' }, [icon('search'), searchInput]),
    el('div', { class: 'header-actions' }, [switcher, newBtn]),
  ]);
  listEl = el('div', { class: 'notes' });
  renderTopicShell();
  const nav = el('nav', {}, [topicsEl, listEl, el('footer', {}, [])]);
  mainEl = el('main', {});
  graphInfo = el('span', { class: 'graph-info' });
  graphHint = el('div', { class: 'graph-hint' });
  graphPane = el('section', { class: 'graph-pane graph-surface', 'aria-label': 'Canvas' }, [
    el('div', { class: 'graph-overlay top' }, [
      graphInfo,
      el('span', { class: 'graph-legend' }, [el('span', { class: 'key key-topic' }, ['Topic']), el('span', { class: 'key key-note' }, ['Note'])]),
    ]),
    graphHint,
    el('div', { class: 'graph-overlay bottom' }, [
      el('button', { class: 'icon-btn', title: 'Zoom in', 'aria-label': 'Zoom in', onclick: () => graph?.zoomIn() }, [icon('plus')]),
      el('button', { class: 'icon-btn', title: 'Zoom out', 'aria-label': 'Zoom out', onclick: () => graph?.zoomOut() }, [icon('minus')]),
      el('button', { class: 'icon-btn', title: 'Fit all notes', 'aria-label': 'Fit all notes', onclick: () => graph?.fit() }, [icon('compress-arrows-alt')]),
    ]),
  ]);
  layoutEl = el('div', { class: 'layout' }, [nav, mainEl, graphPane]);
  app.append(header, layoutEl);
}

function setQuery(q) {
  state.query = q;
  renderList();
  graph?.setQuery(q);
  renderGraphInfo();
}

function viewButton(v, ic, label) {
  const b = el('button', { class: 'view-btn', title: label, 'aria-pressed': 'false', onclick: () => setView(v) }, [icon(ic), el('span', {}, [label])]);
  viewBtns.set(v, b);
  return b;
}

// Show the list and the note, or the canvas.
function applyView() {
  const canvas = view === 'canvas';
  layoutEl.classList.toggle('canvas', canvas);
  for (const [v, b] of viewBtns) {
    b.classList.toggle('active', v === view);
    b.setAttribute('aria-pressed', String(v === view));
  }
  if (canvas) {
    const made = !graph;
    if (!graph) graph = createGraphView({ parent: graphPane, onOpen: openFromCanvas, onMatches: renderGraphInfo, label: 'Notes, their links and their topics' });
    renderGraph();
    graph.setVisible(true);
    // The topic the list showed lights up on the canvas.
    if (made || state.topics.length) graph.select(canvasTopic());
  } else {
    graph?.setVisible(false);
    editor?.view.requestMeasure();
  }
  updateTitle();
}

// The tab names the open note, and follows its first line as it's typed.
function updateTitle() {
  const title = notesPageTitle(draft ? draft.body : null, { canvas: view === 'canvas' });
  if (document.title !== title) document.title = title;
}

// The canvas shows what's typed in the open note, like the list does.
function renderGraph() {
  if (!graph || view !== 'canvas' || !state.loaded) return;
  const notes = liveNotes().filter((n) => n.id);
  const data = noteGraph(notes);
  graph.update(data, {
    currentId: draft?.id || null,
    query: state.query,
    // Search matches a note's text and topics, like the list does.
    texts: noteTexts(notes),
  });
  const { notes: count, links, topics } = noteGraphCounts(data);
  const parts = [plural(count, 'note'), plural(links, 'link')];
  if (topics) parts.push(plural(topics, 'topic'));
  graphCounts = parts.join(' · ');
  renderGraphInfo();
  graphPane.classList.toggle('has-topics', topics > 0);
  if (!count) {
    const action = state.writable ? el('button', { class: 'btn primary', onclick: () => newNote() }, [icon('plus'), ' New note']) : null;
    graphHint.replaceChildren(notice('project-diagram', 'No notes yet', ['Your notes and the links between them appear here.'], action));
  } else if (!links && !topics) {
    graphHint.replaceChildren(el('p', { class: 'graph-tip' }, [icon('link'), 'No links yet. Link notes with [[ and a note’s title, or give them topics.']));
  } else graphHint.replaceChildren();
}

// The line over the canvas: what it shows, or while searching, how many notes match.
let graphCounts = '';
function renderGraphInfo() {
  if (!graphInfo) return;
  const n = graph?.matchCount;
  graphInfo.textContent = n == null || !state.query.trim() ? graphCounts : n ? `${plural(n, 'note')} match · Enter to fit them` : 'No notes match';
}

// keepEditor: leave the editor as it is (it already shows the right text), refresh the rest.
function renderAll({ keepEditor = false } = {}) {
  newBtn.disabled = !state.writable;
  renderList();
  if (keepEditor && editor && draft) renderAround();
  else renderEditor();
  app.querySelector('nav footer').replaceChildren(syncNote());
  applyView();
}

// The notes the list shows: the topic's, and those with every searched word in their text or
// topics (app-stdlib/js/search-match.js, as on the canvas and the phone).
function visibleNotes() {
  const words = queryWords(state.query);
  return state.notes.filter((n) => matchesWords([n.body, ...topicsOf(n)].join('\n'), words) && matchesTopics(topicsOf(n), state.topics));
}

// text with the searched words marked.
function marked(text, words) {
  return markPieces(text, words).map((p) => (p.match ? el('mark', {}, [p.text]) : p.text));
}

const topicsOf = (n) => (n && Array.isArray(n.topics) ? n.topics : []);

// Every topic the notes use, most used first (shared/note-topics.mjs noteTopicCounts).
function topicCounts() {
  const counts = new Map();
  for (const n of state.notes) {
    for (const t of topicsOf(n)) {
      const c = counts.get(t.toLowerCase()) || { topic: t, count: 0 };
      c.count++;
      counts.set(t.toLowerCase(), c);
    }
  }
  return [...counts.values()].sort((a, b) => b.count - a.count || a.topic.localeCompare(b.topic));
}

// The topic a hub on the canvas lights up for: the one ticked, when just one is.
function canvasTopic() {
  return state.topics.length === 1 ? topicNodeId(state.topics[0]) : null;
}

// Show the notes with any of these topics; [] is All.
function setTopics(topics) {
  state.topics = topics;
  if (view === 'canvas') graph?.select(canvasTopic(), { center: state.topics.length === 1 });
  renderList();
}

// A topic picked outside the dropdown (a note's topic, a hub on the canvas) shows that topic's
// notes alone, or all notes again when it was already the one shown.
function setTopic(topic) {
  setTopics(state.topics.length === 1 && isTopicOn(state.topics, topic) ? [] : [topic]);
}

// The Topics dropdown above the list: a button that says what the list shows, and a menu of
// checkboxes under it, All first. Ticking one keeps the menu open, so you can tick several. With a
// lot of topics, a box at the top of the menu finds one. Beside the button: × goes back to All, and
// the AI's offer to sort the notes that have no topic yet, when it doesn't do so by itself.
let topicMenuOpen = false;

function renderTopicShell() {
  topicLabel = el('span', { class: 'label' });
  topicBtn = el(
    'button',
    {
      class: 'topic-select',
      'aria-haspopup': 'true',
      'aria-expanded': 'false',
      'aria-controls': 'topic-menu',
      'data-key': 'button',
      onclick: () => openTopicMenu(!topicMenuOpen),
      onkeydown: (e) => {
        if (e.key === 'ArrowDown' && !topicMenuOpen) {
          e.preventDefault();
          openTopicMenu(true);
          focusTopicOption(0);
        }
      },
    },
    [icon('tag'), topicLabel, el('span', { class: 'fas fa-fw fa-chevron-down caret', 'aria-hidden': 'true' })]
  );
  topicClear = el('button', { class: 'icon-btn topic-clear', title: 'Show all notes', 'aria-label': 'Show all notes', onclick: () => setTopics([]) }, [icon('times')]);
  topicSearch = el('input', {
    type: 'search',
    class: 'topic-search',
    placeholder: 'Find a topic',
    'aria-label': 'Find a topic',
    'data-key': 'search',
    oninput: () => renderTopicOptions(),
  });
  topicOptions = el('div', { class: 'topic-options' });
  topicMenu = el('div', { class: 'topic-menu', id: 'topic-menu', role: 'group', 'aria-label': 'Show notes about', hidden: true }, [topicSearch, topicOptions]);
  topicOffer = el('div', { class: 'topic-offer' });
  topicsEl = el('div', { class: 'topic-filter', hidden: true }, [
    el('div', { class: 'topic-row' }, [topicBtn, topicClear]),
    topicMenu,
    topicOffer,
  ]);
  topicsEl.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && topicMenuOpen) {
      e.preventDefault();
      e.stopPropagation();
      openTopicMenu(false);
      topicBtn.focus();
    } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && topicMenu.contains(e.target)) {
      e.preventDefault();
      const boxes = [...topicOptions.querySelectorAll('input')];
      const i = boxes.indexOf(e.target);
      focusTopicOption(e.key === 'ArrowDown' ? Math.min(i + 1, boxes.length - 1) : i - 1);
    }
  });
  // A click anywhere else, or focus leaving the filter, closes the menu.
  document.addEventListener('pointerdown', (e) => {
    if (topicMenuOpen && !topicsEl.contains(e.target)) openTopicMenu(false);
  });
  topicsEl.addEventListener('focusout', (e) => {
    if (topicMenuOpen && e.relatedTarget && !topicsEl.contains(e.relatedTarget)) openTopicMenu(false);
  });
}

function openTopicMenu(open) {
  topicMenuOpen = open;
  if (!open) topicSearch.value = '';
  renderTopicFilter();
}

// The nth checkbox in the menu; -1 is the find box when it shows, else the button.
function focusTopicOption(i) {
  const boxes = [...topicOptions.querySelectorAll('input')];
  if (i >= 0 && boxes[i]) boxes[i].focus();
  else if (!topicSearch.hidden) topicSearch.focus();
  else topicBtn.focus();
}

function renderTopicFilter() {
  const all = topicCounts();
  const untagged = state.notes.filter((n) => !n.topicsBy && n.body.trim() && !state.ai.tagging.includes(n.id));
  const offer = state.writable && !state.ai.autoTopics && untagged.length
    ? el('button', { class: 'topic-chip suggest', title: 'Ask this device’s AI to sort them into topics', onclick: () => suggestTopics(null) }, [
        icon('magic'),
        ` Sort ${plural(untagged.length, 'note')} into topics`,
      ])
    : null;
  topicsEl.hidden = !all.length && !offer;
  topicsEl.querySelector('.topic-row').hidden = !all.length;
  topicOffer.replaceChildren(...(offer ? [offer] : []));
  if (!all.length) topicMenuOpen = false;

  const on = state.topics.length > 0;
  topicLabel.textContent = topicFilterLabel(state.topics);
  topicBtn.classList.toggle('on', on);
  topicBtn.title = on ? `Showing notes about ${state.topics.join(', ')}. Choose topics` : 'Choose topics to show';
  topicBtn.setAttribute('aria-label', on ? `Topics: ${state.topics.join(', ')}` : 'Topics: all');
  topicBtn.setAttribute('aria-expanded', String(topicMenuOpen));
  topicClear.hidden = !on;
  topicMenu.hidden = !topicMenuOpen;
  topicSearch.hidden = all.length <= 8;
  if (topicMenuOpen) renderTopicOptions(all);
}

// The menu's checkboxes, All first, then each topic with its number of notes. Redrawn on every
// tick, keeping focus on the box that had it.
function renderTopicOptions(all = topicCounts()) {
  const focused = topicOptions.contains(document.activeElement) ? document.activeElement.dataset.key : null;
  const q = topicSearch.hidden ? '' : topicSearch.value.trim();
  const words = queryWords(q);
  const shown = all.filter((t) => matchesWords(t.topic, words));
  const option = (key, label, count, checked, onchange) =>
    el('label', { class: 'topic-option' + (checked ? ' on' : '') }, [
      el('input', { type: 'checkbox', 'data-key': key, checked, onchange }),
      el('span', { class: 'name' }, typeof label === 'string' ? [label] : label),
      el('span', { class: 'n' }, [String(count)]),
    ]);
  topicOptions.replaceChildren(
    ...(q ? [] : [option('all', 'All topics', state.notes.length, !state.topics.length, () => setTopics([]))]),
    ...shown.map((t) => option('t:' + t.topic.toLowerCase(), marked(t.topic, words), t.count, isTopicOn(state.topics, t.topic), () => setTopics(toggleTopic(state.topics, t.topic)))),
    ...(shown.length ? [] : [el('div', { class: 'topic-none' }, ['No topics match.'])])
  );
  if (focused) topicOptions.querySelector(`[data-key="${CSS.escape(focused)}"]`)?.focus();
}

function renderList() {
  renderTopicFilter();
  if (!state.loaded) {
    listEl.replaceChildren(el('div', { class: 'list-msg' }, ['Loading…']));
    return;
  }
  const items = [];
  // A new note shows at the top until it's saved.
  const drawn = new Set();
  const item = (n) => {
    drawn.add(n.id);
    return listItem(draft && draft.id === n.id ? openItem() : n);
  };
  if (draft && !draft.id) items.push(item(openItem()));
  const notes = visibleNotes();
  const inSpace = notes.filter((n) => n.space);
  const everywhere = notes.filter((n) => !n.space);
  // Under headings only when this Space has notes of its own.
  if (state.spaceName && inSpace.length) {
    const head = state.shared ? `${state.spaceName} · ${sharedWith()}` : state.spaceName;
    items.push(el('div', { class: 'list-section' }, [icon(state.shared ? 'user-friends' : 'thumbtack'), head]), ...inSpace.map(item));
    if (everywhere.length) items.push(el('div', { class: 'list-section' }, [icon('globe'), 'All Spaces']));
  }
  items.push(...everywhere.map(item));
  if (!items.length) {
    items.push(el('div', { class: 'list-msg' }, [state.query || state.topics.length ? 'No notes match.' : 'No notes yet.']));
  }
  placeItems(listEl, items);
  for (const id of itemCache.keys()) if (!drawn.has(id)) itemCache.delete(id);
}

// Redraw only the open note's row, for typing: the other rows don't change.
function renderOpenItem() {
  const old = draft && itemCache.get(draft.id)?.el;
  if (!old || !old.isConnected) return renderList();
  const row = listItem(openItem());
  if (row !== old) old.replaceWith(row);
}

// The open note as its row shows it: what's typed, not the last saved text.
function openItem() {
  if (!draft.id) return { id: null, body: draft.body, updatedAt: null };
  const saved = state.notes.find((n) => n.id === draft.id);
  return { ...(saved || { id: draft.id, updatedAt: null }), body: draft.body };
}

// A note's row, the one already drawn while nothing it shows has changed. Drawing hundreds of rows
// again on each key made typing slow.
const itemCache = new Map(); // note id (null: the unsaved one) -> { key, body, el }
function listItem(n) {
  const current = !!draft && draft.id === n.id;
  const key = JSON.stringify([n.updatedAt ? relativeDate(n.updatedAt) : 'Now', current, state.query, topicsOf(n)]);
  const had = itemCache.get(n.id);
  if (had && had.key === key && had.body === n.body) return had.el;
  const row = noteItem(n);
  itemCache.set(n.id, { key, body: n.body, el: row });
  return row;
}

// Make `parent` hold exactly `items`, in order, leaving rows already in their place alone.
function placeItems(parent, items) {
  const keep = new Set(items);
  for (const child of [...parent.children]) if (!keep.has(child)) child.remove();
  let at = parent.firstChild;
  for (const item of items) {
    if (item === at) at = at.nextSibling;
    else parent.insertBefore(item, at);
  }
}

// While searching, the line under the title is the one that matched, and the words are marked.
function noteItem(n) {
  const current = draft && draft.id === n.id;
  const words = queryWords(state.query);
  const snippet = matchSnippet(n.body, words) || noteSnippet(n.body);
  return el(
    'button',
    { class: 'note-item' + (current ? ' current' : ''), onclick: () => n.id && openNote(n.id) },
    [
      el('div', { class: 'title' }, marked(noteTitle(n.body), words)),
      el('div', { class: 'sub' }, [
        el('span', { class: 'date' }, [n.updatedAt ? relativeDate(n.updatedAt) : 'Now']),
        snippet ? el('span', { class: 'snippet' }, marked(snippet, words)) : null,
      ]),
      topicsOf(n).length ? el('div', { class: 'item-topics' }, topicsOf(n).map((t) => el('span', { class: 'tag' }, marked(t, words)))) : null,
    ]
  );
}

function renderEditor() {
  stopLive();
  stopReading?.();
  editor?.destroy();
  editor = null;
  savedEl = null;
  presenceEl = null;
  editorHost = null;
  if (!state.loaded) return;
  if (!draft) {
    mainEl.replaceChildren(
      notice(
        'sticky-note',
        state.notes.length ? 'No note open' : 'No notes yet',
        [state.notes.length ? 'Pick a note on the left, or start a new one.' : 'Your notes appear here. Link them with [[ and a note’s title.'],
        state.writable ? el('button', { class: 'btn primary', onclick: () => newNote() }, [icon('plus'), ' New note']) : null
      )
    );
    return;
  }

  savedEl = el('span', { class: 'saved' });
  presenceEl = el('span', { class: 'presence' });
  const host = el('div', { class: 'cm-host' });
  editorHost = host;
  mainEl.replaceChildren(
    el('div', { class: 'toolbar' }, [
      ...toolbarButtons(),
      clearDoneButton(),
      el('span', { class: 'spacer' }),
      presenceEl,
      savedEl,
      el('button', { class: 'icon-btn', title: 'Read aloud', 'aria-label': 'Read aloud', onpointerenter: () => nomad.speech.warm().catch(() => {}), onclick: readNoteAloud }, [icon('volume-up')]),
      scopeButton(),
      el(
        'button',
        { class: 'icon-btn danger', title: 'Delete note', 'aria-label': 'Delete note', disabled: !state.writable, onclick: deleteCurrent },
        [icon('trash')]
      ),
    ]),
    el('div', { class: 'page' }, [el('div', { class: 'banner-slot' }), el('div', { class: 'topic-slot' }), host, el('div', { class: 'note-foot' }, [el('div', { class: 'backlinks-slot' }), el('div', { class: 'ai-origin-slot' })])])
  );
  editor = createNoteEditor({
    parent: host,
    doc: draft.body,
    notes: state.notes,
    assets: state.assets,
    ticks: openTicks(),
    readOnly: !state.writable,
    placeholder: EDITOR_HINT,
    onChange: (text) => {
      draft.body = text;
      dirty = true;
      setSaveMsg('idle', '');
      renderOpenItem();
      updateTitle();
      renderClearDone();
      scheduleSave();
    },
    onOpenLink: openLink,
    onTick: noteTick,
  });
  renderClearDone();
  if (!draft.id) editor.focus();
  renderAround();
  renderSaveMsg();
  startLive();
}

// ── Live editing (ADR-0041) ─────────────────────────────────────────────────

// The cursor the others see: in a shared Space's note, the person's name there (the other members
// don't know this Device's name); otherwise this Device's.
function cursorUser(target) {
  const name = state.shared && target.inSpace && state.ownName ? state.ownName : me.name;
  const key = me.key || name;
  return { name, color: colorFor(key), colorLight: colorFor(key) + '33' };
}

// Join the open note's live session. The editor waits (read only) until it's in step with the
// session, then is swapped for one bound to it. `keepLocal`: the note was just saved for the first
// time, and what's typed since goes into the session.
function startLive({ keepLocal = false } = {}) {
  const target = draft;
  if (!target || !target.id || !editor || !state.writable || !canLive() || (live && live.id === target.id)) return;
  stopLive();
  const conn = connectLiveNote({
    id: target.id,
    user: cursorUser(target),
    onStatus: (st) => onLiveStatus(target, st),
    onPeers: () => renderPresence(),
    // The session joined another Device's copy of this note: connect again to it.
    onReset: () => {
      if (draft === target && live && live.conn === conn) {
        stopLive();
        startLive({ keepLocal: true });
      }
    },
  });
  const mine = { id: target.id, conn, synced: false, status: null };
  live = mine;
  if (!keepLocal) editor.setReadOnly(true);
  conn.whenSynced.then(
    () => {
      if (live !== mine || draft !== target || !editor) return;
      if (keepLocal) setYText(conn.ytext, editor.getText());
      mine.synced = true;
      clearTimeout(saveTimer); // the session saves from here on
      dirty = false;
      bindLive(conn);
      renderPresence();
    },
    (err) => {
      // No live editing (an older bg, or it failed): edit and save the note as before.
      console.warn('[notes] live editing unavailable', err);
      if (live !== mine) return;
      conn.destroy();
      live = null;
      editor?.setReadOnly(!state.writable);
    }
  );
}

function stopLive() {
  if (!live) return;
  live.conn.destroy();
  live = null;
  renderPresence();
}

// Swap the editor for one bound to the session, keeping the cursor and focus.
function bindLive(conn) {
  if (!editorHost || !editor) return;
  const hadFocus = editor.view.hasFocus;
  const { anchor, head } = editor.view.state.selection.main;
  editor.destroy();
  editorHost.replaceChildren();
  const text = conn.ytext.toString();
  editor = createNoteEditor({
    parent: editorHost,
    doc: text,
    notes: state.notes,
    assets: state.assets,
    ticks: openTicks(),
    readOnly: !state.writable,
    placeholder: EDITOR_HINT,
    onChange: (t) => {
      // Anyone's edit: this tab's, another Device's, or the AI's. The session saves them.
      draft.body = t;
      renderOpenItem();
      updateTitle();
      renderClearDone();
    },
    onOpenLink: openLink,
    onTick: noteTick,
    // Undo takes back this tab's own edits, never the AI's or another Device's.
    collab: [yCollab(conn.ytext, conn.awareness), keymap.of(yUndoManagerKeymap)],
  });
  const clamp = (n) => Math.min(n, text.length);
  editor.view.dispatch({ selection: { anchor: clamp(anchor), head: clamp(head) } });
  if (hadFocus) editor.focus();
  renderClearDone();
  if (draft.body !== text) {
    draft.body = text;
    renderOpenItem();
    updateTitle();
  }
}

function onLiveStatus(target, st) {
  if (draft !== target || !live) return;
  live.status = st;
  if (st.updatedAt) target.base = st.updatedAt;
  if (live.synced && st.updatedAt && !st.saving && !st.unsaved) liveSaved(target, st.updatedAt);
  if (st.error) setSaveMsg('error', 'Not saved: ' + st.error);
  else if (st.ai) setSaveMsg('ai', 'AI is editing…');
  else if (st.saving || st.unsaved) setSaveMsg('saving', 'Saving…');
  else if (saveMsg.kind === 'saving' || saveMsg.kind === 'ai') setSaveMsg('saved', 'Saved');
  renderPresence();
}

// The session saved the open note. The list keeps its own copy of every note, and this Device's
// own saves don't come back through watchAppData, so the copy takes the text here, as save() does.
function liveSaved(target, updatedAt) {
  const stored = state.notes.find((n) => n.id === target.id);
  if (!stored || stored.updatedAt === updatedAt) return;
  upsert({ ...stored, body: target.body, updatedAt });
  renderList();
}

// Leaving a live note: the session saves what was typed since its last save as the page leaves,
// and the page hears no more from it. Show that text in the list now, and read the notes again
// once it is stored, for its time and place.
let reloadTimer = null;
function keepLiveText(target) {
  const stored = state.notes.find((n) => n.id === target.id);
  if (!stored || stored.body === target.body) return;
  state.notes = state.notes.map((n) => (n === stored ? { ...stored, body: target.body } : n));
  editor?.setNotes(state.notes);
  clearTimeout(reloadTimer);
  reloadTimer = setTimeout(reloadNotes, LIVE_LEAVE_RELOAD_MS);
}

// Who else has the note open: the AI while it edits, and the user's other Devices. Each has a
// tooltip, since they show only an icon or initials.
function renderPresence() {
  if (!presenceEl) return;
  const others = live && live.synced ? live.conn.others() : [];
  others.sort((a, b) => Number(b.ai) - Number(a.ai));
  const seen = new Set();
  const items = [];
  for (const o of others) {
    const k = (o.ai ? 'ai:' : 'dev:') + o.name;
    if (seen.has(k)) continue;
    seen.add(k);
    const label = o.ai ? 'AI is editing this note' : `${o.name} has this note open`;
    items.push(
      el('span', { class: 'avatar' + (o.ai ? ' ai' : ''), style: `--avatar: ${o.color}`, title: label, 'aria-label': label, role: 'img' }, [
        o.ai ? icon('robot') : initials(o.name),
      ])
    );
  }
  presenceEl.replaceChildren(...items);
  presenceEl.hidden = !items.length;
}

function initials(name) {
  const parts = String(name || '?').trim().split(/\s+/);
  return ((parts[0] || '?')[0] + (parts[1] ? parts[1][0] : '')).toUpperCase();
}

// Where the open note is: in every Space, or only in this one. A click moves it.
function scopeButton() {
  if (!state.spaceName || !draft) return null;
  if (state.shared) {
    // A shared Space: the note is seen by its members, or kept private (the user's own).
    const label = draft.inSpace ? sharedWith() : 'Private';
    const title = draft.inSpace
      ? `Seen by everyone in ${state.spaceName}. Click to keep it private`
      : `Only you see this note. Click to share it with ${state.spaceName}`;
    return el(
      'button',
      { class: 'btn scope', title, 'aria-label': title, disabled: !state.writable || !state.canWriteSpace, onclick: toggleScope },
      [icon(draft.inSpace ? 'user-friends' : 'lock'), label]
    );
  }
  const label = draft.inSpace ? `Only in ${state.spaceName}` : 'All Spaces';
  const title = draft.inSpace ? 'Kept only in this Space. Click to show it in every Space' : `Shown in every Space. Click to keep it only in ${state.spaceName}`;
  return el(
    'button',
    { class: 'btn scope', title, 'aria-label': title, disabled: !state.writable, onclick: toggleScope },
    [icon(draft.inSpace ? 'thumbtack' : 'globe'), label]
  );
}

// "Shared with 2 people": the Space's other members.
function sharedWith() {
  const others = Math.max(0, (state.members || 1) - 1);
  return others ? `Shared with ${others} ${others === 1 ? 'person' : 'people'}` : 'Shared';
}

async function toggleScope() {
  const target = draft;
  if (!target) return;
  const inSpace = !target.inSpace;
  if (!target.id) {
    target.inSpace = inSpace; // saved there when it's first saved
    renderEditorToolbar();
    return;
  }
  await save();
  try {
    const note = await nomad.vault.moveNote({ id: target.id, inSpace });
    target.inSpace = !!note.space;
    upsert(note);
  } catch (e) {
    setSaveMsg('error', 'Not moved: ' + (e.message || e));
    return;
  }
  renderList();
  renderEditorToolbar();
}

// Read the open note aloud in a bar over the page (app-stdlib/read-aloud/bar.ts). It stops when
// another note opens (renderEditor).
const READ_ALOUD_URL = 'nomad://app-stdlib/js/read-aloud.build.js';
let stopReading = null;
async function readNoteAloud() {
  const note = draft;
  if (!note) return;
  try {
    const mod = await import(/* @vite-ignore */ READ_ALOUD_URL);
    if (draft !== note) return;
    stopReading = mod.closeReading;
    mod.readAloud({ id: note.id || '', name: noteTitle(note.body), note: true, body: note.body });
  } catch (e) {
    setSaveMsg('error', 'Couldn’t read it aloud: ' + (e.message || e));
  }
}

// Redraw the scope button after the note moved, keeping the editor.
function renderEditorToolbar() {
  const old = mainEl.querySelector('.toolbar .scope');
  const next = scopeButton();
  if (old && next) old.replaceWith(next);
}

const TOOLS = [
  ['heading', 'heading', 'Heading'],
  ['bold', 'bold', 'Bold (⌘B)'],
  ['italic', 'italic', 'Italic (⌘I)'],
  ['strike', 'strikethrough', 'Strikethrough'],
  ['bullet', 'list-ul', 'Bulleted list'],
  ['task', 'check-square', 'Task (⌘L)'],
  ['quote', 'quote-right', 'Quote'],
  ['code', 'code', 'Code (⌘E)'],
  ['link', 'link', 'Link to a note (⌘K)'],
];

// "Clear done": shown while the note has ticked items (shared/note-lists.mjs). It takes them out.
function clearDoneButton() {
  return el(
    'button',
    {
      class: 'btn clear-done',
      title: 'Remove the ticked items',
      hidden: true,
      disabled: !state.writable,
      onmousedown: (e) => {
        e.preventDefault();
        editor?.run('clearDone');
      },
    },
    [icon('broom'), el('span', { class: 'clear-done-label' }, ['Clear done'])]
  );
}

function renderClearDone() {
  const btn = mainEl.querySelector('.toolbar .clear-done');
  if (!btn) return;
  const n = editor ? editor.doneCount() : 0;
  btn.hidden = !n;
  const label = btn.querySelector('.clear-done-label');
  if (label) label.textContent = n ? `Clear done (${n})` : 'Clear done';
}

// Who ticked which item, for the open note: only a shared Space's notes say, since everyone else
// who ticks your own notes is you.
function openTicks() {
  if (!state.shared || !draft?.id || !draft.inSpace) return null;
  return state.notes.find((n) => n.id === draft.id)?.ticks || null;
}

// The user ticked or unticked an item: in a shared Space, note who, so the others see it.
async function noteTick({ text, checked }) {
  const target = draft;
  if (!state.shared || !target?.id || !target.inSpace) return;
  try {
    const note = await nomad.vault.setNoteTick({ id: target.id, text, checked });
    replaceNote(note);
    if (draft === target) editor?.setTicks(openTicks());
  } catch (e) {
    console.warn('[notes] could not note who ticked an item', e);
  }
}

function toolbarButtons() {
  return TOOLS.map(([cmd, ic, label]) =>
    el(
      'button',
      {
        class: 'icon-btn tool',
        title: label,
        'aria-label': label,
        disabled: !state.writable,
        // Keep the editor's selection: act on mousedown, before the click moves focus.
        onmousedown: (e) => {
          e.preventDefault();
          editor?.run(cmd);
        },
      },
      [icon(ic)]
    )
  );
}

// The parts around the editor that change while it stays: the conflict banner and linked mentions.
function renderAround() {
  const bannerSlot = mainEl.querySelector('.banner-slot');
  const backSlot = mainEl.querySelector('.backlinks-slot');
  if (!bannerSlot || !backSlot) return;

  const original = draft?.conflictOf && state.notes.find((n) => n.id === draft.conflictOf);
  if (banner || draft?.conflictOf) {
    bannerSlot.replaceChildren(
      el('div', { class: 'banner' }, [
        icon('code-branch'),
        el('span', {}, [
          banner?.text || 'This is a conflict copy, made when two devices edited the same note at once.',
          ' Merge what you need, then delete the copy.',
        ]),
        original ? el('button', { class: 'btn', onclick: () => openNote(original.id) }, ['Open original']) : null,
      ])
    );
  } else bannerSlot.replaceChildren();

  backSlot.replaceChildren(renderBacklinks());
  renderNoteTopics();
  renderNoteOrigins();
}

// The AI chats that made or updated the open note (ADR-0047), folded into one quiet "Linked AI chats" line
// under Linked mentions: opened, each opens in the AI Sidebar while it is still there. Looked up again only when the note's list changes.
function renderNoteOrigins() {
  const slot = mainEl.querySelector('.ai-origin-slot');
  if (!slot) return;
  const stored = draft?.id ? state.notes.find((n) => n.id === draft.id) : null;
  const list = stored && Array.isArray(stored.ai) ? stored.ai : [];
  const key = (stored?.id || '') + JSON.stringify(list);
  if (slot.dataset.key === key) return;
  slot.dataset.key = key;
  showAiOrigins(slot, list, { collapsed: true, onError: (e) => setSaveMsg('error', 'Couldn’t open the chat: ' + (e.message || e)) });
}

// The open note's topics, above its text: each one shows its notes, × takes it off; type to add
// one (Enter or a comma), or ask the AI to suggest some. Redrawn when the topics change, keeping a
// half-typed topic.
function renderNoteTopics() {
  const slot = mainEl.querySelector('.topic-slot');
  if (!slot) return;
  const stored = draft?.id ? state.notes.find((n) => n.id === draft.id) : null;
  if (!stored) return slot.replaceChildren();
  const topics = topicsOf(stored);
  const canEdit = state.writable && (!stored.space || state.canWriteSpace);
  const tagging = state.ai.tagging.includes(stored.id);
  const old = slot.querySelector('input');
  const typed = old ? old.value : '';
  const hadFocus = !!old && document.activeElement === old;
  const known = topicCounts().map((t) => t.topic).filter((t) => !topics.some((x) => x.toLowerCase() === t.toLowerCase()));
  const input = canEdit
    ? el('input', {
        type: 'text',
        class: 'topic-input',
        placeholder: topics.length || tagging ? 'Add a topic' : 'Add a topic, like Garden or Work',
        'aria-label': 'Add a topic',
        list: 'note-topics-known',
        value: typed,
        onkeydown: (e) => {
          const v = e.target.value.trim();
          if ((e.key === 'Enter' || e.key === ',') && v) {
            e.preventDefault();
            e.target.value = '';
            setNoteTopics(stored, [...topics, ...v.split(',')]);
          } else if (e.key === 'Backspace' && !e.target.value && topics.length) {
            setNoteTopics(stored, topics.slice(0, -1));
          } else if (e.key === 'Escape') {
            e.target.value = '';
            editor?.focus();
          }
        },
        onchange: (e) => {
          // A topic picked from the suggestions.
          const v = e.target.value.trim();
          if (v && known.some((t) => t.toLowerCase() === v.toLowerCase())) {
            e.target.value = '';
            setNoteTopics(stored, [...topics, v]);
          }
        },
      })
    : null;
  slot.replaceChildren(
    el('div', { class: 'note-topics' }, [
      el('span', { class: 'label', title: 'Topics' }, [icon('tag')]),
      ...topics.map((t) =>
        el('span', { class: 'tag' }, [
          el('button', { class: 'tag-name', title: `Show notes about ${t}`, onclick: () => setTopic(t) }, [t]),
          canEdit ? el('button', { class: 'tag-x', title: `Remove ${t}`, 'aria-label': `Remove ${t}`, onclick: () => setNoteTopics(stored, topics.filter((x) => x !== t)) }, [icon('times')]) : null,
        ])
      ),
      stored.topicsBy === 'ai' && topics.length ? el('span', { class: 'by-ai', title: 'Picked by the AI. Change them as you like' }, [icon('magic')]) : null,
      tagging ? el('span', { class: 'tag pending' }, [icon('circle-notch fa-spin'), ' Finding topics…']) : null,
      input,
      input ? el('datalist', { id: 'note-topics-known' }, known.map((t) => el('option', { value: t }))) : null,
      canEdit && !tagging && stored.body.trim()
        ? el('button', { class: 'topic-suggest', title: state.ai.noRuntime ? 'No AI is set up on this device' : 'Ask the AI to suggest topics', onclick: () => suggestTopics([stored.id]) }, [icon('magic'), ' Suggest'])
        : null,
      state.ai.noRuntime && !topics.length
        ? el('span', { class: 'no-ai' }, ['No AI is set up on this device. ', tabLink({}, 'nomad://ai/setup', ['Set one up'])])
        : null,
    ])
  );
  if (hadFocus) slot.querySelector('input')?.focus();
}

async function setNoteTopics(note, topics) {
  try {
    const next = await nomad.vault.setNoteTopics({ id: note.id, topics });
    replaceNote(next);
  } catch (e) {
    setSaveMsg('error', 'Topics not saved: ' + (e.message || e));
    return;
  }
  renderList();
  renderNoteTopics();
  renderGraph();
}

// Ask this Device's AI for topics: for these notes, or every note with none yet.
async function suggestTopics(ids) {
  try {
    await nomad.vault.suggestNoteTopics(ids);
    await loadNotes();
  } catch (e) {
    setSaveMsg('error', 'Couldn’t ask the AI: ' + (e.message || e));
    return;
  }
  renderList();
  renderNoteTopics();
}

// Linked mentions: the other notes that link to this one. Closed until the user opens it.
function renderBacklinks() {
  if (!draft || !draft.id) return el('div', {});
  const notes = liveNotes();
  const resolve = makeResolver(notes);
  const linking = notes.filter((n) => n.id && n.id !== draft.id && linkedIds(n.body, resolve).includes(draft.id));
  return el('details', { class: 'backlinks', open: mentionsOpen, ontoggle: (e) => (mentionsOpen = e.target.open) }, [
    el('summary', {}, [
      icon('chevron-right'),
      `Linked mentions`,
      el('span', { class: 'count' }, [String(linking.length)]),
    ]),
    linking.length
      ? el(
          'ul',
          {},
          linking.map((n) =>
            el('li', {}, [
              el('button', { class: 'mention', onclick: () => openNote(n.id) }, [
                el('span', { class: 'title' }, [noteTitle(n.body)]),
                noteSnippet(n.body) ? el('span', { class: 'snippet' }, [noteSnippet(n.body)]) : null,
              ]),
            ])
          )
        )
      : el('p', { class: 'none' }, ['No other note links here yet.']),
  ]);
}

function setSaveMsg(kind, text) {
  saveMsg = { kind, text };
  renderSaveMsg();
}

function renderSaveMsg() {
  if (!savedEl) return;
  let text = saveMsg.text;
  if (saveMsg.kind === 'idle') {
    const stored = draft && draft.id && state.notes.find((n) => n.id === draft.id);
    if (!state.writable) text = 'Read only until this device can write to your Vault';
    else if (stored && !dirty) text = 'Edited ' + relativeDate(stored.updatedAt);
    else text = '';
  }
  savedEl.textContent = text;
  savedEl.classList.toggle('err', saveMsg.kind === 'error');
  savedEl.classList.toggle('ai', saveMsg.kind === 'ai');
}

// Whether the notes reach the user's other Devices.
function syncNote() {
  if (!state.writable) {
    return el('p', { class: 'sync-note' }, [icon('clock'), 'Waiting for your other device. Changes save once this device can write to your Vault.']);
  }
  if (state.linked) {
    return el('p', { class: 'sync-note' }, [icon('sync-alt'), 'Synced with your linked devices.']);
  }
  return el('p', { class: 'sync-note' }, [
    icon('laptop'),
    el('span', {}, ['On this device only. ', tabLink({}, 'nomad://settings/?view=devices', ['Link a device']), ' to sync.']),
  ]);
}

function notice(iconName, heading, body, action) {
  return el('div', { class: 'notice' }, [
    el('div', { class: 'notice-icon' }, [icon(iconName)]),
    el('h2', {}, [heading]),
    el('p', {}, body),
    action || null,
  ]);
}

// ── Helpers ───────────────────────────────────────────────────────────────────

const plural = (n, word) => `${n} ${n === 1 ? word : word + 's'}`;

function relativeDate(iso) {
  const d = new Date(iso);
  if (isNaN(d)) return '';
  const mins = Math.round((Date.now() - d.getTime()) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const today = new Date();
  if (d.toDateString() === today.toDateString()) {
    return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  }
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (d.toDateString() === yesterday.toDateString()) return 'yesterday';
  const sameYear = d.getFullYear() === today.getFullYear();
  return d.toLocaleDateString(undefined, sameYear ? { month: 'short', day: 'numeric' } : { year: 'numeric', month: 'short', day: 'numeric' });
}

// Opens `url` in a new tab in this Space (see nomad://search for why not window.open).
function openInTab(url) {
  if (window.nomad?.browser?.openUrl) nomad.browser.openUrl(url, { setActive: true });
  else window.open(url);
}

function tabLink(attrs, url, children) {
  return el('a', { ...attrs, href: url, onclick: (e) => { e.preventDefault(); openInTab(url); } }, children);
}

function icon(name) {
  return el('span', { class: `fas fa-fw fa-${name}`, 'aria-hidden': 'true' });
}

function el(tag, attrs, children) {
  const node = document.createElement(tag);
  for (const k in attrs || {}) {
    const v = attrs[k];
    if (k === 'class') node.className = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (v === true) node.setAttribute(k, '');
    else if (v != null && v !== false) node.setAttribute(k, v);
  }
  for (const c of children || []) if (c != null && c !== false) node.append(c);
  return node;
}
