// Magpies: the garden, the birds and the menus. The rules are /game.js. Every bird flies with the
// same two things, a direction and a swoop, so a controller, the keyboard, a remote or a finger will do.
import { W, H, NESTS, TREES, newGame, step, standings } from '/game.js'

const canvas = document.getElementById('field')
const g2 = canvas.getContext('2d')
const panel = document.getElementById('panel')
const input = window.nomad?.input
const BIRDS = [['Poppy', '#ef5a3c'], ['Skye', '#3f9be8'], ['Sunny', '#f2b81f'], ['Fern', '#43b96f']]
const night = matchMedia('(prefers-color-scheme: dark)')
const calm = matchMedia('(prefers-reduced-motion: reduce)')
const colors = () => night.matches
  ? { grass: '#2a5350', stripe: '#274d4b', blade: '#3a6c66', tree: ['#17302a', '#24493d', '#31604c'], ink: '#eef3ec', edge: '#14272b', twig: ['#6d5644', '#8a6f58', '#55432f'], shade: 'rgba(0,10,15,.38)' }
  : { grass: '#7fb069', stripe: '#77a962', blade: '#639551', tree: ['#3c6f42', '#4c8750', '#63a062'], ink: '#1d2b26', edge: '#4f7d52', twig: ['#7b5b3e', '#a07a52', '#5e432b'], shade: 'rgba(20,50,25,.28)' }

let game = null
let state = 'lobby' // lobby | count | play | pause | end
let count = 0
let seats = [false, false, false, false] // which birds a person flies
let wins = [0, 0, 0, 0]
let bits = [], signs = []
let time = 0, shake = 0
let touch = null, touchSwoop = false
const pressed = [false, false, false, false]

// --- Drawing ---

let scale = 1, ox = 0, oy = 0, ground = null
function size () {
  const d = Math.min(devicePixelRatio || 1, 2)
  canvas.width = innerWidth * d; canvas.height = innerHeight * d
  scale = Math.min(canvas.width / W, canvas.height / H)
  ox = (canvas.width - W * scale) / 2; oy = (canvas.height - H * scale) / 2
  ground = paintGround()
}
function rng (seed) { return () => (seed = (seed * 16807) % 2147483647) / 2147483647 }

function paintGround () {
  const c = document.createElement('canvas')
  c.width = canvas.width; c.height = canvas.height
  const g = c.getContext('2d'), k = colors(), r = rng(77)
  g.fillStyle = k.edge; g.fillRect(0, 0, c.width, c.height)
  g.setTransform(scale, 0, 0, scale, ox, oy)
  g.beginPath(); g.roundRect(6, 6, W - 12, H - 12, 46); g.fillStyle = k.grass; g.fill(); g.save(); g.clip()
  g.fillStyle = k.stripe
  for (let i = -2; i < 14; i += 2) { g.beginPath(); g.moveTo(i * 160, 0); g.lineTo(i * 160 + 160, 0); g.lineTo(i * 160 + 400, H); g.lineTo(i * 160 + 240, H); g.fill() }
  g.strokeStyle = k.blade; g.lineWidth = 3; g.lineCap = 'round'
  for (let i = 0; i < 170; i++) {
    const x = r() * W, y = r() * H
    g.beginPath(); g.moveTo(x - 6, y - 8); g.lineTo(x, y); g.lineTo(x + 2, y - 11); g.moveTo(x, y); g.lineTo(x + 8, y - 7); g.stroke()
  }
  for (let i = 0; i < 46; i++) {
    const x = r() * W, y = r() * H
    g.fillStyle = ['#fff6dc', '#f7d6e4', '#dfe9ff'][i % 3]; g.globalAlpha = night.matches ? 0.35 : 0.95
    for (let p = 0; p < 5; p++) { g.beginPath(); g.arc(x + Math.cos(p * 1.257) * 5, y + Math.sin(p * 1.257) * 5, 3.6, 0, 7); g.fill() }
    g.fillStyle = '#e9a92b'; g.beginPath(); g.arc(x, y, 2.8, 0, 7); g.fill()
  }
  g.globalAlpha = 1
  NESTS.forEach(([x, y], i) => {
    g.fillStyle = k.shade; g.beginPath(); g.arc(x + 8, y + 12, 86, 0, 7); g.fill()
    g.fillStyle = k.twig[2]; g.beginPath(); g.arc(x, y, 78, 0, 7); g.fill()
    g.lineWidth = 6
    for (let n = 0; n < 130; n++) {
      const a = r() * 6.283, d = 58 + r() * 26, l = 0.28 + r() * 0.3
      g.strokeStyle = k.twig[n % 2]
      g.beginPath(); g.moveTo(x + Math.cos(a) * d, y + Math.sin(a) * d); g.lineTo(x + Math.cos(a + l) * (d + r() * 14 - 7), y + Math.sin(a + l) * (d + r() * 14 - 7)); g.stroke()
    }
    // A ribbon in the bird's color, woven round the edge.
    g.strokeStyle = BIRDS[i][1]; g.lineWidth = 10; g.setLineDash([34, 21]); g.beginPath(); g.arc(x, y, 72, 0, 7); g.stroke(); g.setLineDash([])
  })
  g.restore()
  return c
}

function tree (g, [x, y, r], k) {
  g.fillStyle = k.shade; g.beginPath(); g.arc(x + r * 0.16, y + r * 0.24, r * 1.06, 0, 7); g.fill()
  const sway = calm.matches ? 0 : Math.sin(time * 0.9 + x) * 2
  for (let l = 0; l < 3; l++) {
    g.fillStyle = k.tree[l]
    const R = r * (1 - l * 0.27)
    g.beginPath()
    for (let a = 0; a <= 64; a++) {
      const t = a / 64 * 6.2832, d = R * (1 + 0.075 * Math.sin(t * 9 + x + l))
      g.lineTo(x - l * r * 0.1 + sway * l + Math.cos(t) * d, y - l * r * 0.12 + Math.sin(t) * d)
    }
    g.fill()
  }
}

function thing (g, kind, x, y, s = 1, glint = 0) {
  g.save(); g.translate(x, y); g.scale(s, s)
  g.lineWidth = 2.5; g.strokeStyle = 'rgba(40,25,5,.55)'
  if (kind === 'button') {
    g.fillStyle = '#e8eef4'; g.beginPath(); g.arc(0, 0, 13, 0, 7); g.fill(); g.stroke()
    g.strokeStyle = '#a9b8c6'; g.beginPath(); g.arc(0, 0, 9, 0, 7); g.stroke()
    g.fillStyle = '#6b7c8c'; for (const [a, b] of [[-3, -3], [3, -3], [-3, 3], [3, 3]]) { g.beginPath(); g.arc(a, b, 1.9, 0, 7); g.fill() }
  } else if (kind === 'spoon') {
    g.rotate(0.7); g.fillStyle = '#d4dee8'
    g.beginPath(); g.ellipse(0, -13, 9, 12, 0, 0, 7); g.fill(); g.stroke()
    g.beginPath(); g.roundRect(-2.8, -3, 5.6, 27, 2.8); g.fill(); g.stroke()
    g.fillStyle = '#f7fbff'; g.beginPath(); g.ellipse(-2, -15, 3, 6, 0, 0, 7); g.fill()
  } else if (kind === 'ring') {
    g.strokeStyle = '#8a5a08'; g.lineWidth = 9; g.beginPath(); g.arc(0, 4, 11, 0, 7); g.stroke()
    g.strokeStyle = '#f6c443'; g.lineWidth = 5; g.beginPath(); g.arc(0, 4, 11, 0, 7); g.stroke()
    g.fillStyle = '#f0476f'; g.strokeStyle = '#7e1835'; g.lineWidth = 2; g.beginPath(); g.moveTo(-8, -12); g.lineTo(0, -19); g.lineTo(8, -12); g.lineTo(0, -3); g.closePath(); g.fill(); g.stroke()
  } else {
    g.fillStyle = '#ffce3d'; g.strokeStyle = '#8a5a08'; g.lineWidth = 3; g.lineJoin = 'round'
    g.beginPath(); g.moveTo(-24, 14); g.lineTo(-27, -12); g.lineTo(-13, 0); g.lineTo(0, -20); g.lineTo(13, 0); g.lineTo(27, -12); g.lineTo(24, 14); g.closePath(); g.fill(); g.stroke()
    for (const [a, b, c] of [[-27, -14, '#3f9be8'], [0, -22, '#f0476f'], [27, -14, '#43b96f']]) { g.fillStyle = c; g.beginPath(); g.arc(a, b, 4.5, 0, 7); g.fill(); g.stroke() }
  }
  if (glint > 0) {
    g.rotate(kind === 'spoon' ? -0.7 : 0); g.globalAlpha = glint; g.fillStyle = '#fff'
    g.beginPath(); for (let i = 0; i < 8; i++) { const a = i * 0.7854 - 0.3, d = i % 2 ? 3 : 15 * glint; g.lineTo(7 + Math.cos(a) * d, -9 + Math.sin(a) * d) } g.fill()
  }
  g.restore()
}

// A magpie from above, facing right: blue-black, white shoulders, a long tail, a scarf in its color.
function bird (g, b, color, k, o = {}) {
  const fast = b.swoop > 0
  const going = Math.hypot(b.vx || 0, b.vy || 0)
  const flap = o.flat ? 0.95 : fast ? 0.25 : 0.72 + 0.28 * Math.sin(time * (going > 60 ? 17 : 6) + (b.i || 0) * 2)
  if (!o.flat) { g.strokeStyle = color; g.lineWidth = 5; g.globalAlpha = 0.85; g.beginPath(); g.ellipse(b.x + 10, b.y + 20, 52, 44, 0, 0, 7); g.stroke(); g.globalAlpha = 1 }
  g.save(); g.translate(b.x, b.y); g.rotate(b.dir); if (!o.flat) g.scale(1.2, 1.2)
  if (!o.flat) {
    g.save(); g.rotate(-b.dir); g.translate(10, 20); g.rotate(b.dir); g.globalAlpha = 1; g.fillStyle = k.shade
    g.beginPath(); g.ellipse(-6, 0, 46, 17, 0, 0, 7); g.fill(); g.beginPath(); g.ellipse(-2, 0, 15, 50 * flap, 0, 0, 7); g.fill(); g.restore()
  }
  if (b.safe > 0 && !b.dazed && !o.flat) g.globalAlpha = 0.65 + 0.35 * Math.sin(time * 22)
  if (b.dazed > 0) g.rotate(Math.sin(time * 26) * 0.35)
  g.lineJoin = 'round'
  // Tail
  g.fillStyle = '#14506b'; g.beginPath(); g.moveTo(-18, -7); g.lineTo(-66, -11); g.quadraticCurveTo(-74, 0, -66, 11); g.lineTo(-18, 7); g.fill()
  g.fillStyle = '#1c7a86'; g.beginPath(); g.moveTo(-20, -2.5); g.lineTo(-67, -4); g.lineTo(-67, 4); g.lineTo(-20, 2.5); g.fill()
  // Wings
  for (const s of [-1, 1]) {
    g.save(); g.scale(1, s * flap); if (fast) g.rotate(0.5)
    g.fillStyle = '#16384f'; g.beginPath(); g.moveTo(12, 8); g.quadraticCurveTo(17, 44, -4, 60); g.quadraticCurveTo(-20, 52, -24, 34); g.quadraticCurveTo(-24, 18, -12, 8); g.fill()
    g.fillStyle = '#f5f8f7'; g.beginPath(); g.moveTo(9, 10); g.quadraticCurveTo(11, 30, 0, 36); g.quadraticCurveTo(-12, 26, -9, 10); g.fill()
    g.strokeStyle = '#2b6e96'; g.lineWidth = 2.5; g.beginPath(); g.moveTo(-5, 54); g.lineTo(-10, 30); g.moveTo(-15, 46); g.lineTo(-16, 26); g.stroke()
    g.restore()
  }
  // Body, scarf, head
  g.fillStyle = '#14212b'; g.beginPath(); g.ellipse(-3, 0, 25, 15, 0, 0, 7); g.fill()
  g.fillStyle = color; g.beginPath(); g.roundRect(7, -15, 15, 30, 6); g.fill()
  g.beginPath(); g.moveTo(16, 8); g.lineTo(-16, 25 + Math.sin(time * 9) * 4); g.lineTo(-9, 9); g.fill()
  g.fillStyle = '#14212b'; g.beginPath(); g.arc(28, 0, 14, 0, 7); g.fill()
  g.fillStyle = '#3b4650'; g.beginPath(); g.moveTo(39, -6); g.lineTo(56, 0); g.lineTo(39, 6); g.fill()
  for (const s of [-1, 1]) { g.fillStyle = '#fff'; g.beginPath(); g.arc(32, 7 * s, 4, 0, 7); g.fill(); g.fillStyle = '#0a0f14'; g.beginPath(); g.arc(33.5, 7 * s, 2, 0, 7); g.fill() }
  g.restore()
  g.globalAlpha = 1
  // What it carries hangs under its feet, and is counted beside it.
  ;(b.load || []).forEach((t, i) => thing(g, t, b.x - Math.cos(b.dir) * (8 + i * 9), b.y - Math.sin(b.dir) * (8 + i * 9), 0.62))
  if (b.dazed > 0) for (let i = 0; i < 3; i++) { const a = time * 7 + i * 2.1; g.fillStyle = '#ffe27a'; g.beginPath(); g.arc(b.x + Math.cos(a) * 34, b.y - 12 + Math.sin(a) * 12, 5, 0, 7); g.fill() }
}

function drawCat (g, c, k) {
  if (c.warn > 0) {
    const x = c.v > 0 ? 62 : W - 62
    g.globalAlpha = 0.6 + 0.4 * Math.sin(time * 14); text(g, '!', x, c.y + 20, 76, '#ffd23f'); g.globalAlpha = 1
    return
  }
  const s = Math.sign(c.v), w = Math.sin(time * 8)
  g.save(); g.translate(c.x, c.y); g.scale(s, 1)
  g.fillStyle = k.shade; g.beginPath(); g.ellipse(4, 16, 66, 26, 0, 0, 7); g.fill()
  g.strokeStyle = '#d98032'; g.lineCap = 'round'; g.lineWidth = 15
  g.beginPath(); g.moveTo(-46, 0); g.quadraticCurveTo(-86, -6 + w * 16, -104, -24 + w * 22); g.stroke()
  g.lineWidth = 17; for (const [x, y, p] of [[28, -22, 1], [28, 22, -1], [-30, -22, -1], [-30, 22, 1]]) { g.beginPath(); g.moveTo(x, y * 0.7); g.lineTo(x + w * 13 * p, y); g.stroke() }
  g.fillStyle = '#e9933f'; g.beginPath(); g.ellipse(0, 0, 58, 26, 0, 0, 7); g.fill()
  g.strokeStyle = '#b8621d'; g.lineWidth = 7; for (const x of [-30, -12, 6, 24]) { g.beginPath(); g.moveTo(x, -18); g.quadraticCurveTo(x - 7, 0, x, 18); g.stroke() }
  g.fillStyle = '#e9933f'; for (const q of [-1, 1]) { g.beginPath(); g.moveTo(50, 8 * q); g.lineTo(52, 35 * q); g.lineTo(74, 20 * q); g.fill() }
  g.beginPath(); g.arc(66, 0, 25, 0, 7); g.fill()
  g.fillStyle = '#fff3df'; g.beginPath(); g.ellipse(83, 0, 9, 12, 0, 0, 7); g.fill()
  g.fillStyle = '#2b1a0c'; for (const q of [-1, 1]) { g.beginPath(); g.ellipse(74, 11 * q, 4, 3, 0, 0, 7); g.fill() } g.beginPath(); g.arc(90, 0, 3.5, 0, 7); g.fill()
  g.restore()
}

function text (g, s, x, y, px, color, align = 'center') {
  g.font = `800 ${px}px ui-rounded, "SF Pro Rounded", Nunito, system-ui, sans-serif`
  g.textAlign = align; g.lineJoin = 'round'; g.lineWidth = px * 0.2; g.strokeStyle = 'rgba(15,30,25,.85)'
  g.strokeText(s, x, y); g.fillStyle = color; g.fillText(s, x, y)
}

const shownScore = [0, 0, 0, 0]
function draw () {
  const g = g2, k = colors()
  g.setTransform(1, 0, 0, 1, 0, 0); g.drawImage(ground, 0, 0)
  const sx = calm.matches ? 0 : (Math.random() - 0.5) * shake, sy = calm.matches ? 0 : (Math.random() - 0.5) * shake
  g.setTransform(scale, 0, 0, scale, ox + sx * scale, oy + sy * scale)
  if (!game) { TREES.forEach(t => tree(g, t, k)); return }
  game.birds.forEach(b => {
    const [x, y] = NESTS[b.i]
    b.nest.slice(-26).forEach((t, n) => { const a = n * 2.4, d = 13 * Math.sqrt(n + 0.3); thing(g, t, x + Math.cos(a) * d, y + Math.sin(a) * d, 0.8) })
  })
  for (const t of game.things) thing(g, t.kind, t.x, t.y, Math.min(1, t.age * 4) * (1 + Math.sin(time * 3 + t.x) * 0.05), Math.max(0, Math.sin(time * 1.7 + t.x * 0.05) * 3 - 2))
  for (const b of bits) { g.globalAlpha = Math.min(1, b.life * 2); g.fillStyle = b.color; g.save(); g.translate(b.x, b.y); g.rotate(b.turn); g.beginPath(); g.ellipse(0, 0, b.r, b.r * 0.4, 0, 0, 7); g.fill(); g.restore() }
  g.globalAlpha = 1
  for (const b of game.birds) bird(g, b, BIRDS[b.i][1], k)
  if (game.cat) drawCat(g, game.cat, k)
  TREES.forEach(t => tree(g, t, k))
  const s = standings(game)
  game.birds.forEach(b => {
    const [x, y] = NESTS[b.i], now = s.find(q => q.i === b.i).worth
    shownScore[b.i] += (now - shownScore[b.i]) * 0.2
    const px = x < W / 2 ? x + 96 : x - 96, al = x < W / 2 ? 'left' : 'right'
    text(g, String(Math.round(shownScore[b.i])), px, y + 8, 64, BIRDS[b.i][1], al)
    text(g, seats[b.i] ? 'Player ' + (order.indexOf(b.i) + 1) : 'Computer', px, y + 42, 24, '#fff', al)
    if (seats[b.i] && game.time > 82) text(g, 'P' + (order.indexOf(b.i) + 1), b.x, b.y - 58, 30, BIRDS[b.i][1])
  })
  for (const t of signs) { g.globalAlpha = Math.min(1, t.life * 2); text(g, t.text, t.x, t.y, t.px, t.color) }
  g.globalAlpha = 1
  const left = Math.ceil(game.time)
  text(g, `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`, W / 2, 66, 54, left <= 10 && state === 'play' ? '#ffb02e' : '#fff')
  if (state === 'count') text(g, count > 0.6 ? String(Math.ceil(count - 0.6)) : 'Go!', W / 2, H / 2 - 110, 190, '#fff')
  if (touch?.moved) {
    g.setTransform(1, 0, 0, 1, 0, 0); const d = canvas.width / innerWidth
    g.globalAlpha = 0.35; g.fillStyle = '#fff'; g.beginPath(); g.arc(touch.x0 * d, touch.y0 * d, 60 * d, 0, 7); g.fill()
    g.globalAlpha = 0.8; g.beginPath(); g.arc((touch.x0 + touch.x * 55) * d, (touch.y0 + touch.y * 55) * d, 24 * d, 0, 7); g.fill(); g.globalAlpha = 1
  }
}

// --- What happened, as feathers, signs, sound and a shake of the controller ---

let order = [] // order[player] = bird
function feathers (x, y, color, n) {
  for (let i = 0; i < n; i++) { const a = Math.random() * 6.3, v = 60 + Math.random() * 260; bits.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, r: 6 + Math.random() * 9, turn: a, life: 0.5 + Math.random() * 0.6, color }) }
}
const sign = (s, x, y, color = '#fff', px = 42) => signs.push({ text: s, x, y, color, px, life: 1.1 })
const rumble = (b, ms, strong = 0.6) => { if (seats[b]) input?.rumble(order.indexOf(b), { ms, strong, weak: 0.4 }) }
function happened (e) {
  const c = e.bird != null && BIRDS[e.bird][1]
  if (e.type === 'pick') beep(700 + Math.random() * 120, 0.06, 0.09)
  if (e.type === 'swoop') beep(330, 0.13, 0.07, 620)
  if (e.type === 'home') { sign('+' + e.worth, e.x, e.y - 30, c, 60); feathers(e.x, e.y, '#ffe27a', 10); [523, 659, 784].forEach((f, i) => beep(f, 0.12, 0.12, f, i * 0.07)); rumble(e.bird, 120, 0.2) }
  if (e.type === 'hit') { feathers(e.x, e.y, '#f5f8f7', 9); feathers(e.x, e.y, '#16384f', 7); shake = Math.max(shake, 11); beep(160, 0.16, 0.25, 60); rumble(e.bird, 260, 0.9); rumble(e.by, 90, 0.4) }
  if (e.type === 'scare') { feathers(e.x, e.y, '#16384f', 12); shake = 9; beep(420, 0.25, 0.15, 180); rumble(e.bird, 320, 0.9) }
  if (e.type === 'steal') { sign('Stolen!', e.x, e.y - 40, c, 44); beep(880, 0.12, 0.12, 440); rumble(e.from, 200) }
  if (e.type === 'crown') { sign('A crown!', W / 2, 130, '#ffce3d', 54); [784, 988, 1175].forEach((f, i) => beep(f, 0.14, 0.1, f, i * 0.09)) }
  if (e.type === 'cat') beep(520, 0.35, 0.12, 300)
  if (e.type === 'end') finish()
}
let audio = null
function beep (f, len, loud, f2 = f, later = 0) {
  try {
    audio ||= new AudioContext()
    const t = audio.currentTime + later, o = audio.createOscillator(), v = audio.createGain()
    o.type = 'triangle'; o.frequency.setValueAtTime(f, t); o.frequency.exponentialRampToValueAtTime(f2, t + len)
    v.gain.setValueAtTime(loud, t); v.gain.exponentialRampToValueAtTime(0.001, t + len)
    o.connect(v).connect(audio.destination); o.start(t); o.stop(t + len)
  } catch {}
}

// --- Playing ---

function held () {
  const out = []
  order.forEach((b, p) => {
    const r = input ? input.read(p) : keysRead(p)
    let { x, y } = r.stick
    if (p === 0 && touch?.moved) { x = touch.x; y = touch.y }
    out[b] = { x, y, swoop: pressed[p] || (p === 0 && touchSwoop) }
    pressed[p] = false
  })
  touchSwoop = false
  return out
}
let before = 0
function frame (now) {
  requestAnimationFrame(frame)
  const dt = Math.min(0.05, (now - before) / 1000 || 0)
  before = now
  if (state === 'pause') return
  time += dt
  if (state === 'count') {
    const was = Math.ceil(count - 0.6)
    count -= dt
    if (Math.ceil(count - 0.6) !== was) beep(was > 1 ? 440 : 880, 0.15, 0.15)
    if (count <= 0) { state = 'play'; pressed.fill(false) }
  }
  if (state === 'play') {
    const h = held()
    // Two smaller steps a frame, so a swoop never passes through a bird.
    step(game, dt / 2, h); step(game, dt / 2, h.map(x => x && { ...x, swoop: false }))
    const es = game.events; game.events = []
    es.forEach(happened)
  }
  for (const b of bits) { b.x += b.vx * dt; b.y += b.vy * dt; b.vx *= 0.94; b.vy *= 0.94; b.turn += dt * 5; b.life -= dt }
  for (const t of signs) { t.y -= 46 * dt; t.life -= dt }
  bits = bits.filter(b => b.life > 0); signs = signs.filter(t => t.life > 0)
  shake = Math.max(0, shake - 40 * dt)
  draw()
}

// --- Menus ---

const h = (tag, props = {}, ...kids) => {
  const e = document.createElement(tag)
  for (const [k, v] of Object.entries(props)) { if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (v != null) e.setAttribute(k, v) }
  e.append(...kids.filter(x => x != null)); return e
}
function portrait (i) {
  const c = h('canvas', { width: 260, height: 170 })
  const g = c.getContext('2d'); g.translate(138, 88); g.scale(1.35, 1.35)
  bird(g, { x: 0, y: 0, dir: 0, i, swoop: 0 }, BIRDS[i][1], colors(), { flat: true })
  return c
}
let stopMenu = null
function show (...kids) {
  const had = panel.contains(document.activeElement) ? document.activeElement.textContent : null
  stopMenu?.(); stopMenu = null
  panel.replaceChildren(h('div', { class: 'card' }, ...kids))
  const bs = [...panel.querySelectorAll('button')]
  ;(bs.find(b => b.textContent === had) || bs[0]).focus()
  stopMenu = input?.navigate({ root: '#panel', onBack: back })
}
function hide () { stopMenu?.(); stopMenu = null; panel.replaceChildren() }
const card = (i, top, small, cls) => h('div', { class: 'bird ' + cls, style: '--c:' + BIRDS[i][1] }, portrait(i), top, h('small', {}, small))

function lobby () {
  state = 'lobby'; game = null
  const n = Math.max(1, input ? input.players().length : 1, Math.max(0, ...joined) + 1)
  order = [0, 1, 2, 3].slice(0, Math.min(4, n))
  seats = [0, 1, 2, 3].map(i => order.includes(i))
  show(h('h1', {}, 'Magpies'), h('p', {}, 'Bring shiny things home to your nest. The fullest nest when time runs out wins.'),
    h('div', { class: 'birds' }, ...BIRDS.map(([name], i) => card(i, name, seats[i] ? `Player ${i + 1}` : 'Computer', seats[i] ? 'in' : ''))),
    h('ul', { class: 'how' },
      h('li', {}, h('b', {}, 'Fly'), 'The stick or arrow keys, or drag a finger.'),
      h('li', {}, h('b', {}, 'Swoop'), 'A, Enter or a tap. Hit a bird and it drops everything.'),
      h('li', {}, h('b', {}, 'Steal'), 'Swoop over another nest to take one thing.'),
      h('li', {}, h('b', {}, 'Travel light'), 'A full beak is slow. Keep away from the cat.')),
    h('div', { class: 'acts' }, h('button', { class: 'main', onclick: begin }, 'Play')),
    input ? h('p', { style: 'margin:1rem 0 0' }, 'More players? Press any button on another controller.') : null)
}
const joined = []
function begin () {
  hide()
  game = newGame(seats.map(s => s ? 'player' : 'computer'))
  shownScore.fill(0); bits = []; signs = []; count = 3.6; state = 'count'
  beep(440, 0.15, 0.15)
}
function pause () {
  if (state !== 'play') return
  state = 'pause'
  show(h('h1', {}, 'Paused'), h('div', { class: 'acts' }, h('button', { class: 'main', onclick: resume }, 'Keep playing'), h('button', { onclick: begin }, 'Start over'), h('button', { onclick: lobby }, 'Stop')))
}
function resume () { hide(); pressed.fill(false); state = 'play' }
function finish () {
  state = 'end'
  const s = standings(game), best = s[0]
  const tied = s.filter(x => x.worth === best.worth && x.things === best.things)
  tied.forEach(x => wins[x.i]++)
  const title = tied.length > 1 ? "It's a tie" : `${BIRDS[best.i][0]} wins`
  document.getElementById('live').textContent = title
  ;[523, 659, 784, 1046].forEach((f, i) => beep(f, 0.3, 0.14, f, i * 0.12))
  // A moment to see the last swoop, and so a press meant for the game doesn't start another.
  setTimeout(() => {
    if (state !== 'end') return
    show(h('h1', {}, title), h('p', {}, tied.length > 1 ? 'Nobody can say whose nest is fullest.' : seats[best.i] ? 'The fullest nest in the garden.' : 'The computer got away with it this time.'),
      h('div', { class: 'birds' }, ...s.map(x => card(x.i, h('strong', {}, String(x.worth)), `${BIRDS[x.i][0]}, ${wins[x.i]} ${wins[x.i] === 1 ? 'win' : 'wins'}`, tied.includes(x) ? 'won' : ''))),
      h('div', { class: 'acts' }, h('button', { class: 'main', onclick: begin }, 'Play again'), h('button', { onclick: lobby }, 'Change players')))
  }, 900)
}
function back () {
  if (state === 'pause') resume()
  else if (state === 'end') lobby()
  else if (state === 'lobby' && history.length > 1) history.back()
}

// --- Buttons, keys and fingers ---

const down = new Set()
const keysRead = () => ({ stick: { x: (down.has('ArrowRight') ? 1 : 0) - (down.has('ArrowLeft') ? 1 : 0), y: (down.has('ArrowDown') ? 1 : 0) - (down.has('ArrowUp') ? 1 : 0) } })
function press (player, button) {
  if (state === 'lobby' && player > 0 && player < 4 && !joined.includes(player)) { joined.push(player); beep(660, 0.12, 0.12, 990); lobby(); return }
  if (state === 'play') {
    if (button === 'menu' || button === 'back') return pause()
    if (player < 4 && ['ok', 'x', 'y', 'r1', 'r2', 'l1', 'l2', 'play'].includes(button)) pressed[player] = true
  }
}
if (input) {
  input.on('press', e => { if (!e.repeat) press(e.player, e.button) })
  input.on('connect', () => { if (state === 'lobby') lobby() })
  input.on('disconnect', e => { if (state === 'lobby') { joined.splice(0, 9, ...joined.filter(p => p !== e.player)); lobby() } else if (e.player < order.length) pause() })
} else {
  addEventListener('keydown', e => { down.add(e.key); if (e.key === 'Escape') state === 'play' ? pause() : back(); if (state === 'play' && (e.key === ' ' || e.key === 'Enter')) pressed[0] = true })
  addEventListener('keyup', e => down.delete(e.key))
}
canvas.addEventListener('pointerdown', e => {
  if (state !== 'play') return
  if (touch) { touchSwoop = true; return } // a second finger swoops
  touch = { id: e.pointerId, x0: e.clientX, y0: e.clientY, x: 0, y: 0, moved: false }
})
addEventListener('pointermove', e => {
  if (!touch || e.pointerId !== touch.id) return
  const dx = e.clientX - touch.x0, dy = e.clientY - touch.y0, d = Math.hypot(dx, dy)
  if (d > 8) touch.moved = true
  const r = Math.max(55, d)
  touch.x = dx / r; touch.y = dy / r
})
const lift = (e) => { if (!touch || e.pointerId !== touch.id) return; if (!touch.moved && e.type === 'pointerup') touchSwoop = true; touch = null }
addEventListener('pointerup', lift); addEventListener('pointercancel', lift)
addEventListener('blur', pause)
addEventListener('visibilitychange', () => { if (document.hidden) pause() })
addEventListener('resize', size)
night.addEventListener('change', size)

size()
lobby()
requestAnimationFrame(frame)
