// When a bottom sheet (components/BottomSheet.tsx) follows a finger down and when it closes. Kept
// apart from the component so the numbers can be tested without React Native.
//
// Distances are in dp and speeds in dp per millisecond, as PanResponder and the scroll events give
// them. A positive dy or vy is the finger moving down.

// How far a finger moves down, anywhere on the sheet, before the sheet takes the touch from what is
// under it (a row, a field). Small, so the sheet takes it before a list under the finger starts a
// scroll of its own (Android's touch slop, 8dp): once a list scrolls, the sheet can't have the touch.
export const CLAIM_SLOP = 3

// A drag this far down closes the sheet when let go; a short sheet needs less (a share of it).
export const CLOSE_DISTANCE = 96
export const CLOSE_SHARE = 0.25
// Let go while moving down at least this fast (and a little way down), and it closes however far it went.
export const CLOSE_SPEED = 0.35
const FLICK_MIN_DY = 8
// Moving back up this fast when let go keeps it open, however far down it is.
const KEEP_SPEED = -0.3

// A flick down on a list that is at its top, when the list took the touch and not the sheet (a
// fast flick can reach the list's own slop first): closes the sheet too.
export const LIST_FLICK_SPEED = 0.6

// The slide out after a drag starts at the finger's speed and slows to a stop, within these bounds.
const CLOSE_MIN_MS = 120
const CLOSE_MAX_MS = 260

// Whether a move anywhere on the sheet becomes a drag of the sheet: down, more down than sideways
// (a sideways swipe stays with a row's swipe to delete), and only while every list in the sheet is
// at its top (otherwise the finger is scrolling the list back up).
export function claimsDrag (dx: number, dy: number, listsAtTop: boolean): boolean {
  return listsAtTop && dy > CLAIM_SLOP && dy > Math.abs(dx) * 1.2
}

// Whether the grab handle takes a move: the handle is only for dragging, so any mostly-vertical move.
export function handleClaims (dx: number, dy: number): boolean {
  return Math.abs(dy) > 2 && Math.abs(dy) >= Math.abs(dx)
}

// Whether letting go after dragging dy down at speed vy closes a sheet sheetH tall.
export function closesOnRelease (dy: number, vy: number, sheetH: number): boolean {
  if (dy <= 0 || vy < KEEP_SPEED) return false
  if (vy > CLOSE_SPEED && dy > FLICK_MIN_DY) return true
  const far = Math.min(CLOSE_DISTANCE, (sheetH > 0 ? sheetH : CLOSE_DISTANCE / CLOSE_SHARE) * CLOSE_SHARE)
  return dy > far
}

// Whether a list that took the touch at its top and is still there when let go was flicked down.
export function listFlickCloses (startedAtTop: boolean, endY: number, vy: number): boolean {
  return startedAtTop && endY <= 1 && vy > LIST_FLICK_SPEED
}

// How long the slide out takes from dy down, for a sheet sheetH tall let go at speed vy. The slide
// eases out, so it starts at three times its average speed: matched to the finger, it carries on
// from where the finger left it instead of pausing and speeding up.
export function closeDuration (dy: number, vy: number, sheetH: number): number {
  const left = Math.max(0, (sheetH > 0 ? sheetH : 400) - Math.max(0, dy))
  const speed = Math.max(vy, 1)
  return Math.round(Math.min(CLOSE_MAX_MS, Math.max(CLOSE_MIN_MS, (3 * left) / speed)))
}
