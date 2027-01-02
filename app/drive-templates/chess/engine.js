// The computer player. It looks a few moves ahead, weighs each position by its pieces and where they
// stand, and runs as a worker so the board never stops while it thinks.
import { Position, P, N, B, R, Q, K, from, to, promo, moveText } from '/rules.js'

const VALUE = [0, 100, 320, 330, 500, 950, 0]
const MATE = 30000

// How good a square is for a piece, from White's side, rank 8 first. Hundredths of a pawn.
const rows = (s) => s.trim().split(/\s+/).map(Number)
const SQUARES = {
  [P]: rows(`0 0 0 0 0 0 0 0  60 60 60 60 60 60 60 60  18 20 28 36 36 28 20 18  8 10 16 28 28 16 10 8
             2 4 10 24 24 6 4 2  4 2 2 8 8 -4 2 4  4 8 8 -18 -18 10 10 4  0 0 0 0 0 0 0 0`),
  [N]: rows(`-50 -35 -25 -25 -25 -25 -35 -50  -35 -15 0 4 4 0 -15 -35  -25 4 14 18 18 14 4 -25  -25 6 18 24 24 18 6 -25
             -25 4 18 22 22 18 4 -25  -28 6 14 16 16 14 6 -28  -35 -18 2 6 6 2 -18 -35  -50 -32 -25 -25 -25 -25 -32 -50`),
  [B]: rows(`-18 -10 -10 -10 -10 -10 -10 -18  -10 2 0 0 0 0 2 -10  -8 2 8 10 10 8 2 -8  -8 8 8 14 14 8 8 -8
             -8 4 14 14 14 14 4 -8  -8 10 10 10 10 10 10 -8  -8 12 2 4 4 2 12 -8  -18 -10 -12 -10 -10 -12 -10 -18`),
  [R]: rows(`4 4 6 8 8 6 4 4  10 14 14 14 14 14 14 10  -4 0 0 2 2 0 0 -4  -4 0 0 2 2 0 0 -4
             -4 0 0 2 2 0 0 -4  -4 0 0 2 2 0 0 -4  -6 0 0 4 4 0 0 -6  -2 0 6 12 12 8 0 -2`),
  [Q]: rows(`-16 -8 -6 -2 -2 -6 -8 -16  -8 0 2 2 2 2 0 -8  -6 2 6 6 6 6 2 -6  -2 2 6 8 8 6 2 -2
             -2 2 6 8 8 6 2 -2  -6 4 6 4 4 4 2 -6  -8 0 4 2 2 0 0 -8  -16 -8 -6 2 -2 -6 -8 -16`),
  [K]: rows(`-40 -50 -50 -60 -60 -50 -50 -40  -40 -50 -50 -60 -60 -50 -50 -40  -40 -50 -50 -60 -60 -50 -50 -40
             -40 -50 -50 -60 -60 -50 -50 -40  -30 -40 -40 -50 -50 -40 -40 -30  -14 -20 -24 -28 -28 -24 -20 -14
             14 12 -6 -14 -14 -8 12 14  18 30 12 -6 0 4 34 20`)
}
const KING_LATE = rows(`-50 -36 -26 -18 -18 -26 -36 -50  -28 -14 -6 2 2 -6 -14 -28  -24 -6 18 26 26 18 -6 -24
  -24 -6 26 36 36 26 -6 -24  -24 -6 26 36 36 26 -6 -24  -24 -6 16 26 26 16 -6 -24  -28 -20 0 4 4 0 -20 -28  -50 -32 -28 -24 -24 -28 -32 -50`)
// The same tables on the 16 x 8 board, for both colors.
const spread = (t) => [1, -1].map(side => {
  const out = new Int16Array(128)
  for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) out[r * 16 + f] = t[(side > 0 ? 7 - r : r) * 8 + f]
  return out
})
const PLACE = [null, P, N, B, R, Q, K].map(p => p && spread(SQUARES[p]))
const KLATE = spread(KING_LATE)

// The position's worth for the side to move.
export function worth (pos) {
  const b = pos.board
  let score = 0, heavy = 0, wb = 0, bb = 0
  const pawns = [new Uint8Array(10), new Uint8Array(10)]
  const rooks = []
  for (let s = 0; s < 128; s++) {
    if (s & 0x88) { s += 7; continue }
    const x = b[s]
    if (!x) continue
    const side = x > 0 ? 0 : 1, p = x > 0 ? x : -x, sign = x > 0 ? 1 : -1
    if (p === P) pawns[side][(s & 7) + 1]++
    else if (p !== K) heavy += p === Q ? 4 : p === R ? 2 : 1
    if (p === B) { if (side) bb++; else wb++ }
    if (p === R) rooks.push(s, side)
    if (p !== K) score += sign * (VALUE[p] + PLACE[p][side][s])
  }
  const late = Math.max(0, 1 - heavy / 24)
  for (const side of [0, 1]) {
    const k = pos.kings[side], sign = side ? -1 : 1
    score += sign * Math.round(PLACE[K][side][k] * (1 - late) + KLATE[side][k] * late)
    for (let f = 1; f < 9; f++) {
      const n = pawns[side][f]
      if (n > 1) score -= sign * 12 * (n - 1)
      if (n && !pawns[side][f - 1] && !pawns[side][f + 1]) score -= sign * 12
    }
  }
  for (let i = 0; i < rooks.length; i += 2) {
    const f = (rooks[i] & 7) + 1, side = rooks[i + 1]
    if (!pawns[side][f]) score += (side ? -1 : 1) * (pawns[1 - side][f] ? 10 : 20)
  }
  if (wb > 1) score += 30
  if (bb > 1) score -= 30
  return score * pos.turn
}

const SIZE = 1 << 18
const tKey = new Int32Array(SIZE), tMove = new Int32Array(SIZE), tInfo = new Int32Array(SIZE)
const EXACT = 1, LOWER = 2, UPPER = 3

class Search {
  constructor (pos, ms) {
    this.pos = pos
    this.end = performance.now() + ms
    this.nodes = 0
    this.stop = false
    this.killers = []
    this.history = new Int32Array(128 * 128)
  }

  order (moves, first, ply) {
    const b = this.pos.board
    const k = this.killers[ply] || []
    const score = (m) => {
      if (m === first) return 1e9
      const taken = Math.abs(b[to(m)])
      if (taken || promo(m)) return 1e8 + VALUE[taken] * 16 + VALUE[promo(m)] * 8 - VALUE[Math.abs(b[from(m)])]
      if (m === k[0] || m === k[1]) return 1e7
      return this.history[from(m) * 128 + to(m)]
    }
    return moves.map(m => [score(m), m]).sort((a, c) => c[0] - a[0])
  }

  // Only captures, until the position is quiet enough to weigh.
  quiet (alpha, beta) {
    this.nodes++
    const still = worth(this.pos)
    if (still >= beta) return still
    if (still > alpha) alpha = still
    for (const [, m] of this.order(this.pos.moves(true), 0, 99)) {
      if (still + VALUE[Math.abs(this.pos.board[to(m)])] + VALUE[promo(m)] + 200 < alpha) continue
      const ok = this.pos.make(m)
      const v = ok ? -this.quiet(-beta, -alpha) : -Infinity
      this.pos.undo()
      if (v >= beta) return v
      if (v > alpha) alpha = v
    }
    return alpha
  }

  look (depth, alpha, beta, ply, canPass = true) {
    if ((++this.nodes & 1023) === 0 && performance.now() > this.end) this.stop = true
    if (this.stop) return 0
    const pos = this.pos
    if (ply && (pos.half >= 100 || pos.repeats() > 1 || pos.tooFew())) return 0
    const inCheck = pos.check()
    if (inCheck) depth++
    if (depth <= 0) return this.quiet(alpha, beta)
    const slot = pos.h1 & (SIZE - 1)
    let first = 0
    if (tKey[slot] === pos.h2) {
      first = tMove[slot]
      const info = tInfo[slot]
      const v = (info >> 10), kind = (info >> 8) & 3
      if (ply && (info & 255) >= depth && Math.abs(v) < MATE - 200) {
        if (kind === EXACT || (kind === LOWER && v >= beta) || (kind === UPPER && v <= alpha)) return v
      }
    }
    // If doing nothing is already too good for the other side, don't look further.
    if (canPass && ply && !inCheck && depth >= 3 && beta < MATE - 200 && worth(pos) >= beta && this.hasPieces()) {
      const ep = pos.ep
      pos.turn = -pos.turn; pos.ep = -1
      const h1 = pos.h1, h2 = pos.h2
      pos.h1 ^= 0x5bd1e995; pos.h2 ^= 0x1b873593
      const v = -this.look(depth - 3, -beta, -beta + 1, ply + 1, false)
      pos.turn = -pos.turn; pos.ep = ep; pos.h1 = h1; pos.h2 = h2
      if (this.stop) return 0
      if (v >= beta) return v
    }
    const start = alpha
    let best = -Infinity, bestMove = 0, tried = 0
    for (const [, m] of this.order(pos.moves(), first, ply)) {
      const quietMove = !pos.board[to(m)] && !promo(m)
      const ok = pos.make(m)
      if (!ok) { pos.undo(); continue }
      tried++
      let v
      if (tried === 1) v = -this.look(depth - 1, -beta, -alpha, ply + 1)
      else {
        const less = tried > 4 && depth > 2 && quietMove && !inCheck ? 1 : 0
        v = -this.look(depth - 1 - less, -alpha - 1, -alpha, ply + 1)
        if (v > alpha && (less || v < beta)) v = -this.look(depth - 1, -beta, -alpha, ply + 1)
      }
      pos.undo()
      if (this.stop) return 0
      if (!ply) this.scores.push([v, m])
      if (v > best) { best = v; bestMove = m }
      if (v > alpha) alpha = v
      if (alpha >= beta) {
        if (quietMove) {
          const k = (this.killers[ply] ||= [])
          if (k[0] !== m) { k[1] = k[0]; k[0] = m }
          this.history[from(m) * 128 + to(m)] += depth * depth
        }
        break
      }
    }
    if (!tried) return inCheck ? -MATE + ply : 0
    tKey[slot] = pos.h2; tMove[slot] = bestMove
    tInfo[slot] = (best << 10) | ((best >= beta ? LOWER : best > start ? EXACT : UPPER) << 8) | Math.min(depth, 255)
    return best
  }

  hasPieces () {
    const b = this.pos.board, me = this.pos.turn
    for (let s = 0; s < 128; s++) { if (!(s & 0x88) && b[s] * me > P && b[s] * me < K) return true }
    return false
  }

  run (most) {
    let found = null
    for (let d = 1; d <= most; d++) {
      this.scores = []
      const v = this.look(d, -MATE, MATE, 0)
      if (this.stop) break
      found = { move: tMove[this.pos.h1 & (SIZE - 1)], score: v, depth: d }
      if (Math.abs(v) > MATE - 200) break
    }
    return found
  }
}

// Each level: how long it may think, how many moves ahead, and how often it settles for a move that
// is a bit worse than the best one.
export const LEVELS = {
  easy: { ms: 300, depth: 2, slip: 130 },
  medium: { ms: 700, depth: 4, slip: 30 },
  hard: { ms: 2000, depth: 30, slip: 0 }
}

export function choose (pos, level = 'medium', random = Math.random) {
  const { ms, depth, slip } = LEVELS[level] || LEVELS.medium
  const legal = pos.legal()
  if (!legal.length) return null
  if (legal.length === 1) return legal[0]
  tKey.fill(0)
  const found = new Search(pos, ms).run(depth)
  const best = found?.move && legal.includes(found.move) ? found.move : legal[0]
  if (!slip || (found && found.score > MATE - 200)) return best
  // Weigh every move a little less deeply, then pick one within reach of the best.
  tKey.fill(0)
  const all = legal.map(m => {
    pos.make(m)
    const s = new Search(pos, ms / 4)
    const v = pos.over()?.winner === 0 ? 0 : -s.look(Math.max(1, depth - 2), -MATE, MATE, 1)
    pos.undo()
    return [s.stop ? -MATE : v, m]
  })
  const top = Math.max(...all.map(a => a[0]))
  const near = all.filter(a => a[0] >= top - slip)
  return near[Math.floor(random() * near.length)][1]
}

if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  self.onmessage = ({ data }) => {
    const pos = new Position()
    for (const text of data.moves) {
      const m = pos.legal().find(x => moveText(x) === text)
      if (m == null) break
      pos.make(m)
    }
    const m = choose(pos, data.level)
    self.postMessage({ id: data.id, move: m && moveText(m) })
  }
}
