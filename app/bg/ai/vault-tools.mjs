// The AI's Notes, Reader, Mods and Jobs capabilities (search-execute.mjs CAPABILITIES, gate `personal`): the
// pure parts, finding and shaping what the model gets. bg/web-apis/bg/ai-vault.ts does the Vault and
// Drive reads and writes, after the user's permission.
//
// Only a personal turn (the user's own AI: the AI Sidebar, the phone's AI panel, the loopback MCP)
// sees these, and each asks its own permission: reading and writing Notes, reading and changing
// Reader (ADR-0019), reading and changing Mods (ADR-0023) and Jobs (ADR-0030), and changing what
// the AI remembers (ADR-0032) are nine grants.
//
// No Electron imports.

import { noteTitle, noteSnippet, sortNotes, makeResolver, findLinks, driveRoot, feedUrl } from '../../../shared/vault-apps.mjs'
import { PRESETS, normalizeSite, describeMod } from '../../../shared/mods.mjs'
import { describeNeed, describePostTo, describeSchedule, describeTimeLimit, describeWrites, timeLimitOf, writePermissions } from '../../../shared/jobs.mjs'
import { noteLink, jobLink, modLink } from '../../../shared/item-links.mjs'
import { PART_CHARS, textPart, partFields, isPartial } from './text-part.mjs'
import { scratchKey } from './scratch.mjs'

// Capability -> the permission it asks for.
export const VAULT_TOOL_PERMS = {
  listNotes: 'notesRead',
  readNote: 'notesRead',
  writeNote: 'notesWrite',
  highlightText: 'notesWrite', // a Highlight lives beside the Notes, and may make one (ADR-0020)
  listReaderPosts: 'readerRead',
  readReaderPost: 'readerRead',
  followFeed: 'readerWrite',
  unfollowFeed: 'readerWrite',
  markPostsRead: 'readerWrite',
  listMods: 'modsRead',
  saveMod: 'modsWrite',
  deleteMod: 'modsWrite',
  listJobs: 'jobsRead',
  saveJob: 'jobsWrite',
  runJob: 'jobsWrite',
  deleteJob: 'jobsWrite',
  // The calendar: the user's events, the Space's, and the iCal feeds they follow.
  listCalendarEvents: 'calendarRead',
  // Household contacts: the Space's address book (shared/household-contacts.mjs).
  listContacts: 'contactsRead',
  // What the AI remembers about the user (ADR-0032). Reading needs no grant: every memory is in the
  // personal turn's prompt already.
  remember: 'memoryWrite',
  forget: 'memoryWrite',
  // The user's packages (ADR-0058): modules saved to import again. Reading needs no grant: they are
  // the user's own code, and what they call asks for itself.
  savePackage: 'packagesWrite',
  deletePackage: 'packagesWrite',
  // The home page (ADR-0048): its layout and the cards pinned to it (shared/home-layout.mjs).
  getDashboard: 'dashboardRead',
  pinDashboardCard: 'dashboardWrite',
  removeDashboardCard: 'dashboardWrite',
  setDashboard: 'dashboardWrite',
  // What a live card's Query would show (shared/home-live.mjs); ai-vault.ts also asks the
  // source's own permission (LIVE_SOURCE_PERMS).
  previewLiveData: 'dashboardRead',
  // The user's Assets (ADR-0044): listing and reading them (asset-tools.ts), saving a file, which
  // ai.ts runs, not runVaultTool, and changing one. Removing them asks `assetsDelete:<n>` on every
  // call, with the files' names (ai-vault.ts runAssetChange), so it isn't one of these grants.
  listAssets: 'assetsRead',
  readAsset: 'assetsRead',
  saveAsset: 'assetsWrite',
  updateAsset: 'assetsEdit',
  deleteAsset: 'assetsDelete',
}

export const VAULT_PERMS = [
  'notesRead',
  'notesWrite',
  'readerRead',
  'readerWrite',
  'modsRead',
  'modsWrite',
  'jobsRead',
  'jobsWrite',
  'calendarRead',
  'contactsRead',
  'memoryWrite',
  'packagesWrite',
  'assetsRead',
  'assetsWrite',
  'assetsEdit',
  'dashboardRead',
  'dashboardWrite',
]

// A Job's turn runs with nobody to ask (ADR-0030). Making the Job was the user's yes to it reading
// their Notes, Reader, calendar, household contacts and Assets; anything else is refused without a
// prompt.
export const JOB_GRANTS = ['notesRead', 'readerRead', 'calendarRead', 'contactsRead', 'assetsRead']

// A Job's permission check with its write grants (shared/jobs.mjs writePermissions): the reads
// above, plus exactly the writes the user gave it. Anything else is no, with nobody to ask.
export function jobPermitFor(writes) {
  const granted = new Set([...JOB_GRANTS, ...writePermissions(writes)])
  return (permission) => Promise.resolve(granted.has(String(permission)))
}

const DEFAULT_LIMIT = 20
const MAX_LIMIT = 100
// Mod code and Job prompts in a list are cut here. A Note or post is read in parts (text-part.mjs).
export const MAX_TEXT = PART_CHARS

export function clampLimit(limit) {
  const n = Math.floor(Number(limit))
  return n > 0 ? Math.min(n, MAX_LIMIT) : DEFAULT_LIMIT
}

// `text`, cut to `max` characters with a note saying so.
export function clip(text, max = MAX_TEXT) {
  const s = String(text || '')
  return s.length > max ? s.slice(0, max) + `\n\n[Cut at ${max} of ${s.length} characters.]` : s
}

// True when every word of `query` is in one of `fields` (any case). An empty query matches.
function matches(query, fields) {
  const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return true
  const text = fields.map((f) => String(f || '').toLowerCase()).join('\n')
  return words.every((w) => text.includes(w))
}

// A permission function that asks once per turn for the Vault permissions and for each drive's
// modifyDrive: the first answer, allow or deny, holds for the rest of the turn. A Bridge turn relays
// every ask to the phone, which keeps no grant, and a denied ask isn't stored anywhere, so without
// this a turn asks again on every write. Any other permission goes straight through. The answer is
// per site too: a grant is for a site (ADR-0019 §4), and the user's own AI can move to another tab
// in a turn (ADR-0021).
//
// `allow(permission)` says yes to a permission for the rest of the turn, on every site, without
// asking: what the turn earned another way. A drive the AI made on this turn is the user's new,
// empty drive, so createDrive allows writing it (modifyDrive:<key>).
export function askOncePerTurn(permit) {
  const answers = new Map()
  const allowed = new Set()
  const ask = (permission, sender, ...rest) => {
    if (allowed.has(String(permission))) return Promise.resolve(true)
    if (!askedOnce(permission)) return permit(permission, sender, ...rest)
    const key = `${permission} ${siteOf(sender)}`
    if (!answers.has(key)) answers.set(key, Promise.resolve(permit(permission, sender, ...rest)))
    return answers.get(key)
  }
  ask.allow = (permission) => {
    allowed.add(String(permission))
  }
  return ask
}

function askedOnce(permission) {
  return (
    VAULT_PERMS.includes(permission) ||
    permission === 'aiCreateDrive' ||
    String(permission).startsWith('modifyDrive:') ||
    String(permission).startsWith('aiSecretUse:')
  )
}

function siteOf(sender) {
  try {
    const url = new URL(sender.getURL())
    return `${url.protocol}//${url.host}`
  } catch {
    return ''
  }
}

// Notes
// =

// The Notes that match, newest first, as list rows.
/**
 * @param {any[]} notes
 * @param {{ query?: string, topic?: string, limit?: number }} [opts]
 */
export function findNotes(notes, { query, topic, limit } = {}) {
  const want = topic ? String(topic).trim().toLowerCase() : '';
  return sortNotes(notes)
    .filter((n) => matches(query, [n.body, ...(n.topics || [])]))
    .filter((n) => !want || (n.topics || []).some((t) => t.toLowerCase() === want))
    .slice(0, clampLimit(limit))
    .map((n) => ({
      id: n.id,
      title: noteTitle(n.body),
      url: noteLink(n.id),
      snippet: noteSnippet(n.body),
      updatedAt: n.updatedAt,
      ...(n.topics?.length ? { topics: n.topics } : {}),
      ...(n.space ? { inSpace: true } : {}),
    }))
}

// The Note with this id, else the newest one with this title (any case), else null.
/**
 * @param {any[]} notes
 * @param {{ id?: string, title?: string }} [opts]
 */
export function findNote(notes, { id, title } = {}) {
  if (id) return notes.find((n) => n.id === id) || null
  if (title) {
    const n = makeResolver(notes)(title)
    return n && noteTitle(n.body).toLowerCase() === String(title).trim().toLowerCase() ? n : null
  }
  return null
}

// A Note for the model, with the titles it links to. A long Note's body is one part of it, from
// `offset`, with where the next part starts (text-part.mjs); `links` are the whole Note's.
// `save(key, text)` keeps a long Note's whole body in the chat's scratch space (scratch.mjs) and
// returns the key, or null.
export function noteForModel(note, { offset = 0, save = null } = {}) {
  const part = textPart(note.body, { offset })
  const saved = save && isPartial(part) ? save(scratchKey('note', note.id), note.body) : null
  return {
    id: note.id,
    title: noteTitle(note.body),
    url: noteLink(note.id),
    body: part.text,
    ...partFields(part, 'readNote', 'id', saved),
    links: [...new Set(findLinks(note.body).map((l) => l.target))],
    topics: note.topics || [],
    createdAt: note.createdAt,
    updatedAt: note.updatedAt,
    ...(note.conflictOf ? { conflictOf: note.conflictOf } : {}),
    ...(note.space ? { inSpace: true } : {}),
  }
}

// Reader
// =

function ensureDir(p) {
  if (!p.startsWith('/')) p = '/' + p
  if (!p.endsWith('/')) p = p + '/'
  return p
}

// One Feed and its posts, read the way nomad://reader does (app/userland/reader/js/main.js loadFeed):
// the Feed's /index.json names itemsPath, and each post is <itemsPath><slug>/post.json. `readText(path)`
// and `listKeys(dir)` (every path under dir) read the Feed's Drive.
export async function loadFeedPosts(url, { readText, listKeys }) {
  const root = driveRoot(url)
  if (!root) throw new Error('Not a hyper:// address')
  const feed = JSON.parse(await readText('/index.json'))
  const title = feed.title || root
  const itemsPath = ensureDir(feed.itemsPath || '/posts/')
  const posts = []
  for (const k of await listKeys(itemsPath)) {
    if (!k.endsWith('/post.json')) continue
    try {
      const meta = JSON.parse(await readText(k))
      if (meta.draft) continue
      const slug = k.slice(itemsPath.length).replace(/\/post\.json$/, '')
      posts.push({
        title: meta.title || slug,
        summary: meta.summary || '',
        tags: Array.isArray(meta.tags) ? meta.tags : [],
        createdAt: meta.createdAt || '',
        url: root + itemsPath.slice(1) + slug + '/',
        feedUrl: root,
        feedTitle: title,
      })
    } catch {}
  }
  return { url: root, title, posts }
}

// The posts that match across loaded feeds, newest first, each with `read`.
/**
 * @param {any[]} feeds
 * @param {string[]} read
 * @param {{ query?: string, feed?: string, unread?: boolean, limit?: number }} [opts]
 */
export function findPosts(feeds, read, { query, feed, unread, limit } = {}) {
  const readSet = new Set(read || [])
  const only = feed ? feedUrl(feed) : null
  return feeds
    .flatMap((f) => f.posts || [])
    .filter((p) => !only || p.feedUrl === only)
    .map((p) => ({ ...p, read: readSet.has(p.url) }))
    .filter((p) => !unread || !p.read)
    .filter((p) => matches(query, [p.title, p.summary, p.tags.join(' '), p.feedTitle]))
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0))
    .slice(0, clampLimit(limit))
}

// The files a post's text may be in, in the order to try: post.* now, index.* in older posts.
export const POST_BODY_FILES = ['post.md', 'post.html', 'post.txt', 'index.md', 'index.html', 'index.txt']

// A post URL split into its Feed root and its folder path ('/posts/2026-01-01-x/'), or null.
export function splitPostUrl(url) {
  const root = driveRoot(url)
  if (!root) return null
  const path = '/' + String(url).trim().slice(root.length).replace(/[?#].*$/, '')
  const dir = path.replace(/\/(post|index)\.(json|md|html|txt)$/, '/').replace(/\/?$/, '/')
  return dir === '/' ? null : { root, dir }
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }

// Readable text from a post's HTML: no scripts or styles, a line break per block, entities decoded.
export function htmlToText(html) {
  return String(html || '')
    .replace(/<(script|style|template)[\s\S]*?<\/\1>/gi, '')
    .replace(/<\/(p|div|section|article|h[1-6]|li|blockquote|pre|tr)>|<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (m, e) => {
      if (e[0] === '#') {
        const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
        return Number.isFinite(code) ? String.fromCodePoint(code) : m
      }
      return ENTITIES[e.toLowerCase()] ?? m
    })
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

// Mods
// =

// The Mods that match, by site then oldest first, whole (their code cut at MAX_TEXT), with the
// preset ids saveMod takes. `site` keeps the Mods for that site and the sites around it: a
// Mod for example.com applies on docs.example.com, and one for docs.example.com is about it.
/**
 * @param {any[]} mods
 * @param {{ site?: string, query?: string }} [opts]
 */
export function findMods(mods, { site, query } = {}) {
  let host = null
  if (site) host = normalizeSite(site)
  const near = (b) => !host || b.site === host || host.endsWith('.' + b.site) || b.site.endsWith('.' + host)
  return {
    mods: mods
      .filter((b) => near(b) && matches(query, [b.name, b.site, b.css, b.js, ...(b.hide || [])]))
      .map(modForModel),
    presets: PRESETS.map((p) => ({ id: p.id, label: p.label, description: p.description })),
  }
}

export function modForModel(b) {
  return {
    id: b.id,
    name: b.name,
    url: modLink(b.id),
    site: b.site,
    enabled: b.enabled,
    summary: describeMod(b).join(', ') || 'empty',
    presets: b.presets,
    hide: b.hide,
    css: clip(b.css),
    js: clip(b.js),
    updatedAt: b.updatedAt,
  }
}

// Jobs
// =

// The Jobs that match, A to Z, each with its last run. `jobs` come from jobsWithRuns (shared/jobs.mjs);
// `deviceName(key)` names the Device that runs one.
/**
 * @param {any[]} jobs
 * @param {{ query?: string }} [opts]
 * @param {(key: string) => string} [deviceName]
 */
export function findJobs(jobs, { query } = {}, deviceName = () => 'another device') {
  return jobs.filter((j) => matches(query, [j.title, j.prompt])).map((j) => jobForModel(j, deviceName))
}

/**
 * @param {any} j
 * @param {(key: string) => string} [deviceName]
 */
export function jobForModel(j, deviceName = () => 'another device') {
  const last = j.lastRun
  return {
    id: j.id,
    title: j.title,
    url: jobLink(j.id),
    prompt: clip(j.prompt),
    ...(j.source
      ? {
          source: {
            url: j.source.url,
            // live: the user's own drive, read each run. Otherwise a copy, and maybe a newer version waiting.
            live: !!j.source.live,
            ...(j.source.live ? {} : { copiedAt: j.source.copiedAt, updateWaiting: !!j.source.changed }),
          },
        }
      : {}),
    // What it may change; it reads and changes nothing else.
    writes: j.writes || null,
    canChange: describeWrites(j.writes),
    // Where each run is posted (an AI chat, a Space's channel), in words, or ''.
    postsTo: describePostTo(j.postTo),
    schedule: j.schedule,
    when: describeSchedule(j.schedule),
    notify: j.notify,
    // Minutes a run may go on with nobody watching; a run the user watches has no limit.
    timeLimit: timeLimitOf(j),
    timeLimitText: describeTimeLimit(timeLimitOf(j)),
    enabled: j.enabled,
    runsOn: j.device ? deviceName(j.device) : 'no device',
    nextRunAt: j.nextRunAt || null,
    lastRun: last
      ? {
          startedAt: last.startedAt,
          status: last.status,
          answer: clip(last.output, 2000),
          ...(last.error ? { error: last.error } : {}),
          ...(last.changes?.length ? { changed: last.changes } : {}),
          // What it wanted and wasn't given (ADR-0038): Run with me lets the user allow it.
          ...(last.needs?.length ? { wanted: last.needs.map(describeNeed) } : {}),
        }
      : null,
  }
}

// The permission a live source's data needs on top of dashboardRead, for previewLiveData: the one
// the AI would ask to read the same things another way.
export const LIVE_SOURCE_PERMS = {
  events: 'calendarRead',
  jobs: 'jobsRead',
  jobRuns: 'jobsRead',
  notes: 'notesRead',
}
