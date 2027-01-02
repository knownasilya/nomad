// The Remote screen's Controller tab (mobile/lib/gamePad.ts): what a set of fingers holds.
import { describe, it, expect } from 'vitest'
import { padLayout, padState, samePad, turned } from '../../mobile/lib/gamePad.ts'

const W = 750
const H = 410
const spot = (b) => padLayout(W, H).spots.find((s) => s.button === b)
const on = (b, id = 2) => ({ id, x: spot(b).x, y: spot(b).y })

describe('the game pad', () => {
  it('fits its buttons on the surface, none over another', () => {
    for (const [w, h] of [[750, 410], [560, 360], [900, 760]]) {
      const { spots, stick } = padLayout(w, h)
      const all = [...spots, stick]
      for (const s of all) {
        expect(s.x - s.r).toBeGreaterThanOrEqual(0)
        expect(s.y - s.r).toBeGreaterThanOrEqual(0)
        expect(s.x + s.r).toBeLessThanOrEqual(w)
        expect(s.y + s.r).toBeLessThanOrEqual(h)
      }
      all.forEach((a, i) => all.slice(i + 1).forEach((b) => expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(a.r + b.r)))
    }
  })

  it('reads several fingers at once, and a thumb sliding between buttons', () => {
    const starts = new Map()
    expect(padState([on('ok'), on('r1', 3)], starts, W, H).buttons.sort()).toEqual(['ok', 'r1'])
    starts.set(2, on('ok'))
    expect(padState([on('back')], starts, W, H).buttons).toEqual(['back'])
    expect(padState([{ id: 4, x: W / 2, y: H * 0.7 }], starts, W, H).buttons).toEqual([])
  })

  it('centers the stick where the thumb landed, and keeps it while the thumb wanders off', () => {
    const starts = new Map([[1, { x: 200, y: 250 }]])
    const at = (x, y) => padState([{ id: 1, x, y }], starts, W, H)
    expect(at(200, 250)).toEqual({ buttons: [], x: 0, y: 0 })
    expect(at(600, 250)).toEqual({ buttons: [], x: 1, y: 0 }) // over the buttons: still the stick
    const d = at(400, 50)
    expect(Math.hypot(d.x, d.y)).toBeCloseTo(1, 1)
    expect(d.y).toBeLessThan(0)
  })

  it('turns the upright phone’s touches', () => {
    expect(turned(410, 0, 410)).toEqual({ x: 0, y: 0 }) // the upright top right is the turned top left
    expect(turned(0, 750, 410)).toEqual({ x: 750, y: 410 })
  })

  it('knows when nothing changed', () => {
    expect(samePad({ buttons: ['ok', 'x'], x: 0, y: 0 }, { buttons: ['x', 'ok'], x: 0, y: 0 })).toBe(true)
    expect(samePad({ buttons: ['ok'], x: 0, y: 0 }, { buttons: [], x: 0, y: 0 })).toBe(false)
  })
})
