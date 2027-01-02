// A game between two devices. Every move is a message in the drive, so both devices (and anyone
// watching) see the same game, and it waits if one of them goes away. Whose turn it is and who sits
// where are decided here; which moves a piece may make is the board's job (/rules.js).
const DAY = 24 * 60 * 60 * 1000
const fresh = (n) => ({ n, seats: { w: null, b: null }, moves: [], result: null, at: 0 })
const sideOf = (state, key) => key && state.seats.w === key ? 'w' : key && state.seats.b === key ? 'b' : null

export default {
  initial: () => fresh(1),

  actions: {
    sit (state, { side }, ctx) {
      if (!ctx.caller) throw new Error('Only people who can edit this drive can play')
      if (side !== 'w' && side !== 'b') throw new Error('Pick White or Black')
      if (state.seats[side] && state.seats[side] !== ctx.caller) throw new Error('That side is taken')
      const other = side === 'w' ? 'b' : 'w'
      if (state.seats[other] === ctx.caller) {
        if (state.moves.length) throw new Error('The game has started')
        state.seats[other] = null
      }
      state.seats[side] = ctx.caller
      state.at = ctx.at
    },

    move (state, { n, count, text, result }, ctx) {
      const side = sideOf(state, ctx.caller)
      if (!side) throw new Error('You are not playing this game')
      if (state.result) throw new Error('This game is over')
      if (n !== state.n || count !== state.moves.length) throw new Error('The board has changed')
      if (side !== (state.moves.length % 2 ? 'b' : 'w')) throw new Error("It's not your turn")
      if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(text)) throw new Error('That is not a move')
      state.moves.push(text)
      state.at = ctx.at
      // The board that made the move says when it ended the game.
      if (result) state.result = { winner: Math.sign(+result.winner || 0), why: String(result.why).slice(0, 80) }
    },

    resign (state, args, ctx) {
      const side = sideOf(state, ctx.caller)
      if (!side || state.result) throw new Error('There is no game to resign')
      state.result = { winner: side === 'w' ? -1 : 1, why: (side === 'w' ? 'White' : 'Black') + ' resigned' }
    },

    again (state, args, ctx) {
      if (!ctx.caller) throw new Error('Only people who can edit this drive can start a game')
      // A game someone walked away from can be cleared after a day.
      if (!state.result && state.moves.length > 1 && ctx.at - state.at < DAY) throw new Error('Finish this game first')
      const { w, b } = state.seats
      const over = !!state.result
      Object.assign(state, fresh(state.n + 1))
      // Same two players, other colors.
      if (over) state.seats = { w: b, b: w }
    }
  },

  view (state, ctx) {
    return {
      n: state.n,
      you: sideOf(state, ctx.caller),
      canPlay: !!ctx.caller,
      taken: { w: !!state.seats.w, b: !!state.seats.b },
      moves: state.moves,
      result: state.result,
      stale: !state.result && state.moves.length > 0 && ctx.at - state.at > DAY
    }
  }
}
