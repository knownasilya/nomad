// The rules of Moonbeam, with no drawing: a garden, where the light goes, and how to make a garden
// that has an answer. Gardens come from their number, so garden 12 is the same for everyone.
export const ROCK = 1, MIRROR = 2, DROP = 3, FLOWER = 4

function rng (seed) {
  let s = (seed * 2654435761) >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// Where the light goes. `turned` holds one bit for each mirror and drop: 0 leans like /, 1 like \.
// A mirror turns the light aside. A dewdrop does too, and lets the light go on as well.
export function light (g, turned) {
  const lines = []
  const lit = new Set(), hit = new Set()
  const seen = new Set()
  const rays = [[-1, g.row, 1, 0]]
  while (rays.length) {
    let [x, y, dx, dy] = rays.pop()
    const line = [[x, y]]
    for (;;) {
      x += dx; y += dy
      if (x < 0 || y < 0 || x >= g.w || y >= g.h) { line.push([x - dx * 0.5, y - dy * 0.5]); break }
      const at = y * g.w + x, key = at * 9 + (dx + 1) * 3 + dy + 1
      if (seen.has(key)) { line.push([x, y]); break }
      seen.add(key)
      const c = g.cells[at]
      if (c === ROCK) { line.push([x - dx * 0.42, y - dy * 0.42]); break }
      if (c === FLOWER) lit.add(at)
      if (c === MIRROR || c === DROP) {
        hit.add(at)
        line.push([x, y])
        const lean = (turned >> g.index[at]) & 1
        const nx = lean ? dy : -dy, ny = lean ? dx : -dx
        if (c === DROP) rays.push([x, y, dx, dy])
        rays.push([x, y, nx, ny])
        break
      }
    }
    lines.push(line)
  }
  return { lines, lit, hit, done: lit.size === g.flowers.length }
}

// The fewest turns from here to a garden in full bloom: which mirrors to turn, or null.
export function answer (g, from, most = 12) {
  const n = g.turners.length
  const before = new Int32Array(1 << n).fill(-2)
  before[from] = -1
  let edge = [from]
  for (let d = 0; d <= most && edge.length; d++) {
    const next = []
    for (const s of edge) {
      if (light(g, s).done) {
        const path = []
        for (let t = s; before[t] >= 0; t ^= 1 << before[t]) path.unshift(before[t])
        return path
      }
      for (let i = 0; i < n; i++) {
        const t = s ^ (1 << i)
        if (before[t] === -2) { before[t] = i; next.push(t) }
      }
    }
    edge = next
  }
  return null
}

export function garden (number, together = false) {
  const r = rng(number + (together ? 5011 : 11))
  const pick = (n) => Math.floor(r() * n)
  const w = Math.min(12, 7 + Math.floor(number / 5)), h = Math.min(7, 5 + Math.floor(number / 9))
  const mirrors = Math.min(9, 3 + Math.floor(number / 3)), drops = number < 4 ? 0 : Math.min(3, 1 + Math.floor((number - 4) / 8))
  const rocks = Math.min(9, 2 + Math.floor(number / 4)), want = Math.min(6, 1 + Math.floor((number + 2) / 4)), flowers = Math.min(6, 1 + Math.floor((number + 2) / 3))
  let best = null
  // Ask for less as the tries go by, so there is always a garden.
  for (let tries = 0; tries < 3000 || !best; tries++) {
    const ease = Math.floor(tries / 1000)
    const g = { number, w, h, row: pick(h), cells: new Uint8Array(w * h), turners: [], index: {}, flowers: [] }
    const put = (kind) => {
      for (let n = 0; n < 50; n++) {
        const at = pick(w * h)
        // The first square in front of the moon stays clear.
        if (g.cells[at] || at === g.row * w) continue
        g.cells[at] = kind
        if (kind !== ROCK) { g.index[at] = g.turners.length; g.turners.push(at) }
        return
      }
    }
    // One mirror straight in the moon's way, so there is something to turn.
    const first = g.row * w + 2 + pick(w - 3)
    g.cells[first] = MIRROR; g.index[first] = 0; g.turners.push(first)
    for (let i = 1; i < mirrors; i++) put(MIRROR)
    for (let i = 0; i < drops; i++) put(DROP)
    for (let i = 0; i < rocks; i++) put(ROCK)
    const size = 1 << g.turners.length
    const end = pick(size), start = pick(size)
    const after = light(g, end)
    if (after.hit.size < Math.min(g.turners.length, 2 + want / 2) - ease) continue
    // Flowers go where the light ends up and isn't yet, far from each other.
    const now = new Set(cellsOf(g, start))
    const room = [...new Set(cellsOf(g, end))].filter(at => !g.cells[at])
    const fresh = room.filter(at => !now.has(at))
    if (!fresh.length) continue
    while (g.flowers.length < flowers) {
      const from = g.flowers.length < Math.ceil(flowers * 0.7) ? fresh : room
      const open = from.filter(at => !g.cells[at] && !g.flowers.some(f => Math.abs(f % w - at % w) + Math.abs(Math.floor(f / w) - Math.floor(at / w)) < 2))
      if (!open.length) break
      const at = open[pick(open.length)]
      g.flowers.push(at)
      g.cells[at] = FLOWER
    }
    if (g.flowers.length < Math.max(1, flowers - 1 - ease) || light(g, start).done) continue
    const path = answer(g, start)
    if (!path) continue
    const score = Math.min(path.length, want) * 10 - Math.max(0, path.length - want - 2) * 5 + g.flowers.length * 3 + after.hit.size
    if (!best || score > best.score) best = { ...g, start, least: path.length, path, score }
    if (path.length >= want && g.flowers.length === flowers && tries > 40) break
  }
  // For two players: half of the mirrors each, and half of the ones that need turning.
  const mine = [...best.path, ...best.turners.map((_, i) => i).filter(i => !best.path.includes(i))]
  best.owner = Array(best.turners.length)
  mine.forEach((i, n) => { best.owner[i] = n % 2 })
  return best
}
function cellsOf (g, turned) {
  const out = []
  for (const line of light(g, turned).lines) {
    for (let i = 1; i < line.length; i++) {
      let [x, y] = line[i - 1]
      const [ex, ey] = line[i], dx = Math.sign(ex - x), dy = Math.sign(ey - y)
      for (let n = 0; n < 20; n++) {
        x += dx; y += dy
        if ((ex - x) * dx < 0 || (ey - y) * dy < 0) break
        if (Number.isInteger(x) && x >= 0 && y >= 0 && x < g.w && y < g.h) out.push(y * g.w + x)
      }
    }
  }
  return out
}
