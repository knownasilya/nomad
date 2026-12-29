// What has used the page in each tab (rules in app/lib/page-access.ts): the AI Sidebar's chats,
// Jobs, and other programs over the loopback MCP. ai.ts opens a turn here for each chat turn, Job
// run and outside call (`openTurn`), and notes a tab each time a capability reads, screenshots,
// clicks on, highlights or calls a tool of its page. Nothing runs on a page change: a tab costs
// nothing until something uses it. In memory only; a tab's list goes when the tab closes.
//
// The location bar shows it through the pane's `pageAccess` state (tabs/pane.ts) and the site menu
// (fg/shell-menus/site.js) through bg.views.getPageAccess / openPageAccess / stopPageAccess
// (tabs/manager.ts). `events` emits 'changed' with the webContents id when what the location bar
// shows may have changed.

import { EventEmitter } from 'events';
import * as chatStore from '../ai/chat-store';
import * as jobs from '../ai/jobs';
import {
  accessorKey,
  addNote,
  rowsFor,
  stateOf,
  type AccessDid,
  type AccessEntry,
  type AccessRow,
  type Accessor,
} from '../../lib/page-access';

export const events = new EventEmitter();

interface TabAccess {
  entries: AccessEntry[];
  // The turns still running that used this tab, by caller key: each one's Stop, if it has one.
  live: Map<string, Map<number, (() => void) | null>>;
}

const byTab = new Map<number, TabAccess>();
let nextTurn = 1;

export interface AccessTurn {
  note(
    wc: any,
    did: AccessDid,
    extra?: { tool?: string | null; viaPackage?: string | null; jobModule?: boolean; doing?: string | null }
  ): void;
  end(): void;
}

const NOOP_TURN: AccessTurn = { note() {}, end() {} };

function isLive(wc: any): boolean {
  return !!wc && typeof wc.id === 'number' && typeof wc.getURL === 'function' && !(wc.isDestroyed?.() ?? false);
}

function tabOf(wc: any): TabAccess {
  let t = byTab.get(wc.id);
  if (!t) {
    t = { entries: [], live: new Map() };
    byTab.set(wc.id, t);
    const id = wc.id;
    wc.once?.('destroyed', () => byTab.delete(id));
  }
  return t;
}

function setLive(t: TabAccess, key: string) {
  const entry = t.entries.find((e) => e.key === key);
  if (entry) entry.live = t.live.get(key)?.size || 0;
}

/**
 * One turn's use of pages. `who` is the turn's caller (accessorOf); null records nothing. `stop`
 * ends the turn, for the site menu's Stop.
 */
export function openTurn(who: Accessor | null, stop: (() => void) | null = null): AccessTurn {
  if (!who) return NOOP_TURN;
  const key = accessorKey(who);
  const turn = nextTurn++;
  const touched = new Map<number, any>(); // webContents id -> webContents
  let ended = false;
  return {
    note(wc, did, extra = {}) {
      if (ended || !isLive(wc)) return;
      const t = tabOf(wc);
      const res = addNote(t.entries, who, { did, url: wc.getURL(), ...extra }, Date.now());
      t.entries = res.list;
      let changed = res.changed;
      if (!touched.has(wc.id)) {
        touched.set(wc.id, wc);
        let turns = t.live.get(key);
        if (!turns) t.live.set(key, (turns = new Map()));
        turns.set(turn, stop);
        changed = true;
      }
      // Entries dropped off the list leave their live turns behind; they come back on a new note.
      for (const k of t.live.keys()) setLive(t, k);
      if (changed) events.emit('changed', wc.id);
    },
    end() {
      if (ended) return;
      ended = true;
      for (const [id] of touched) {
        const t = byTab.get(id);
        if (!t) continue;
        const turns = t.live.get(key);
        turns?.delete(turn);
        if (turns && !turns.size) t.live.delete(key);
        setLive(t, key);
        events.emit('changed', id);
      }
      touched.clear();
    },
  };
}

/** For the location bar (tabs/pane.ts): { now, recent } on the page `wc` shows, or null. */
export function stateFor(wc: any): { now: number; recent: number } | null {
  if (!isLive(wc)) return null;
  const t = byTab.get(wc.id);
  return t ? stateOf(t.entries, wc.getURL(), Date.now()) : null;
}

function entriesFor(wc: any): { t: TabAccess | null; url: string } {
  if (!isLive(wc)) return { t: null, url: '' };
  return { t: byTab.get(wc.id) || null, url: wc.getURL() };
}

/** The site menu's rows for the page `wc` shows. `sender` reads the chats' names. */
export async function rowsForTab(wc: any, sender: any): Promise<AccessRow[]> {
  const { t, url } = entriesFor(wc);
  if (!t) return [];
  const titles: Record<string, string> = {};
  for (const e of t.entries) {
    try {
      if (e.who.kind === 'job' && e.who.job) titles[e.key] = String(jobs.get(e.who.job)?.title || '');
      else if (e.who.kind === 'sidebar' && e.who.chat) {
        const found = await chatStore.findSession(sender, e.who.chat, e.who.space || null);
        titles[e.key] = String(found?.title || '');
      }
    } catch {
      // No name: the row says what it is without one.
    }
  }
  const stoppable = new Set<string>();
  for (const [key, turns] of t.live) {
    if ([...turns.values()].some((s) => typeof s === 'function')) stoppable.add(key);
  }
  return rowsFor(t.entries, url, Date.now(), titles, stoppable);
}

/** The site menu's Stop: ends every running turn of caller `key` that used this tab. */
export function stop(wc: any, key: string): boolean {
  const { t } = entriesFor(wc);
  const turns = t?.live.get(String(key));
  if (!turns) return false;
  let stopped = false;
  for (const s of turns.values()) {
    if (typeof s !== 'function') continue;
    try {
      s();
      stopped = true;
    } catch {}
  }
  return stopped;
}

/** The row's chat or Job, for the site menu's click (tabs/manager.ts opens it). */
export function openTarget(wc: any, key: string): AccessEntry['who'] | null {
  const { t } = entriesFor(wc);
  return t?.entries.find((e) => e.key === String(key))?.who || null;
}
