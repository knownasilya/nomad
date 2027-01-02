// What the phone's controller feels like (components/Remote.tsx): a click as a button goes down, a
// lighter tick as it comes up and as the stick reaches its edge, and a game's own rumble. The user can
// turn it off on the Remote screen; the choice is kept on this phone. Motor: modules/nomad-haptics.
//
// Tests: tests/unit/mobile-haptics.test.js.

export type Feel = 'press' | 'release' | 'edge'

export interface Motor {
  feel: (kind: Feel) => void
  rumble: (ms: number, strong: number) => void
  stop: () => void
}

export const HAPTICS_KEY = 'hb:remote-vibration'
const EDGE = 0.92 // of the stick's way
const EDGE_BACK = 0.8 // it has to come back this far before it ticks again
const BIG = 60 // a rumble longer than this isn't cut short by the click of a press

/** The feel of one controller, on `motor`. `now` is a clock in milliseconds. */
export function createHaptics (motor: Motor, now: () => number = Date.now) {
  let on = true
  let shakingUntil = 0
  let edge = false
  const feel = (kind: Feel) => { if (on && now() >= shakingUntil) motor.feel(kind) }
  return {
    get on () { return on },
    setOn (v: boolean) {
      on = v
      if (!v) motor.stop()
    },
    press: () => feel('press'),
    release: () => feel('release'),
    stick (x: number, y: number) {
      const far = Math.hypot(x, y)
      if (!edge && far >= EDGE) { edge = true; feel('edge') } else if (edge && far < EDGE_BACK) edge = false
    },
    rumble (ms: number, strong: number) {
      if (!on || !(ms > 0) || !(strong > 0)) return
      const length = Math.max(20, Math.min(2000, ms))
      shakingUntil = length > BIG ? now() + length : 0
      motor.rumble(length, Math.min(1, strong))
    },
    stop () {
      shakingUntil = 0
      edge = false
      motor.stop()
    }
  }
}

export type Haptics = ReturnType<typeof createHaptics>
