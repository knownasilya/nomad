// The rules of Magpies, with no drawing: birds, shiny things, nests, trees and the cat. step() moves
// everything by a moment; app.js draws it and passes in what each player holds.
export const W = 1600, H = 900
export const ROUND = 90
export const NESTS = [[150, 150], [W - 150, H - 150], [W - 150, 150], [150, H - 150]]
export const TREES = [[W / 2, H / 2, 74], [520, 250, 46], [W - 520, H - 250, 46], [560, 690, 38], [W - 560, 210, 38]]
export const KINDS = { button: { worth: 1, weight: 1 }, spoon: { worth: 2, weight: 1.6 }, ring: { worth: 3, weight: 1 }, crown: { worth: 6, weight: 2.6 } }
const BIRD = 30, NEST = 92, SPEED = 400, CARRY = 6

const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y)
export const worthOf = (things) => things.reduce((n, k) => n + KINDS[k].worth, 0)
const weightOf = (things) => things.reduce((n, k) => n + KINDS[k].weight, 0)

// `seats`: one per bird, 'player' or 'computer'.
export function newGame (seats, random = Math.random) {
  const g = { time: ROUND, random, things: [], events: [], cat: null, nextCat: 18 + random() * 6, nextThing: 0, crown: 0, over: false }
  g.birds = seats.map((seat, i) => {
    const [x, y] = NESTS[i]
    return { i, seat, x, y, vx: 0, vy: 0, dir: Math.atan2(H / 2 - y, W / 2 - x), load: [], nest: [], swoop: 0, rest: 0, dazed: 0, safe: 1, took: false, think: random() * 0.3, aim: null }
  })
  for (let i = 0; i < 12; i++) drop(g)
  return g
}

function free (g, x, y, room) {
  return TREES.every(([a, b, r]) => Math.hypot(x - a, y - b) > r + room) && NESTS.every(([a, b]) => Math.hypot(x - a, y - b) > NEST + 90)
}
function drop (g, kind) {
  const r = g.random
  kind ||= r() < 0.55 ? 'button' : r() < 0.6 ? 'spoon' : 'ring'
  for (let n = 0; n < 40; n++) {
    const x = 60 + r() * (W - 120), y = 60 + r() * (H - 120)
    if (!free(g, x, y, 40)) continue
    g.things.push({ kind, x, y, vx: 0, vy: 0, age: 0, wait: 0 })
    return
  }
}

// Everything a bird carries flies out of its beak.
function spill (g, b) {
  for (const kind of b.load) {
    const a = g.random() * 6.283, v = 190 + g.random() * 200
    g.things.push({ kind, x: b.x, y: b.y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, age: 1, wait: 0.45 })
  }
  if (b.load.length) g.events.push({ type: 'spill', x: b.x, y: b.y, bird: b.i, n: b.load.length })
  b.load = []
  b.dazed = 0.55
  b.safe = 1.5
  b.swoop = 0
}

// `held[i]`: { x, y, swoop } for a bird a person flies.
export function step (g, dt, held) {
  if (g.over) return
  g.time = Math.max(0, g.time - dt)
  if (!g.time) { g.over = true; g.events.push({ type: 'end' }); return }

  g.nextThing -= dt
  if (g.nextThing <= 0) {
    g.nextThing = 1.1 + g.random() * 0.8
    if (g.things.length < 16) drop(g)
  }
  // One crown each half minute: worth fighting over, slow to carry.
  if (g.time < ROUND - 25 - g.crown * 30) { g.crown++; drop(g, 'crown'); g.events.push({ type: 'crown' }) }
  cat(g, dt)

  for (const t of g.things) {
    t.age += dt
    t.wait = Math.max(0, t.wait - dt)
    t.x = clamp(t.x + t.vx * dt, 30, W - 30)
    t.y = clamp(t.y + t.vy * dt, 30, H - 30)
    t.vx *= Math.exp(-4 * dt); t.vy *= Math.exp(-4 * dt)
    for (const [x, y, r] of TREES) push(t, x, y, r + 12)
  }

  for (const b of g.birds) {
    const c = b.seat === 'player' ? held[b.i] || {} : pilot(g, b, dt)
    b.rest = Math.max(0, b.rest - dt)
    b.swoop = Math.max(0, b.swoop - dt)
    b.dazed = Math.max(0, b.dazed - dt)
    b.safe = Math.max(0, b.safe - dt)
    let x = c.x || 0, y = c.y || 0
    const n = Math.hypot(x, y)
    if (n > 1) { x /= n; y /= n }
    if (b.dazed) x = y = 0
    if (c.swoop && !b.rest && !b.dazed) {
      b.swoop = 0.24; b.rest = 0.95; b.took = false
      const a = n > 0.2 ? Math.atan2(y, x) : b.dir
      const v = 980 / (1 + weightOf(b.load) * 0.05)
      b.vx = Math.cos(a) * v; b.vy = Math.sin(a) * v
      g.events.push({ type: 'swoop', x: b.x, y: b.y, bird: b.i })
    }
    if (!b.swoop) {
      const top = SPEED / (1 + weightOf(b.load) * 0.085)
      const k = 1 - Math.exp(-(n > 0.1 ? 7 : 4) * dt)
      b.vx += (x * top - b.vx) * k; b.vy += (y * top - b.vy) * k
    }
    b.x = clamp(b.x + b.vx * dt, BIRD, W - BIRD)
    b.y = clamp(b.y + b.vy * dt, BIRD, H - BIRD)
    for (const [tx, ty, r] of TREES) push(b, tx, ty, r + BIRD - 6)
    if (Math.hypot(b.vx, b.vy) > 30) b.dir = turn(b.dir, Math.atan2(b.vy, b.vx), 14 * dt)
  }

  for (const b of g.birds) {
    // Pick things up.
    if (!b.dazed && b.load.length < CARRY) {
      const i = g.things.findIndex(t => !t.wait && dist(t, b) < BIRD + 20)
      if (i >= 0) { b.load.push(g.things[i].kind); g.events.push({ type: 'pick', x: b.x, y: b.y, bird: b.i, kind: g.things[i].kind }); g.things.splice(i, 1) }
    }
    // Bring them home.
    const [nx, ny] = NESTS[b.i]
    if (b.load.length && Math.hypot(b.x - nx, b.y - ny) < NEST) {
      g.events.push({ type: 'home', x: nx, y: ny, bird: b.i, worth: worthOf(b.load) })
      b.nest.push(...b.load)
      b.load = []
    }
    if (!b.swoop) continue
    for (const o of g.birds) {
      if (o === b) continue
      // A swoop into another bird shakes out all it carries.
      if (!o.safe && dist(o, b) < BIRD * 2) {
        o.vx = b.vx * 0.6; o.vy = b.vy * 0.6
        spill(g, o)
        g.events.push({ type: 'hit', x: o.x, y: o.y, bird: o.i, by: b.i })
        b.swoop = 0
      }
      // A swoop over another nest takes one thing out of it.
      const [ox, oy] = NESTS[o.i]
      if (!b.took && o.nest.length && b.load.length < CARRY && Math.hypot(b.x - ox, b.y - oy) < NEST * 0.8) {
        b.took = true
        b.load.push(o.nest.splice(Math.floor(g.random() * o.nest.length), 1)[0])
        g.events.push({ type: 'steal', x: ox, y: oy, bird: b.i, from: o.i })
      }
    }
  }
}

function push (o, x, y, r) {
  const dx = o.x - x, dy = o.y - y, d = Math.hypot(dx, dy) || 1
  if (d < r) { o.x = x + dx / d * r; o.y = y + dy / d * r }
}
function turn (a, b, most) {
  const d = ((b - a + Math.PI * 3) % (Math.PI * 2)) - Math.PI
  return a + clamp(d, -most, most)
}

// The cat walks across now and then. Birds near it drop what they have.
function cat (g, dt) {
  if (!g.cat) {
    g.nextCat -= dt
    if (g.nextCat > 0) return
    const left = g.random() < 0.5
    g.cat = { x: left ? -90 : W + 90, y: 240 + g.random() * (H - 480), v: left ? 150 : -150, t: 0, warn: 1.4 }
    g.events.push({ type: 'cat' })
  }
  const c = g.cat
  c.t += dt
  if (c.warn > 0) { c.warn -= dt; return }
  c.x += c.v * dt
  c.y += Math.sin(c.t * 1.3) * 50 * dt
  for (const [x, y, r] of TREES) push(c, x, y, r + 34)
  for (const b of g.birds) {
    if (!b.safe && dist(b, c) < 72) {
      const a = Math.atan2(b.y - c.y, b.x - c.x)
      b.vx = Math.cos(a) * 520; b.vy = Math.sin(a) * 520
      spill(g, b)
      g.events.push({ type: 'scare', x: b.x, y: b.y, bird: b.i })
    }
  }
  if (c.x < -120 || c.x > W + 120) { g.cat = null; g.nextCat = 14 + g.random() * 10 }
}

// How a computer bird flies: pick a goal a few times a second, then steer for it.
function pilot (g, b, dt) {
  b.think -= dt
  const [nx, ny] = NESTS[b.i]
  if (b.think <= 0 || !b.aim) {
    b.think = 0.22 + g.random() * 0.2
    const value = worthOf(b.load)
    const home = Math.hypot(b.x - nx, b.y - ny)
    let best = null, score = value ? value * 90 / (home + 220) + (g.time < home / 250 + 3 ? 99 : 0) + (b.load.length >= 4 ? 2 : 0) : 0
    if (value) best = { x: nx, y: ny }
    if (b.load.length < CARRY) {
      for (const t of g.things) {
        const d = dist(t, b)
        const rival = Math.min(...g.birds.filter(o => o !== b).map(o => dist(o, t)))
        const s = KINDS[t.kind].worth * 150 / (d + 130) * (rival < d * 0.6 ? 0.45 : 1)
        if (s > score) { score = s; best = { x: t.x, y: t.y } }
      }
      for (const o of g.birds) {
        if (o === b || o.safe || b.rest > 0.1 || worthOf(o.load) < 2) continue
        const s = worthOf(o.load) * 48 / (dist(o, b) + 160)
        if (s > score) { score = s; best = { x: o.x + o.vx * 0.2, y: o.y + o.vy * 0.2, hit: true } }
      }
    }
    b.aim = best || { x: W / 2 + (g.random() - 0.5) * 900, y: H / 2 + (g.random() - 0.5) * 500 }
  }
  let dx = b.aim.x - b.x, dy = b.aim.y - b.y
  const d = Math.hypot(dx, dy) || 1
  dx /= d; dy /= d
  for (const [x, y, r] of TREES) {
    const ax = x - b.x, ay = y - b.y, along = ax * dx + ay * dy
    const off = ax * dy - ay * dx
    if (along > 0 && along < Math.min(d, 200) && Math.abs(off) < r + 34) { const s = off > 0 ? 1 : -1; dx += -dy * s * 0.9; dy += dx * s * 0.9 }
  }
  if (g.cat && dist(g.cat, b) < 190) { dx = (b.x - g.cat.x) / 100; dy = (b.y - g.cat.y) / 100 }
  return { x: dx * 0.88, y: dy * 0.88, swoop: !!b.aim.hit && d < 190 && g.random() < 0.06 }
}

export function standings (g) {
  return g.birds.map(b => ({ i: b.i, worth: worthOf(b.nest), things: b.nest.length })).sort((a, b) => b.worth - a.worth || b.things - a.things)
}
