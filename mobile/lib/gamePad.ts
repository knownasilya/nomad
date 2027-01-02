// The Controller tab of the Remote screen (components/Remote.tsx): where its stick and buttons are and
// what a set of fingers holds. The phone is turned on its side for it while the app stays upright, so
// everything here is in the turned pad's own coordinates: x along the phone, from its top.
//
// The whole pad is one surface read by position, not a button each: thumbs slide from one button to
// the next, and hold several at once. Tests: tests/unit/mobile-game-pad.test.js.

export type PadButton = 'ok' | 'back' | 'x' | 'y' | 'l1' | 'r1' | 'menu' | 'view'
export interface Spot { button: PadButton; label: string; x: number; y: number; r: number }
export interface Touch { id: number | string; x: number; y: number }
export interface PadState { buttons: string[]; x: number; y: number }

const STEPS = 20 // a stick's positions each way, so a still thumb doesn't send a stream of changes

// Touch in the upright surface (w wide) -> in the turned pad.
export const turned = (px: number, py: number, w: number) => ({ x: py, y: w - px })

// `w` and `h` are the turned pad's.
export function padLayout (w: number, h: number) {
  const u = Math.min(h / 360, w / 700)
  const cx = w - 125 * u
  const cy = h * 0.58
  const gap = 62 * u
  const r = 34 * u
  const spots: Spot[] = [
    { button: 'ok', label: 'A', x: cx, y: cy + gap, r },
    { button: 'back', label: 'B', x: cx + gap, y: cy, r },
    { button: 'x', label: 'X', x: cx - gap, y: cy, r },
    { button: 'y', label: 'Y', x: cx, y: cy - gap, r },
    { button: 'l1', label: 'L', x: 70 * u, y: 40 * u, r: 30 * u },
    { button: 'r1', label: 'R', x: w - 70 * u, y: 40 * u, r: 30 * u },
    { button: 'view', label: 'View', x: w / 2 - 50 * u, y: 40 * u, r: 26 * u },
    { button: 'menu', label: 'Menu', x: w / 2 + 50 * u, y: 40 * u, r: 26 * u }
  ]
  return { spots, stick: { x: 135 * u, y: cy, r: 78 * u } }
}

// The stick is the lower left of the pad: it centers where the thumb lands, so nobody has to look.
export const inStickArea = (t: { x: number; y: number }, w: number, h: number) => t.x < w * 0.45 && t.y > h * 0.25

/** What `touches` hold. `starts`: where each one landed. */
export function padState (touches: Touch[], starts: Map<number | string, { x: number; y: number }>, w: number, h: number): PadState {
  const { spots, stick } = padLayout(w, h)
  const out: PadState = { buttons: [], x: 0, y: 0 }
  for (const t of touches) {
    const from = starts.get(t.id) || t
    if (inStickArea(from, w, h)) {
      const dx = (t.x - from.x) / (stick.r * 0.8)
      const dy = (t.y - from.y) / (stick.r * 0.8)
      const far = Math.max(1, Math.hypot(dx, dy))
      out.x = Math.round((dx / far) * STEPS) / STEPS
      out.y = Math.round((dy / far) * STEPS) / STEPS
      continue
    }
    // The nearest button, with some slack around it for a thumb that isn't looking.
    let best: Spot | null = null
    let bestD = Infinity
    for (const s of spots) {
      const d = Math.hypot(t.x - s.x, t.y - s.y)
      if (d < s.r * 1.45 && d < bestD) { best = s; bestD = d }
    }
    if (best && !out.buttons.includes(best.button)) out.buttons.push(best.button)
  }
  return out
}

export const samePad = (a: PadState, b: PadState) => a.x === b.x && a.y === b.y && a.buttons.length === b.buttons.length && a.buttons.every((x) => b.buttons.includes(x))
