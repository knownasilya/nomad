// Steering the phone's AI while it works, like the desktop sidebar (app/bg/ai/steering.mjs). A
// message sent mid-turn waits in the panel as "queued" until the Provider's loop reads it at its
// next step; the 'steer' event then puts it in the transcript where the model read it. One the
// Provider never read is sent as the next turn when this one ends.

// 'error' is a failed turn shown in a saved chat; the panel leaves it out of what it sends.
export interface SteerMsg { role: 'user' | 'assistant' | 'error'; content: string; images?: string[]; reasoning?: string; steps?: unknown[] }
// now: the person pressed Send now, and the Provider is stopping the AI's current step for it.
// images: photos on it, so it waits for the turn to end instead of steering (waitsForTurn).
export interface Queued { id: string; text: string; images?: string[]; now?: boolean }

// What a waiting message is sent as, in the next turn.
export interface NextMsg { role: 'user'; content: string; images?: string[] }

// Steering carries text only. A message with photos can be sent while the AI works too, but it
// waits in the queue and goes as the next turn once this one ends; its Send now stops the answer
// and sends it. The desktop sidebar's rules are the same (app/lib/ai-images.ts afterTurn, tests
// in tests/unit/ai-images.test.js run both).
export function waitsForTurn (q: { images?: string[] } | null | undefined): boolean {
  return Array.isArray(q?.images) && q!.images!.length > 0
}

const nextMsg = (q: Queued): NextMsg =>
  waitsForTurn(q) ? { role: 'user', content: q.text, images: q.images } : { role: 'user', content: q.text }

// What happens to the messages a turn never read, once it ends. After an answer they go as the
// next turn (`send`). After a Stop or an error they go back in the input (`back`: their text and
// photos, at most `room` photos, `dropped` the rest), unless the person stopped it to send a
// message with photos now: then they all go.
export function afterTurn (
  left: Queued[],
  { answered, room }: { answered: boolean; room: number }
): { send: NextMsg[] } | { back: { text: string; images: string[]; dropped: number } } | null {
  const items = (left || []).filter((q) => q && (q.text?.trim() || waitsForTurn(q)))
  if (!items.length) return null
  if (answered || items.some((q) => q.now && waitsForTurn(q))) return { send: items.map(nextMsg) }
  const text = items.map((q) => q.text.trim()).filter(Boolean).join('\n\n')
  const all = items.flatMap((q) => (waitsForTurn(q) ? q.images! : []))
  const keep = Math.max(0, room)
  return { back: { text, images: all.slice(0, keep), dropped: Math.max(0, all.length - keep) } }
}

export function newSteerId (): string {
  return `s_${Date.now().toString(36)}_${Math.floor(Math.random() * 1e9).toString(36)}`
}

// The Provider read `texts`: the answer so far stays as it is (or goes, when nothing came of it
// yet: no words, Thoughts or steps), the messages follow it, and a new answer starts after them.
export function applySteer<M extends SteerMsg> (messages: M[], texts: string[], settle: (text: string) => string = (x) => x): M[] {
  if (!texts.length) return messages
  let base = messages
  const last = messages[messages.length - 1]
  if (last && last.role === 'assistant') {
    const content = settle(last.content)
    const empty = !content.trim() && !(last.reasoning || '').trim() && !last.steps?.length
    base = empty ? messages.slice(0, -1) : [...messages.slice(0, -1), { ...last, content }]
  }
  const sent = texts.map((content) => ({ role: 'user', content }) as M)
  return [...base, ...sent, { role: 'assistant', content: '' } as M]
}

// Two user messages in a row (a message steered in before the AI said anything) go to the
// Provider as one, so roles still alternate for chat templates that insist on that.
export function mergeUserTurns<M extends SteerMsg> (history: M[]): M[] {
  const out: M[] = []
  for (const m of history) {
    const prev = out[out.length - 1]
    if (prev && prev.role === 'user' && m.role === 'user') {
      const images = [...(prev.images || []), ...(m.images || [])]
      const content = [prev.content, m.content].filter(Boolean).join('\n\n')
      out[out.length - 1] = (images.length ? { ...prev, content, images } : { ...prev, content }) as M
    } else {
      out.push(m)
    }
  }
  return out
}
