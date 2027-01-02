// nomad.input (shared/page-input.mjs, ADR-0062): controllers, a TV remote and the keyboard as one set of buttons.
import { describe, it, expect, vi } from 'vitest'
import fs from 'fs'
import vm from 'vm'
import { createInput } from '../../shared/page-input.mjs'
import { gamepadShape } from '../../shared/remote-pad.mjs'
import { inputShim, OUT } from '../../scripts/build-page-input.mjs'
import { INPUT_SHIM } from '../../mobile/lib/inputShim.ts'

// A window with a clock, frames run by hand, and controllers that are whatever `pads` holds.
function page () {
  const on = {}
  const add = (t, fn) => { (on[t] ||= []).push(fn) }
  let frames = []
  const pads = []
  const doc = { activeElement: null, hidden: false, addEventListener: add }
  const win = {
    t: 0,
    document: doc,
    console,
    addEventListener: add,
    performance: { now: () => win.t },
    requestAnimationFrame: (fn) => frames.push(fn),
    cancelAnimationFrame: () => { frames = [] },
    navigator: { getGamepads: () => pads }
  }
  const fire = (t, e = {}) => { const ev = { type: t, preventDefault () { this.defaultPrevented = true }, ...e }; for (const fn of on[t] || []) fn(ev); return ev }
  const frame = (ms = 16) => { win.t += ms; const f = frames; frames = []; f.forEach((fn) => fn()); return f.length }
  return { win, doc, pads, fire, frame }
}
const pad = (index = 0) => ({ id: 'Pad', index, connected: true, axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })) })
const log = (input) => {
  const out = []
  input.on('press', (e) => out.push(`${e.player}+${e.button}${e.repeat ? '*' : ''}`))
  input.on('release', (e) => out.push(`${e.player}-${e.button}`))
  return out
}

describe('controllers', () => {
  it('tells of one, its presses, and its going', () => {
    const { win, pads, fire, frame } = page()
    const input = createInput(win)
    const seen = log(input)
    input.on('connect', (e) => seen.push('hi ' + e.name))
    input.on('disconnect', (e) => seen.push('bye ' + e.player))
    expect(frame()).toBe(0) // nothing to watch yet: no frames
    const g = pads[0] = pad()
    fire('gamepadconnected')
    g.buttons[0].pressed = true
    frame(); frame()
    g.buttons[0].pressed = false
    frame()
    g.buttons[9].value = 1
    frame()
    pads[0] = null
    frame()
    expect(seen).toEqual(['hi Pad', '0+ok', '0-ok', '0+menu', '0-menu', 'bye 0'])
    expect(frame()).toBe(0)
  })

  it('repeats a held direction, not a held button, and reads the stick as one without flicker', () => {
    const { win, pads, fire, frame } = page()
    const input = createInput(win)
    const seen = log(input)
    const g = pads[1] = pad(1)
    fire('gamepadconnected')
    g.axes[0] = 0.6
    g.buttons[2].pressed = true
    frame()
    g.axes[0] = 0.5 // still past where it lets go
    frame(399)
    expect(seen).toEqual(['1+x', '1+right'])
    frame(1); frame(50); frame(60)
    expect(seen.slice(2)).toEqual(['1+right*', '1+right*'])
    g.axes[0] = 0.1
    frame()
    expect(seen.at(-1)).toBe('1-right')
  })

  it('lets everything go when the page is left, and waits for a held button to be let go', () => {
    const { win, pads, fire, frame } = page()
    const seen = log(createInput(win))
    const g = pads[0] = pad()
    fire('gamepadconnected')
    g.buttons[0].pressed = true
    frame()
    fire('keydown', { key: 'ArrowUp', code: 'ArrowUp' })
    fire('blur')
    frame(); frame(1000)
    expect(seen).toEqual(['0+ok', '0+up', '0-up', '0-ok'])
    g.buttons[0].pressed = false
    frame()
    g.buttons[0].pressed = true
    frame()
    expect(seen.at(-1)).toBe('0+ok')
  })

  it('stops watching once nobody listens, and survives a page not allowed controllers', () => {
    const { win, pads, fire, frame } = page()
    const input = createInput(win)
    pads[0] = pad()
    const stop = input.on('press', () => {})
    frame()
    stop(); frame()
    expect(frame()).toBe(0)
    win.navigator.getGamepads = () => { throw new Error('policy') }
    expect(input.players()).toEqual([])
    expect(input.read().connected).toBe(false)
    expect(() => input.on('nope', () => {})).toThrow(/press/)
    expect(() => input.on('press')).toThrow(/function/)
    fire('gamepadconnected')
  })

  it('reads what is held, with a dead zone, and shakes one that can', async () => {
    const { win, pads } = page()
    const input = createInput(win)
    const g = pads[0] = pad()
    g.axes = [0.05, -0.8, 0, 0.3]
    g.buttons[7].value = 0.9
    expect(input.read()).toMatchObject({ connected: true, stick: { x: 0, y: -0.8 }, stick2: { x: 0, y: 0.3 }, up: true, r2: true, ok: false, play: false })
    expect(await input.rumble()).toBe(false)
    g.vibrationActuator = { playEffect: vi.fn(async () => 'complete') }
    expect(await input.rumble(0, { ms: 99999, strong: 3 })).toBe(true)
    expect(g.vibrationActuator.playEffect).toHaveBeenCalledWith('dual-rumble', { duration: 5000, strongMagnitude: 1, weakMagnitude: 0.6 })
  })
})

describe('a phone as a controller (ADR-0064)', () => {
  const phone = (id, state = {}) => gamepadShape({ id, name: 'Pixel', ...state })

  it('takes the first free place, and says each press as it comes, between frames too', () => {
    const { win, pads } = page()
    const extra = { pads: [] }
    const input = createInput(win, undefined, extra)
    expect(extra.used).toBeUndefined()
    const seen = log(input)
    input.on('connect', (e) => seen.push(`hi ${e.name} ${e.player}`))
    expect(extra.used).toBe(true)
    pads[0] = pad()
    const say = (...list) => { extra.pads = list; extra.wake() }
    say(phone('a', { buttons: ['ok'] }))
    say(phone('a'))
    say(phone('a', { buttons: ['play'] }), phone('b', { x: 1 }))
    expect(seen).toEqual(['hi Pad 0', 'hi Pixel 1', '1+ok', '1-ok', '1+play', 'hi Pixel 2', '2+right'])
    expect(input.players()).toEqual([{ player: 0, name: 'Pad' }, { player: 1, name: 'Pixel' }, { player: 2, name: 'Pixel' }])
    expect(input.read(1).play).toBe(true)
    expect(input.read(2).stick).toEqual({ x: 1, y: 0 })
    say(phone('b', { x: 1 }))
    expect(seen.slice(7)).toEqual(['1-play']) // b keeps its place
    expect(input.players().map((p) => p.player)).toEqual([0, 2])
  })

  it('gives its place up to a controller that has it', () => {
    const { win, pads } = page()
    const extra = { pads: [phone('a')] }
    const input = createInput(win, undefined, extra)
    expect(input.players()).toEqual([{ player: 0, name: 'Pixel' }])
    pads[0] = pad()
    expect(input.players()).toEqual([{ player: 0, name: 'Pad' }, { player: 1, name: 'Pixel' }])
  })

  it('a real controller’s button 17 is never Play', () => {
    const { win, pads } = page()
    const input = createInput(win)
    pads[0] = pad()
    pads[0].buttons[17] = { pressed: true, value: 1 }
    expect(input.read(0).play).toBe(false)
  })
})

describe('keys and a TV remote', () => {
  it('are player 0', () => {
    const { win, fire } = page()
    const input = createInput(win)
    const seen = log(input)
    fire('keydown', { key: 'ArrowRight', code: 'ArrowRight' })
    expect(input.read()).toMatchObject({ connected: false, right: true, stick: { x: 1, y: 0 } })
    fire('keydown', { key: 'ArrowRight', code: 'ArrowRight', repeat: true })
    fire('keyup', { key: 'ArrowRight', code: 'ArrowRight' })
    fire('keydown', { key: 'Enter', code: '' }) // a remote's OK has no code
    fire('keyup', { key: 'Enter', code: '' })
    fire('keydown', { key: 'w', code: 'KeyW' })
    expect(seen).toEqual(['0+right', '0+right*', '0-right', '0+ok', '0-ok', '0+up'])
  })

  it('leave typing and shortcuts alone', () => {
    const { win, doc, fire } = page()
    const seen = log(createInput(win))
    doc.activeElement = { tagName: 'INPUT', type: 'text' }
    for (const key of ['ArrowLeft', 'Enter', ' ']) fire('keydown', { key, code: key })
    fire('keydown', { key: 'a', code: 'KeyA' })
    doc.activeElement = null
    fire('keydown', { key: 'd', code: 'KeyD', ctrlKey: true })
    fire('keydown', { key: 'Enter', code: 'Enter', defaultPrevented: true })
    expect(seen).toEqual([])
  })

  it('does nothing until the page asks, and says so once', () => {
    const { win, fire } = page()
    const add = vi.spyOn(win, 'addEventListener')
    const used = vi.fn()
    const input = createInput(win, used)
    fire('keydown', { key: 'Enter' })
    expect(add).not.toHaveBeenCalled()
    input.read(); input.players(); input.on('press', () => {})
    expect(used).toHaveBeenCalledTimes(1)
  })
})

it('the phone’s copy is this one (npm run build:page-input)', async () => {
  expect(fs.readFileSync(OUT, 'utf8')).toBe(await inputShim())
  // And it runs: a page gets nomad.input, and the app hears once that it is in use.
  const { win, fire } = page()
  const sent = []
  win.ReactNativeWebView = { postMessage: (s) => sent.push(JSON.parse(s)) }
  win.window = win
  vm.runInNewContext(INPUT_SHIM, win)
  const seen = log(win.__nomadInput)
  fire('keydown', { key: 'ArrowUp', code: 'ArrowUp' })
  expect(seen).toEqual(['0+up'])
  expect(sent).toEqual([{ type: 'input-used' }])
})
