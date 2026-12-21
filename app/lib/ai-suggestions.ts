// What the user's AI suggests in the AI Sidebar for the user to make with a click (suggestJob,
// suggestSecret; ADR-0030 and ADR-0033 amendments). The model never makes either itself this way:
// the capability checks what it suggests and the sidebar draws it as a card under the answer.
//
// - A Job: Create Job saves it as the card shows it (its schedule, notifications, what it may
//   change, the secrets it may use, and where it posts its runs). The user's click is the yes to
//   all of it, so nothing asks again. Nothing is saved before the click.
// - A secret: Add secret opens My Library → Secrets with the new secret filled in (name, sites,
//   where it goes in a request) for the user to paste its value. The value never goes through the
//   chat, the sidebar or the model (secretFormUrl).
//
// A suggestion is kept on the answer (`suggestions` on the assistant message, with the card's
// `state`), so a saved chat shows it again, and bg checks it again on the click
// (jobSuggestion with a suggestion read back).
//
// Pure: no Electron. Used by bg (ai.ts, ai-shell.ts) and the shell window (ai-sidebar.js).

import {
  DEFAULT_TIME_LIMIT,
  NOTIFY,
  describeSchedule,
  describeTimeLimit,
  normalizePostTo,
  normalizeSchedule,
  normalizeTimeLimit,
  normalizeWrites,
} from '../../shared/jobs.mjs';
import { isSecretName, normalizeHosts, normalizeInject, describeInject, MAX_NOTE } from '../bg/ai/secrets.mjs';

export const MAX_PROMPT = 8000;
export const MAX_TITLE = 80;
export const MAX_WHY = 300;
export const MAX_SECRETS = 5;
export const MAX_SUGGESTIONS = 4; // per answer

export type Channel = { space: string; id: string; name: string; spaceName: string };

export type JobSuggestion = {
  kind: 'job';
  id: string;
  title: string;
  prompt: string;
  schedule: any;
  when: string;
  notify: 'always' | 'auto' | 'never';
  timeLimit: number | null;
  writes: any;
  // What `writes` lets it change, in words (shared/jobs.mjs describeWrites, drive titles filled in).
  grants: string[];
  secrets: string[];
  // Post each run in the chat the card is in.
  postHere: boolean;
  // A channel of a shared Space's chat to post each run in, which the card names.
  channel: Channel | null;
  why: string;
};

export type SecretSuggestion = {
  kind: 'secret';
  id: string;
  name: string;
  hosts: string[];
  inject: any;
  // Where it goes in a request, in words (secrets.mjs describeInject).
  where: string;
  note: string;
  why: string;
  // Where the user gets the key: an https page.
  docs: string | null;
};

export type Suggestion = JobSuggestion | SecretSuggestion;

const ID_RE = /^sug_[a-z0-9]{6,30}$/;
const KEY_RE = /^[0-9a-f]{64}$/;
const CHANNEL_ID_RE = /^(general|[0-9a-f]{16})$/;

export function newSuggestionId(now = Date.now()) {
  return 'sug_' + now.toString(36) + Math.random().toString(36).slice(2, 8);
}

function clip(s: unknown, max: number) {
  const str = typeof s === 'string' ? s.replace(/\r\n?/g, '\n').trim() : '';
  return str.length > max ? str.slice(0, max - 1) + '…' : str;
}

function oneLine(s: unknown, max: number) {
  return clip(typeof s === 'string' ? s.replace(/\s+/g, ' ') : '', max);
}

function secretNames(list: unknown) {
  const names = [...new Set((Array.isArray(list) ? list : []).map((n) => String(n || '').trim().toUpperCase()))];
  for (const n of names) {
    if (!isSecretName(n)) throw new Error(`“${n}” isn’t a secret name: capital letters, digits and _, like GITHUB_TOKEN`);
  }
  if (names.length > MAX_SECRETS) throw new Error(`A Job suggestion names at most ${MAX_SECRETS} secrets`);
  return names;
}

function cleanChannel(c: any): Channel | null {
  if (!c) return null;
  if (!KEY_RE.test(String(c.space || '')) || !CHANNEL_ID_RE.test(String(c.id || ''))) {
    throw new Error('Not a channel of a shared Space');
  }
  return { space: c.space, id: c.id, name: oneLine(c.name, 80) || c.id, spaceName: oneLine(c.spaceName, 80) };
}

// A Job the AI suggests, checked: the fields saveJob takes (writes with drives as hyper://<key>/,
// names already resolved), plus `why`, `secrets`, `postHere` and `channel` (a channel bg found).
// `grants` are `writes` in words. A suggestion read back from a saved chat comes through here
// again before it is saved. Throws for a bad field, with what to fix.
export function jobSuggestion(
  input: any,
  { id = newSuggestionId(), grants = null, now = new Date() }: { id?: string; grants?: string[] | null; now?: Date } = {}
): JobSuggestion {
  const f = input || {};
  const prompt = clip(f.prompt, MAX_PROMPT + 1);
  if (!prompt) throw new Error('A suggested Job needs `prompt`: what the AI does each run, as a complete instruction');
  if (prompt.length > MAX_PROMPT) throw new Error(`A Job's prompt can be at most ${MAX_PROMPT} characters`);
  const title = oneLine(f.title, MAX_TITLE) || oneLine(prompt.split('\n')[0], 60);
  const schedule = normalizeSchedule(f.schedule ?? null, now);
  const notify = f.notify === undefined || f.notify === null ? 'always' : f.notify;
  if (!NOTIFY.includes(notify)) throw new Error('notify is "always", "auto" or "never"');
  const limit = normalizeTimeLimit(f.timeLimit ?? null);
  const writes = normalizeWrites(f.writes || null);
  const postHere = f.postHere === true;
  const channel = cleanChannel(f.channel);
  // Checked as the Job will keep it (postTo).
  normalizePostTo(channel ? { channel } : null);
  return {
    kind: 'job',
    id: ID_RE.test(String(f.id || '')) ? f.id : id,
    title,
    prompt,
    schedule,
    when: describeSchedule(schedule),
    notify,
    timeLimit: limit === DEFAULT_TIME_LIMIT ? null : limit,
    writes,
    grants: Array.isArray(grants) ? grants.map((g) => oneLine(g, 200)).filter(Boolean) : Array.isArray(f.grants) ? f.grants.map((g) => oneLine(g, 200)).filter(Boolean) : [],
    secrets: secretNames(f.secrets),
    postHere,
    channel,
    why: oneLine(f.why, MAX_WHY),
  };
}

// A secret the AI suggests, checked. `where` is where it goes, as My Library says it. Throws for a
// bad field.
export function secretSuggestion(input: any, { id = newSuggestionId() }: { id?: string } = {}): SecretSuggestion {
  const f = input || {};
  const name = String(f.name || '').trim().toUpperCase();
  if (!isSecretName(name)) {
    throw new Error('A secret’s name is capital letters, digits and _, starting with a letter, like GITHUB_TOKEN');
  }
  const inject = normalizeInject(f.inject ?? null);
  const hosts = inject.in === 'url' && !f.hosts?.length ? [] : normalizeHosts(f.hosts);
  let docs: string | null = null;
  if (f.docs) {
    try {
      const u = new URL(String(f.docs));
      if (u.protocol === 'https:') docs = u.href;
    } catch {
      /* left out */
    }
  }
  return {
    kind: 'secret',
    id: ID_RE.test(String(f.id || '')) ? f.id : id,
    name,
    hosts,
    inject,
    where: describeInject(inject),
    note: oneLine(f.note, MAX_NOTE),
    why: oneLine(f.why, MAX_WHY),
    docs,
  };
}

// A suggestion kept on a saved answer, checked again, or null when it isn't one.
export function cleanSuggestion(s: any): Suggestion | null {
  try {
    if (s?.kind === 'job') return jobSuggestion(s, { id: s.id });
    if (s?.kind === 'secret') return secretSuggestion(s, { id: s.id });
  } catch {
    /* not one */
  }
  return null;
}

// The fields jobs.save takes for a suggested Job the user clicked Create on. `chat` is the chat the
// card is in ({ id, space, title }), which gets the posts when the card says so.
export function jobFields(s: JobSuggestion, { chat = null, space = null }: { chat?: any; space?: string | null } = {}) {
  const postTo = normalizePostTo({
    chat: s.postHere && chat?.id ? chat : null,
    channel: s.channel,
  });
  return {
    title: s.title,
    prompt: s.prompt,
    schedule: s.schedule,
    notify: s.notify,
    timeLimit: s.timeLimit,
    writes: s.writes,
    postTo,
    ...(space ? { space } : {}),
  };
}

// My Library → Secrets with the new secret filled in, for the user to paste its value. `job` is a
// Job to let use it once it is saved (one the user made from a card).
export function secretFormUrl(s: SecretSuggestion, { job = null }: { job?: string | null } = {}) {
  const q = new URLSearchParams({ new: '1', name: s.name });
  if (s.hosts.length) q.set('hosts', s.hosts.join(','));
  if (s.note) q.set('note', s.note);
  q.set('in', s.inject.in);
  if (s.inject.name) q.set('field', s.inject.name);
  if (s.inject.format) q.set('format', s.inject.format);
  if (job && /^[a-z0-9-]{6,40}$/.test(job)) q.set('job', job);
  return `nomad://library/secrets?${q.toString()}`;
}

// What the model is told about a card it suggested.
export function suggestionResult(s: Suggestion) {
  if (s.kind === 'job') {
    const lines = [
      `Shown to the user as a card: the Job “${s.title}”, ${s.when.toLowerCase()}.`,
      s.grants.length ? `It may change: ${s.grants.join('; ')}.` : 'It only reads.',
      s.secrets.length ? `It may use the secrets ${s.secrets.join(', ')}.` : '',
      s.postHere ? 'Each run posts its answer in this chat.' : '',
      s.channel ? `Each run posts its answer in #${s.channel.name}${s.channel.spaceName ? ` in ${s.channel.spaceName}` : ''}.` : '',
      'Nothing is saved until the user clicks Create Job on the card; they can change it after in My Library → Jobs. ' +
        'Don’t call saveJob for it. Tell them in a sentence what it does and that the card makes it.',
    ];
    return lines.filter(Boolean).join(' ');
  }
  return (
    `Shown to the user as a card: the secret ${s.name}, for ${s.hosts.join(', ') || 'the URL’s own host'}, sent as ${s.where}. ` +
    'Its Add secret button opens My Library → Secrets with it filled in, and the user pastes the value there. ' +
    'You never see the value. Never ask for it in the chat. Once they have saved it, use it with httpRequest by name.'
  );
}

// "Every weekday at 08:00 · Notifies you · 30 minutes": a Job card's second line.
export function jobCardLine(s: JobSuggestion) {
  const notify =
    s.notify === 'never' ? 'No notifications' : s.notify === 'auto' ? 'Notifies you when it has news' : 'Notifies you';
  return [s.when, notify, s.timeLimit ? `Up to ${describeTimeLimit(s.timeLimit)} a run` : ''].filter(Boolean).join(' · ');
}
