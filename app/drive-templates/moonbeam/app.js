// Moonbeam: drawing the garden, the players' hands and the menus. The rules are /game.js.
import { ROCK, MIRROR, DROP, FLOWER, light, answer, garden } from '/game.js'

const $ = (id) => document.getElementById(id)
const canvas = $('garden'), c2 = canvas.getContext('2d')
const input = window.nomad?.input
const calm = matchMedia('(prefers-reduced-motion: reduce)')
const HANDS = ['#7fe3ff', '#ffa3d1']
const PETALS = ['#ff9ec4', '#ffc56b', '#9fb8ff', '#b7f09a', '#e2a6ff', '#ff9a86']

const kept = (() => { try { return JSON.parse(localStorage.getItem('moonbeam')) || {} } catch { return {} } })()
const keep = { alone: 1, both: 1, ...kept }
let mode = 'alone' // alone | both
let g = null, turned = 0, turns = 0, now = null
let hands = [0, 0] // which mirror each player is at
let using = [true, false]
let history_ = []
let started = false
let won = 0, hint = -1, hintFor = 0
let time = 0
const lean = [] // how far each mirror has swung, for drawing
const bloom = new Map() // flower -> 0 closed to 1 open
let specks = []

// --- Playing ---

function open (number) {
  g = garden(number, mode === 'both')
  turned = g.start; turns = 0; history_ = []; won = 0; hint = -1
  g.turners.forEach((_, i) => { lean[i] = (turned >> i) & 1 })
  bloom.clear(); specks = []
  hands = [0, 1].map(p => { const i = g.turners.findIndex((_, i) => mine(p, i)); return i < 0 ? 0 : i })
  using = [true, mode === 'both']
  now = light(g, turned)
  size(); bar()
  say(mode === 'both' ? 'Blue mirrors are player 1\'s, pink ones player 2\'s. On one keyboard, player 2 has T F G H and R.' : number === 1 ? 'Turn the mirrors until the moonlight reaches every flower.' : number === 4 ? 'A dewdrop turns the light and lets it through as well.' : '')
  canvas.focus()
}
const mine = (p, i) => mode !== 'both' || g.owner[i] === p
const say = (s) => { $('say').textContent = s }

function turn (i, p = 0) {
  if (won || !g || panelOpen()) return
  if (!mine(p, i)) return nope(i, p)
  history_.push(i)
  turned ^= 1 << i
  turns++
  hint = -1
  const was = now.lit
  now = light(g, turned)
  note(now.lit.size, was.size)
  for (const at of now.lit) if (!was.has(at)) sparkle(at)
  say(`${now.lit.size} of ${g.flowers.length} in bloom`)
  if (now.done) win()
  bar()
}
function nope (i, p) { lean[i] += 0.25; input?.rumble(p, { ms: 80 }); say(`That one is player ${g.owner[i] + 1}'s.`) }
function undo () {
  const i = history_.pop()
  if (i == null || won) return
  turned ^= 1 << i; turns--; hint = -1
  now = light(g, turned); bar(); say('')
}
function help () {
  const path = answer(g, turned)
  if (!path?.length) return
  hint = path[0]; hintFor = 4
  say(`Turn the glowing mirror. ${path.length === 1 ? 'That is the last one.' : path.length + ' turns will do it.'}`)
}
function win () {
  won = 0.001
  keep[mode] = Math.max(keep[mode], g.number + 1)
  try { localStorage.setItem('moonbeam', JSON.stringify(keep)) } catch {}
  ;[0, 4, 7, 12, 16].forEach((n, i) => chime(n, i * 0.11, 0.9))
  input?.rumble(0, { ms: 300, strong: 0.3, weak: 0.5 })
  say(turns === g.least ? 'Every flower is open, in the fewest turns there are.' : `Every flower is open, in ${turns} turns. It can be done in ${g.least}.`)
  setTimeout(() => $('acts').querySelector('.main')?.focus(), 700)
}

// From one mirror to the next in a direction: near, and mostly that way.
function step (p, dx, dy) {
  if (tall) [dx, dy] = [dy, dx]
  const from = g.turners[hands[p]], fx = from % g.w, fy = Math.floor(from / g.w)
  let best = -1, least = Infinity
  g.turners.forEach((at, i) => {
    if (i === hands[p] || !mine(p, i)) return
    const x = at % g.w - fx, y = Math.floor(at / g.w) - fy
    const along = x * dx + y * dy, side = Math.abs(x * dy) + Math.abs(y * dx)
    if (along <= 0) return
    const far = along + side * 2.2
    if (far < least) { least = far; best = i }
  })
  if (best >= 0) { hands[p] = best; tick(); return true }
  return false
}

// --- Drawing ---

let cell = 80, left = 0, top_ = 0, D = 1
// On a tall screen the garden lies on its side: the moon is at the top. Mirrors lean the same way
// either way round, so only the places change.
let tall = false
function size () {
  D = Math.min(devicePixelRatio || 1, 2)
  const r = canvas.getBoundingClientRect()
  canvas.width = r.width * D; canvas.height = r.height * D
  if (!g) return
  tall = canvas.height > canvas.width
  const w = tall ? g.h : g.w, h = tall ? g.w : g.h
  cell = Math.min(canvas.width / (w + (tall ? 0.5 : 2.3)), canvas.height / (h + (tall ? 2.3 : 0.5)))
  left = (canvas.width - w * cell) / 2 + (tall ? 0 : cell * 0.55)
  top_ = (canvas.height - h * cell) / 2 + (tall ? cell * 0.55 : 0)
}
// The middle of a square on the screen.
const spot = (x, y) => tall ? [left + (y + 0.5) * cell, top_ + (x + 0.5) * cell] : [left + (x + 0.5) * cell, top_ + (y + 0.5) * cell]
const spotOf = (at) => spot(at % g.w, Math.floor(at / g.w))

function draw () {
  const c = c2
  c.clearRect(0, 0, canvas.width, canvas.height)
  if (!g) return
  const u = cell / 100
  // Ground
  for (let y = 0; y < g.h; y++) {
    for (let x = 0; x < g.w; x++) {
      const [sx, sy] = spot(x, y)
      c.fillStyle = (x + y) % 2 ? '#26305f' : '#2b3669'
      c.beginPath(); c.roundRect(sx - cell / 2 + 2 * u, sy - cell / 2 + 2 * u, cell - 4 * u, cell - 4 * u, 16 * u); c.fill()
      if ((x * 7 + y * 13 + g.number) % 5 === 0) tuft(c, sx + 18 * u, sy + 30 * u, u)
    }
  }
  moon(c, u)
  g.cells.forEach((k, at) => { if (k === ROCK) rock(c, ...spotOf(at), u, at) })
  beam(c, u)
  g.cells.forEach((k, at) => {
    const [x, y] = k ? spotOf(at) : []
    if (k === FLOWER) flower(c, x, y, u, at)
    if (k === MIRROR || k === DROP) mirror(c, x, y, u, g.index[at], k)
  })
  for (const p of [0, 1]) if (using[p] && !won) hand(c, p, u)
  for (const s of specks) { c.globalAlpha = Math.min(1, s.life); c.fillStyle = s.color; c.beginPath(); c.arc(s.x, s.y, s.r * u, 0, 7); c.fill() }
  c.globalAlpha = 1
}
function tuft (c, x, y, u) {
  c.strokeStyle = '#3f6b6a'; c.lineWidth = 3 * u; c.lineCap = 'round'
  c.beginPath(); for (const d of [-7, 0, 7]) { c.moveTo(x, y); c.lineTo(x + d * u, y - (d ? 9 : 13) * u) } c.stroke()
}
function moon (c, u) {
  const [x, y] = spot(-1.06, g.row), r = 44 * u
  const glow = c.createRadialGradient(x, y, r * 0.6, x, y, r * 2.4)
  glow.addColorStop(0, 'rgba(255,236,170,.5)'); glow.addColorStop(1, 'rgba(255,236,170,0)')
  c.fillStyle = glow; c.beginPath(); c.arc(x, y, r * 2.4, 0, 7); c.fill()
  c.fillStyle = '#fff3c4'; c.beginPath(); c.arc(x, y, r, 0, 7); c.fill()
  c.fillStyle = '#ecd794'; for (const [a, b, s] of [[-14, -14, 9], [12, 4, 12], [-10, 18, 6], [16, -22, 5]]) { c.beginPath(); c.arc(x + a * u, y + b * u, s * u, 0, 7); c.fill() }
}
function rock (c, x, y, u, seed) {
  c.fillStyle = 'rgba(5,8,25,.4)'; c.beginPath(); c.ellipse(x + 3 * u, y + 20 * u, 38 * u, 18 * u, 0, 0, 7); c.fill()
  const pts = [[-36, 18], [-32, -10], [-12, -30], [14, -27], [34, -6], [35, 18], [12, 28], [-16, 28]]
  c.fillStyle = '#6f78a8'; c.beginPath(); pts.forEach(([a, b], i) => c.lineTo(x + (a + ((seed * (i + 3)) % 7) - 3) * u, y + b * u)); c.fill()
  c.fillStyle = '#8f99c8'; c.beginPath(); for (const [a, b] of [[-26, -9], [-10, -25], [12, -22], [24, -6], [-4, 2]]) c.lineTo(x + a * u, y + b * u); c.fill()
}
function beam (c, u) {
  c.lineCap = 'round'; c.lineJoin = 'round'
  const path = () => { c.beginPath(); for (const line of now.lines) line.forEach(([x, y], i) => i ? c.lineTo(...spot(x, y)) : c.moveTo(...spot(x < 0 ? -0.66 : x, y))) }
  const beat = calm.matches ? 1 : 1 + Math.sin(time * 2.4) * 0.08
  for (const [w, a] of [[34, 0.1], [20, 0.18], [10, 0.5]]) { path(); c.strokeStyle = `rgba(255,232,150,${a})`; c.lineWidth = w * u * beat; c.stroke() }
  path(); c.strokeStyle = '#fffbe6'; c.lineWidth = 4 * u; c.stroke()
  if (calm.matches) return
  path(); c.strokeStyle = 'rgba(255,255,255,.85)'; c.lineWidth = 7 * u; c.setLineDash([2 * u, 64 * u]); c.lineDashOffset = -time * 130 * u; c.stroke(); c.setLineDash([])
}
function mirror (c, x, y, u, i, kind) {
  const on = now.hit.has(g.turners[i])
  c.fillStyle = 'rgba(5,8,25,.38)'; c.beginPath(); c.ellipse(x, y + 8 * u, 36 * u, 33 * u, 0, 0, 7); c.fill()
  const tint = mode === 'both' ? HANDS[g.owner[i]] : '#8f9ad4'
  c.strokeStyle = tint; c.lineWidth = 5 * u; c.globalAlpha = mode === 'both' ? 0.95 : 0.55; c.beginPath(); c.arc(x, y, 37 * u, 0, 7); c.stroke(); c.globalAlpha = 1
  if (hint === i) { c.strokeStyle = '#ffe08a'; c.lineWidth = (7 + Math.sin(time * 6) * 3) * u; c.beginPath(); c.arc(x, y, 45 * u, 0, 7); c.stroke() }
  c.save(); c.translate(x, y); c.rotate(-Math.PI / 4 + lean[i] * Math.PI / 2)
  if (kind === MIRROR) {
    c.fillStyle = '#3b2c57'; c.beginPath(); c.roundRect(-42 * u, -9 * u, 84 * u, 18 * u, 9 * u); c.fill()
    c.fillStyle = on ? '#ffffff' : '#c9d6ff'; c.beginPath(); c.roundRect(-37 * u, -5 * u, 74 * u, 10 * u, 5 * u); c.fill()
    c.fillStyle = on ? '#ffe9a6' : '#8ea4ee'; c.beginPath(); c.roundRect(-37 * u, 0, 74 * u, 5 * u, 3 * u); c.fill()
    for (const s of [-1, 1]) { c.fillStyle = '#e8b64c'; c.beginPath(); c.arc(40 * s * u, 0, 7 * u, 0, 7); c.fill() }
  } else {
    c.globalAlpha = 0.9; c.fillStyle = on ? '#dffbff' : '#8fd7ee'
    c.beginPath(); c.ellipse(0, 0, 38 * u, 15 * u, 0, 0, 7); c.fill()
    c.globalAlpha = 1; c.strokeStyle = '#eafdff'; c.lineWidth = 3 * u; c.stroke()
    c.strokeStyle = '#4b9cc0'; c.beginPath(); c.moveTo(-28 * u, 0); c.lineTo(28 * u, 0); c.stroke()
    c.fillStyle = '#fff'; c.beginPath(); c.ellipse(-16 * u, -6 * u, 9 * u, 3 * u, -0.2, 0, 7); c.fill()
  }
  c.restore()
}
function flower (c, x, y, u, at) {
  const o = bloom.get(at) || 0, color = PETALS[g.flowers.indexOf(at) % PETALS.length]
  c.strokeStyle = '#5da571'; c.lineWidth = 6 * u; c.lineCap = 'round'
  c.beginPath(); c.moveTo(x, y + 40 * u); c.quadraticCurveTo(x - 5 * u, y + 22 * u, x, y + 4 * u); c.stroke()
  c.fillStyle = '#5da571'; for (const s of [-1, 1]) { c.beginPath(); c.ellipse(x + 13 * s * u, y + 29 * u, 13 * u, 6 * u, -0.5 * s, 0, 7); c.fill() }
  if (o > 0.02) {
    const r = 74 * u * o, glow = c.createRadialGradient(x, y - 6 * u, 0, x, y - 6 * u, r)
    glow.addColorStop(0, 'rgba(255,240,180,.55)'); glow.addColorStop(1, 'rgba(255,240,180,0)')
    c.fillStyle = glow; c.beginPath(); c.arc(x, y - 6 * u, r, 0, 7); c.fill()
  }
  c.save(); c.translate(x, y - 6 * u)
  // Closed, the petals stand together as a bud; open, they spread all round.
  for (let layer = 0; layer < 2; layer++) {
    for (let p = 0; p < 7; p++) {
      const full = p * 6.2832 / 7 + layer * 0.45, shut = -1.5708 + (p - 3) * 0.16
      const a = shut + (full - 1.5708 + 0 - shut) * o
      c.save(); c.rotate(a); c.globalAlpha = 1
      c.fillStyle = layer ? color : shade(color, 0.72 + o * 0.1)
      c.beginPath(); c.ellipse((13 + (layer ? 5 : 11) * o) * u, 0, (17 - layer * 2) * u, (8 + 2.5 * o) * u, 0, 0, 7); c.fill(); c.restore()
    }
  }
  if (o > 0.3) { c.fillStyle = '#fff2b8'; c.beginPath(); c.arc(0, 0, 9 * u * o, 0, 7); c.fill(); c.fillStyle = '#e8a93a'; for (let p = 0; p < 6; p++) { c.beginPath(); c.arc(Math.cos(p * 1.047) * 5 * u, Math.sin(p * 1.047) * 5 * u, 1.9 * u, 0, 7); c.fill() } }
  c.restore()
}
const shades = {}
function shade (hex, f) { return (shades[hex + f.toFixed(2)] ||= '#' + [1, 3, 5].map(i => Math.round(parseInt(hex.slice(i, i + 2), 16) * f).toString(16).padStart(2, '0')).join('')) }
function hand (c, p, u) {
  const [x, y] = spotOf(g.turners[hands[p]]), r = (46 + Math.sin(time * 4) * 1.5) * u
  c.strokeStyle = HANDS[p]; c.lineWidth = 6 * u; c.lineCap = 'round'
  for (let q = 0; q < 4; q++) {
    c.save(); c.translate(x, y); c.rotate(q * Math.PI / 2)
    c.beginPath(); c.moveTo(-r, -r + 20 * u); c.lineTo(-r, -r + 10 * u); c.quadraticCurveTo(-r, -r, -r + 10 * u, -r); c.lineTo(-r + 20 * u, -r); c.stroke(); c.restore()
  }
}
function sparkle (at) {
  if (calm.matches) return
  const [x, y] = spotOf(at), color = PETALS[g.flowers.indexOf(at) % PETALS.length]
  for (let i = 0; i < 16; i++) { const a = Math.random() * 6.3, v = (40 + Math.random() * 130) * cell / 100; specks.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, r: 2 + Math.random() * 4, life: 0.6 + Math.random() * 0.6, color }) }
}

let last = 0
function frame (t) {
  requestAnimationFrame(frame)
  const dt = Math.min(0.05, (t - last) / 1000 || 0)
  last = t; time += dt
  if (g) {
    g.turners.forEach((_, i) => { lean[i] += (((turned >> i) & 1) - lean[i]) * (1 - Math.exp(-16 * dt)) })
    for (const at of g.flowers) { const o = bloom.get(at) || 0; bloom.set(at, o + ((now.lit.has(at) ? 1 : 0) - o) * (1 - Math.exp(-7 * dt))) }
    if (won) { won += dt; if (won < 2.5 && Math.random() < dt * 6) sparkle(g.flowers[Math.floor(Math.random() * g.flowers.length)]) }
    if (hint >= 0 && (hintFor -= dt) < 0) hint = -1
  }
  for (const s of specks) { s.x += s.vx * dt; s.y += s.vy * dt; s.vy += 40 * dt; s.life -= dt }
  specks = specks.filter(s => s.life > 0)
  draw()
}

// --- Sound: a note from a five-note scale, higher with each flower that opens ---

let audio = null
function chime (semi, later = 0, long = 0.7, loud = 0.13) {
  try {
    audio ||= new AudioContext()
    const t = audio.currentTime + later
    for (const [m, v] of [[1, 1], [2.01, 0.35], [3.9, 0.12]]) {
      const o = audio.createOscillator(), a = audio.createGain()
      o.frequency.value = 392 * 2 ** (semi / 12) * m
      a.gain.setValueAtTime(loud * v, t); a.gain.exponentialRampToValueAtTime(0.0008, t + long)
      o.connect(a).connect(audio.destination); o.start(t); o.stop(t + long)
    }
  } catch {}
}
const note = (n, was) => n > was ? chime([0, 2, 4, 7, 9, 12, 14][n], 0, 0.9) : chime(-5, 0, 0.18, 0.08)
const tick = () => chime(12, 0, 0.05, 0.03)

// --- Buttons and menus ---

const button = (label, onclick, main) => { const b = document.createElement('button'); b.append(label); if (main) b.className = 'main'; b.onclick = onclick; return b }
function bar () {
  $('where').textContent = `Garden ${g.number}${mode === 'both' ? ', together' : ''} · ${turns} ${turns === 1 ? 'turn' : 'turns'}`
  const had = $('acts').contains(document.activeElement) ? document.activeElement.textContent : null
  const un = button('Undo', undo)
  un.disabled = !history_.length
  $('acts').replaceChildren(...(won ? [button('Next garden', () => open(g.number + 1), true)] : [un, button('Hint', help)]), button('Menu', menu))
  if (had) ([...$('acts').children].find(b => b.textContent === had && !b.disabled) || canvas).focus()
}
const panelOpen = () => !!$('panel').firstChild
let stopMenu = null
function menu () {
  const card = document.createElement('div')
  card.className = 'card'
  const h = document.createElement('h2'); h.textContent = 'Moonbeam'
  const p = document.createElement('p'); p.textContent = 'Turn the mirrors so the moonlight reaches every flower. There is no clock.'
  const stack = document.createElement('div'); stack.className = 'stack'
  const choice = (label, small, go, main) => { const b = button(label, go, main); const s = document.createElement('small'); s.textContent = small; b.append(s); return b }
  const begin = (m, n) => () => { mode = m; started = true; close(); open(n) }
  stack.append(
    choice(keep.alone > 1 ? 'Carry on' : 'Play', `Garden ${keep.alone}`, begin('alone', keep.alone), true),
    choice('Two together', `Garden ${keep.both}. Each of you can turn only your own mirrors.`, begin('both', keep.both)))
  if (started && !won) stack.append(choice('Back to this garden', `Garden ${g.number}`, () => { close(); canvas.focus() }))
  if (keep.alone > 1 || keep.both > 1) stack.append(choice('Start again from garden 1', 'Your place is kept.', () => { mode = 'alone'; started = true; close(); open(1) }))
  card.append(h, p, stack)
  $('panel').replaceChildren(card)
  stack.firstChild.focus()
  stopMenu?.()
  stopMenu = input?.navigate({ root: '#panel', onBack: () => { if (started) { close(); canvas.focus() } else if (history.length > 1) history.back() } })
}
function close () { stopMenu?.(); stopMenu = null; $('panel').replaceChildren() }

// The garden takes the directions while it has the focus; above its top row are the buttons.
const DIRS = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] }
function press (p, b) {
  if (panelOpen() || !g) return
  if (b === 'back') return menu()
  const inBar = $('acts').contains(document.activeElement)
  if (b === 'menu') return menu()
  if (b === 'x') return undo()
  if (b === 'y') return help()
  if (p > 1) return
  if (mode === 'alone') p = 0
  if (inBar && p === 0) {
    const all = [...$('acts').children].filter(x => !x.disabled), i = all.indexOf(document.activeElement)
    if (b === 'left' || b === 'right') all[i + (b === 'left' ? -1 : 1)]?.focus()
    else if (b === 'down') { if (!won) canvas.focus() } else if (b === 'ok') document.activeElement.click()
    return
  }
  if (won) return $('acts').querySelector('.main').focus()
  if (DIRS[b]) { if (!step(p, ...DIRS[b]) && b === 'up' && p === 0) [...$('acts').children].find(x => !x.disabled)?.focus() } else if (b === 'ok') turn(hands[p], p)
}
if (input) input.on('press', e => press(e.player, e.button))
// A second person at the keyboard: T F G H and R turns.
const KEYS = input ? {} : { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', Enter: 'ok', ' ': 'ok', Escape: 'back' }
const SECOND = { t: 'up', g: 'down', f: 'left', h: 'right', r: 'ok' }
addEventListener('keydown', e => {
  if (KEYS[e.key] && !$('panel').contains(e.target)) { e.preventDefault(); press(0, KEYS[e.key]) }
  if (mode === 'both' && SECOND[e.key]) press(1, SECOND[e.key])
})
canvas.addEventListener('pointerdown', e => {
  if (!g || won) return
  const r = canvas.getBoundingClientRect()
  let x = Math.floor(((e.clientX - r.left) * D - left) / cell), y = Math.floor(((e.clientY - r.top) * D - top_) / cell)
  if (tall) [x, y] = [y, x]
  const i = g.index[y * g.w + x]
  if (x < 0 || x >= g.w || i == null) return
  // At one screen with fingers, either person may touch either mirror.
  const p = mode === 'both' ? g.owner[i] : 0
  hands[p] = i
  turn(i, p)
})
addEventListener('resize', size)

open(keep.alone)
menu()
requestAnimationFrame(frame)
