// What the phone's Chat screen shows, worked out without React (components/Chat.tsx draws it;
// tests/unit/mobile-chat-view.test.js). The records and the rules about them are
// shared/space-chat.mjs; this is only how the phone lays them out.

// Messages from one person within this long of each other share one name and avatar (desktop's
// GROUP_MS in shared/space-chat.mjs).
export const GROUP_MS = 5 * 60 * 1000

interface Msg { id: string; by: string; at: string; deleted?: boolean; ai?: string }

export interface ChatRow<M extends Msg = Msg> {
  msg: M
  head: boolean // starts a group: draws the name, avatar and time
  day: string | null // a day line above it ("Today", "Yesterday", "Mon, Dec 8")
}

// Rows for a list of messages, oldest first: a day line where the day changes, and a name only
// where the sender or the minute changes much.
export function chatRows<M extends Msg> (messages: M[], now = new Date()): ChatRow<M>[] {
  const out: ChatRow<M>[] = []
  let prev: M | null = null
  for (const msg of messages) {
    const at = new Date(msg.at)
    const prevAt = prev ? new Date(prev.at) : null
    const newDay = !prevAt || at.toDateString() !== prevAt.toDateString()
    const head = !prev || newDay || prev.by !== msg.by || !!prev.deleted || prev.ai !== msg.ai || at.getTime() - (prevAt as Date).getTime() > GROUP_MS
    out.push({ msg, head, day: newDay ? dayLabel(at, now) : null })
    prev = msg
  }
  return out
}

export function dayLabel (d: Date, now = new Date()): string {
  if (d.toDateString() === now.toDateString()) return 'Today'
  const y = new Date(now)
  y.setDate(now.getDate() - 1)
  if (d.toDateString() === y.toDateString()) return 'Yesterday'
  const sameYear = d.getFullYear() === now.getFullYear()
  return d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) })
}

export function timeLabel (iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
}

// The @word being typed at the end of the draft (the cursor is at the end on the phone's composer):
// { start, query } where `start` is the @'s index, or null when the last word isn't a mention.
// "@" alone asks for everyone; "@Li" finds "Ana Lima" too (any word of the name).
export function mentionQuery (draft: string): { start: number; query: string } | null {
  const m = /(^|\s)@([\p{L}\p{N}'._-]*)$/u.exec(draft)
  if (!m) return null
  const start = (m.index ?? 0) + m[1].length
  return { start, query: m[2] }
}

interface Person { memberId: string; name: string }

// People whose name starts with the query (any word of it, ignoring case and accents), up to `max`,
// not counting `me`.
export function mentionMatches<P extends Person> (people: P[], query: string, me: string | null = null, max = 5): P[] {
  const q = fold(query.trim())
  return people
    .filter((p) => p.memberId !== me)
    .filter((p) => {
      if (!q) return true
      const name = fold(p.name)
      return name.startsWith(q) || name.split(/\s+/).some((w) => w.startsWith(q))
    })
    .slice(0, max)
}

// The draft with the mention being typed replaced by "@Name ".
export function insertMention (draft: string, name: string): string {
  const q = mentionQuery(draft)
  if (!q) return draft
  return draft.slice(0, q.start) + '@' + name + ' '
}

function fold (s: string): string {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
}

export function initials (name: string): string {
  const s = String(name || '?').replace(/[^\p{L}\p{N} ]/gu, '').trim()
  return (s.split(/\s+/).slice(0, 2).map((w) => w[0]).join('') || '?').toUpperCase()
}

// "3 replies", "1 reply".
export function repliesLabel (n: number): string {
  return `${n} ${n === 1 ? 'reply' : 'replies'}`
}

// An unread count as a badge shows it.
export function unreadLabel (n: number, max = 99): string {
  return n > max ? `${max}+` : String(n)
}
