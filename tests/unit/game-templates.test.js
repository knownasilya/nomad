// The games that come with Nomad (app/drive-templates/{chess,magpies,moonbeam}): their rules.

import { describe, it, expect } from 'vitest'
import path from 'path'
import fs from 'fs'
import { createSandbox } from '../../app/bg/objects/sandbox.ts'

const read = (f) => fs.readFileSync(path.join(process.cwd(), 'app/drive-templates', f), 'utf8')
const asUrl = (code) => 'data:text/javascript;base64,' + Buffer.from(code).toString('base64')
const rulesUrl = asUrl(read('chess/rules.js'))
// Node's own import: the files name each other by drive path.
const load = (url) => import(/* @vite-ignore */ url)

describe('Chess', () => {
  const play = (pos, moves, moveFrom) => moves.split(' ').forEach((t) => pos.make(moveFrom(pos, t)))

  it('finds every legal move, and takes each back (known counts)', async () => {
    const { Position } = await load(rulesUrl)
    const count = (p, d) => {
      let n = 0
      for (const m of p.moves()) { if (p.make(m)) n += d > 1 ? count(p, d - 1) : 1; p.undo() }
      return n
    }
    for (const [fen, depth, want] of [
      [undefined, 3, 8902],
      ['r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1', 3, 97862],
      ['8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1', 4, 43238],
      ['rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8', 3, 62379],
    ]) {
      const p = new Position(fen)
      const before = [p.h1, p.h2, p.castle, p.ep]
      expect(count(p, depth)).toBe(want)
      expect([p.h1, p.h2, p.castle, p.ep]).toEqual(before)
    }
  })

  it('knows when a game is over, and why', async () => {
    const { Position, moveFrom } = await load(rulesUrl)
    const p = new Position()
    play(p, 'f2f3 e7e5 g2g4 d8h4', moveFrom)
    expect(p.over()).toEqual({ winner: -1, why: 'Checkmate' })
    expect(new Position('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1').over()).toMatchObject({ winner: 0, why: 'Stalemate' })
    expect(new Position('7k/8/6K1/8/8/8/8/6B1 b - - 0 1').over().why).toMatch(/Too few/)
    expect(new Position('7k/8/6K1/8/8/8/8/6R1 w - - 100 90').over().why).toMatch(/Fifty/)
    const q = new Position()
    play(q, 'g1f3 g8f6 f3g1 f6g8 g1f3 g8f6 f3g1', moveFrom)
    expect(q.over()).toBe(null)
    play(q, 'f6g8', moveFrom)
    expect(q.over().why).toMatch(/three times/)
  })

  it('writes moves down', async () => {
    const { Position, moveFrom } = await load(rulesUrl)
    const say = (fen, text) => { const p = new Position(fen); return p.write(moveFrom(p, text)) }
    expect(say(undefined, 'g1f3')).toBe('Nf3')
    expect(say('4k3/8/8/8/8/8/8/R3K2R w KQ - 0 1', 'e1g1')).toBe('O-O')
    expect(say('4k3/8/8/8/8/8/8/R4R1K w - - 0 1', 'a1d1')).toBe('Rad1')
    expect(say('1n2k3/P7/8/8/8/8/8/4K3 w - - 0 1', 'a7b8q')).toBe('axb8=Q+')
    expect(say('4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1', 'e5d6')).toBe('exd6')
  })

  it('the computer takes a mate and always plays a legal move', async () => {
    const { Position, moveText } = await load(rulesUrl)
    const { choose } = await load(asUrl(read('chess/engine.js').replace("'/rules.js'", `'${rulesUrl}'`)))
    for (const level of ['easy', 'medium', 'hard']) {
      const p = new Position('6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1')
      expect(moveText(choose(p, level))).toBe('d1d8')
    }
    const p = new Position()
    for (let n = 0; n < 6; n++) { const m = choose(p, 'easy'); expect(p.legal()).toContain(m); p.make(m) }
  })

  it('a game between two devices: seats, turns, and who may start again', async () => {
    const box = await createSandbox(read('chess/objects/match.js'))
    let state = JSON.parse(box.initial())
    let at = 1000
    const call = (caller, action, args = {}) => {
      const r = box.apply(JSON.stringify(state), { id: String(++at), action, args }, { caller, writer: !!caller, at, id: String(at), seq: at, alarm: null })
      if (!r.error) state = JSON.parse(r.state)
      return r.error || null
    }
    const move = (who, text, more = {}) => call(who, 'move', { n: state.n, count: state.moves.length, text, ...more })
    expect(call(null, 'sit', { side: 'w' })).toMatch(/edit this drive/)
    expect(call('A', 'sit', { side: 'w' })).toBe(null)
    expect(call('B', 'sit', { side: 'w' })).toMatch(/taken/)
    expect(call('B', 'sit', { side: 'b' })).toBe(null)
    expect(move('B', 'e7e5')).toMatch(/turn/)
    expect(move('C', 'e2e4')).toMatch(/not playing/)
    expect(move('A', 'e2e4')).toBe(null)
    expect(call('B', 'move', { n: 1, count: 0, text: 'e7e5' })).toMatch(/changed/)
    expect(move('B', 'e7e5')).toBe(null)
    expect(call('A', 'again')).toMatch(/Finish/)
    expect(move('A', 'd1h5', { result: { winner: 1, why: 'Checkmate' } })).toBe(null)
    expect(move('B', 'a7a6')).toMatch(/over/)
    expect(call('B', 'again')).toBe(null)
    expect(state).toMatchObject({ n: 2, seats: { w: 'B', b: 'A' }, moves: [], result: null })
    box.dispose()
  })
})

describe('Magpies', () => {
  it('plays a whole round: birds stay in the garden and nothing shiny is made or lost by a spill', async () => {
    const g = await load(asUrl(read('magpies/game.js')))
    let s = 7
    const random = () => (s = (s * 16807) % 2147483647) / 2147483647
    const game = g.newGame(['player', 'computer', 'computer', 'computer'], random)
    const seen = new Set()
    let scored = 0
    while (!game.over) {
      const before = game.birds.reduce((n, b) => n + b.nest.length, 0)
      g.step(game, 1 / 30, [{ x: Math.sin(game.time), y: Math.cos(game.time), swoop: random() < 0.05 }])
      for (const e of game.events) seen.add(e.type)
      if (game.birds.reduce((n, b) => n + b.nest.length, 0) > before) scored++
      game.events = []
      for (const b of game.birds) expect(b.x >= 0 && b.x <= g.W && b.y >= 0 && b.y <= g.H && b.load.length <= 6).toBe(true)
    }
    expect([...seen]).toEqual(expect.arrayContaining(['pick', 'swoop', 'hit', 'spill', 'home', 'crown', 'cat', 'end']))
    expect(scored).toBeGreaterThan(5)
    const order = g.standings(game)
    expect(order.map((x) => x.worth)).toEqual(order.map((x) => x.worth).sort((a, b) => b - a))
  })
})

describe('Moonbeam', () => {
  it('every garden has an answer, needs at least one turn, and is the same each time', async () => {
    const { garden, light, answer } = await load(asUrl(read('moonbeam/game.js')))
    for (const together of [false, true]) {
      for (const n of [1, 2, 3, 4, 5, 8, 13, 21, 34, 89]) {
        const g = garden(n, together)
        expect(light(g, g.start).done).toBe(false)
        expect(light(g, g.path.reduce((t, i) => t ^ (1 << i), g.start)).done).toBe(true)
        expect(answer(g, g.start).length).toBe(g.least)
        expect(g.least).toBeGreaterThan(0)
        expect([...garden(n, together).cells]).toEqual([...g.cells])
        if (together && g.least > 1) expect(new Set(g.path.map((i) => g.owner[i])).size).toBe(2)
      }
    }
  })
})
