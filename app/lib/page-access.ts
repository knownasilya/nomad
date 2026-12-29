// What has used the page in a tab: the user's AI in the sidebar, a Job, or another program on this
// computer over the loopback MCP. bg/ui/page-access.ts keeps a short list per tab, noted only when
// one of them reads, screenshots, clicks on, highlights or calls a tool of the page (ai.ts
// executeTool), never on a page change. The location bar's site menu (fg/shell-menus/site.js) shows
// it, and the site button shows a robot while one of them is at work on the page. These rules are
// pure, for tests.

/** What a caller did to the page. */
export type AccessDid = 'open' | 'read' | 'screenshot' | 'control' | 'tool' | 'highlight';

/** Who used the page. */
export interface Accessor {
  kind: 'sidebar' | 'job' | 'outside';
  chat?: string | null; // the sidebar chat (or the Job run's chat), a session id
  job?: string | null; // the Job's id
  space?: string | null; // the Space key the chat is kept in
}

export interface AccessEntry {
  key: string;
  who: Accessor;
  did: AccessDid[];
  tools: string[]; // the page's own tools (WebMCP) it called, by name
  packages: string[]; // the user's packages whose code made a call (ADR-0058)
  jobModule: boolean; // a Job's job.js made a call
  doing: string; // the model's words for what it was doing at its last call
  url: string; // the page it last used
  first: number;
  last: number;
  live: number; // its turns still running
}

export interface AccessNote {
  did: AccessDid;
  url: string;
  tool?: string | null;
  viaPackage?: string | null;
  jobModule?: boolean;
  doing?: string | null;
}

/** How many callers a tab keeps; the one used longest ago drops off. */
export const MAX_ENTRIES = 8;
/** How long a caller that ended stays listed. */
export const KEEP_MS = 24 * 60 * 60 * 1000;
const MAX_TOOLS = 5;
const MAX_TEXT = 80;

/** Who a turn is, from its origin (ai.ts turnOrigin); null for a turn that isn't recorded. */
export function accessorOf(origin: any): Accessor | null {
  const stage = origin?.stage;
  const str = (v: any) => (typeof v === 'string' && v ? v : null);
  if (stage === 'sidebar') return { kind: 'sidebar', chat: str(origin.chat), space: str(origin.space) };
  if (stage === 'job' && str(origin.job)) return { kind: 'job', job: origin.job, chat: str(origin.chat) };
  if (stage === 'outside') return { kind: 'outside' };
  // A page's own nomad.ai.chat() uses only itself, and a phone's turn has no tab here.
  return null;
}

export function accessorKey(who: Accessor): string {
  if (who.kind === 'job') return `job:${who.job}`;
  if (who.kind === 'sidebar') return `sidebar:${who.chat || ''}`;
  return who.kind;
}

/** Where a page is, for "the current page": its scheme and host, or the whole URL without them. */
export function siteKey(url: string): string {
  const s = String(url || '');
  const m = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)/i.exec(s);
  if (m) return `${m[1].toLowerCase()}://${m[2].toLowerCase()}`;
  return s.split(/[?#]/)[0];
}

function clip(text: any): string {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  return t.length > MAX_TEXT ? t.slice(0, MAX_TEXT - 1) + '…' : t;
}

/**
 * `list` with `who`'s note added: one entry per caller, newest first. `live` says whether its turn
 * still runs (bg/ui/page-access.ts counts them). Returns the list and whether what the location bar
 * shows could have changed (a new caller, or something new it did).
 */
export function addNote(
  list: AccessEntry[],
  who: Accessor,
  note: AccessNote,
  now: number
): { list: AccessEntry[]; changed: boolean } {
  const key = accessorKey(who);
  const old = list.find((e) => e.key === key) || null;
  const entry: AccessEntry = old
    ? { ...old, did: [...old.did], tools: [...old.tools], packages: [...old.packages] }
    : { key, who, did: [], tools: [], packages: [], jobModule: false, doing: '', url: '', first: now, last: now, live: 0 };
  let changed = !old || siteKey(old.url) !== siteKey(note.url);
  if (!entry.did.includes(note.did)) {
    entry.did.push(note.did);
    changed = true;
  }
  const tool = clip(note.tool);
  if (tool && !entry.tools.includes(tool) && entry.tools.length < MAX_TOOLS) entry.tools.push(tool);
  const pkg = clip(note.viaPackage);
  if (pkg && !entry.packages.includes(pkg) && entry.packages.length < MAX_TOOLS) entry.packages.push(pkg);
  if (note.jobModule) entry.jobModule = true;
  if (note.doing) entry.doing = clip(note.doing);
  entry.url = String(note.url || '');
  entry.last = now;
  const rest = list.filter((e) => e.key !== key && now - e.last < KEEP_MS);
  return { list: [entry, ...rest].slice(0, MAX_ENTRIES), changed };
}

/** The entries for the page at `url` (the same site), newest first. */
export function forPage(list: AccessEntry[], url: string, now: number): AccessEntry[] {
  const site = siteKey(url);
  return (list || []).filter((e) => siteKey(e.url) === site && (e.live > 0 || now - e.last < KEEP_MS));
}

/** For the location bar: how many callers are at work on the page now, and how many used it. */
export function stateOf(list: AccessEntry[], url: string, now: number): { now: number; recent: number } | null {
  const shown = forPage(list, url, now);
  if (!shown.length) return null;
  return { now: shown.filter((e) => e.live > 0).length, recent: shown.length };
}

const DID_TEXT: Record<AccessDid, string> = {
  open: 'opened it',
  read: 'read it',
  screenshot: 'took a screenshot',
  control: 'clicked and typed',
  tool: 'used its tools',
  highlight: 'highlighted text',
};
const DID_ORDER: AccessDid[] = ['open', 'read', 'screenshot', 'tool', 'control', 'highlight'];

function joinAnd(parts: string[]): string {
  if (parts.length <= 1) return parts[0] || '';
  return parts.slice(0, -1).join(', ') + ' and ' + parts[parts.length - 1];
}

/** "Read it and clicked and typed", from what an entry did. */
export function didText(entry: Pick<AccessEntry, 'did' | 'tools'>): string {
  const parts = DID_ORDER.filter((d) => entry.did.includes(d)).map((d) =>
    d === 'tool' && entry.tools.length === 1 ? `used its tool “${entry.tools[0]}”` : DID_TEXT[d]
  );
  const text = joinAnd(parts);
  return text ? text[0].toUpperCase() + text.slice(1) : '';
}

/** "just now", "5 min ago", "2 h ago". */
export function agoText(at: number, now: number): string {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  return `${Math.round(m / 60)} h ago`;
}

export interface AccessRow {
  key: string;
  icon: string; // a Font Awesome class
  title: string;
  detail: string;
  via: string;
  doing: string;
  live: boolean;
  tip: string;
  canStop: boolean;
  open: { kind: 'chat'; id: string; space: string | null } | { kind: 'job'; id: string } | null;
}

/**
 * The site menu's rows for the page at `url`. `titles` are the chats' and Jobs' names, looked up
 * by bg (key -> title); `stoppable` says which callers' turns can be stopped from the menu.
 */
export function rowsFor(
  list: AccessEntry[],
  url: string,
  now: number,
  titles: Record<string, string> = {},
  stoppable: Set<string> = new Set()
): AccessRow[] {
  return forPage(list, url, now).map((e) => {
    const name = titles[e.key] || '';
    const live = e.live > 0;
    const when = live ? 'now' : agoText(e.last, now);
    const did = didText(e);
    const via = e.packages.length
      ? `Through your package${e.packages.length > 1 ? 's' : ''} ${e.packages.join(', ')}`
      : e.jobModule
        ? 'Through its job.js'
        : '';
    const base = { key: e.key, live, detail: `${did} · ${when}`, via, doing: live ? e.doing : '', canStop: live && stoppable.has(e.key) };
    if (e.who.kind === 'job') {
      return {
        ...base,
        icon: 'fas fa-tasks',
        title: name ? `Job “${name}”` : 'An AI Job',
        tip: 'Open this Job in My Library',
        open: { kind: 'job', id: e.who.job as string },
      };
    }
    if (e.who.kind === 'sidebar') {
      return {
        ...base,
        icon: 'fas fa-robot',
        title: name ? `AI chat “${name}”` : 'The AI Sidebar',
        tip: e.who.chat ? 'Open this chat in the AI Sidebar' : 'The assistant in the AI Sidebar',
        open: e.who.chat ? { kind: 'chat', id: e.who.chat, space: e.who.space || null } : null,
      };
    }
    return {
      ...base,
      icon: 'fas fa-terminal',
      title: 'A program on this computer',
      tip: 'Another program used Nomad’s AI tools on this tab, through the MCP server Nomad runs on this computer (127.0.0.1)',
      open: null,
    };
  });
}
