// The rules of chess: a position, its legal moves, and when a game is over.
// The board is a 16 x 8 array ("0x88"), so a step off the edge is a number with the 0x88 bits set.
// Pieces are 1 to 6 for White (pawn, knight, bishop, rook, queen, king) and -1 to -6 for Black.

export const P = 1, N = 2, B = 3, R = 4, Q = 5, K = 6
const LETTERS = ' PNBRQK'
const KNIGHT = [-33, -31, -18, -14, 14, 18, 31, 33]
const DIAG = [-17, -15, 15, 17]
const LINE = [-16, -1, 1, 16]
const ALL = [...DIAG, ...LINE]

// A move is one number: from, to, the piece a pawn becomes, and what is special about it.
export const EP = 1, CASTLE = 2, DOUBLE = 4
const pack = (from, to, promo = 0, flag = 0) => from | (to << 7) | (promo << 14) | (flag << 17)
export const from = (m) => m & 127
export const to = (m) => (m >> 7) & 127
export const promo = (m) => (m >> 14) & 7
export const flag = (m) => m >> 17

export const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'

// Numbers that stand for "this piece on this square", mixed together to name a position.
let seed = 0x2f6e2b1
const rand = () => {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return (t ^ (t >>> 14)) | 0
}
const table = (n) => Int32Array.from({ length: n }, rand)
const Z1 = table(13 * 128), Z2 = table(13 * 128)
const SIDE1 = rand(), SIDE2 = rand()
const CAST1 = table(16), CAST2 = table(16)
const EP1 = table(128), EP2 = table(128)

// Which castling rights are lost when something moves from or to a square. White is 1 (king side)
// and 2, Black is 4 and 8. Row 0 is White's first rank.
const LOSES = new Uint8Array(128)
LOSES[0] = 2; LOSES[7] = 1; LOSES[4] = 3
LOSES[112] = 8; LOSES[119] = 4; LOSES[116] = 12

export const squareName = (s) => 'abcdefgh'[s & 7] + ((s >> 4) + 1)
export const squareAt = (name) => (name.charCodeAt(0) - 97) + (name.charCodeAt(1) - 49) * 16

export class Position {
  constructor (fen = START) {
    this.board = new Int8Array(128)
    this.past = []
    const [rows, turn, castle, ep, half, full] = fen.split(' ')
    rows.split('/').forEach((row, i) => {
      let s = (7 - i) * 16
      for (const c of row) {
        if (c >= '1' && c <= '8') { s += +c; continue }
        const t = LETTERS.indexOf(c.toUpperCase())
        this.board[s++] = c === c.toUpperCase() ? t : -t
      }
    })
    this.turn = turn === 'b' ? -1 : 1
    this.castle = [...(castle || '-')].reduce((n, c) => n | ({ K: 1, Q: 2, k: 4, q: 8 }[c] || 0), 0)
    this.ep = ep && ep !== '-' ? squareAt(ep) : -1
    this.half = +half || 0
    this.full = +full || 1
    this.kings = [0, 0]
    this.h1 = this.h2 = 0
    for (let s = 0; s < 128; s++) {
      if (s & 0x88) { s += 7; continue }
      const p = this.board[s]
      if (!p) continue
      if (p === K) this.kings[0] = s
      if (p === -K) this.kings[1] = s
      this.mix(p, s)
    }
    if (this.turn < 0) { this.h1 ^= SIDE1; this.h2 ^= SIDE2 }
    this.h1 ^= CAST1[this.castle]; this.h2 ^= CAST2[this.castle]
    if (this.ep >= 0) { this.h1 ^= EP1[this.ep]; this.h2 ^= EP2[this.ep] }
  }

  mix (p, s) {
    const i = (p + 6) * 128 + s
    this.h1 ^= Z1[i]; this.h2 ^= Z2[i]
  }

  attacked (s, by) {
    const b = this.board
    let t = s - 16 * by
    if (!((t - 1) & 0x88) && b[t - 1] === by * P) return true
    if (!((t + 1) & 0x88) && b[t + 1] === by * P) return true
    for (const d of KNIGHT) { t = s + d; if (!(t & 0x88) && b[t] === by * N) return true }
    for (let i = 0; i < 8; i++) {
      const d = ALL[i]
      t = s + d
      if (!(t & 0x88) && b[t] === by * K) return true
      while (!(t & 0x88)) {
        const p = b[t]
        if (p) {
          if (p === by * Q || p === by * (i < 4 ? B : R)) return true
          break
        }
        t += d
      }
    }
    return false
  }

  check (side = this.turn) { return this.attacked(this.kings[side > 0 ? 0 : 1], -side) }

  // Every move a piece can make, before asking whether it leaves the king in check.
  moves (capturesOnly = false) {
    const out = []
    const b = this.board
    const me = this.turn
    for (let s = 0; s < 128; s++) {
      if (s & 0x88) { s += 7; continue }
      const p = b[s] * me
      if (p <= 0) continue
      if (p === P) {
        const last = me > 0 ? 7 : 0
        const add = (t, f) => {
          if (t >> 4 === last) { for (const q of [Q, N, R, B]) out.push(pack(s, t, q, f)) } else out.push(pack(s, t, 0, f))
        }
        let t = s + 16 * me
        if (!b[t] && (!capturesOnly || t >> 4 === last)) {
          add(t, 0)
          if (!capturesOnly && s >> 4 === (me > 0 ? 1 : 6) && !b[t + 16 * me]) out.push(pack(s, t + 16 * me, 0, DOUBLE))
        }
        for (const d of [-1, 1]) {
          t = s + 16 * me + d
          if (t & 0x88) continue
          if (b[t] * me < 0) add(t, 0)
          else if (t === this.ep) out.push(pack(s, t, 0, EP))
        }
        continue
      }
      const steps = p === N ? KNIGHT : p === B ? DIAG : p === R ? LINE : ALL
      const slides = p !== N && p !== K
      for (const d of steps) {
        let t = s + d
        while (!(t & 0x88)) {
          const c = b[t] * me
          if (c > 0) break
          if (c < 0) { out.push(pack(s, t)); break }
          if (!capturesOnly) out.push(pack(s, t))
          if (!slides) break
          t += d
        }
      }
      if (p === K && !capturesOnly) {
        const rights = me > 0 ? this.castle & 3 : this.castle >> 2
        if (rights && !this.attacked(s, -me)) {
          if (rights & 1 && !b[s + 1] && !b[s + 2] && !this.attacked(s + 1, -me)) out.push(pack(s, s + 2, 0, CASTLE))
          if (rights & 2 && !b[s - 1] && !b[s - 2] && !b[s - 3] && !this.attacked(s - 1, -me)) out.push(pack(s, s - 2, 0, CASTLE))
        }
      }
    }
    return out
  }

  legal () {
    return this.moves().filter(m => {
      const ok = this.make(m)
      this.undo()
      return ok
    })
  }

  // Play a move. False means it left its own king in check; undo() takes back either kind.
  make (m) {
    const b = this.board
    const f = from(m), t = to(m), fl = flag(m), me = this.turn
    const p = b[f]
    const at = fl === EP ? t - 16 * me : t
    const taken = b[at]
    this.past.push(m, taken, this.castle, this.ep, this.half, this.h1, this.h2)
    if (taken) { b[at] = 0; this.mix(taken, at) }
    b[f] = 0; this.mix(p, f)
    const now = promo(m) ? promo(m) * me : p
    b[t] = now; this.mix(now, t)
    if (p === K * me) this.kings[me > 0 ? 0 : 1] = t
    if (fl === CASTLE) {
      const a = t > f ? t + 1 : t - 2, z = t > f ? t - 1 : t + 1
      b[z] = b[a]; b[a] = 0
      this.mix(R * me, a); this.mix(R * me, z)
    }
    this.h1 ^= CAST1[this.castle]; this.h2 ^= CAST2[this.castle]
    this.castle &= ~(LOSES[f] | LOSES[t])
    this.h1 ^= CAST1[this.castle] ^ SIDE1; this.h2 ^= CAST2[this.castle] ^ SIDE2
    if (this.ep >= 0) { this.h1 ^= EP1[this.ep]; this.h2 ^= EP2[this.ep] }
    // The square behind a pawn counts only if an enemy pawn could take there.
    this.ep = -1
    if (fl === DOUBLE && ((!((t - 1) & 0x88) && b[t - 1] === -P * me) || (!((t + 1) & 0x88) && b[t + 1] === -P * me))) {
      this.ep = (f + t) >> 1
      this.h1 ^= EP1[this.ep]; this.h2 ^= EP2[this.ep]
    }
    this.half = taken || p === P * me ? 0 : this.half + 1
    if (me < 0) this.full++
    this.turn = -me
    return !this.attacked(this.kings[me > 0 ? 0 : 1], -me)
  }

  undo () {
    const b = this.board
    this.h2 = this.past.pop(); this.h1 = this.past.pop()
    this.half = this.past.pop(); this.ep = this.past.pop(); this.castle = this.past.pop()
    const taken = this.past.pop(), m = this.past.pop()
    const me = (this.turn = -this.turn)
    if (me < 0) this.full--
    const f = from(m), t = to(m), fl = flag(m)
    const p = promo(m) ? P * me : b[t]
    b[t] = 0
    b[f] = p
    if (taken) b[fl === EP ? t - 16 * me : t] = taken
    if (p === K * me) this.kings[me > 0 ? 0 : 1] = f
    if (fl === CASTLE) {
      const a = t > f ? t + 1 : t - 2, z = t > f ? t - 1 : t + 1
      b[a] = b[z]; b[z] = 0
    }
  }

  // How many times this position has come up, this time included.
  repeats () {
    let n = 1
    for (let i = this.past.length - 7, k = 0; i >= 0 && k < this.half; i -= 7, k++) {
      if (this.past[i + 5] === this.h1 && this.past[i + 6] === this.h2) n++
    }
    return n
  }

  // Too few pieces left for anyone to win: bare kings, or one knight or bishop, or one bishop
  // each on the same color.
  tooFew () {
    const left = []
    for (let s = 0; s < 128; s++) {
      if (s & 0x88) { s += 7; continue }
      const p = Math.abs(this.board[s])
      if (!p || p === K) continue
      if (p === P || p === R || p === Q) return false
      left.push({ p, color: ((s >> 4) + s) & 1 })
    }
    return left.length < 2 || left.every(x => x.p === B && x.color === left[0].color)
  }

  // null while the game goes on, else { winner: 1 | -1 | 0, why }.
  over () {
    if (!this.legal().length) return this.check() ? { winner: -this.turn, why: 'Checkmate' } : { winner: 0, why: 'Stalemate' }
    if (this.repeats() >= 3) return { winner: 0, why: 'The same position came up three times' }
    if (this.half >= 100) return { winner: 0, why: 'Fifty moves with no capture or pawn move' }
    if (this.tooFew()) return { winner: 0, why: 'Too few pieces left to win' }
    return null
  }

  // The move as it's written down: Nf3, exd5, O-O, e8=Q+.
  write (m) {
    const f = from(m), t = to(m)
    const p = Math.abs(this.board[f])
    const takes = this.board[t] || flag(m) === EP
    let out
    if (flag(m) === CASTLE) out = t > f ? 'O-O' : 'O-O-O'
    else if (p === P) {
      out = (takes ? 'abcdefgh'[f & 7] + 'x' : '') + squareName(t) + (promo(m) ? '=' + LETTERS[promo(m)] : '')
    } else {
      const twins = this.legal().filter(x => to(x) === t && from(x) !== f && this.board[from(x)] === this.board[f]).map(from)
      let which = ''
      if (twins.length) {
        if (!twins.some(s => (s & 7) === (f & 7))) which = squareName(f)[0]
        else if (!twins.some(s => s >> 4 === f >> 4)) which = squareName(f)[1]
        else which = squareName(f)
      }
      out = LETTERS[p] + which + (takes ? 'x' : '') + squareName(t)
    }
    this.make(m)
    if (this.check()) out += this.legal().length ? '+' : '#'
    this.undo()
    return out
  }
}

// A move as text, e2e4 or e7e8q, for saving a game and sending it.
export const moveText = (m) => squareName(from(m)) + squareName(to(m)) + (promo(m) ? LETTERS[promo(m)].toLowerCase() : '')
export const moveFrom = (pos, text) => pos.legal().find(m => moveText(m) === text) ?? null
