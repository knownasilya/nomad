// The board, and the three ways to play on it: against the computer (/engine.js), two people at one
// screen, and two people on two devices (the durable object /objects/match.js). Squares and buttons
// are ordinary buttons, so a mouse, touch, the keyboard, a TV remote and a controller all work.
// The board is drawn in 3D by /board3d.js, or flat where the user picked that or 3D isn't there. In 3D
// the buttons are still on the page, see-through and laid over their squares.
import { Position, K, from, to, promo, moveText, squareName, squareAt, EP, flag } from '/rules.js'

const $ = (id) => document.getElementById(id)
const NAMES = ['', 'pawn', 'knight', 'bishop', 'rook', 'queen', 'king']
const LEVELS = [['easy', 'Easy'], ['medium', 'Medium'], ['hard', 'Hard']]
const BASE = '<path d="M11.5 39.5v-3q0-2.5 2.5-2.5h17q2.5 0 2.5 2.5v3z"/>'
const SHAPES = [
  '',
  '<path d="M19 21q-.3 7-4.5 13h16q-4.200-6-4.500-13z"/><path d="M17 20.500h11"/><circle cx="22.500" cy="14" r="5.800"/>',
  '<path d="M14 34c0-7 5.500-9.500 6.500-14.500-3 .8-5 3.800-8 4.300-2.200.2-3.400-2-2.800-4 2.200-4.300 5.300-6.800 7.300-10.300l.7-4.500 4.300 3.300c8.500.8 12 9.700 10.500 25.700z"/><path class="detail" d="M25.500 11.500c3.800 3 5 9.500 4.700 17.500"/><circle class="eye" cx="18" cy="14.200" r="1.300"/>',
  '<path d="M22.500 10.500c6 4.800 7.700 9 6.200 13.200l-2.200 3q1 4.300 3.500 7.300h-15q2.500-3 3.500-7.300l-2.200-3c-1.500-4.200.2-8.400 6.200-13.200z"/><circle cx="22.500" cy="8" r="2.600"/><path class="detail" d="M22.500 15.500v6.500M19.300 18.700h6.400"/>',
  '<path d="M12.500 8.500h5v3h2.700v-3h4.600v3h2.700v-3h5v8l-3.200 3v10.500l2 4h-17.600l2-4v-10.500l-3.200-3z"/><path class="detail" d="M16.500 19.500h12M16.500 29.500h12"/>',
  '<path d="M9 13.500l5.500 16.500-1 4h18l-1-4 5.500-16.500-6.800 8.500-.7-12-5 11-1-12.500-1 12.500-5-11-.7 12z"/><circle cx="9" cy="12" r="2.200"/><circle cx="16.300" cy="8.800" r="2.200"/><circle cx="22.500" cy="7.300" r="2.200"/><circle cx="28.700" cy="8.800" r="2.200"/><circle cx="36" cy="12" r="2.200"/><path class="detail" d="M15 30q7.500-2 15 0"/>',
  '<path d="M22.500 4.500v9M18.800 8h7.400" stroke-width="2.600"/><path d="M22.500 13c4.300 0 4.500 3.300 4.300 5.800 4.500-3.300 10-1 9.200 4.700-.6 4-4 6-4.700 10.500h-17.600c-.7-4.500-4.100-6.500-4.700-10.500-.8-5.700 4.700-8 9.200-4.700-.2-2.500 0-5.800 4.300-5.800z"/><path class="detail" d="M14.500 30q8-2.500 16 0"/>'
]
const pieceSvg = (p) => `<svg viewBox="0 0 45 45" class="${p > 0 ? 'pw' : 'pb'}" stroke-width="1.700" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">${SHAPES[Math.abs(p)]}${BASE}</svg>`

function h (tag, props = {}, ...kids) {
  const e = document.createElement(tag)
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v)
    else if (k === 'class') e.className = v
    else if (v === true) e.setAttribute(k, '')
    else if (v != null && v !== false) e.setAttribute(k, v)
  }
  e.append(...kids.filter(k => k != null && k !== false))
  return e
}
const button = (label, onclick, props = {}) => h('button', { ...props, class: 'b ' + (props.class || ''), onclick }, label)

// --- The game on the board ---

const saved = () => { try { return JSON.parse(localStorage.getItem('chess')) || {} } catch { return {} } }
const prefs = { level: 'easy', side: 1, board: '3d', ...saved().prefs }
let game = null // { mode: 'computer' | 'here' | 'devices', level, side, moves, result? }
let pos = new Position()
let written = []
let view = 'menu' // menu | computer | play | devices
let picked = null
let flipped = false
let thinking = 0
let match = null // the object's view
let note = ''

const turnSide = () => pos.turn
const over = () => game?.result || (game ? pos.over() : null)
function save () {
  const keep = game && game.mode !== 'devices' ? { ...game } : saved().game
  localStorage.setItem('chess', JSON.stringify({ prefs, game: keep }))
}
function setup (moves) {
  pos = new Position()
  written = []
  for (const text of moves) {
    const m = pos.legal().find(x => moveText(x) === text)
    if (m == null) break
    written.push(pos.write(m))
    pos.make(m)
  }
  picked = null
}

function yourTurn () {
  if (!game || view !== 'play' || over()) return false
  if (game.mode === 'here') return true
  if (game.mode === 'computer') return pos.turn === game.side
  return !!match && match.you === (pos.turn > 0 ? 'w' : 'b') && !sending && match.taken.w && match.taken.b
}

function start (g) {
  game = { moves: [], ...g }
  setup(game.moves)
  flipped = game.mode !== 'here' && game.side < 0
  view = 'play'
  note = ''
  save()
  draw()
  focusBoard()
  computer()
}

async function play (m, mine = true) {
  const text = moveText(m)
  const taken = pos.board[to(m)] || flag(m) === EP
  written.push(pos.write(m))
  pos.make(m)
  game.moves.push(text)
  picked = null
  const end = pos.over()
  save()
  draw(m)
  click(taken)
  $('live').textContent = spoken()
  if (end || pos.check()) nomadInput()?.rumble(0, { ms: end ? 400 : 150 })
  if (game.mode === 'computer') computer()
  if (game.mode === 'devices' && mine) await send(text, end)
}

function undo () {
  if (!game.moves.length) return
  thinking++
  const back = game.mode === 'computer' && pos.turn === game.side && game.moves.length > 1 ? 2 : 1
  game.moves.splice(-back)
  setup(game.moves)
  save()
  draw()
  computer()
}

// --- The computer ---

let worker = null
function computer () {
  if (game?.mode !== 'computer' || over() || pos.turn === game.side) return
  const id = ++thinking
  const began = Date.now()
  const answer = (text) => setTimeout(() => {
    if (id !== thinking || !text) return
    const m = pos.legal().find(x => moveText(x) === text)
    if (m != null) play(m)
  }, Math.max(0, 500 - (Date.now() - began)))
  const ask = { id, moves: game.moves, level: game.level }
  const here = async () => {
    const { choose } = await import('/engine.js')
    answer(moveText(choose(new Position2(game.moves), ask.level)))
  }
  if (worker === false) return here()
  try {
    worker ||= new Worker('/engine.js', { type: 'module' })
  } catch { worker = false; return here() }
  worker.onmessage = (e) => { if (e.data.id === id) answer(e.data.move) }
  worker.onerror = () => { worker = false; here() }
  worker.postMessage(ask)
  draw()
}
function Position2 (moves) {
  const p = new Position()
  for (const text of moves) p.make(p.legal().find(x => moveText(x) === text))
  return p
}

// --- Two devices ---

let object = null
let sending = false
async function openMatch () {
  view = 'devices'
  match = null
  note = ''
  draw()
  if (!object) {
    object = nomad.objects.get('match')
    object.addEventListener('change', readMatch)
  }
  await readMatch()
}
async function readMatch () {
  let next
  try { next = await object.read() } catch (e) {
    if (view === 'devices') { note = 'Opening the board…'; draw(); setTimeout(readMatch, 1000) }
    return
  }
  if (view !== 'devices' && game?.mode !== 'devices') return
  match = next
  note = ''
  const ready = match.taken.w && match.taken.b
  if (!ready && !match.moves.length) { view = 'devices'; game = null; setup([]); flipped = match.you === 'b'; draw(); return }
  const same = game?.mode === 'devices' && game.n === match.n
  const last = match.moves[match.moves.length - 1]
  if (!same) {
    game = { mode: 'devices', n: match.n, moves: [...match.moves], side: match.you === 'b' ? -1 : 1, result: match.result }
    setup(game.moves)
    flipped = match.you === 'b'
    view = 'play'
    draw()
    if (match.you) focusBoard()
    return
  }
  if (sending) return
  game.result = match.result
  if (match.moves.length === game.moves.length + 1 && game.moves.every((t, i) => t === match.moves[i])) {
    const m = pos.legal().find(x => moveText(x) === last)
    if (m != null) return play(m, false)
  }
  if (match.moves.join() !== game.moves.join()) { game.moves = [...match.moves]; setup(game.moves) }
  draw()
}
async function tell (action, args) {
  try {
    const r = await object.call(action, args)
    if (r.error) note = r.error
  } catch (e) { note = "That didn't go through. Check that you can edit this drive." }
}
async function send (text, end) {
  sending = true
  await tell('move', { n: game.n, count: game.moves.length - 1, text, result: end })
  sending = false
  const said = note
  await readMatch()
  note = said
  draw()
}
async function doMatch (action, args) {
  await tell(action, args)
  const said = note
  await readMatch()
  if (said) { note = said; draw() }
}

// --- Drawing ---

const nameOf = (side) => side > 0 ? 'White' : 'Black'
function who (side) {
  if (!game || game.mode === 'here') return nameOf(side)
  if (game.mode === 'computer') return side === game.side ? 'You' : 'Computer, ' + LEVELS.find(l => l[0] === game.level)[1].toLowerCase()
  return !match?.you ? nameOf(side) : side === game.side ? 'You' : 'Your friend'
}
function status () {
  const end = over()
  if (end) {
    const won = end.winner
    const first = !won ? 'A draw' : who(won) === 'You' ? 'You won' : who(won) + ' won'
    return [first, end.why + '.']
  }
  const mine = who(pos.turn) === 'You'
  const first = mine ? 'Your move' : game.mode === 'computer' ? 'The computer is thinking' : who(pos.turn) + ' to move'
  return [first, pos.check() ? (mine ? "You're in check." : 'Check.') : '']
}
function spoken () {
  const [a, b] = status()
  return `${written[written.length - 1]}. ${a}. ${b}`
}
// What each side has taken, and who is ahead.
function taken (side) {
  const count = (s) => { const n = Array(7).fill(0); for (let i = 0; i < 128; i++) if (!(i & 0x88) && pos.board[i] * s > 0) n[Math.abs(pos.board[i])]++; return n }
  const worth = (n) => n[1] + n[2] * 3 + n[3] * 3 + n[4] * 5 + n[5] * 9
  const mine = count(side), theirs = count(-side)
  const row = h('span', { class: 'row' })
  const full = [0, 8, 2, 2, 2, 1]
  for (let p = 5; p; p--) for (let i = theirs[p]; i < full[p]; i++) row.append(Object.assign(document.createElement('span'), { innerHTML: pieceSvg(-side * p) }))
  const lead = worth(mine) - worth(theirs)
  if (lead > 0) row.append(h('b', {}, '+' + lead))
  return row
}

const squares = {}
function makeBoard () {
  for (let i = 0; i < 64; i++) {
    const b = h('button', { class: 'sq', onclick: () => tap(b.at, 'click') })
    squares[i] = b
    $('board').append(b)
  }
}
const place = (s) => { const f = s & 7, r = s >> 4; return flipped ? [7 - f, r] : [f, 7 - r] }
const shown = (i) => { const c = i % 8, r = i >> 3; return flipped ? r * 16 + 7 - c : (7 - r) * 16 + c }
const squareEl = (s) => { const [x, y] = place(s); return squares[y * 8 + x] }
const moveTo = (e, s) => { const [x, y] = place(s); e.style.left = x * 12.5 + '%'; e.style.top = y * 12.5 + '%' }

function drawBoard (moved) {
  const mine = yourTurn()
  const legal = mine ? pos.legal() : []
  const goes = picked == null ? [] : legal.filter(m => from(m) === picked)
  const lastText = game?.moves[game.moves.length - 1]
  const last = lastText ? [squareAt(lastText), squareAt(lastText.slice(2))] : []
  const checked = game && pos.check() ? pos.kings[pos.turn > 0 ? 0 : 1] : -1
  for (let i = 0; i < 64; i++) {
    const b = squares[i], s = shown(i), p = pos.board[s]
    b.at = s
    const go = goes.some(m => to(m) === s)
    b.className = ['sq', ((s >> 4) + s) & 1 ? '' : 'd', last.includes(s) && 'last', s === picked && 'picked', s === checked && 'check',
      go && (p ? 'take' : 'dot'), (go || (mine && p * pos.turn > 0)) && 'can'].filter(Boolean).join(' ')
    b.setAttribute('aria-label', squareName(s) + (p ? `, ${nameOf(p).toLowerCase()} ${NAMES[Math.abs(p)]}` : '') + (go ? ', you can move here' : ''))
    if (!solid()) b.innerHTML = (i % 8 === 0 ? `<i class="rank">${(s >> 4) + 1}</i>` : '') + (i > 55 ? `<i class="file">${'abcdefgh'[s & 7]}</i>` : '')
  }
  $('board').querySelectorAll('.piece').forEach(e => e.remove())
  if (solid()) {
    stage?.turn(flipped, fresh)
    fresh = false
    marks = { board: pos.board, last, picked, check: checked, goes: goes.map(to) }
    drawStage()
    return
  }
  for (let s = 0; s < 128; s++) {
    if (s & 0x88 || !pos.board[s]) continue
    const e = h('div', { class: 'piece' })
    e.innerHTML = pieceSvg(pos.board[s])
    e.at = s
    moveTo(e, s)
    $('board').append(e)
  }
  if (moved != null && !dropped) {
    slide(from(moved), to(moved))
    if (Math.abs(pos.board[to(moved)]) === K && Math.abs(from(moved) - to(moved)) === 2) {
      const right = to(moved) > from(moved)
      slide(to(moved) + (right ? 1 : -2), to(moved) + (right ? -1 : 1))
    }
  }
  dropped = false
}

// --- The board in 3D ---

let stage = null // what /board3d.js gives, once it has loaded
let marks = null
let fresh = true
let broken = false // 3D didn't work here; the choice is kept for next time
const solid = () => prefs.board === '3d' && !broken
const drawStage = () => {
  const on = document.activeElement
  if (marks) stage?.draw({ ...marks, focus: on?.matches('.sq:focus-visible') ? on.at : null })
}
async function openStage () {
  document.documentElement.classList.toggle('solid', solid())
  if (!solid()) { stage?.remove(); stage = null; return }
  try {
    const { createBoard } = await import('/board3d.js')
    if (!solid() || stage) return
    stage = createBoard($('board'), {
      tap (s) { tap(s); squareEl(s).focus({ preventScroll: true }) },
      can: (s) => yourTurn() && pos.board[s] * pos.turn > 0,
      lift (s) { picked = s; drawBoard() },
      drop (a, b) {
        if (!pos.legal().some(m => from(m) === a && to(m) === b)) return false
        tap(b)
        return true
      },
      placed (spots) {
        for (const b of Object.values(squares)) { const [x, y, w, h] = spots.get(b.at); Object.assign(b.style, { left: x + 'px', top: y + 'px', width: w + 'px', height: h + 'px' }) }
      },
      fail: noStage
    })
    fresh = true
    drawBoard()
  } catch (e) {
    console.warn('No 3D board here:', e)
    noStage()
  }
}
function noStage () { setBoard(prefs.board, true) }
function setBoard (kind, failed = false) {
  prefs.board = kind
  broken = failed
  save()
  for (const b of Object.values(squares)) { b.style.cssText = ''; b.innerHTML = '' }
  openStage()
  draw()
}

function slide (a, b) {
  const e = [...$('board').querySelectorAll('.piece')].find(x => x.at === b)
  if (!e || matchMedia('(prefers-reduced-motion: reduce)').matches) return
  const [x1, y1] = place(a), [x2, y2] = place(b)
  e.classList.add('held')
  e.animate([{ transform: `translate(${(x1 - x2) * 100}%, ${(y1 - y2) * 100}%)` }, { transform: 'none' }], { duration: 220, easing: 'cubic-bezier(.2,.7,.2,1)' })
}

function drawSide () {
  const side = $('side')
  // Keep the focus on the same button when the panel is drawn again.
  const had = side.contains(document.activeElement) ? document.activeElement.textContent : null
  const old = saved().game
  const kids = []
  if (view === 'menu') {
    const going = old && old.moves?.length && !Position2(old.moves).over()
    kids.push(h('h1', {}, 'Chess'), h('p', {}, 'Play the computer, someone next to you, or a friend on their own device.'),
      h('div', { class: 'stack' },
        going && button('Carry on your game', () => start(old), { class: 'main' }),
        button('Play the computer', () => { view = 'computer'; draw(); focusSide() }, { class: going ? '' : 'main' }),
        button('Two players here', () => start({ mode: 'here' })),
        window.nomad?.objects && button('Two devices', openMatch)),
      boardButtons())
  } else if (view === 'computer') {
    const pick = (key, v, label) => button(label, () => { prefs[key] = v; save(); draw() }, { 'aria-pressed': String(prefs[key] === v) })
    kids.push(h('h1', {}, 'Play the computer'),
      h('h2', {}, 'How good is it?'), h('div', { class: 'pair' }, ...LEVELS.map(([v, l]) => pick('level', v, l))),
      h('h2', {}, 'You play'), h('div', { class: 'pair' }, pick('side', 1, 'White'), pick('side', -1, 'Black')),
      h('div', { class: 'stack' }, button('Start', () => start({ mode: 'computer', level: prefs.level, side: prefs.side }), { class: 'main' }), button('Back', menu)))
  } else if (view === 'devices') {
    kids.push(h('h1', {}, 'Two devices'))
    if (!match) kids.push(h('p', {}, note || 'Opening the board…'))
    else if (!match.canPlay) kids.push(h('p', {}, 'You can watch here. To play, ask the owner to let you edit this drive.'))
    else {
      const seat = (k, label) => button(match.you === k ? `${label}: you` : match.taken[k] ? `${label}: taken` : `Play ${label}`, () => doMatch('sit', { side: k }), { disabled: match.taken[k], class: match.taken[k] || match.you ? '' : 'main' })
      kids.push(h('p', {}, match.you ? 'Waiting for your friend to open this drive and take the other side.' : 'Each of you opens this drive and picks a side.'),
        h('div', { class: 'stack' }, seat('w', 'White'), seat('b', 'Black')),
        h('p', {}, "Your friend needs to be able to edit this drive. Send them an invite from the drive's site info, under Editors."))
    }
    if (note && match) kids.push(h('p', { role: 'alert' }, note))
    kids.push(h('div', { class: 'stack' }, button('Back', menu)))
  } else {
    const [a, b] = status()
    const player = (s) => h('div', { class: 'player' + (!over() && pos.turn === s ? ' now' : '') }, h('span', { class: 'chip ' + (s > 0 ? '' : 'b') }), who(s), taken(s))
    const top = flipped ? 1 : -1
    const list = h('ol', { class: 'moves', 'aria-label': 'Moves' })
    for (let i = 0; i < written.length; i += 2) {
      list.append(h('li', {}, h('span', {}, i / 2 + 1 + '.'), h('span', { class: i === written.length - 1 ? 'new' : '' }, written[i]), h('span', { class: i + 1 === written.length - 1 ? 'new' : '' }, written[i + 1] || '')))
    }
    kids.push(player(top), h('div', { class: 'status' }, a, b && h('small', {}, b)), note && h('p', { role: 'alert' }, note), list, player(-top))
    const end = !!over()
    if (game.mode === 'devices') {
      kids.push(h('div', { class: 'pair' },
        match?.you && (end || match.stale) ? button('New game', () => doMatch('again'), { class: 'main' }) : null,
        match?.you && !end ? button(sure ? 'Yes, resign' : 'Resign', () => { if (!sure) { sure = true; draw(); return } sure = false; doMatch('resign') }) : null,
        button('Menu', menu)))
    } else {
      kids.push(h('div', { class: 'pair' },
        end ? button('New game', () => start({ mode: game.mode, level: game.level, side: game.side }), { class: 'main' }) : null,
        button('Undo', undo, { disabled: !game.moves.length }), button('Flip', () => { flipped = !flipped; draw() }), button('Menu', menu)))
    }
  }
  side.replaceChildren(...kids.filter(Boolean))
  const list = side.querySelector('.moves')
  if (list) list.scrollTop = list.scrollHeight
  if (had) ([...side.querySelectorAll('button')].find(b => b.textContent === had && !b.disabled) || side.querySelector('button:not(:disabled)'))?.focus()
}
const boardButtons = () => h('div', { class: 'pair', role: 'group', 'aria-label': 'Board' }, ...[['3d', '3D board'], ['flat', 'Flat board']].map(([k, l]) => button(l, () => setBoard(k), { 'aria-pressed': String((solid() ? '3d' : 'flat') === k) })))
let sure = false
function draw (moved) { drawBoard(moved); drawSide() }

function menu () {
  thinking++
  sure = false
  save()
  view = 'menu'
  game = null
  match = null
  note = ''
  flipped = false
  setup(saved().game?.moves || [])
  draw()
  focusSide()
}
const focusSide = () => $('side').querySelector('.main, button')?.focus()
function focusBoard () {
  const last = game?.moves.length ? squareAt(game.moves[game.moves.length - 1].slice(2)) : pos.turn > 0 || !flipped ? 20 : 100
  squareEl(flipped && !game?.moves.length ? 100 : last).focus()
}

// --- Playing a move ---

function tap (s) {
  if (!yourTurn()) return
  const p = pos.board[s]
  if (picked != null) {
    const ms = pos.legal().filter(m => from(m) === picked && to(m) === s)
    if (ms.length > 1) return promote(ms)
    if (ms.length) return play(ms[0])
  }
  picked = p * pos.turn > 0 && s !== picked ? s : null
  drawBoard()
}
function promote (ms) {
  const stop = []
  const done = (m) => {
    stop.forEach(f => f?.())
    box.remove()
    if (m != null) play(m); else { picked = null; draw() }
    squareEl(to(ms[0])).focus()
  }
  const box = h('div', { class: 'pick', role: 'dialog', 'aria-label': 'What should the pawn become?' }, h('div', {}, ...ms.map(m => {
    const label = 'A ' + NAMES[promo(m)]
    const b = h('button', { title: label, 'aria-label': label, onclick: () => done(m) })
    b.innerHTML = pieceSvg(promo(m) * pos.turn)
    return b
  })))
  $('board').append(box)
  box.querySelector('button').focus()
  stop.push(nomadInput()?.navigate({ root: '.pick', onBack: () => done(null) }))
}

// Dragging a piece with a mouse or a finger.
let drag = null
let dropped = false
function dragging () {
  const board = $('board')
  for (const type of ['focusin', 'focusout']) board.addEventListener(type, () => setTimeout(drawStage))
  const at = (e) => {
    const r = board.getBoundingClientRect()
    const x = Math.floor((e.clientX - r.left) / r.width * 8), y = Math.floor((e.clientY - r.top) / r.height * 8)
    return x < 0 || y < 0 || x > 7 || y > 7 ? null : shown(y * 8 + x)
  }
  board.addEventListener('pointerdown', e => {
    const s = at(e)
    if (solid() || e.button || s == null || !yourTurn() || pos.board[s] * pos.turn <= 0 || e.target.closest('.pick')) return
    drag = { s, x: e.clientX, y: e.clientY, on: false }
  })
  addEventListener('pointermove', e => {
    if (!drag) return
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y
    if (!drag.on) {
      if (Math.hypot(dx, dy) < 6) return
      drag.on = true
      picked = drag.s
      drawBoard()
      drag.el = [...board.querySelectorAll('.piece')].find(x => x.at === drag.s)
      drag.el.classList.add('held')
    }
    drag.el.style.transform = `translate(${dx}px, ${dy}px)`
  })
  const end = (e) => {
    const d = drag
    drag = null
    if (!d?.on) return
    // The click that follows a drag must not pick the piece again.
    board.addEventListener('click', stop, { capture: true, once: true })
    setTimeout(() => board.removeEventListener('click', stop, { capture: true }), 0)
    const s = e.type === 'pointerup' ? at(e) : null
    const ok = s != null && s !== d.s && pos.legal().some(m => from(m) === d.s && to(m) === s)
    if (ok) { dropped = true; tap(s) } else { picked = s === d.s ? d.s : null; drawBoard() }
  }
  const stop = (e) => { e.stopPropagation(); e.preventDefault() }
  addEventListener('pointerup', end)
  addEventListener('pointercancel', end)
}

// --- Sound, controllers and remotes ---

let audio = null
function click (loud) {
  try {
    audio ||= new AudioContext()
    const t = audio.currentTime
    const o = audio.createOscillator(), g = audio.createGain()
    o.type = 'triangle'
    o.frequency.setValueAtTime(loud ? 210 : 330, t)
    o.frequency.exponentialRampToValueAtTime(loud ? 70 : 150, t + 0.07)
    g.gain.setValueAtTime(loud ? 0.35 : 0.2, t)
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.1)
    o.connect(g).connect(audio.destination)
    o.start(t); o.stop(t + 0.11)
  } catch {}
}
const nomadInput = () => window.nomad?.input
function back () {
  if (picked != null) { picked = null; drawBoard() } else if (view !== 'menu') menu()
  else if (history.length > 1) history.back()
}

makeBoard()
dragging()
setup(saved().game?.moves || [])
openStage()
draw()
focusSide()
if (nomadInput()) nomadInput().navigate({ onBack: back })
else addEventListener('keydown', e => { if (e.key === 'Escape') back() })
